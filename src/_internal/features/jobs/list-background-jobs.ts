import { db } from '@/app'
import { ListBackgroundJobsRequest, ListBackgroundJobsResponse } from '@/generated'
import { desc, sql } from 'drizzle-orm'
import { loadJobs } from './registry'
import { describeSchedule } from './schedule'
import { jobRuns, jobSchedules } from './schema'
import { studioOnly } from './studio'
import { syncSchedules } from './worker'

/** GET /_jobs — every job the app lists, its schedule in words, next run and last outcome (RFC 0133 §8). */
export default async (req: ListBackgroundJobsRequest): Promise<ListBackgroundJobsResponse> => {
  const denied = studioOnly(req)
  if (denied) return denied
  await syncSchedules()
  const jobs = [...(await loadJobs()).values()]
  const schedules = new Map((await db.select().from(jobSchedules)).map((r) => [r.job, r]))
  const last = await db
    .selectDistinctOn([jobRuns.job], { job: jobRuns.job, status: jobRuns.status, at: jobRuns.createdAt })
    .from(jobRuns)
    .orderBy(jobRuns.job, desc(jobRuns.createdAt))
  const lastByJob = new Map(last.map((r) => [r.job, r]))
  const [{ queued }] = await db
    .select({ queued: sql<number>`count(*) filter (where ${jobRuns.status} in ('queued', 'failed'))::int` })
    .from(jobRuns)
  return {
    queued,
    jobs: jobs.map((job) => {
      const schedule = job.definition.schedule
      const row = schedules.get(job.name)
      const lastRun = lastByJob.get(job.name)
      return {
        name: job.name,
        internal: job.name.startsWith('_'),
        schedule: schedule ? describeSchedule(schedule) : undefined,
        nextRunAt: row && !row.paused ? row.nextRunAt.getTime() : undefined,
        paused: row?.paused ?? false,
        lastStatus: lastRun?.status,
        lastRunAt: lastRun?.at.getTime(),
      }
    }),
  }
}
