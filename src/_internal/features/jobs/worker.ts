import { db, logger } from '@/app'
import { and, eq, inArray, lt, lte, notInArray, sql } from 'drizzle-orm'
import { reportJobFailure } from '../../app/monitor-reporter'
import { backoffMs } from './backoff'
import { durationMs } from './duration'
import { scheduleHash, type Job, type JobContext } from './define-job'
import { loadJobs } from './registry'
import { nextSlot } from './schedule'
import { jobRuns, jobSchedules, type JobRunRow } from './schema'

// RFC 0133 §6 — one worker for every server. Whatever woke it (the api's own loop, the Lambda
// jobs function), `drain` claims due runs with `FOR UPDATE SKIP LOCKED`, runs each under its
// timeout and lease, and records how it went. Nothing here knows which runtime it is in.

export type DrainReport = { ran: number; succeeded: number; failed: number; dead: number; scheduled: number }

const LEASE_GRACE_SECONDS = 30
/** A claim's first lease covers the longest job; it is shortened to the job's own at once. */
const CLAIM_LEASE_SECONDS = 900 + LEASE_GRACE_SECONDS
const SINGLETON_RETRY_MS = 5_000
const ERROR_CHARS = 2_000

/** Run due jobs until none are due, `deadline` (epoch ms) passes, or `stop` aborts. */
export async function drain(opts: { slots: number; deadline: number; stop?: AbortSignal }): Promise<DrainReport> {
  const report: DrainReport = { ran: 0, succeeded: 0, failed: 0, dead: 0, scheduled: 0 }
  report.scheduled = await tick()
  await expireLeases()
  const jobs = await loadJobs()
  while (!opts.stop?.aborted && Date.now() < opts.deadline) {
    const claimed = await claim(opts.slots)
    if (claimed.length === 0) break
    await Promise.all(claimed.map((run) => runOne(run, jobs, report)))
  }
  await prune()
  return report
}

async function claim(slots: number): Promise<JobRunRow[]> {
  const rows = await db.execute(sql`
    UPDATE job_runs
    SET status = 'running', attempt = attempt + 1, started_at = now(), finished_at = NULL,
        locked_until = now() + make_interval(secs => ${CLAIM_LEASE_SECONDS})
    WHERE id IN (
      SELECT id FROM job_runs
      WHERE status IN ('queued', 'failed') AND run_at <= now()
      ORDER BY run_at
      LIMIT ${slots}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`)
  const ids = (rows.rows as { id: string }[]).map((r) => r.id)
  if (ids.length === 0) return []
  return db.select().from(jobRuns).where(inArray(jobRuns.id, ids))
}

async function runOne(run: JobRunRow, jobs: Map<string, Job<unknown>>, report: DrainReport): Promise<void> {
  const job = jobs.get(run.job)
  if (!job) {
    await finish(run, 'dead', `This job is no longer in src/jobs.ts.`)
    report.dead++
    return
  }
  const { timeoutSeconds } = job.definition
  await db
    .update(jobRuns)
    .set({ lockedUntil: sql`now() + make_interval(secs => ${timeoutSeconds + LEASE_GRACE_SECONDS})` })
    .where(eq(jobRuns.id, run.id))

  // `concurrency: 1` — the oldest running run of the job goes on; any other steps back a moment.
  if (job.definition.concurrency === 1) {
    const older = await db.execute(sql`
      SELECT 1 FROM job_runs
      WHERE job = ${run.job} AND status = 'running' AND id < ${run.id} AND locked_until > now()
      LIMIT 1`)
    if (older.rows.length > 0) {
      await db
        .update(jobRuns)
        .set({
          status: 'queued',
          attempt: sql`${jobRuns.attempt} - 1`,
          runAt: new Date(Date.now() + SINGLETON_RETRY_MS),
          lockedUntil: null,
        })
        .where(eq(jobRuns.id, run.id))
      return
    }
  }

  report.ran++
  const signal = AbortSignal.timeout(timeoutSeconds * 1000)
  const ctx: JobContext = {
    runId: run.id,
    attempt: run.attempt,
    scheduledFor: run.runAt,
    signal,
    log: {
      info: (m) => logger.info(`[job ${run.job}] ${m}`),
      warn: (m) => logger.warn(`[job ${run.job}] ${m}`),
      error: (m) => logger.error(`[job ${run.job}] ${m}`),
    },
  }
  try {
    await Promise.race([
      job.definition.run(run.payload, ctx),
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error(`Timed out after ${timeoutSeconds} seconds`)), {
          once: true,
        })
      }),
    ])
    await finish(run, 'succeeded', null)
    report.succeeded++
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, ERROR_CHARS)
    if (run.attempt < run.maxAttempts) {
      await db
        .update(jobRuns)
        .set({
          status: 'failed',
          lastError: message,
          lockedUntil: null,
          runAt: new Date(Date.now() + backoffMs(run.attempt)),
        })
        .where(eq(jobRuns.id, run.id))
      report.failed++
      logger.warn(`[job ${run.job}] attempt ${run.attempt} failed: ${message}`)
    } else {
      await finish(run, 'dead', message)
      report.dead++
      logger.error(`[job ${run.job}] gave up after ${run.attempt} attempts: ${message}`)
      reportJobFailure(run.job, run.attempt, message)
    }
  }
}

