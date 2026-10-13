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

export async function decodeToken(issuer: string, authTimeTolerance: number, token: string) {
  const tokenSections = (token || '').split('.')
  check(tokenSections.length > 1, 'requested token is invalid')

  const headerJSON = Buffer.from(tokenSections[0], 'base64').toString('utf8')
  const header = JSON.parse(headerJSON) as TokenHeader

  // A kid we have not seen is usually a rotated signing key — refetch the key set once.
  let key = (await getPublicKeys(issuer))[header.kid]
  if (!key) key = (await getPublicKeys(issuer, { refresh: true }))[header.kid]
  check(key, 'claim made for unknown kid')

  const claim = jwt.verify(token, key.pem, { algorithms: ['RS256'] }) as Claim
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
  check(claim.token_use === 'id', 'claim use is not id')
  check(claim.email, 'claim email expected')

  return claim
}
