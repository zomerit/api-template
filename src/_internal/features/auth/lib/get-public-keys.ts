import axios from 'axios'
import jwkToPem, { JWK } from 'jwk-to-pem'
import { MapOfKidToPublicKey, PublicKeys } from '../types'

// Sessions are now managed by the SessionStore in ./session-store.ts
let cacheKeys: MapOfKidToPublicKey | undefined

export async function getPublicKeys(issuer: string): Promise<MapOfKidToPublicKey> {
  if (!cacheKeys) {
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
