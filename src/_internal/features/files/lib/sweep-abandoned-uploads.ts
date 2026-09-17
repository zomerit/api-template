import { db, logger } from '@/app'
import { and, eq, lt } from 'drizzle-orm'
import { filesDriver } from '../drivers'
import { files } from '../schema'

/** A reservation this old will never complete: its upload URL expired long ago. */
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000
/** Rows cleaned per pass — a backlog drains over a few passes rather than one long one. */
const SWEEP_BATCH = 100
/** How often `createUpload` starts a pass in one process. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000

let lastSweepStartedAt = 0

/**
 * Removes uploads reserved by `createUpload` but never completed — a closed tab, a failed PUT.
 * Their rows count toward the storage quota (an upload in flight is committed space), so without
 * this every abandoned upload shrank the quota for good. The object goes first, in case the PUT
 * did land; the row only while it is still `pending`, so a completion racing the sweep wins.
 *
 * Returns how many were removed.
 */
export async function sweepAbandonedUploads(now = Date.now()): Promise<number> {
  const stale = await db
    .select({ id: files.id, key: files.key })
    .from(files)
    .where(and(eq(files.status, 'pending'), lt(files.createdAt, new Date(now - ABANDONED_AFTER_MS))))
    .limit(SWEEP_BATCH)

  for (const row of stale) {
    await filesDriver().delete(row.key)
    await db.delete(files).where(and(eq(files.id, row.id), eq(files.status, 'pending')))
  }
  if (stale.length > 0) logger.info(`files: removed ${stale.length} abandoned upload(s)`)
  return stale.length
}

/**
 * Starts a sweep at most once an hour per process, without waiting for it — the app needs no
 * scheduler for this, and a failed sweep never fails the upload that happened to trigger it.
 */
export function sweepAbandonedUploadsInBackground(now = Date.now()): void {
  if (now - lastSweepStartedAt < SWEEP_INTERVAL_MS) return
  lastSweepStartedAt = now
  sweepAbandonedUploads(now).catch((error) => {
    logger.warn(`files: abandoned-upload sweep failed: ${String(error)}`)
  })
}
