let context: AudioContext | undefined
let cached: { key: string; buffer: AudioBuffer } | undefined
let active: AbortController | undefined

export function stopPlayback() {
  const previous = active
  active = undefined
  previous?.abort()
}

export function beginPlayback() {
  stopPlayback()
  active = new AbortController()
  return active.signal
}

export function finishPlayback(signal: AbortSignal) {
  if (active?.signal !== signal) return false
  active = undefined
  return true
}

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
      signal.throwIfAborted()
      const buffer = await audio.decodeAudioData(bytes)
      signal.throwIfAborted()
      cached = { key, buffer }
    }
    if (audio.state !== 'running') return 'blocked'

    const source = audio.createBufferSource()
    source.buffer = cached.buffer
    source.playbackRate.value = rate
    source.connect(audio.destination)
    await new Promise<void>((resolve, reject) => {
      function finish() {
        source.onended = null
        signal.removeEventListener('abort', cancel)
        source.disconnect()
        resolve()
      }
      function cancel() {
        finish()
        source.stop()
      }
      source.onended = finish
      signal.addEventListener('abort', cancel, { once: true })
      try {
        source.start()
      } catch (error) {
        reject(error)
        finish()
        return
      }
      started?.()
    })
    return 'ended'
  } catch {
    return signal.aborted ? 'ended' : 'unavailable'
  }
}
