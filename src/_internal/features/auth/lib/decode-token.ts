import { logger } from '@/app'
import { assert } from 'console'
import { Claim, TokenHeader } from '../types'
import { getPublicKeys } from './get-public-keys'
import { verifyPromised } from './verify-promised'

export async function decodeToken(issuer: string, authTimeTolerance: number, token: string) {
  const tokenSections = (token || '').split('.')
  assert(tokenSections.length > 1, 'requested token is invalid')

  const headerJSON = Buffer.from(tokenSections[0], 'base64').toString('utf8')
  const header = JSON.parse(headerJSON) as TokenHeader

  const keys = await getPublicKeys(issuer)
  const key = keys[header.kid]
  assert(key, 'claim made for unknown kid')

  // @ts-ignore
  const claim = (await verifyPromised(token, key.pem)) as Claim
  logger.silly('claim:' + JSON.stringify(claim))

  const currentSeconds = Math.floor(new Date().valueOf() / 1000)

  if (currentSeconds > claim.exp || currentSeconds + authTimeTolerance < claim.auth_time) {
    logger.debug(
      `claim is expired or invalid. Now: ${new Date()}, Exp: ${new Date(claim.exp * 1000)}, Auth: ${new Date(
        claim.auth_time * 1000
      )}`
    )
    throw 'claim is expired or invalid'
  }
  assert(claim.iss === issuer, 'claim issuer is invalid')
  assert(claim.token_use === 'id', 'claim use is not access')
  assert(claim.email, 'claim email expected')

  return claim
}
