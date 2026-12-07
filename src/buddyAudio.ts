import { buddyAudio } from './api'

let context: AudioContext | undefined
let cached: { text: string; buffer: AudioBuffer } | undefined

// Request playback permission while the microphone, send or speaker button is tapped.
export function unlockBuddyAudio() {
  try {
    context ??= new AudioContext()
    if (context.state !== 'running') void context.resume().catch(() => {})
  } catch {
    // The device may only support browser speech synthesis.
  }
}

export async function playBuddyAudio(
  text: string,
  rate: number,
  signal: AbortSignal,
  started: () => void,
): Promise<'ended' | 'blocked' | 'unavailable'> {
  if (!context) return 'unavailable'
  const audio = context
  try {
    signal.throwIfAborted()
    if (cached?.text !== text) {
      const bytes = await buddyAudio(text, signal)
      const buffer = await audio.decodeAudioData(bytes)
      signal.throwIfAborted()
      cached = { text, buffer }
    }
    if (audio.state !== 'running') return 'blocked'

    const source = audio.createBufferSource()
    source.buffer = cached.buffer
    source.playbackRate.value = rate
    source.connect(audio.destination)
    await new Promise<void>((resolve) => {
      function finish() {
        source.onended = null
        signal.removeEventListener('abort', cancel)
        source.disconnect()
        resolve()
      }
      function cancel() {
        source.stop()
        finish()
      }
      source.start()
      source.onended = finish
      signal.addEventListener('abort', cancel, { once: true })
      started()
    })
    return 'ended'
  } catch {
    return signal.aborted ? 'ended' : 'unavailable'
  }
}
