import { db } from '@/app'
import {
  HttpResponse,
  HttpStatus,
  PutBackgroundJobScheduleRequest,
  PutBackgroundJobScheduleResponse,
} from '@/generated'
import { eq, sql } from 'drizzle-orm'
import { jobSchedules } from './schema'
import { studioOnly } from './studio'
import { syncSchedules } from './worker'

/** PUT /_jobs/{name}/schedule — pause or resume a recurring job; data, so no publish (RFC 0133 §5). */
export default async (req: PutBackgroundJobScheduleRequest): Promise<PutBackgroundJobScheduleResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  await syncSchedules()
  const rows = await db
    .update(jobSchedules)
    .set({ paused: req.body.paused, updatedAt: sql`now()` })
    .where(eq(jobSchedules.job, req.params.name))
    .returning({ job: jobSchedules.job })
  if (rows.length === 0) return new HttpResponse(HttpStatus.NOT_FOUND, 'No scheduled job by that name')
  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
