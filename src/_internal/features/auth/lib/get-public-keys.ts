import axios from 'axios'
import jwkToPem, { JWK } from 'jwk-to-pem'
import { MapOfKidToPublicKey, PublicKeys } from '../types'

// JWKS keys are cached per process; `refresh` re-reads them (a key rotated since the cache filled).
let cacheKeys: MapOfKidToPublicKey | undefined

export async function getPublicKeys(issuer: string, options?: { refresh?: boolean }): Promise<MapOfKidToPublicKey> {
  if (!cacheKeys || options?.refresh) {
    const url = `${issuer}/.well-known/jwks.json`
    const publicKeys = await axios.get<PublicKeys>(url)
    cacheKeys = publicKeys.data.keys.reduce((agg, current) => {
      const pem = jwkToPem(current as JWK)
      agg[current.kid] = { instance: current, pem }
      return agg
    }, {} as MapOfKidToPublicKey)
  }

  return cacheKeys
}
