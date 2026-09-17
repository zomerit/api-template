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

/** API Gateway WebSocket events carry a connectionId; HTTP events never do. */
type WebSocketEvent = { requestContext: { connectionId: string; routeKey: string } }

function isWebSocketEvent(event: unknown): event is WebSocketEvent {
  const ctx = (event as WebSocketEvent | undefined)?.requestContext
  return typeof ctx?.connectionId === 'string' && typeof ctx?.routeKey === 'string'
}

export const handler = async (event: APIGatewayProxyEvent, context: Context) => {
  // Handle async background jobs (invoked directly by Lambda InvokeCommand)
  const { isJobEvent, handleJobEvent } = await loadJobs()
  if (isJobEvent(event)) {
    await ensureConfig()
    await handleJobEvent(event as never)
    return { statusCode: 200 }
  }

  // API Gateway WebSocket routes are wired to this function, but the Express app
  // has no WebSocket handling — accept the lifecycle events so connections don't
  // error, and ignore messages instead of feeding a non-HTTP event shape into
  // serverless-express.
  if (isWebSocketEvent(event)) {
    const routeKey = event.requestContext.routeKey
    if (routeKey === '$default') {
      console.warn('WebSocket message received but no handler is implemented — ignoring')
    }
    return { statusCode: 200 }
  }

  // Handle HTTP events (existing behavior)
  if (!cachedHandler) {
    cachedHandler = await bootstrap()
  }

  return cachedHandler(event, context)
}
