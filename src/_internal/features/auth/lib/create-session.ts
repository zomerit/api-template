import { logger } from '@/app'
import { config } from '@/config'
import { UserSession } from '@/generated'
import * as jwt from 'jsonwebtoken'
import { v4 as uuidv4 } from 'uuid'

/**
 * How long the login-callback exchange token (the `sid` query param) stays valid.
 * It only needs to survive the redirect back to the web app plus one API call.
 */
const EXCHANGE_TOKEN_TTL = '5m'

/**
 * Create a new session for a user. It lasts `expiresIn` seconds — by default the configured
 * session lifetime (`config.auth.sessionTtlSeconds`), not the identity provider's token lifetime.
 */
export function createSession(args: {
  acc: string
  sub: string
  email: string
  firstName: string
  lastName: string
  expiresIn?: number
  roles: string[]
}): UserSession {
  const { acc, sub, email, firstName, lastName, expiresIn = config.auth.sessionTtlSeconds, roles } = args
  const sid = uuidv4()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + expiresIn * 1000)

  const session: UserSession = {
    sid,
    acc,
    email,
    expiresAt: expiresAt.getTime(),
    createdAt: now.getTime(),
    firstName,
    lastName,
    roles,
    sub,
  }

  logger.debug(`Session created for user ${acc}: ${sid}`)

  return session
}

/**
 * Sign the session into a short-lived exchange token, carried back to the web app
 * as the `sid` query param and traded for the real bearer token at `/auth/session`.
 *
 * Stateless by design: the login callback and the exchange request may land on
 * different processes (Lambda containers, Fargate tasks) — a server-side session
 * store would have to be shared infrastructure, while a signed token needs none.
 *
 * `sealedRefresh` (RFC 0103 §5.2) rides along as the `rtk` claim, so `/auth/session` — on the
 * app's own origin, which the callback may not be — can set the refresh cookie. It is sealed
 * (`sealRefreshToken`), never the provider's token in the clear.
 */
export function createSessionExchangeToken(session: UserSession, sealedRefresh?: string): string {
  return jwt.sign({ ...session, ...(sealedRefresh && { rtk: sealedRefresh }) }, config.authTokenSecret, {
    expiresIn: EXCHANGE_TOKEN_TTL,
  })
}

/** Verify an exchange token and return the session it carries (and its sealed refresh token), or null if invalid/expired. */
export function verifySessionExchangeToken(token: string): { session: UserSession; sealedRefresh?: string } | null {
  try {
    const {
      iat: _iat,
      exp: _exp,
      rtk,
      ...session
    } = jwt.verify(token, config.authTokenSecret) as UserSession & {
      iat?: number
      exp?: number
      rtk?: string
    }
    return { session: session as UserSession, ...(rtk && { sealedRefresh: rtk }) }
  } catch {
    return null
  }
}
