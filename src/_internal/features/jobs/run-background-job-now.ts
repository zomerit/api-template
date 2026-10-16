import { db } from '@/app'
import { HttpResponse, HttpStatus, RunBackgroundJobNowRequest, RunBackgroundJobNowResponse } from '@/generated'
import { loadJobs } from './registry'
import { wake } from './runtime'
import { jobRuns } from './schema'
import { studioOnly } from './studio'

/** POST /_jobs/{name}/run-now — run a scheduled job once, now, outside its schedule (RFC 0133 §8). */
export default async (req: RunBackgroundJobNowRequest): Promise<RunBackgroundJobNowResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  const job = (await loadJobs()).get(req.params.name)
  if (!job) return new HttpResponse(HttpStatus.NOT_FOUND, 'No such job')
  if (!job.definition.schedule) {
    return new HttpResponse(
      HttpStatus.CONFLICT,
      'Only a scheduled job can be run from here: the app starts this one with what it needs.'
    )
  }
  const [row] = await db
    .insert(jobRuns)
    .values({ job: job.name, payload: {}, maxAttempts: job.definition.retries + 1 })
    .returning({ id: jobRuns.id })
  wake()
  return { runId: row.id }
}
