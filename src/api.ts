const endpoint = (
  import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? '' : null)
)?.replace(/\/$/, '')

export type Capabilities = {
  chat: boolean
  chatModel?: string
  dictionary?: boolean
  pronunciation: 'local' | 'azure' | null
}
export type Assessment = {
  provider: 'local' | 'azure'
  accuracy: number
  fluency?: number
  completeness?: number
  words: {
    word: string
    score?: number
    omitted: boolean
    needsPractice: boolean
    phonemes: { symbol: string; score: number }[]
  }[]
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(String(status))
  }
}

async function request(path: string, init?: RequestInit) {
  if (endpoint == null) throw new Error('unconfigured')
  const response = await fetch(`${endpoint}/api/${path}`, {
    ...init,
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(28000)])
      : AbortSignal.timeout(28000),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { error?: unknown } | undefined
    throw new ApiError(response.status, typeof body?.error === 'string' ? body.error : undefined)
  }
  return response
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json() as Promise<T>
}

export async function buddyAudio(text: string, signal: AbortSignal) {
  const response = await request('speech', {
    method: 'POST',
    body: text,
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
  })
  return response.arrayBuffer()
}
