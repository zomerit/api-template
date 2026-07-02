import serverlessExpress from '@codegenie/serverless-express'
import type { APIGatewayProxyEvent, Context } from 'aws-lambda'

let cachedHandler: any = null

async function bootstrap() {
  // Optional cold start log
  console.info('⚡️ Lambda cold start')

  // Load config (your real initializer)
  const { initConfig } = await import('@/config')
  await initConfig()

  const { createApp } = await import('@/app')
  const app = await createApp()

  return serverlessExpress({ app })
}

export const handler = async (event: APIGatewayProxyEvent, context: Context) => {
  // Handle async background jobs (invoked directly by Lambda InvokeCommand)
  const { isJobEvent, handleJobEvent } = await import('@/features/jobs')
  if (isJobEvent(event)) {
    const { initConfig } = await import('@/config')
    await initConfig()
    await handleJobEvent(event)
    return { statusCode: 200 }
  }

  // Handle HTTP events (existing behavior)
  if (!cachedHandler) {
    cachedHandler = await bootstrap()
  }

  return cachedHandler(event as APIGatewayProxyEvent, context)
}
