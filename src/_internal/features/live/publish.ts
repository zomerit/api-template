import { logger } from '@/app'
import { requireService } from '../services'
import { accountChannel, assertChannelName } from './channels'
import { liveConfig, type LiveConfig } from './config'
import { LiveError } from './errors'
import { deliverLocally } from './local-server'

const MAX_EVENT_BYTES = 8 * 1024
const PER_SECOND = 50
const TIMEOUT_MS = 2_000

export type LiveEvent = Record<string, unknown>
type Transport = (channel: string, event: LiveEvent, cfg: LiveConfig) => Promise<void>

let tokens = PER_SECOND
let refilledAt = Date.now()
let lastLimitLog = 0

function takeToken(): boolean {
  const now = Date.now()
  tokens = Math.min(PER_SECOND, tokens + ((now - refilledAt) / 1000) * PER_SECOND)
  refilledAt = now
  if (tokens < 1) return false
  tokens -= 1
  return true
}

/** The Event API over HTTP, signed as the server's own role (RFC 0134 §6). */
const appsyncTransport: Transport = async (channel, event, cfg) => {
  const [{ SignatureV4 }, { Sha256 }, { defaultProvider }] = await Promise.all([
    import('@smithy/signature-v4'),
    import('@aws-crypto/sha256-js'),
    import('@aws-sdk/credential-provider-node'),
  ])
  const url = new URL(`${cfg.httpUrl}/event`)
  const body = JSON.stringify({ channel: `/live/${channel}`, events: [JSON.stringify(event)] })
  const signer = new SignatureV4({
    service: 'appsync',
    region: cfg.region,
    credentials: defaultProvider(),
    sha256: Sha256,
  })
  const signed = await signer.sign({
    method: 'POST',
    protocol: url.protocol,
    hostname: url.hostname,
    path: url.pathname,
    headers: { host: url.hostname, 'content-type': 'application/json' },
    body,
  })
  const response = await (fetchOverride ?? fetch)(url, {
    method: 'POST',
    headers: signed.headers as Record<string, string>,
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`the Event API answered ${response.status}`)
}

const localTransport: Transport = async (channel, event) => {
  deliverLocally(channel, event)
}

let fetchOverride: typeof fetch | undefined
/** Test seam: the HTTP client the AppSync transport uses. */
export function setLiveFetchForTests(impl: typeof fetch | undefined): void {
  fetchOverride = impl
}

/**
 * Tell every page listening on `channel` that something changed (RFC 0134 §5). A hint: send
 * `{ type, id }` and let the page refetch. Never throws for a delivery failure — a lost hint must
 * not fail the request that changed the data; a bad name or an oversized event is a code mistake
 * and throws.
 */
async function publish(channel: string, event: LiveEvent): Promise<void> {
  requireService('live', 'live.publish')
  assertChannelName(channel)
  if (Buffer.byteLength(JSON.stringify(event)) > MAX_EVENT_BYTES) {
    throw new LiveError('A live event is at most 8 KB: send what changed, and let the page fetch the rest.')
  }
  if (!takeToken()) {
    if (Date.now() - lastLimitLog > 60_000) {
      lastLimitLog = Date.now()
      logger.warn('[live] live_rate_limited: over 50 events a second, so some were dropped')
    }
    return
  }
  const cfg = liveConfig()
  try {
    await (cfg.transport === 'appsync' ? appsyncTransport : localTransport)(channel, event, cfg)
  } catch (error) {
    logger.warn(`[live] publishing to ${channel} failed: ${(error as Error).message}`)
  }
}

export const live = {
  publish,
  /** The account's own channel — what a page hears with `useLive('me', …)`. */
  publishToAccount: (accountId: string, event: LiveEvent) => publish(accountChannel(accountId), event),
}
