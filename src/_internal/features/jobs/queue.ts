import { db } from '@/app'
import { and, eq, sql } from 'drizzle-orm'
import { requireService } from '../services'
import { durationMs } from './duration'
import type { Job, RunOptions } from './define-job'
import { wake } from './runtime'
import { jobRuns } from './schema'

/** `job.run(payload, opts)` — a queued row, then a wake-up (RFC 0133 §6). */
export async function enqueue(job: Job<unknown>, payload: unknown, opts: RunOptions): Promise<{ runId: string }> {
  requireService('jobs', `${job.name}.run`)
  const runAt = opts.at ?? (opts.delay ? new Date(Date.now() + durationMs(opts.delay)) : new Date())
  const [row] = await db
    .insert(jobRuns)
    .values({
      job: job.name,
      payload: (payload ?? {}) as object,
      runAt,
      maxAttempts: job.definition.retries + 1,
      dedupeKey: opts.dedupeKey ?? null,
    })
    .onConflictDoNothing({ target: jobRuns.dedupeKey })
    .returning({ id: jobRuns.id })
  if (!row) {
    const [existing] = await db.select({ id: jobRuns.id }).from(jobRuns).where(eq(jobRuns.dedupeKey, opts.dedupeKey!))
    return { runId: existing.id }
  }
  if (runAt.getTime() <= Date.now() + 1000) wake()
  return { runId: row.id }
}

export async function cancelRun(runId: string): Promise<boolean> {
  requireService('jobs', 'cancel')
  const rows = await db
    .update(jobRuns)
    .set({ status: 'cancelled', finishedAt: sql`now()` })
    .where(and(eq(jobRuns.id, runId), eq(jobRuns.status, 'queued')))
    .returning({ id: jobRuns.id })
  return rows.length > 0
}
