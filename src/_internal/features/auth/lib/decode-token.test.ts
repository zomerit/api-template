import { generateKeyPairSync } from 'crypto'
import jwt from 'jsonwebtoken'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeToken } from './decode-token'

vi.mock('@/app', () => ({ logger: { silly: vi.fn(), debug: vi.fn() } }))

const get = vi.hoisted(() => vi.fn())
vi.mock('axios', () => ({ default: { get } }))

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const kid = 'key-1'

const expected = {
  issuer: 'https://idp.test/realms/acme',
  clientId: 'acme-web',
  jwksUri: 'https://idp.test/realms/acme/protocol/openid-connect/certs',
  authTimeTolerance: 60,
}

function sign(claims: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000)
  return jwt.sign(
    {
      iss: expected.issuer,
      aud: expected.clientId,
      sub: 's-1',
      email: 'sara@acme.test',
      exp: now + 300,
      auth_time: now,
      ...claims,
    },
    privateKey,
    { algorithm: 'RS256', keyid: kid }
  )
}

describe('decodeToken', () => {
  beforeEach(() => {
    get.mockReset()
    get.mockResolvedValue({
      data: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }] },
    })
  })

  it('reads the signing keys from the jwks_uri discovery named, not a fixed path', async () => {
    await decodeToken(expected, sign({ token_use: 'id' }))
    expect(get).toHaveBeenCalledWith(expected.jwksUri)
  })

  it("accepts Cognito's id token (token_use: id)", async () => {
    const claim = await decodeToken(expected, sign({ token_use: 'id' }))
    expect(claim.email).toBe('sara@acme.test')
  })

  it("accepts Keycloak's id token (typ: ID, no token_use)", async () => {
    const claim = await decodeToken(expected, sign({ typ: 'ID', given_name: 'Sara' }))
    expect(claim.given_name).toBe('Sara')
  })

  it('accepts an id token whose aud lists the client among others', async () => {
    await expect(decodeToken(expected, sign({ typ: 'ID', aud: ['other', expected.clientId] }))).resolves.toBeTruthy()
  })

  it("refuses Cognito's access token", async () => {
    await expect(decodeToken(expected, sign({ token_use: 'access' }))).rejects.toThrow('claim use is not id')
  })

  it("refuses Keycloak's access token", async () => {
    await expect(decodeToken(expected, sign({ typ: 'Bearer' }))).rejects.toThrow('claim use is not id')
  })

  it('refuses an id token issued to another client of the same provider', async () => {
    await expect(decodeToken(expected, sign({ typ: 'ID', aud: 'another-app' }))).rejects.toThrow(
      'claim audience is invalid'
    )
  })

  it('refuses an id token from another issuer', async () => {
    await expect(decodeToken(expected, sign({ typ: 'ID', iss: 'https://evil.test' }))).rejects.toThrow(
      'claim issuer is invalid'
    )
  })
})
