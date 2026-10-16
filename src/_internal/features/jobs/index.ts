/**
 * The Background jobs service plugin (RFC 0133) — work later, on a schedule, or outside the request.
 * See README.md.
 *
 *   defineJob({ name, run, retries?, timeoutSeconds?, concurrency?, schedule? })   a job, listed in src/jobs.ts
 *   job.run(payload, { delay?, at?, dedupeKey? })                                  queue a run
 *   job.cancel(runId)                                                              cancel one not yet started
 *
 * Never setTimeout, setInterval, node-cron or a queue SDK for app work.
 */
import { queue } from './define-job'
import { cancelRun, enqueue } from './queue'

queue.enqueue = enqueue
queue.cancel = cancelRun

export {
  defineJob,
  defineInternalJob,
  type Job,
  type JobContext,
  type JobDefinition,
  type RunOptions,
} from './define-job'
export type { Duration } from './duration'
export type { Schedule } from './schedule'
export { describeSchedule } from './schedule'
export { JobsError } from './errors'
export { registerInternalJob, setJobsForTests } from './registry'
export { drainForTests, handleJobsLambdaEvent, isJobsLambdaEvent, startJobLoop, wake } from './runtime'
export { jobRuns, jobSchedules, type JobRunRow, type JobRunStatus } from './schema'
