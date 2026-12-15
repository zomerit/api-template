import { logger } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus } from '@/generated'
import { ServiceOffError } from '@internal/features/services/errors'
import { OAuthError } from '../errors'

// Small helpers the OAuth handlers share: OAuth's JSON shapes, redirects that carry `iss`, the
// caller's address for the per-address limits.

export function oauthJson(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return new HttpResponse(status as HttpStatus, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Pragma: 'no-cache', ...headers },
    body: JSON.stringify(body),
  })
}

/** An OAuthError as OAuth's JSON; anything else is logged and answered `server_error`. */
export function oauthFailure(error: unknown): HttpResponse {
  if (error instanceof OAuthError) {
    const headers: Record<string, string> = error.status === 429 ? { 'Retry-After': '60' } : {}
    return oauthJson(error.status, error.toJSON(), headers)
  }
  if (error instanceof ServiceOffError)
    return oauthJson(409, { error: 'service_off', error_description: error.message })
  logger.error('[mcp] OAuth endpoint failed', error)
  return oauthJson(500, {
    error: 'server_error',
    error_description: 'The authorization server failed. Try again later.',
  })
}

/** `uri` with these query parameters added, and `iss` always (RFC 9207, errors included). */
export function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(uri)
  for (const [name, value] of Object.entries({ ...params, iss: config.mcp.issuer })) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(name, value)
  }
  return url.href
}

export function redirectTo(url: string): HttpResponse {
  return new HttpResponse(HttpStatus.FOUND, { redirectUrl: url, headers: { 'Cache-Control': 'no-store' } })
}

/** The client's address as CloudFront and API Gateway pass it on: the first `X-Forwarded-For` entry. */
export function clientAddress(headers: Record<string, string | string[] | undefined>): string {
  const forwarded = headers['x-forwarded-for']
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim()
  return first || 'unknown'
}

/** A form-encoded or JSON body's string field. */
export function field(body: unknown, name: string): string | undefined {
  const value = (body as Record<string, unknown> | null | undefined)?.[name]
  return typeof value === 'string' ? value : undefined
}
