import type { Request } from 'express'
import { logger } from './logger'

/**
 * Server-side runtime error reporter (RFC 0060 §4.1 / EDD 0060 Task 6) — the api-side twin of
 * the web-template's `_internal/lib/monitor-reporter.ts`.
 *
 * Unhandled route errors post to Sapilon's monitor ingest, where they dedupe into an incident
 * on the project owner's Operate page. Reporting happens **after** the response is written, so
 * it never sits in a request's critical path, and every failure of its own is swallowed.
 *
 * **Shapes only, never contents.** The error type, message, stack, and the *route pattern* go.
 * Request bodies, headers, query values, and path parameter values never do — a stack trace is
 * diagnostic, a request body is the user's data.
 */

/** Reports of the same failure within this window collapse into one. */
const DEDUPE_MS = 60_000
const MAX_FRAMES = 12

type Config = {
  url: string
  key: string
  environment: 'build' | 'rehearsal' | 'live'
  commitSha?: string
}

const seen = new Map<string, number>()

function readConfig(): Config | null {
  const url = process.env.MONITOR_INGEST_URL
  const key = process.env.MONITOR_KEY
  if (!url || !key) return null
  const environment = process.env.MONITOR_ENV
  if (environment !== 'build' && environment !== 'rehearsal' && environment !== 'live') return null
  return { url, key, environment, commitSha: process.env.COMMIT_SHA }
}

/**
 * The route *pattern* (`/users/:id`), never the concrete path (`/users/f3a1…`).
 *
 * Express fills `req.route.path` for matched routes; the mounted router's prefix lives on
 * `req.baseUrl`, which can itself contain resolved parameter values, so it is only safe to
 * join when it holds no id-shaped segments.
 */
function routePattern(req: Request): string {
  const pattern = (req.route as { path?: string } | undefined)?.path
  if (!pattern) return 'unmatched'
  const base = typeof req.baseUrl === 'string' && !/[0-9a-f]{8}-|\/\d+/i.test(req.baseUrl) ? req.baseUrl : ''
  return `${base}${pattern}` || pattern
}

function extractFrames(stack: string | undefined): string[] {
  if (!stack) return []
  return stack
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .filter((line) => !line.includes('node_modules') && !line.includes('node:internal'))
    .slice(0, MAX_FRAMES)
}

function throttled(key: string): boolean {
  const now = Date.now()
  const last = seen.get(key)
  if (last !== undefined && now - last < DEDUPE_MS) return true
  seen.set(key, now)
  if (seen.size > 200) seen.clear()
  return false
}

/**
 * Report an unhandled route error. Silent when the service carries no ingest config — which
 * is every local run and every non-Sapilon deployment.
 *
 * `routeOverride` is a route *pattern* the caller already resolved (the OpenAPI path, e.g.
 * `/api/tasks/{taskId}`) for requests Express never matched to a `req.route`.
 */
export function reportServerError(err: unknown, req: Request, routeOverride?: string): void {
  const config = readConfig()
  if (!config) return

  try {
    const error = err as { name?: string; message?: string; stack?: string; status?: number }
    // 4xx are the client's problem, not an incident in the owner's app.
    if (typeof error?.status === 'number' && error.status < 500) return

    const errorType = error?.name || 'Error'
    const message = error?.message || 'Unhandled server error'
    const frames = extractFrames(error?.stack)
    const route = routeOverride ?? routePattern(req)
    if (throttled(`${errorType}|${message}|${frames[0] ?? ''}`)) return

    void fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sapilon-monitor-key': config.key },
      body: JSON.stringify({
        source: 'api',
        app: 'api',
        environment: config.environment,
        errorType: errorType.slice(0, 200),
        message: message.slice(0, 500),
        stack: error?.stack?.slice(0, 8_000),
        frames,
        context: { route, method: req.method },
        commitSha: config.commitSha,
      }),
    }).catch((reportErr) => {
      logger.warn('monitor report failed (non-fatal):', reportErr)
    })
  } catch (reportErr) {
    logger.warn('monitor report failed (non-fatal):', reportErr)
  }
}

/**
 * Report code that used a service the project has turned off (RFC 0127 §6.4). Same wire shape as
 * a route error, with `errorType: 'ServiceOffError'` and the `service` key, so Monitor can open an
 * incident with a **Turn on** action. Silent without ingest config; the dedupe window applies.
 */
export function reportServiceOff(service: string, where: string): void {
  const config = readConfig()
  if (!config) return

  try {
    if (throttled(`ServiceOffError|${service}`)) return
    const message = `${service} is off for this project, so ${where} can't run.`
    void fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sapilon-monitor-key': config.key },
      body: JSON.stringify({
        source: 'api',
        app: 'api',
        environment: config.environment,
        errorType: 'ServiceOffError',
        message: message.slice(0, 500),
        frames: [],
        service,
        context: { route: `service:${service}`, method: 'CALL' },
        commitSha: config.commitSha,
      }),
    }).catch((reportErr) => {
      logger.warn('monitor report failed (non-fatal):', reportErr)
    })
  } catch (reportErr) {
    logger.warn('monitor report failed (non-fatal):', reportErr)
  }
}

/**
 * RFC 0133 §8 — a background job that gave up (out of attempts). Same shape as a server error, so
 * Monitor groups repeats of one job and error into one incident; the error's first line is the
 * message, never the job's payload.
 */
export function reportJobFailure(job: string, attempts: number, error: string): void {
  const config = readConfig()
  if (!config) return
  const firstLine = error.split('\n')[0].slice(0, 300)
  try {
    if (throttled(`JobDeadError|${job}|${firstLine}`)) return
    void fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sapilon-monitor-key': config.key },
      body: JSON.stringify({
        source: 'api',
        app: 'api',
        environment: config.environment,
        errorType: 'JobDeadError',
        message: `The job ${job} failed ${attempts} times: ${firstLine}`.slice(0, 500),
        frames: [],
        context: { route: `job:${job}`, method: 'JOB' },
        commitSha: config.commitSha,
      }),
    }).catch((reportErr) => {
      logger.warn('monitor report failed (non-fatal):', reportErr)
    })
  } catch (reportErr) {
    logger.warn('monitor report failed (non-fatal):', reportErr)
  }
}
