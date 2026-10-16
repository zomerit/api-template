import { createHash } from 'node:crypto'
import { durationMs, type Duration } from './duration'
import { JobsError } from './errors'
import { validateSchedule, type Schedule } from './schedule'

export type JobLog = { info(message: string): void; warn(message: string): void; error(message: string): void }

export type JobContext = {
  runId: string
  /** 1 on the first try. */
  attempt: number
  /** When this run was due (a scheduled slot, or when it was queued). */
  scheduledFor: Date
  /** Aborted when `timeoutSeconds` passes: hand it to fetch and long loops. */
  signal: AbortSignal
  log: JobLog
}

export type JobDefinition<P> = {
  /** `^[a-z][a-z0-9-]{1,62}$`, unique in `src/jobs.ts`. */
  name: string
  run: (payload: P, ctx: JobContext) => Promise<void>
  /** 0–10, default 3. */
  retries?: number
  /** 1–900, default 60. */
  timeoutSeconds?: number
  /** Never two runs of this job at once (a sync with another system). */
  concurrency?: 1
  /** A recurring job; it takes no payload. */
  schedule?: Schedule
}

export type RunOptions = {
  /** Start after this long. */
  delay?: Duration
  /** Start at this time. */
  at?: Date
  /** Queued at most once, ever: a second call returns the first run. */
  dedupeKey?: string
}

export type Job<P = unknown> = {
  readonly name: string
  readonly definition: Required<Pick<JobDefinition<P>, 'retries' | 'timeoutSeconds'>> & JobDefinition<P>
  /** Queue a run; returns at once, never waiting for the job. */
  run(payload: P, opts?: RunOptions): Promise<{ runId: string }>
  /** Cancel a run that hasn't started; false when it already has (or never existed). */
  cancel(runId: string): Promise<boolean>
}

const NAME = /^[a-z][a-z0-9-]{1,62}$/
const INTERNAL_NAME = /^_[a-z][a-z0-9-]{1,61}$/
export const MAX_PAYLOAD_BYTES = 64 * 1024

/** Queue and cancel, installed by `index.ts` so this module stays free of the database. */
export const queue: {
  enqueue?: (job: Job<unknown>, payload: unknown, opts: RunOptions) => Promise<{ runId: string }>
  cancel?: (runId: string) => Promise<boolean>
} = {}

export function defineJob<P = void>(def: JobDefinition<P>): Job<P> {
  return makeJob(def, NAME)
}

/** A plugin's own job (AI search's indexing): named `_<plugin>-<name>`, never in `src/jobs.ts`. */
export function defineInternalJob<P = void>(def: JobDefinition<P>): Job<P> {
  return makeJob(def, INTERNAL_NAME)
}

function makeJob<P>(def: JobDefinition<P>, pattern: RegExp): Job<P> {
  if (!pattern.test(def.name))
    throw new JobsError(`"${def.name}" can't be a job name: use lowercase letters, digits and dashes.`)
  const retries = def.retries ?? 3
  const timeoutSeconds = def.timeoutSeconds ?? 60
  if (!Number.isInteger(retries) || retries < 0 || retries > 10)
    throw new JobsError(`The job "${def.name}" can retry 0 to 10 times.`)
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 900) {
    throw new JobsError(`The job "${def.name}" can run for 1 to 900 seconds; split longer work into jobs.`)
  }
  if (def.schedule) validateSchedule(def.name, def.schedule)
  const definition = { ...def, retries, timeoutSeconds }
  const job: Job<P> = {
    name: def.name,
    definition,
    async run(payload: P, opts: RunOptions = {}) {
      if (opts.delay && opts.at) throw new JobsError('Pass delay or at, not both.')
      if (opts.delay) durationMs(opts.delay)
      if (payload !== undefined && Buffer.byteLength(JSON.stringify(payload) ?? '') > MAX_PAYLOAD_BYTES) {
        throw new JobsError(`The payload of "${def.name}" is over 64 KB. Pass ids, not records.`)
      }
      if (!queue.enqueue) throw new JobsError('The jobs plugin is not loaded.')
      return queue.enqueue(job as Job<unknown>, payload, opts)
    },
    async cancel(runId: string) {
      if (!queue.cancel) throw new JobsError('The jobs plugin is not loaded.')
      return queue.cancel(runId)
    },
  }
  return job
}

/** What `job_schedules.definition_hash` stores: a changed schedule recomputes its next run. */
export function scheduleHash(schedule: Schedule): string {
  return createHash('sha256').update(JSON.stringify(schedule)).digest('hex')
}
