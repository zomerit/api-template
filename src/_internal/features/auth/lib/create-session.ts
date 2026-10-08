import { logger } from '@/app'
import { config } from '@/config'
import { UserSession } from '@/generated'
import * as jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'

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
  const sid = randomUUID()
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
 * It carries the session and nothing else. It travels in a URL — logged by the firewall, the CDN
 * and the browser's history — and must stay short: a published server's firewall refuses a query
 * string over 2 KB, which a refresh token alone exceeds (RFC 0103 §5.2).
 */
export function createSessionExchangeToken(session: UserSession): string {
  return jwt.sign({ ...session }, config.authTokenSecret, { expiresIn: EXCHANGE_TOKEN_TTL })
}

/** Verify an exchange token and return the session it carries, or null if invalid/expired. */
export function verifySessionExchangeToken(token: string): UserSession | null {
  try {
    const {
      iat: _iat,
      exp: _exp,
      ...session
    } = jwt.verify(token, config.authTokenSecret) as UserSession & {
      iat?: number
      exp?: number
    }
    return session as UserSession
  } catch {
    return null
  }
}
