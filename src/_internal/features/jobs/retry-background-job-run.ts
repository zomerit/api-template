import { db } from '@/app'
import { HttpResponse, HttpStatus, RetryBackgroundJobRunRequest, RetryBackgroundJobRunResponse } from '@/generated'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { loadJobs } from './registry'
import { wake } from './runtime'
import { jobRuns } from './schema'
import { studioOnly } from './studio'

/** POST /_jobs/runs/{id}/retry — a dead or cancelled run gets its retries again, now (RFC 0133 §8). */
export default async (req: RetryBackgroundJobRunRequest): Promise<RetryBackgroundJobRunResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const [run] = await db.select().from(jobRuns).where(eq(jobRuns.id, req.params.id))
  if (!run) return new HttpResponse(HttpStatus.NOT_FOUND, 'No such run')
  const job = (await loadJobs()).get(run.job)
  if (!job) return new HttpResponse(HttpStatus.CONFLICT, 'This job is no longer in src/jobs.ts')
  const updated = await db
    .update(jobRuns)
    .set({
      status: 'queued',
      runAt: sql`now()`,
      maxAttempts: run.attempt + job.definition.retries + 1,
      lockedUntil: null,
      finishedAt: null,
    })
    .where(and(eq(jobRuns.id, run.id), inArray(jobRuns.status, ['dead', 'cancelled'])))
    .returning({ id: jobRuns.id })
  if (updated.length === 0)
    return new HttpResponse(HttpStatus.CONFLICT, 'Only a failed or cancelled run can be retried')
  wake()
  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
