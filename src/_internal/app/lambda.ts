import serverlessExpress from '@codegenie/serverless-express'
import type { APIGatewayProxyEvent, Context } from 'aws-lambda'

let cachedHandler: any = null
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

async function bootstrap() {
  console.info('⚡️ Lambda cold start')

  await ensureConfig()

  const { createApp } = await import('@/app')
  const app = await createApp()

  return serverlessExpress({ app })
}

/** API Gateway WebSocket events carry a connectionId; HTTP events never do. */
function isWebSocketEvent(event: any): boolean {
  return typeof event?.requestContext?.connectionId === 'string' && typeof event?.requestContext?.routeKey === 'string'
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
    const routeKey = (event as any).requestContext.routeKey
    if (routeKey === '$default') {
      console.warn('WebSocket message received but no handler is implemented — ignoring')
    }
    return { statusCode: 200 }
  }

  // Handle HTTP events (existing behavior)
  if (!cachedHandler) {
    cachedHandler = await bootstrap()
  }

  return cachedHandler(event as APIGatewayProxyEvent, context)
}
