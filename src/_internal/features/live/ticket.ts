import { sign, verify, type KeyObject } from 'node:crypto'

// RFC 0134 §6 — a ticket names an account, the channels it may hear and when it expires, signed
// with the server's Ed25519 key. The Event API's authorizer (and the local socket) checks it with
// the public half, so nothing else can mint one.

export const TICKET_TTL_SECONDS = 600

export type TicketClaims = { sub: string; ch: string[]; exp: number }

const b64 = (value: Buffer | string) => Buffer.from(value).toString('base64url')

export function signTicket(
  privateKey: KeyObject,
  accountId: string,
  channels: string[],
  now = Date.now()
): { ticket: string; expiresAt: number } {
  const exp = Math.floor(now / 1000) + TICKET_TTL_SECONDS
  const head = b64(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' }))
  const body = b64(JSON.stringify({ sub: accountId, ch: channels, exp } satisfies TicketClaims))
  const signature = sign(null, Buffer.from(`${head}.${body}`), privateKey)
  return { ticket: `${head}.${body}.${b64(signature)}`, expiresAt: exp * 1000 }
}

export function verifyTicket(publicKey: KeyObject, ticket: string, now = Date.now()): TicketClaims | null {
  const parts = ticket.split('.')
  if (parts.length !== 3 || ticket.length > 8192) return null
  try {
    if (!verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], 'base64url')))
      return null
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Partial<TicketClaims>
    if (typeof claims.sub !== 'string' || !Array.isArray(claims.ch) || typeof claims.exp !== 'number') return null
    if (claims.exp * 1000 < now) return null
    return { sub: claims.sub, ch: claims.ch.filter((c): c is string => typeof c === 'string'), exp: claims.exp }
  } catch {
    return null
  }
}
