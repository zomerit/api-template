import { db, logger } from '@/app'
import { sql } from 'drizzle-orm'

// RFC 0153 §12 — lazy pruning, so the service doesn't need Background jobs: about one write in a
// hundred deletes what has outlived its use, at most 500 rows a table.

const BATCH = 500

const STATEMENTS = [
  sql`DELETE FROM oauth_requests WHERE ctid IN (SELECT ctid FROM oauth_requests WHERE expires_at < now() - interval '1 day' LIMIT ${BATCH})`,
  sql`DELETE FROM oauth_codes WHERE ctid IN (SELECT ctid FROM oauth_codes WHERE expires_at < now() - interval '1 day' LIMIT ${BATCH})`,
  sql`DELETE FROM oauth_tokens WHERE ctid IN (SELECT ctid FROM oauth_tokens WHERE coalesce(revoked_at, expires_at) < now() - interval '30 days' LIMIT ${BATCH})`,
  sql`DELETE FROM oauth_grants WHERE ctid IN (SELECT ctid FROM oauth_grants WHERE revoked_at < now() - interval '90 days' LIMIT ${BATCH})`,
  sql`DELETE FROM oauth_clients WHERE ctid IN (SELECT ctid FROM oauth_clients WHERE source = 'registered' AND coalesce(last_used_at, created_at) < now() - interval '90 days' LIMIT ${BATCH})`,
  sql`DELETE FROM mcp_rate_counts WHERE ctid IN (SELECT ctid FROM mcp_rate_counts WHERE window_start < now() - interval '2 days' LIMIT ${BATCH})`,
]

export async function pruneNow(): Promise<void> {
  for (const statement of STATEMENTS) await db.execute(statement)
}

/** Prunes once in about a hundred calls; never throws into the request that called it. */
export async function maybePrune(random = Math.random): Promise<void> {
  if (random() >= 0.01) return
  try {
    await pruneNow()
  } catch (error) {
    logger.warn(`[mcp] pruning failed: ${(error as Error).message}`)
  }
}
