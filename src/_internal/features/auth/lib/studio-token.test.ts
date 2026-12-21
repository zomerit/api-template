import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isStudioToken, verifyStudioToken } from './studio-token'

const pair = generateKeyPairSync('ed25519')
const other = generateKeyPairSync('ed25519')
const pem = (key: typeof pair) => key.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const keys = { k1: pem(pair) }
const AUD = 'shop:prod'
const NOW = 1_800_000_000_000

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const claims = (over: Record<string, unknown> = {}) => ({
  iss: 'sapilon',
  aud: AUD,
  sub: 'acc-1',
  name: 'Farhad',
  email: 'farhad@sapilon.test',
  scope: 'people',
  iat: NOW / 1000,
  exp: NOW / 1000 + 60,
  ...over,
})

/** A token signed the way Zomerit's api signs one, with room to break each part. */
function token(
  over: Record<string, unknown> = {},
  header: object = { alg: 'EdDSA', typ: 'JWT', kid: 'k1' },
  key = pair
) {
  const head = b64(header)
  const body = b64(claims(over))
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), key.privateKey).toString('base64url')}`
}

const verify = (jwt: string, k: Record<string, string> = keys) => verifyStudioToken(jwt, k, AUD, NOW)

describe('verifyStudioToken', () => {
  it('accepts a good token and returns the principal', () => {
    expect(verify(token())).toEqual({ email: 'farhad@sapilon.test', name: 'Farhad', sub: 'acc-1' })
  })
  it('accepts a token a few seconds past exp (clock skew) but not far past it', () => {
    expect(verify(token({ exp: NOW / 1000 - 10 }))).not.toBeNull()
    expect(verify(token({ exp: NOW / 1000 - 31 }))).toBeNull()
  })
  it.each([
    ['another audience', { aud: 'shop:stage' }],
    ['another issuer', { iss: 'someone' }],
    ['another scope', { scope: 'admin' }],
    ['no email', { email: undefined }],
  ])('refuses %s', (_name, over) => {
    expect(verify(token(over))).toBeNull()
  })
  it('refuses an unknown kid, and no keys at all', () => {
    expect(verify(token({}, { alg: 'EdDSA', kid: 'k9' }))).toBeNull()
    expect(verify(token(), {})).toBeNull()
  })
  it('refuses a key that did not sign it', () => {
    expect(verify(token({}, undefined, other))).toBeNull()
  })
  it('refuses a tampered payload', () => {
    const [head, , sig] = token().split('.')
    expect(verify(`${head}.${b64(claims({ email: 'attacker@x.test' }))}.${sig}`)).toBeNull()
  })
  it('refuses an HS256 token, even one signed with the public key as the secret', () => {
    const head = b64({ alg: 'HS256', typ: 'JWT', kid: 'k1' })
    const body = b64(claims())
    const mac = createHmac('sha256', keys.k1).update(`${head}.${body}`).digest('base64url')
    expect(verify(`${head}.${body}.${mac}`)).toBeNull()
  })
  it('refuses garbage', () => {
    expect(verify('nope')).toBeNull()
    expect(verify('a.b.c')).toBeNull()
    expect(verify('')).toBeNull()
  })
  it('does not treat a prototype key as a kid', () => {
    expect(verify(token({}, { alg: 'EdDSA', kid: 'constructor' }))).toBeNull()
  })
})

describe('isStudioToken', () => {
  it('recognises the algorithm only', () => {
    expect(isStudioToken(token())).toBe(true)
    expect(isStudioToken(token({}, { alg: 'HS256' }))).toBe(false)
    expect(isStudioToken('not-a-token')).toBe(false)
  })
})
