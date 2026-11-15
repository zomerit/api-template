import { logger } from '@/app'
import { config } from '@/config'
import { isServiceOn } from '../services'
import { drain, syncSchedules } from './worker'

// RFC 0133 §6 — what wakes the worker. On a container, locally and on the Build Server, a loop in
// the api process polls every second and wakes at once on `run()`. On Lambda nothing stays up, so
// `run()` invokes the jobs function, and a Scheduler tick invokes it every minute.

const POLL_MS = 1_000
const LOOP_SLOTS = 5
const LAMBDA_SLOTS = 3
/** Stop claiming this long before the Lambda's own timeout, so a claimed run can finish. */
const LAMBDA_MARGIN_MS = 60_000

let poke: (() => void) | null = null
let lambdaClient: unknown

const onLambda = () => config.runningOnLambda

/** The jobs function: the api's own name with `-jobs` (the stack names it so; RFC 0133 §9). */
export const jobsFunctionName = () => `${config.projectName}-${config.env}-jobs`

/** After `run()`: poke the loop, or invoke the jobs function. Never throws — the row is safe either way. */
export function wake(): void {
  if (!onLambda()) {
    poke?.()
    return
  }
  void (async () => {
    try {
      const { LambdaClient, InvokeCommand } = await import('@aws-sdk/client-lambda')
      lambdaClient ??= new LambdaClient({ region: config.region })
      await (lambdaClient as InstanceType<typeof LambdaClient>).send(
        new InvokeCommand({
          FunctionName: jobsFunctionName(),
          InvocationType: 'Event',
          Payload: Buffer.from(JSON.stringify({ type: 'jobs/drain' })),
        })
      )
    } catch (error) {
      // The tick picks the run up within a minute.
      logger.warn(`[jobs] could not wake the jobs function: ${(error as Error).message}`)
    }
  })()
}

/** The in-process loop (container, local, Build Server). A no-op on Lambda or while jobs are off. */
export function startJobLoop(): { stop(): Promise<void> } {
  if (onLambda() || !isServiceOn('jobs')) return { stop: async () => {} }
  const controller = new AbortController()
  let running: Promise<void> = Promise.resolve()

  const loop = async () => {
    try {
      await syncSchedules()
    } catch (error) {
      logger.error(`[jobs] could not sync schedules: ${(error as Error).message}`)
    }
    while (!controller.signal.aborted) {
      running = drain({ slots: LOOP_SLOTS, deadline: Number.POSITIVE_INFINITY, stop: controller.signal })
        .then(() => undefined)
        .catch((error) => {
          logger.error(`[jobs] drain failed: ${(error as Error).message}`)
        })
      await running
      // Every way out removes the abort listener — one left behind per poll piles up on the
      // long-lived signal (MaxListenersExceededWarning after ten seconds, a leak after that).
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          controller.signal.removeEventListener('abort', wake)
          resolve()
        }
        const timer = setTimeout(wake, POLL_MS)
        timer.unref?.()
        poke = wake
        controller.signal.addEventListener('abort', wake, { once: true })
      })
      poke = null
    }
  }
  void loop()
  logger.info('[jobs] background jobs loop started')
  return {
    async stop() {
      controller.abort()
      // Give running jobs their chance to finish; their leases cover them otherwise.
      await Promise.race([running, new Promise((resolve) => setTimeout(resolve, 25_000).unref?.())])
    },
  }
}

export type JobsLambdaEvent = { type: 'jobs/drain' | 'jobs/tick' }

export function isJobsLambdaEvent(event: unknown): event is JobsLambdaEvent {
  const type = (event as { type?: unknown } | null)?.type
  return type === 'jobs/drain' || type === 'jobs/tick'
}

/** The jobs function's work for one invocation: sync once, then drain until near its timeout. */
export async function handleJobsLambdaEvent(context: { getRemainingTimeInMillis(): number }): Promise<void> {
  if (!isServiceOn('jobs')) return
  await syncSchedules()
  const report = await drain({
    slots: LAMBDA_SLOTS,
    deadline: Date.now() + context.getRemainingTimeInMillis() - LAMBDA_MARGIN_MS,
  })
  if (report.ran || report.scheduled) logger.info(`[jobs] ${JSON.stringify(report)}`)
}

/** Test seam: run every due job now, synchronously, as a contract test needs. */
export async function drainForTests(): Promise<void> {
  await syncSchedules()
  await drain({ slots: LOOP_SLOTS, deadline: Date.now() + 30_000 })
}
