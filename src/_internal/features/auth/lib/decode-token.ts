import { logger } from '@/app'
import jwt from 'jsonwebtoken'
import { Claim, TokenHeader } from '../types'
import { getPublicKeys } from './get-public-keys'
import { trimTrailing } from '@internal/utils/trim-trailing'

/** Rejects the token. A thrown `Error` (not a string) so the callback can report `error.message`. */
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const withoutTrailingSlash = (url: string) => trimTrailing(url, '/')

/** What an id token is checked against: the configured provider and this api's own app client. */
export type IdTokenExpectations = {
  issuer: string
  /** The app client's id — an id token's `aud`. A token issued to another client of the same provider is refused. */
  clientId: string
  jwksUri: string
  authTimeTolerance: number
}

/**
 * Whether the token says it is an id token. Cognito marks it `token_use: "id"` (its access tokens
 * say `access`); Keycloak marks it `typ: "ID"` (`Bearer` on its access tokens). A provider that
 * marks neither is left to the `aud` check — an access token's audience is the resource, not the client.
 */
function isIdToken(claim: Claim): boolean {
  if (claim.token_use !== undefined) return claim.token_use === 'id'
  if (claim.typ !== undefined) return claim.typ === 'ID'
  return true
}

export async function decodeToken(expected: IdTokenExpectations, token: string) {
  const { issuer, clientId, jwksUri, authTimeTolerance } = expected
  const tokenSections = (token || '').split('.')
  check(tokenSections.length > 1, 'requested token is invalid')

  const headerJSON = Buffer.from(tokenSections[0], 'base64').toString('utf8')
  const header = JSON.parse(headerJSON) as TokenHeader

  // A kid we have not seen is usually a rotated signing key — refetch the key set once.
  let key = (await getPublicKeys(jwksUri))[header.kid]
  if (!key) key = (await getPublicKeys(jwksUri, { refresh: true }))[header.kid]
  check(key, 'claim made for unknown kid')

  let claim: Claim
  try {
    claim = jwt.verify(token, key.pem, { algorithms: ['RS256'], audience: clientId }) as Claim
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError && /audience/.test(error.message)) {
      throw new Error('claim audience is invalid')
    }
    throw error
  }
  logger.silly('claim:' + JSON.stringify(claim))

  const currentSeconds = Math.floor(new Date().valueOf() / 1000)

  if (currentSeconds > claim.exp || currentSeconds + authTimeTolerance < claim.auth_time) {
    logger.debug(
      `claim is expired or invalid. Now: ${new Date()}, Exp: ${new Date(claim.exp * 1000)}, Auth: ${new Date(
        claim.auth_time * 1000
      )}`
    )
    throw new Error('claim is expired or invalid')
  }
  check(withoutTrailingSlash(claim.iss ?? '') === withoutTrailingSlash(issuer), 'claim issuer is invalid')
  check(isIdToken(claim), 'claim use is not id')
  check(claim.email, 'claim email expected')

  return claim
}
