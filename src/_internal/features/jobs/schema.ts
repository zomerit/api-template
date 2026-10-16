import { sql } from 'drizzle-orm'
import { boolean, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

// RFC 0133 §7 — the Background jobs service's own tables, created by `_internal/db/jobs/` only while
// the service is on. The queue is `job_runs`: a run is claimed with `FOR UPDATE SKIP LOCKED` and held
// by a lease (`locked_until`), so a worker that dies leaves it to be retried. `job_schedules` holds
// the recurring jobs `src/jobs.ts` declares, synced at boot; `paused` is data, kept across syncs.

export const jobRunStatus = pgEnum('JobRunStatus', ['queued', 'running', 'succeeded', 'failed', 'dead', 'cancelled'])

export const jobRuns = pgTable(
  'job_runs',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    job: text().notNull(),
    payload: jsonb().default({}).notNull(),
    status: jobRunStatus().default('queued').notNull(),
    runAt: timestamp('run_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    attempt: integer().default(0).notNull(),
    maxAttempts: integer('max_attempts').notNull(),
    lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'date' }),
    dedupeKey: text('dedupe_key').unique(),
    /** `job@<slot ISO>` for a scheduled occurrence — two ticks can't create the same run. */
    slotKey: text('slot_key').unique(),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('job_runs_due_idx')
      .on(table.runAt)
      .where(sql`${table.status} in ('queued', 'failed')`),
    index('job_runs_job_created_idx').on(table.job, table.createdAt),
    index('job_runs_running_idx')
      .on(table.lockedUntil)
      .where(sql`${table.status} = 'running'`),
  ]
)

export const jobSchedules = pgTable('job_schedules', {
  job: text().primaryKey().notNull(),
  cron: text(),
  everySeconds: integer('every_seconds'),
  timeZone: text('time_zone').default('UTC').notNull(),
  nextRunAt: timestamp('next_run_at', { withTimezone: true, mode: 'date' }).notNull(),
  paused: boolean().default(false).notNull(),
  definitionHash: text('definition_hash').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
})

export type JobRunRow = typeof jobRuns.$inferSelect
export type JobRunStatus = (typeof jobRunStatus.enumValues)[number]
export type JobScheduleRow = typeof jobSchedules.$inferSelect
