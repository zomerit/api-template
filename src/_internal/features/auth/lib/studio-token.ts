import { createPublicKey, verify } from 'node:crypto'
import type { StudioPrincipal } from '../../../http-core'

// RFC 0124 §6.2 — the token Zomerit's Studio signs for one server. Ed25519 (`alg: EdDSA`), so the app
// holds only public keys and can't mint tokens for itself. Verification is `node:crypto`, no dependency.

export type { StudioPrincipal }
/** `{ [kid]: PEM public key }` — the current and previous Zomerit signing keys. */
export type StudioKeys = Record<string, string>

/** Clock skew tolerated on `exp`, seconds. */
const SKEW_SECONDS = 30

const decode = (part: string) => Buffer.from(part, 'base64url')

function parseJson(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(decode(part).toString('utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Does this bearer token claim to be a Studio token (header `alg: EdDSA`)? Says nothing about validity. */
export function isStudioToken(token: string): boolean {
  const header = token.split('.')[0]
  return !!header && parseJson(header)?.alg === 'EdDSA'
}

/** Verifies a Zomerit-signed Studio token for this server; null when it isn't one or doesn't verify. */
export function verifyStudioToken(
  token: string,
  keys: StudioKeys,
  audience: string,
  now = Date.now()
): StudioPrincipal | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [headerPart, payloadPart, signaturePart] = parts
  const header = parseJson(headerPart)
  const claims = parseJson(payloadPart)
  if (!header || !claims || header.alg !== 'EdDSA' || typeof header.kid !== 'string') return null

  const pem = Object.hasOwn(keys, header.kid) ? keys[header.kid] : undefined
  if (!pem) return null
  try {
    const ok = verify(null, Buffer.from(`${headerPart}.${payloadPart}`), createPublicKey(pem), decode(signaturePart))
    if (!ok) return null
  } catch {
    return null
  }

  if (claims.iss !== 'sapilon' || claims.aud !== audience || claims.scope !== 'people') return null
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_SECONDS < now / 1000) return null
  if (typeof claims.email !== 'string' || !claims.email || typeof claims.sub !== 'string' || !claims.sub) return null
  return { email: claims.email, name: typeof claims.name === 'string' ? claims.name : '', sub: claims.sub }
}
