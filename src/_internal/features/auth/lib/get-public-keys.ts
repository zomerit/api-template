import axios from 'axios'
import jwkToPem, { JWK } from 'jwk-to-pem'
import { MapOfKidToPublicKey, PublicKeys } from '../types'

// JWKS keys are cached per process and key-set URL; `refresh` re-reads them (a key rotated since the cache filled).
const cache = new Map<string, MapOfKidToPublicKey>()

/** The provider's signing keys by `kid`, read from `jwksUri` (the discovery document's `jwks_uri`). */
export async function getPublicKeys(jwksUri: string, options?: { refresh?: boolean }): Promise<MapOfKidToPublicKey> {
  const cached = cache.get(jwksUri)
  if (cached && !options?.refresh) return cached

  const publicKeys = await axios.get<PublicKeys>(jwksUri)
  const keys = publicKeys.data.keys.reduce((agg, current) => {
    const pem = jwkToPem(current as JWK)
    agg[current.kid] = { instance: current, pem }
    return agg
  }, {} as MapOfKidToPublicKey)
  cache.set(jwksUri, keys)
  return keys
}
