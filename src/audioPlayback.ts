let context: AudioContext | undefined
let cached: { key: string; buffer: AudioBuffer } | undefined

// Request playback permission while the microphone, send or speaker button is tapped.
export function unlockAudio() {
  try {
    context ??= new AudioContext()
    if (context.state !== 'running') void context.resume().catch(() => {})
  } catch {
    // The device may only support browser speech synthesis.
  }
}

export async function playBufferedAudio(
  key: string,
  load: () => Promise<ArrayBuffer>,
  rate: number,
  signal: AbortSignal,
  started?: () => void,
): Promise<'ended' | 'blocked' | 'unavailable'> {
  if (!context) return 'unavailable'
  const audio = context
  try {
    signal.throwIfAborted()
    if (cached?.key !== key) {
      const bytes = await load()
      const buffer = await audio.decodeAudioData(bytes)
      signal.throwIfAborted()
      cached = { key, buffer }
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
      started?.()
    })
    return 'ended'
  } catch {
    return signal.aborted ? 'ended' : 'unavailable'
  }
}