async function finish(run: JobRunRow, status: 'succeeded' | 'dead', error: string | null): Promise<void> {
  await db
    .update(jobRuns)
    .set({ status, lockedUntil: null, finishedAt: sql`now()`, ...(error !== null ? { lastError: error } : {}) })
    .where(eq(jobRuns.id, run.id))
}

/** A worker that died mid-run leaves its lease; the run is retried, or dead when out of attempts. */
async function expireLeases(): Promise<void> {
  const stale = await db
    .select()
    .from(jobRuns)
    .where(and(eq(jobRuns.status, 'running'), lt(jobRuns.lockedUntil, sql`now()`)))
    .limit(100)
  for (const run of stale) {
    const message = 'The worker stopped before the job finished.'
    if (run.attempt < run.maxAttempts) {
      await db
        .update(jobRuns)
        .set({ status: 'failed', lastError: message, lockedUntil: null, runAt: new Date() })
        .where(and(eq(jobRuns.id, run.id), eq(jobRuns.status, 'running')))
    } else {
      await finish(run, 'dead', message)
      reportJobFailure(run.job, run.attempt, message)
    }
  }
}

/** Turn due schedule rows into runs; a missed slot runs once, then the next slot after now. */
export async function tick(now: Date = new Date()): Promise<number> {
  const jobs = await loadJobs()
  const due = await db
    .select()
    .from(jobSchedules)
    .where(and(lte(jobSchedules.nextRunAt, now), eq(jobSchedules.paused, false)))
  let created = 0
  for (const row of due) {
    const job = jobs.get(row.job)
    if (!job?.definition.schedule) continue
    const inserted = await db
      .insert(jobRuns)
      .values({
        job: row.job,
        payload: {},
        runAt: row.nextRunAt,
        maxAttempts: job.definition.retries + 1,
        slotKey: `${row.job}@${row.nextRunAt.toISOString()}`,
      })
      .onConflictDoNothing({ target: jobRuns.slotKey })
      .returning({ id: jobRuns.id })
    created += inserted.length
    // Only the tick that still sees the slot it read moves it on.
    await db
      .update(jobSchedules)
      .set({ nextRunAt: nextSlot(job.definition.schedule, now), updatedAt: sql`now()` })
      .where(and(eq(jobSchedules.job, row.job), eq(jobSchedules.nextRunAt, row.nextRunAt)))
  }
  return created
}

/** Make `job_schedules` match the jobs' declared schedules; `paused` survives. Once per process. */
let synced: Promise<void> | null = null
export function syncSchedules(): Promise<void> {
  synced ??= (async () => {
    const jobs = [...(await loadJobs()).values()].filter((j) => j.definition.schedule)
    const existing = new Map((await db.select().from(jobSchedules)).map((r) => [r.job, r]))
    for (const job of jobs) {
      const schedule = job.definition.schedule!
      const hash = scheduleHash(schedule)
      if (existing.get(job.name)?.definitionHash === hash) continue
      const values = {
        cron: 'cron' in schedule ? schedule.cron : null,
        everySeconds: 'every' in schedule ? Math.round(durationMs(schedule.every) / 1000) : null,
        timeZone: 'cron' in schedule ? (schedule.timeZone ?? 'UTC') : 'UTC',
        nextRunAt: nextSlot(schedule, new Date()),
        definitionHash: hash,
        updatedAt: new Date(),
      }
      await db
        .insert(jobSchedules)
        .values({ job: job.name, ...values })
        .onConflictDoUpdate({ target: jobSchedules.job, set: values })
    }
    const keep = jobs.map((j) => j.name)
    await db.delete(jobSchedules).where(keep.length ? notInArray(jobSchedules.job, keep) : undefined)
  })().catch((error) => {
    synced = null
    throw error
  })
  return synced
}

let lastPrune = 0
/** Retention (RFC 0133 §7): 14 days once succeeded or cancelled, 30 once dead. Hourly per process. */
async function prune(): Promise<void> {
  if (Date.now() - lastPrune < 3_600_000) return
  lastPrune = Date.now()
  try {
    await db.execute(sql`
      DELETE FROM job_runs WHERE id IN (
        SELECT id FROM job_runs
        WHERE (status IN ('succeeded', 'cancelled') AND created_at < now() - interval '14 days')
           OR (status = 'dead' AND created_at < now() - interval '30 days')
        LIMIT 1000
      )`)
  } catch (error) {
    logger.warn(`[jobs] pruning old runs failed: ${(error as Error).message}`)
  }
}

/** Test seam: forget the once-per-process memos. */
export function resetWorkerForTests(): void {
  synced = null
  lastPrune = 0
}
