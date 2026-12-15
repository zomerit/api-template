import { db } from '@/app'
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { mcpRateCounts } from '../schema'

// RFC 0153 §9.5 — counts in Postgres, so every Lambda instance and container task shares them.

/**
 * Counts one hit on `key` in the current fixed window of `windowSeconds`. Returns null while the
 * count is within `max`, otherwise the seconds until the window ends (for `Retry-After`).
 */
export async function hit(key: string, windowSeconds: number, max: number, now = new Date()): Promise<number | null> {
  const windowMs = windowSeconds * 1000
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs)
  const [row] = await db
    .insert(mcpRateCounts)
    .values({ key, windowStart: start, count: 1 })
    .onConflictDoUpdate({
      target: [mcpRateCounts.key, mcpRateCounts.windowStart],
      set: { count: sql`${mcpRateCounts.count} + 1` },
    })
    .returning({ count: mcpRateCounts.count })
  if ((row?.count ?? 0) <= max) return null
  return Math.max(1, Math.ceil((start.getTime() + windowMs - now.getTime()) / 1000))
}

/** A key part for a client address: hashed, so the table never holds an IP. */
export function addressKey(ip: string | undefined): string {
  return createHash('sha256')
    .update(ip ?? 'unknown')
    .digest('hex')
    .slice(0, 24)
}
