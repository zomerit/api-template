import { config } from '@/config'
import { HttpResponse, HttpStatus, HttpRequest } from '@/generated'
import { AccountSuspendedError } from '@internal/features/access/errors'
import { AuthRouteError, explainCognitoError, TWO_STEP_CHALLENGE, type CognitoOutcome } from './cognito-password'
import { keepRefreshCookie } from './refresh-cookie'

/**
 * What the password routes share (RFC 0135 §5.3): the request guard, a per-email attempt limit,
 * and how a Cognito outcome becomes a response. A signed-in answer carries the refresh cookie and
 * **no token** — the iOS app hands the cookie to its web view, and the web app turns it into a
 * session with `/auth/refresh` (RFC 0135 P1, P2).
 */

type Headers = HttpRequest['headers']

/** The refresh token a password sign-in issued, marked so `/auth/refresh` redeems it the same way. */
const PASSWORD_FLOW_PREFIX = 'pw:'

export function markPasswordRefreshToken(username: string, refreshToken: string): string {
  return `${PASSWORD_FLOW_PREFIX}${Buffer.from(username, 'utf8').toString('base64url')}:${refreshToken}`
}

/** `{ username, refreshToken }` for a marked token, or null for one the hosted sign-in issued. */
export function readPasswordRefreshToken(value: string): { username: string; refreshToken: string } | null {
  if (!value.startsWith(PASSWORD_FLOW_PREFIX)) return null
  const rest = value.slice(PASSWORD_FLOW_PREFIX.length)
  const at = rest.indexOf(':')
  if (at <= 0) return null
  const username = Buffer.from(rest.slice(0, at), 'base64url').toString('utf8')
  const refreshToken = rest.slice(at + 1)
  return username && refreshToken ? { username, refreshToken } : null
}

function header(headers: Headers, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function originOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).origin : null
  } catch {
    return null
  }
}

/** The origins a password post may come from: the app's own, and the configured CORS list. */
function allowedOrigins(): Set<string> {
  const origins = new Set<string>()
  const home = originOf(config.homePageUrl)
  if (home) origins.add(home)
  for (const entry of String(config.corsAllowedOrigins ?? '').split(',')) {
    const origin = originOf(entry.trim())
    if (origin) origins.add(origin)
  }
  return origins
}

/**
 * Refuses what is not the app's own sign-in screen: a body that is not JSON (a cross-site form
 * can't send one without a preflight) or a browser `Origin` that is not the app's — login CSRF.
 * The iOS app sends the web host as its origin; a request with no origin at all is not a browser's.
 */
export function guardAuthPost(headers: Headers): AuthRouteError | null {
  const contentType = header(headers, 'content-type') ?? ''
  if (!contentType.toLowerCase().startsWith('application/json')) {
    return new AuthRouteError('invalid-request', HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'Send the details as JSON.')
  }
  const origin = header(headers, 'origin')
  if (origin && origin !== 'null') {
    const allowed = allowedOrigins()
    if (allowed.size > 0 && !allowed.has(originOf(origin) ?? '')) {
      return new AuthRouteError('invalid-request', HttpStatus.FORBIDDEN, 'Sign in from the app.')
    }
  }
  return null
}

/** The person's address: the first `x-forwarded-for` hop (the CDN puts it there), else none. */
export function clientIp(headers: Headers): string | undefined {
  const forwarded = header(headers, 'x-forwarded-for')
  const first = forwarded?.split(',')[0]?.trim()
  return first || undefined
}

// Per-email attempts, beside the per-IP `auth` class limit every `/auth/*` route already has
// (RFC 0062 §5). In memory and per instance — a brake on hammering one account, not a ledger.
const EMAIL_WINDOW_MS = 60_000
const EMAIL_MAX = 5
const attempts = new Map<string, number[]>()

export function overEmailLimit(email: string, now = Date.now()): boolean {
  const key = email.trim().toLowerCase()
  const recent = (attempts.get(key) ?? []).filter((at) => now - at < EMAIL_WINDOW_MS)
  recent.push(now)
  attempts.set(key, recent)
  if (attempts.size > 10_000) {
    for (const [k, times] of attempts) if (times.every((at) => now - at >= EMAIL_WINDOW_MS)) attempts.delete(k)
  }
  return recent.length > EMAIL_MAX
}

/** Tests only. */
export function resetEmailLimit(): void {
  attempts.clear()
}

export const tooManyAttempts = () =>
  new AuthRouteError(
    'too-many-attempts',
    HttpStatus.TOO_MANY_REQUESTS,
    'Too many attempts. Wait a minute and try again.'
  )

/** An error as the shell reads it: `{ code, message }` with the error's status. */
export function failure(error: unknown): HttpResponse {
  if (error instanceof AccountSuspendedError) {
    return new HttpResponse(HttpStatus.FORBIDDEN, { body: { code: 'suspended', message: error.message } })
  }
  const known = explainCognitoError(error)
  return new HttpResponse(known.status, { body: { code: known.code, message: known.message } })
}

export function invalid(message: string): HttpResponse {
  return new HttpResponse(HttpStatus.BAD_REQUEST, { body: { code: 'invalid-request', message } })
}

/** A string field of a JSON body, trimmed, capped — or ''. */
export function field(body: unknown, name: string, max = 256): string {
  const value = (body as Record<string, unknown> | null | undefined)?.[name]
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** A password field: not trimmed (spaces may be part of it), capped at Cognito's 256. */
export function passwordField(body: unknown, name: string): string {
  const value = (body as Record<string, unknown> | null | undefined)?.[name]
  return typeof value === 'string' ? value.slice(0, 256) : ''
}

const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL.test(value)
}

/**
 * Turns a Cognito outcome into the answer. Tokens become a session (the account row, its roles,
 * suspension — the same `sessionFromIdToken` the hosted sign-in uses) and a refresh cookie.
 */
export async function answerOutcome(
  outcome: CognitoOutcome,
  headers: Headers,
  sessionFromIdToken: (idToken: string) => Promise<unknown>
): Promise<HttpResponse> {
  if (outcome.kind === 'new-password') {
    return new HttpResponse(HttpStatus.OK, { body: { status: 'new-password-required', challenge: outcome.session } })
  }
  if (outcome.kind === 'code') {
    // Still `other-challenge`: an app built before it had a code screen offers its other way in.
    return new HttpResponse(HttpStatus.OK, {
      body: { status: 'other-challenge', challengeName: TWO_STEP_CHALLENGE, challenge: outcome.session },
    })
  }
  if (outcome.kind === 'challenge') {
    return new HttpResponse(HttpStatus.OK, { body: { status: 'other-challenge', challengeName: outcome.name } })
  }
  await sessionFromIdToken(outcome.idToken)
  const cookie = keepRefreshCookie(markPasswordRefreshToken(outcome.username, outcome.refreshToken), headers)
  if (!cookie) {
    return new HttpResponse(HttpStatus.SERVICE_UNAVAILABLE, {
      body: {
        code: 'unavailable',
        message: 'Staying signed in is off for this app, and the app’s sign-in needs it.',
      },
    })
  }
  return new HttpResponse(HttpStatus.OK, { body: { status: 'signed-in' }, headers: cookie })
}
