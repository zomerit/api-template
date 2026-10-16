import serverlessExpress from '@codegenie/serverless-express'
import type { APIGatewayProxyEvent, APIGatewayProxyResult, Context } from 'aws-lambda'

/** What `serverlessExpress` hands back, in the async form we invoke: it is declared as AWS's
 *  `Handler`, whose third (callback) parameter the promise-returning path never uses — hence the
 *  narrowing cast in `bootstrap` rather than passing a callback we'd ignore. */
type ProxyHandler = (event: APIGatewayProxyEvent, context: Context) => Promise<APIGatewayProxyResult>

let cachedHandler: ProxyHandler | null = null
let configReady: Promise<void> | null = null

/**
 * initConfig once per execution environment, shared by the HTTP and job paths.
 * Job invocations previously re-ran initConfig (and its SSM fetches) on every event.
 */
function ensureConfig(): Promise<void> {
  if (!configReady) {
    configReady = (async () => {
      const { initConfig } = await import('@/config')
      await initConfig()
    })().catch((err) => {
      configReady = null // allow a retry on the next invocation
      throw err
    })
  }
  return configReady
}

async function bootstrap(): Promise<ProxyHandler> {
  console.info('⚡️ Lambda cold start')

  await ensureConfig()

  const { createApp } = await import('@/app')
  const app = await createApp()

  return serverlessExpress({ app }) as unknown as ProxyHandler
}

/** The project's background-job seam, `src/features/jobs`. */
type JobsModule = {
  isJobEvent: (event: unknown) => boolean
  handleJobEvent: (event: never) => Promise<void>
}

/**
 * `src/features/jobs` belongs to the project, and a project can be without it (it was left out of
 * bootstrapped projects for a time). Such a project must still build: the typecheck doesn't insist
 * on the module here, and `tsup.config.ts` bundles an empty stand-in when the folder is missing.
 */
async function loadJobs(): Promise<JobsModule> {
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment -- the module is optional, see above
  // @ts-ignore -- resolves in projects that have src/features/jobs; the build stubs it elsewhere
  return (await import('@/features/jobs')) as JobsModule
}

/** RFC 0133 §6 — the jobs function's wake-ups: `run()`'s async invoke and the Scheduler tick. */
function isJobsWakeEvent(event: unknown): boolean {
  const type = (event as { type?: unknown } | null)?.type
  return type === 'jobs/drain' || type === 'jobs/tick'
}

export const handler = async (event: APIGatewayProxyEvent, context: Context) => {
  if (isJobsWakeEvent(event)) {
    await ensureConfig()
    const { handleJobsLambdaEvent } = await import('@internal/features/jobs')
    await handleJobsLambdaEvent(context)
    return { statusCode: 200 }
  }

  // Handle async background jobs (invoked directly by Lambda InvokeCommand)
  const { isJobEvent, handleJobEvent } = await loadJobs()
  if (isJobEvent(event)) {
    await ensureConfig()
    await handleJobEvent(event as never)
    return { statusCode: 200 }
  }

  // Handle HTTP events (existing behavior)
  if (!cachedHandler) {
    cachedHandler = await bootstrap()
  }

  return cachedHandler(event, context)
}
