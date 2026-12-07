import { buddyAudio } from './api'
import { beginPlayback, finishPlayback, playBufferedAudio } from './audioPlayback'
export { stopPlayback as stopSpeaking } from './audioPlayback'

type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onresult:
    | ((event: {
        results: ArrayLike<
          ArrayLike<{ transcript: string }> & { isFinal?: boolean }
        >
      }) => void)
    | null
  onspeechstart: (() => void) | null
  onspeechend: (() => void) | null
  onsoundstart: (() => void) | null
  onsoundend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

export const SpeechRecognition =
  (
    window as Window & {
      SpeechRecognition?: new () => Recognition
      webkitSpeechRecognition?: new () => Recognition
    }
  ).SpeechRecognition ??
  (window as Window & { webkitSpeechRecognition?: new () => Recognition })
    .webkitSpeechRecognition

export type PlaybackStatus =
  'starting' | 'playing' | 'ended' | 'blocked' | 'unavailable'
type BrowserPlayback = 'ended' | 'blocked' | 'unavailable' | 'fallback' | 'start-timeout'

let currentUtterance: SpeechSynthesisUtterance | undefined
let browserVoiceDidStall = false
const emojiInSpeech =
  /[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Presentation}][\u200D\uFE0E\uFE0F\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*/gu

export function selectBritishVoice(voices: readonly SpeechSynthesisVoice[]) {
  const ukVoices = voices.filter(
    (voice) => /^en[-_]gb(?:$|[-_])/i.test(voice.lang) && !/\bemma\b/i.test(voice.name),
  )
  const natural = /natural|neural|enhanced|premium/i
  return (
    ukVoices.find((voice) => voice.localService && natural.test(voice.name)) ??
    ukVoices.find((voice) => voice.localService && /\b(?:sonia|serena|kate|ryan|daniel)\b/i.test(voice.name)) ??
    ukVoices.find((voice) => voice.localService) ??
    ukVoices.find((voice) => natural.test(voice.name) || /google/i.test(voice.name)) ??
    ukVoices[0]
  )
}

async function playBrowserVoice(
  text: string,
  rate: number,
  startTimeout: number,
  signal: AbortSignal,
  started: () => void,
): Promise<BrowserPlayback> {
  const synthesis = window.speechSynthesis
  if (!synthesis || typeof SpeechSynthesisUtterance === 'undefined')
    return 'fallback'
  let voices = synthesis.getVoices()
  if (!voices.length) {
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(ready, 300)
      function ready() {
        window.clearTimeout(timer)
        synthesis.removeEventListener('voiceschanged', ready)
        signal.removeEventListener('abort', ready)
        resolve()
      }
      synthesis.addEventListener('voiceschanged', ready, { once: true })
      signal.addEventListener('abort', ready, { once: true })
    })
    voices = synthesis.getVoices()
  }
  if (signal.aborted) return 'ended'
  const voice = selectBritishVoice(voices)
  if (!voice) return 'fallback'
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = britishLocale
  utterance.voice = voice
  utterance.rate = rate
  currentUtterance = utterance
  return new Promise((resolve) => {
    let startedPlaying = false
    let cancelling = false
    let settled = false
    let timer = window.setTimeout(() => {
      // Only a terminal event can confirm that a queued utterance never played.
      cancelling = true
      timer = window.setTimeout(() => finish('start-timeout'), 350)
      utterance.volume = 0
      synthesis.cancel()
    }, startTimeout)
    function cancel() {
      utterance.volume = 0
      finish('ended', true)
    }
    function finish(status: BrowserPlayback, cancelAudio = false) {
      if (settled) return
      settled = true
      if (currentUtterance === utterance) currentUtterance = undefined
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      utterance.onend = utterance.onerror = null
      if (!cancelling && !cancelAudio) utterance.onstart = null
      if (cancelAudio) synthesis.cancel()
      resolve(status)
    }
    signal.addEventListener('abort', cancel, { once: true })
    utterance.onstart = () => {
      startedPlaying = true
      if (settled || cancelling || signal.aborted) {
        utterance.volume = 0
        utterance.onstart = null
        if (!currentUtterance || currentUtterance === utterance) synthesis.cancel()
        return
      }
      window.clearTimeout(timer)
      started()
    }
    utterance.onend = () => finish(cancelling ? 'start-timeout' : 'ended')
    utterance.onerror = ({ error }) => {
      if (cancelling) return finish(error === 'canceled' && !startedPlaying ? 'fallback' : 'start-timeout')
      if (startedPlaying) return finish('unavailable')
      if (error === 'not-allowed') return finish('blocked')
      return finish(
        /^(?:voice-unavailable|language-unavailable|synthesis-unavailable|synthesis-failed|network)$/.test(error)
          ? 'fallback'
          : 'unavailable',
      )
    }
    try {
      if (synthesis.paused) synthesis.resume()
      synthesis.speak(utterance)
    } catch {
      finish('unavailable')
    }
  })
}

