import type { BritishForm } from '../shared/britishDictionary'
import { beginPlayback, finishPlayback, playBufferedAudio } from './audioPlayback'

type AudioSample = Pick<BritishForm, 'file' | 'recording'>

export async function playDictionaryAudio(sample: AudioSample, autoplay = false) {
  const url = sample.file
    ? `${import.meta.env.BASE_URL}dictionary-audio/${sample.file}?v=uk-3`
    : sample.recording?.audioUrl
  if (!url) return 'unavailable'
  const signal = beginPlayback()

  if (autoplay) {
    const status = await playBufferedAudio(url, async () => {
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
      if (!response.ok) throw new Error('audio')
      return response.arrayBuffer()
    }, 1, signal)
    if (signal.aborted) return 'stopped'
    if (status === 'ended') {
      finishPlayback(signal)
      return status
    }
  }

  const audio = new Audio(url)
  function finish() {
    audio.onended = audio.onerror = null
    signal.removeEventListener('abort', cancel)
    finishPlayback(signal)
  }
  function cancel() {
    audio.muted = true
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    finish()
  }
  audio.onended = audio.onerror = finish
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await audio.play()
    return signal.aborted ? 'stopped' : 'playing'
  } catch (error) {
    finish()
    if (signal.aborted) return 'stopped'
    if (error instanceof DOMException && error.name === 'NotAllowedError')
      return 'blocked'
    return 'unavailable'
  }
}
