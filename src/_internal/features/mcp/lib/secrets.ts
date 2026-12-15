import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

// RFC 0153 §10.5 — opaque secrets: 32 random bytes after `<prefix>_<kind>_`, stored as SHA-256 only.

export type SecretKind = 'at' | 'rt' | 'pat' | 'code' | 'mcpc'

export function newSecret(prefix: string, kind: SecretKind): string {
  return `${prefix}_${kind}_${randomBytes(32).toString('base64url')}`
}

/** A client id this server issues at registration: `mcpc_<random>`. Not a secret; public clients have none. */
export function newRegisteredClientId(): string {
  return `mcpc_${randomBytes(16).toString('base64url')}`
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

/** PKCE S256 (RFC 7636): a challenge is 43 base64url characters. */
export function isS256Challenge(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
}

/** The verifier's SHA-256, base64url, equals the stored challenge. A malformed verifier never matches. */
export function verifyS256(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}