export function speak(
  text: string,
  rate = 0.88,
  update?: (status: PlaybackStatus) => void,
  options?: { buddy?: boolean; continuation?: Promise<string> },
) {
  const signal = beginPlayback()
  const { buddy, continuation } = options ?? {}
  let useCloud = Boolean(buddy && browserVoiceDidStall)
  const stopped = () => update?.('ended')
  signal.addEventListener('abort', stopped, { once: true })
  update?.('starting')
  void play()

  async function play() {
    let status = await playPart(text)
    if (status === 'ended' && !signal.aborted && continuation) {
      const rest = await continuation
      if (rest && !signal.aborted) status = await playPart(rest)
    }
    signal.removeEventListener('abort', stopped)
    if (finishPlayback(signal)) update?.(status)
  }

  async function playPart(
    part: string,
  ): Promise<'ended' | 'blocked' | 'unavailable'> {
    const spoken = part
      .replace(emojiInSpeech, ' ')
      .replace(/[*_`]/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([,.!?;:])/g, '$1')
      .trim()
    if (!/[\p{L}\p{N}]/u.test(spoken)) return 'ended'

    function started() {
      if (!signal.aborted) update?.('playing')
    }
    const status = useCloud ? 'fallback' : await playBrowserVoice(
      spoken, rate, buddy ? 1000 : 6000, signal, started,
    ).catch(() => 'unavailable' as const)
    if (status === 'start-timeout') {
      if (buddy) browserVoiceDidStall = true
      return 'unavailable'
    }
    if (signal.aborted) return 'ended'
    if (!buddy) return status === 'fallback' ? 'unavailable' : status
    if (status !== 'fallback' && status !== 'blocked') return status
    useCloud = true
    const fallback = await playBufferedAudio(`speech:${spoken}`, () => buddyAudio(spoken, signal), rate, signal, started)
    return status === 'blocked' && fallback === 'unavailable' ? status : fallback
  }
}

export function playbackMessage(
  status: PlaybackStatus | undefined,
  t: (ru: string, en: string) => string,
  buddy = false,
) {
  if (status === 'starting')
    return t('Готовлю британскую озвучку…', 'Preparing British audio…')
  if (status === 'playing') return t('Бадди говорит…', 'Buddy is speaking…')
  if (status === 'blocked')
    return t(
      'Нажми на динамик рядом с ответом, чтобы запустить звук.',
      'Press the speaker beside the reply to play it.',
    )
  if (status === 'unavailable')
    return buddy
      ? t('Озвучка сейчас недоступна. Можно прочитать ответ или повторить попытку.', 'Audio is temporarily unavailable. You can read the reply or try again.')
      : t(
          'Британский голос недоступен. Проверь наличие English (United Kingdom) в настройках озвучки устройства.',
          'No British voice is available. Check for an English (United Kingdom) voice in the device’s speech settings.',
        )
  return ''
}

export async function makeWav(blob: Blob) {
  const context = new AudioContext()
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer())
    const sampleRate = 16000
    const length = Math.ceil(decoded.duration * sampleRate)
    const offline = new OfflineAudioContext(1, length, sampleRate)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start()
    const samples = (await offline.startRendering()).getChannelData(0)
    const bytes = new ArrayBuffer(44 + samples.length * 2)
    const header = new DataView(bytes)
    const string = (offset: number, label: string) =>
      [...label].forEach((char, index) =>
        header.setUint8(offset + index, char.charCodeAt(0)),
      )
    string(0, 'RIFF')
    header.setUint32(4, bytes.byteLength - 8, true)
    string(8, 'WAVE')
    string(12, 'fmt ')
    header.setUint32(16, 16, true)
    header.setUint16(20, 1, true)
    header.setUint16(22, 1, true)
    header.setUint32(24, sampleRate, true)
    header.setUint32(28, sampleRate * 2, true)
    header.setUint16(32, 2, true)
    header.setUint16(34, 16, true)
    string(36, 'data')
    header.setUint32(40, samples.length * 2, true)
    samples.forEach((value, index) => {
      const normalized = Math.max(-1, Math.min(1, value))
      header.setInt16(
        44 + index * 2,
        Math.round(normalized * (normalized < 0 ? 32768 : 32767)),
        true,
      )
    })
    return new Blob([bytes], { type: 'audio/wav' })
  } finally {
    await context.close()
  }
}
export const britishLocale = 'en-GB'
