import { generateKeyPairSync, type KeyObject, createPrivateKey, createPublicKey } from 'node:crypto'
import { config } from '@/config'

// RFC 0134 — where this server's live updates go. `setup-live` writes the Event API's addresses and
// the ticket key at publish; without them (the Build Server, a local checkout) the api serves its
// own socket and signs tickets with a key it makes at boot.

export const SSM_LIVE_HTTP_URL = 'live-http-url'
export const SSM_LIVE_REALTIME_URL = 'live-realtime-url'
export const SSM_LIVE_TICKET_PRIVATE_KEY = 'live-ticket-private-key'

export type LiveConfig = {
  transport: 'appsync' | 'local'
  /** `https://<id>.appsync-api.<region>.amazonaws.com` — where the server publishes. */
  httpUrl?: string
  /** `wss://<id>.appsync-realtime-api.<region>.amazonaws.com` — where pages connect. */
  realtimeUrl?: string
  privateKey: KeyObject
  publicKey: KeyObject
  region: string
}

let cached: LiveConfig | undefined
let override: Partial<LiveConfig> | undefined

export function liveConfig(): LiveConfig {
  if (cached && !override) return cached
  const p = config.ssmParams ?? {}
  const httpUrl = p[SSM_LIVE_HTTP_URL]?.replace(/\/$/, '')
  const realtimeUrl = p[SSM_LIVE_REALTIME_URL]?.replace(/\/$/, '')
  const pem = p[SSM_LIVE_TICKET_PRIVATE_KEY]
  let privateKey: KeyObject
  let publicKey: KeyObject
  if (pem) {
    privateKey = createPrivateKey(pem)
    publicKey = createPublicKey(privateKey)
  } else {
    ;({ privateKey, publicKey } = generateKeyPairSync('ed25519'))
  }
  const base: LiveConfig = {
    transport: httpUrl && realtimeUrl && pem ? 'appsync' : 'local',
    httpUrl,
    realtimeUrl,
    privateKey,
    publicKey,
    region: config.region,
  }
  cached = base
  return override ? { ...base, ...override } : base
}

/** Test seam: pin parts of the config (or `undefined` to read the real one again). */
export function setLiveConfigForTests(next: Partial<LiveConfig> | undefined): void {
  override = next
  if (!next) cached = undefined
}
