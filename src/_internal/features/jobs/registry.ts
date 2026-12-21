import { logger } from '@/app'
import type { Job } from './define-job'
import { JobsError } from './errors'
import { isServiceOn } from '../services'

// The app's jobs come from `src/jobs.ts` (`export const jobs = [...]`); a plugin's own come through
// `registerInternalJob`. A project without `src/jobs.ts` (Zomerit's own api, an older project) has
// none: the bundle stubs the import, and under tsx the missing module reads as an empty list.

const internal = new Map<string, Job<unknown>>()
let loaded: Promise<Map<string, Job<unknown>>> | null = null
let override: Job<unknown>[] | null = null

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- jobs differ in payload; any job goes
export function registerInternalJob(job: Job<any>): void {
  internal.set(job.name, job as Job<unknown>)
  loaded = null
}

async function appJobs(): Promise<Job<unknown>[]> {
  if (override) return override
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment -- the module is the app's, and optional
    // @ts-ignore -- resolves in projects that have src/jobs.ts; the build stubs it elsewhere
    const mod = (await import('@/jobs')) as { jobs?: unknown }
    return Array.isArray(mod.jobs) ? (mod.jobs as Job<unknown>[]) : []
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || /Cannot find module/.test(String(error)))
      return []
    throw error
  }
}

/** Every job by name, validated once per process. A bad list is a boot error naming the job. */
export function loadJobs(): Promise<Map<string, Job<unknown>>> {
  loaded ??= (async () => {
    // AI search's own jobs (RFC 0136) exist whenever the service is on, used by app code or not.
    if (isServiceOn('search')) await import('../search')
    const byName = new Map<string, Job<unknown>>()
    for (const job of await appJobs()) {
      if (!job || typeof job !== 'object' || typeof job.name !== 'string' || !job.definition) {
        throw new JobsError('src/jobs.ts lists something that is not a job; list what defineJob returns.')
      }
      if (byName.has(job.name)) throw new JobsError(`src/jobs.ts lists the job "${job.name}" twice.`)
      byName.set(job.name, job)
    }
    for (const [name, job] of internal) byName.set(name, job)
    logger.debug?.(`[jobs] ${byName.size} job(s) registered`)
    return byName
  })().catch((error) => {
    loaded = null
    throw error
  })
  return loaded
}

/** Test seam: the app's job list (or `null` to read `src/jobs.ts` again). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- jobs differ in payload; any job goes
export function setJobsForTests(jobs: Job<any>[] | null): void {
  override = jobs as Job<unknown>[] | null
  loaded = null
}
