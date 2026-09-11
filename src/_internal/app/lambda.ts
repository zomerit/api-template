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

/** API Gateway WebSocket events carry a connectionId; HTTP events never do. */
type WebSocketEvent = { requestContext: { connectionId: string; routeKey: string } }

function isWebSocketEvent(event: unknown): event is WebSocketEvent {
  const ctx = (event as WebSocketEvent | undefined)?.requestContext
  return typeof ctx?.connectionId === 'string' && typeof ctx?.routeKey === 'string'
}

export const handler = async (event: APIGatewayProxyEvent, context: Context) => {
  // Handle async background jobs (invoked directly by Lambda InvokeCommand)
  const { isJobEvent, handleJobEvent } = await import('@/features/jobs')
  if (isJobEvent(event)) {
    await ensureConfig()
    await handleJobEvent(event)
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
