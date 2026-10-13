import { db, logger } from '@/app'
import { config } from '@/config'
import { and, eq, inArray, lt } from 'drizzle-orm'
import webpush from 'web-push'
import { notificationDeliveries, notificationDevices, type PushDevice } from './schema'
import { requireService } from '@internal/features/services'

export type NotifyArgs = {
  /** The accounts to notify — every device each one registered. Ignored when `devices` is given. */
  to?: string | string[]
  /** Exactly these devices (from `listPushDevices`) — when the app picks per device, e.g. by time zone. */
  devices?: PushDevice[]
  title: string
  body?: string
  /** Where tapping the notification goes, relative to the app (`/orders/42`). Defaults to `/`. */
  url?: string
  /** A later notification with the same tag replaces this one on the device instead of stacking. */
  tag?: string
  /** Sent at most once per device per key, however often or in parallel `notify` runs with it. */
  dedupeKey?: string
  /** A push not delivered within this long is dropped — set it short for anything time-bound. Default a day. */
  ttlSeconds?: number
  urgency?: 'very-low' | 'low' | 'normal' | 'high'
  /** The notification stays on screen until the user acts on it. */
  requireInteraction?: boolean
}

const DEFAULT_TTL_SECONDS = 24 * 60 * 60
/** Push services answer these when a subscription is gone for good. */
const GONE_STATUS_CODES = [404, 410]
/** Delivery records older than this are pruned — far outside any window a dedupe key guards. */
const KEEP_DELIVERIES_MS = 2 * 24 * 60 * 60_000
const PRUNE_EVERY_MS = 60 * 60_000
let lastPruneAt = 0

/** Whether this environment can push (its VAPID keys are set). Without them `notify` only logs. */
export function isPushConfigured(): boolean {
  return config.push.isConfigured
}

/** The push devices these accounts registered. */
export async function listPushDevices(accountIds: string[]): Promise<PushDevice[]> {
  requireService('notifications', 'listPushDevices')
  if (accountIds.length === 0) return []
  return db.select().from(notificationDevices).where(inArray(notificationDevices.accountId, accountIds))
}

/** Forgets every device of an account — when the account is deleted. */
export async function removePushDevices(accountId: string): Promise<void> {
  requireService('notifications', 'removePushDevices')
  await db.delete(notificationDevices).where(eq(notificationDevices.accountId, accountId))
}

/** Claims the key for this device — false when it was sent already (by an earlier or parallel run). */
async function claim(deviceId: string, dedupeKey: string): Promise<boolean> {
  const inserted = await db
    .insert(notificationDeliveries)
    .values({ deviceId, dedupeKey })
    .onConflictDoNothing()
    .returning({ id: notificationDeliveries.id })
  return inserted.length > 0
}

async function release(deviceId: string, dedupeKey: string): Promise<void> {
  await db
    .delete(notificationDeliveries)
    .where(and(eq(notificationDeliveries.deviceId, deviceId), eq(notificationDeliveries.dedupeKey, dedupeKey)))
}

async function pruneDeliveries(now: number): Promise<void> {
  if (now - lastPruneAt < PRUNE_EVERY_MS) return
  lastPruneAt = now
  await db.delete(notificationDeliveries).where(lt(notificationDeliveries.sentAt, new Date(now - KEEP_DELIVERIES_MS)))
}

/** Sends to one device; true when the push service took it. */
async function pushTo(device: PushDevice, args: NotifyArgs): Promise<boolean> {
  if (args.dedupeKey && !(await claim(device.id, args.dedupeKey))) return false

  const payload = JSON.stringify({
    title: args.title,
    body: args.body ?? '',
    url: args.url ?? '/',
    tag: args.tag,
    requireInteraction: args.requireInteraction ?? false,
  })
  try {
    await webpush.sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      payload,
      {
        TTL: args.ttlSeconds ?? DEFAULT_TTL_SECONDS,
        urgency: args.urgency ?? 'normal',
        vapidDetails: {
          subject: config.push.subject,
          publicKey: config.push.publicKey,
          privateKey: config.push.privateKey,
        },
      }
    )
    return true
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode
    if (statusCode && GONE_STATUS_CODES.includes(statusCode)) {
      await db.delete(notificationDevices).where(eq(notificationDevices.id, device.id))
      return false
    }
    // Let a later run try the same key again.
    if (args.dedupeKey) await release(device.id, args.dedupeKey)
    logger.warn(`notifications: push to device ${device.id} failed (${statusCode ?? 'no status'})`, error)
    return false
  }
}

/**
 * Tells people something happened, on every device they allowed notifications on (RFC 0107). A
 * notification reaches a closed app and a sleeping phone; tapping it opens `url`.
 *
 * Sends now — an app that notifies at a time keeps its own schedule and calls this when it is due.
 * Never throws for a device that fails: a gone device is forgotten, any other failure is logged
 * (and, with a `dedupeKey`, left for the next run to retry). Returns how many devices took it.
 */
export async function notify(args: NotifyArgs): Promise<{ sent: number }> {
  requireService('notifications', 'notify')
  if (!config.push.isConfigured) {
    logger.info(`notifications: push is not set up here — would have sent "${args.title}"`)
    return { sent: 0 }
  }
  const recipients = args.to === undefined ? [] : Array.isArray(args.to) ? args.to : [args.to]
  const devices = args.devices ?? (await listPushDevices(recipients))
  if (args.dedupeKey) await pruneDeliveries(Date.now())

  const results = await Promise.allSettled(devices.map((device) => pushTo(device, args)))
  return { sent: results.filter((r) => r.status === 'fulfilled' && r.value).length }
}

/** For tests: forget when deliveries were last pruned. */
export function resetPruneClockForTests(): void {
  lastPruneAt = 0
}
