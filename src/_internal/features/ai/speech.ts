import { config } from '@/config'
import { AiServiceError, type AiServiceErrorCode } from './errors'

let fetchImpl: typeof fetch = (...args) => fetch(...args)
/** Test seam: the one place speech talks to the network. */
export function setSpeechFetchForTests(impl: typeof fetch | undefined) {
  fetchImpl = impl ?? ((...args) => fetch(...args))
}

async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
  if (!config.sapilon.isConfigured) {
    throw new AiServiceError(
      'ai_unavailable',
      'This environment has no Zomerit key yet, so speech is not reachable here.'
    )
  }
  const res = await fetchImpl(`${config.sapilon.apiUrl}/api/ai/v1/speech/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.sapilon.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = (await res.json().catch(() => null)) as (T & { error?: string; message?: string }) | null
  if (!res.ok || !json) {
    const retry = Number(res.headers.get('retry-after'))
    const code = (json?.error === 'invalid_request' ? 'invalid_request' : json?.error) as AiServiceErrorCode | undefined
    throw new AiServiceError(
      code ?? 'upstream_error',
      json?.message ?? 'Speech failed',
      Number.isFinite(retry) && retry > 0 ? retry : undefined
    )
  }
  return json
}

/**
 * A presigned Amazon Transcribe streaming URL for the browser: it streams 16 kHz PCM there directly
 * and reads the transcript back. Ask for it right before connecting — it must be opened within 30
 * seconds — and treat it as a secret: never log it or store it. `languageOptions` (1–5 codes such as
 * `en-US`) — several let Transcribe tell which is spoken. Pass the signed-in user's id as `endUserRef`.
 */
export function transcribeUrl(
  opts: { languageOptions?: string[]; endUserRef?: string } = {}
): Promise<{ url: string; expiresAt: string; sampleRate: number; region: string }> {
  return call('transcribe-url', opts)
}

/** Speaks `text` (at most 1,500 characters) with a neural voice for `languageCode`: base64 MP3. */
export function synthesize(
  text: string,
  opts: { languageCode?: string; endUserRef?: string } = {}
): Promise<{ audio: string; contentType: string }> {
  return call('synthesize', { text, ...opts })
}
