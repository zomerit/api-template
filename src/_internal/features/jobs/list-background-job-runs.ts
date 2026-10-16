import { db } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus, ListBackgroundJobRunsRequest, ListBackgroundJobRunsResponse } from '@/generated'
import { and, desc, eq, lt, type SQL } from 'drizzle-orm'
import { jobRuns, jobRunStatus, type JobRunStatus } from './schema'
import { studioOnly } from './studio'

const PAGE = 50

/** GET /_jobs/runs — recent runs, newest first; payloads are never shown on Live (RFC 0133 §8). */
export default async (req: ListBackgroundJobRunsRequest): Promise<ListBackgroundJobRunsResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const { job, status, cursor } = req.query as { job?: string; status?: string; cursor?: string }
  if (status && !(jobRunStatus.enumValues as readonly string[]).includes(status)) {
    return new HttpResponse(HttpStatus.BAD_REQUEST, `Unknown status "${status}"`)
  }
  const where: SQL[] = []
  if (job) where.push(eq(jobRuns.job, job))
  if (status) where.push(eq(jobRuns.status, status as JobRunStatus))
  if (cursor) where.push(lt(jobRuns.id, cursor))
  const rows = await db
    .select()
    .from(jobRuns)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(jobRuns.id))
    .limit(PAGE + 1)
  const live = config.env === 'prod'
  return {
    runs: rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      job: r.job,
      status: r.status,
      attempt: r.attempt,
      maxAttempts: r.maxAttempts,
      runAt: r.runAt.getTime(),
      startedAt: r.startedAt?.getTime(),
      finishedAt: r.finishedAt?.getTime(),
      lastError: r.lastError ?? undefined,
      payload: live ? undefined : (r.payload as Record<string, unknown>),
    })),
    nextCursor: rows.length > PAGE ? rows[PAGE - 1].id : undefined,
  }
}
