import { config } from '@/config'
import { UserSession } from '@/generated'
import jwt from 'jsonwebtoken'

type SignedClaims = { iat?: number; exp?: number }

/** Signs a session's bearer token. The token carries `exp`, so it stops working when the session ends. */
export function signSessionToken(session: UserSession, secret = config.authTokenSecret): string {
  const { iat: _iat, exp: _exp, ...claims } = session as UserSession & SignedClaims
  return jwt.sign({ ...claims, exp: Math.floor(session.expiresAt / 1000) }, secret, { algorithm: 'HS256' })
}

/**
 * The session a bearer token carries, or `null` for a token that is forged, malformed or expired.
 * `expiresAt` is checked as well as `exp`: tokens signed before sessions carried `exp` hold only
 * `expiresAt`, and must not outlive it.
 */
export function verifySessionToken(token: string, secret = config.authTokenSecret): UserSession | null {
  try {
    const session = jwt.verify(token, secret, { algorithms: ['HS256'] }) as UserSession & SignedClaims
    if (typeof session.expiresAt !== 'number' || Date.now() >= session.expiresAt) return null
    return session
  } catch {
    return null
  }
}
