import { APIError } from '@anthropic-ai/sdk'
import { APIError as OpenAiAPIError } from 'openai'

/** The AI service's own refusals (RFC 0049 §3.2), plus `ai_unavailable` when this server has no key. */
export type AiServiceErrorCode =
  | 'ai_unavailable'
  | 'invalid_key'
  | 'capability_missing'
  | 'rate_limited'
  | 'service_paused'
  | 'env_disabled'
  | 'budget_exhausted'
  | 'insufficient_balance'
  | 'invalid_request'
  | 'upstream_error'

const GATE_CODES = new Set<AiServiceErrorCode>([
  'invalid_key',
  'capability_missing',
  'rate_limited',
  'service_paused',
  'env_disabled',
  'budget_exhausted',
  'insufficient_balance',
])

/**
 * A call the AI service refused or could not serve. The code says what to do:
 * `budget_exhausted` / `insufficient_balance` → AI is resting, keep the rest of the app working;
 * `ai_unavailable` / `env_disabled` / `service_paused` → AI is off on this server;
 * `rate_limited` → retry after `retryAfterSeconds`; `invalid_request` → fix the request.
 */
export class AiServiceError extends Error {
  constructor(
    readonly code: AiServiceErrorCode,
    message: string = code,
    readonly retryAfterSeconds?: number
  ) {
    super(message)
    this.name = 'AiServiceError'
  }
}

/** Maps what the Anthropic or OpenAI SDK threw for an AI service call to an `AiServiceError`; anything else is returned unchanged. */
export function toAiServiceError(err: unknown): unknown {
  if (err instanceof AiServiceError) return err
  if (!(err instanceof APIError) && !(err instanceof OpenAiAPIError)) return err
  // Anthropic's SDK keeps the whole body (`{ type, error: { type, message } }`); OpenAI's keeps its
  // `error` member (`{ type, code, message }`).
  const raw = err.error as { type?: string; code?: string; message?: string; error?: { type?: string; message?: string } }
  const detail = raw?.error ?? raw
  const type = ((raw as { code?: string })?.code ?? detail?.type) as AiServiceErrorCode | undefined
  const message = detail?.message ?? err.message
  // Older SDKs give headers as a plain record, newer ones as `Headers`.
  const headers = err.headers as Headers | Record<string, string | null | undefined> | undefined
  const retryAfter = Number(
    typeof (headers as Headers)?.get === 'function'
      ? (headers as Headers).get('retry-after')
      : (headers as Record<string, string>)?.['retry-after']
  )
  const retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
  if (type && GATE_CODES.has(type)) return new AiServiceError(type, message, retryAfterSeconds)
  if (err.status === 400 || err.status === 413) return new AiServiceError('invalid_request', message)
  return new AiServiceError('upstream_error', message, retryAfterSeconds)
}
