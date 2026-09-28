import { config } from '@/config'
import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_PATH } from '@/constants'
import { HttpRequest } from '@/generated'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto'

/**
 * The refresh cookie (RFC 0103 §5.1): the identity provider's refresh token, sealed with
 * AES-256-GCM under a key derived from the token secret, in an `HttpOnly` cookie scoped to the
 * auth routes. Sealed rather than signed, so the provider's token never sits in plain text in a
 * cookie jar, a HAR file or a proxy log.
 */

type Headers = HttpRequest['headers']

const IV_BYTES = 12

function keyFor(secret: string): Buffer {
  return createHash('sha256').update(`session-refresh:${secret}`).digest()
}

/** Seals a refresh token as `iv.tag.ciphertext`, each part base64url. */
export function sealRefreshToken(refreshToken: string, secret = config.authTokenSecret): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret), iv)
  const ciphertext = Buffer.concat([cipher.update(refreshToken, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.')
}

/** The refresh token a sealed value carries, or `null` for one that is malformed, tampered or sealed under another secret. */
export function openRefreshToken(sealed: string, secret = config.authTokenSecret): string | null {
  try {
    const [iv, tag, ciphertext] = sealed.split('.').map((part) => Buffer.from(part, 'base64url'))
    if (!ciphertext || iv.length !== IV_BYTES) return null
    const decipher = createDecipheriv('aes-256-gcm', keyFor(secret), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8') || null
  } catch {
    return null
  }
}

/** The refresh cookie's (sealed) value from a request's `Cookie` header. */
export function readRefreshCookie(headers: Headers): string | undefined {
  const header = headers.cookie
  const cookies = Array.isArray(header) ? header.join('; ') : header
  for (const pair of (cookies ?? '').split(';')) {
    const at = pair.indexOf('=')
    if (at > 0 && pair.slice(0, at).trim() === REFRESH_COOKIE_NAME) return pair.slice(at + 1).trim() || undefined
  }
  return undefined
}

/**
 * `Secure` everywhere except a page served over plain `http://` — local dev on `http://localhost`,
 * where Safari would drop a `Secure` cookie. With no origin to go by, the cookie is `Secure`.
 */
export function isSecureRequest(headers: Headers): boolean {
  const header = headers.origin ?? headers.referer
  const origin = Array.isArray(header) ? header[0] : header
  return !origin?.startsWith('http://')
}

function cookieHeader(value: string, maxAge: number, secure: boolean): string {
  return [
    `${REFRESH_COOKIE_NAME}=${value}`,
    `Path=${REFRESH_COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ')
}

/** `Set-Cookie` headers that keep a refresh token for `config.auth.refreshTtlSeconds` — none when refresh is off or there is no token. */
export function keepRefreshCookie(
  refreshToken: string | undefined,
  headers: Headers
): Record<string, string> | undefined {
  const maxAge = config.auth.refreshTtlSeconds
  if (!refreshToken || maxAge <= 0) return undefined
  return { 'Set-Cookie': cookieHeader(sealRefreshToken(refreshToken), maxAge, isSecureRequest(headers)) }
}

/** `Set-Cookie` headers that drop the refresh cookie. */
export function clearRefreshCookie(headers: Headers): Record<string, string> {
  return { 'Set-Cookie': cookieHeader('', 0, isSecureRequest(headers)) }
}
