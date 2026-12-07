import type { BritishForm } from '../shared/britishDictionary'
import { playBufferedAudio } from './audioPlayback'

type AudioSample = Pick<BritishForm, 'file' | 'recording'>

let current: HTMLAudioElement | undefined
let automatic: AbortController | undefined

export function stopDictionaryAudio() {
  automatic?.abort()
  automatic = undefined
  current?.pause()
  current = undefined
}

export async function playDictionaryAudio(sample: AudioSample, autoplay = false) {
  stopDictionaryAudio()
  const url = sample.file
    ? `${import.meta.env.BASE_URL}dictionary-audio/${sample.file}?v=uk-3`
    : sample.recording?.audioUrl
  if (!url) return 'unavailable'

  if (autoplay) {
    const controller = new AbortController()
    automatic = controller
    const { signal } = controller
    const status = await playBufferedAudio(url, async () => {
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
      if (!response.ok) throw new Error('audio')
      return response.arrayBuffer()
    }, 1, signal)
    if (signal.aborted) return 'stopped'
    automatic = undefined
    if (status === 'ended') return status
  }

  const audio = new Audio(url)
  current = audio
  try {
    await audio.play()
    return 'playing'
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError')
      return 'blocked'
    if (current !== audio) return 'stopped'
    return 'unavailable'
  }
}
