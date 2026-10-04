import { config } from '@/config'
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import type { Request, Response, Router } from 'express'

// Inbound events: Sapilon verifies the provider's own signature, then forwards the event here
// signed with the Sapilon key. This file checks that signature and runs the handlers the app
// registered with `integrations.on`. The algorithm is the control plane's `event-signature.ts`.

export type IntegrationEvent<T = unknown> = {
  /** Unique per delivery attempt chain; a retried event has the same id — make handlers idempotent. */
  id: string
  integration: string
  type: string
  receivedAt: Date
  /** The provider's payload, as the provider sent it. */
  payload: T
}

export type EventHandler<T = unknown> = (event: IntegrationEvent<T>) => void | Promise<void>

const TOLERANCE_SECONDS = 300
const handlers = new Map<string, EventHandler[]>()

/** Registers a handler for one event type of one integration (`on('slack', 'app_mention', …)`). Returns an unsubscribe. */
export function on<T = unknown>(key: string, eventType: string, handler: EventHandler<T>): () => void {
  const id = `${key}:${eventType}`
  handlers.set(id, [...(handlers.get(id) ?? []), handler as EventHandler])
  return () =>
    handlers.set(
      id,
      (handlers.get(id) ?? []).filter((h) => h !== handler)
    )
}

export function clearEventHandlersForTests() {
  handlers.clear()
}

export function signEvent(sapilonKey: string, timestampSeconds: number, body: string): string {
  const key = Buffer.from(hkdfSync('sha256', sapilonKey, '', 'integration-events', 32))
  return 'v1=' + createHmac('sha256', key).update(`${timestampSeconds}.${body}`).digest('hex')
}

export function verifyEventSignature(
  sapilonKey: string,
  timestampSeconds: number,
  body: string,
  signature: string,
  now = Date.now()
): boolean {
  if (!Number.isFinite(timestampSeconds) || Math.abs(now / 1000 - timestampSeconds) > TOLERANCE_SECONDS) return false
  const expected = Buffer.from(signEvent(sapilonKey, timestampSeconds, body))
  const given = Buffer.from(signature)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** `POST /api/_internal/integration-events/:key` — called by Sapilon, never by a browser. */
export async function handleEvent(req: Request, res: Response): Promise<void> {
  // Without a Sapilon key this environment can't be the target of an event (and the route may as well not exist).
  if (!config.sapilon.isConfigured) return void res.status(404).end()

  const raw = (req as Request & { rawBody?: Buffer }).rawBody
  const signature = req.header('x-sapilon-signature')
  const timestamp = Number(req.header('x-sapilon-timestamp'))
  if (!raw || !signature || !verifyEventSignature(config.sapilon.key, timestamp, raw.toString('utf8'), signature)) {
    return void res.status(401).end()
  }

  const body = req.body as Partial<IntegrationEvent<unknown>> & { receivedAt?: string }
  const key = String(req.params.key)
  const list = handlers.get(`${key}:${body.type}`)
  // An event type nobody here listens for is not an error: acknowledge it so Sapilon stops sending.
  if (!list?.length || !body.type) return void res.status(204).end()

  const event: IntegrationEvent = {
    id: String(body.id),
    integration: key,
    type: body.type,
    receivedAt: new Date(body.receivedAt ?? Date.now()),
    payload: body.payload,
  }
  try {
    await Promise.all(list.map((h) => h(event)))
    res.status(204).end()
  } catch {
    // A failing handler answers 500 so Sapilon retries; the error itself is the app's to log.
    res.status(500).end()
  }
}

export function registerIntegrationEventsRoute(router: Router): void {
  router.post('/api/_internal/integration-events/:key', (req, res) => void handleEvent(req, res))
}
