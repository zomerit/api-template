import { config } from '@/config'
import { figlet } from '@/constants'
import http from 'http'
import { createApp } from './create-app'
import { getBuildInfo } from './get-build-info'
import { logMemory } from './log-memory'
import { logger } from './logger'

export async function startServer() {
  const app = await createApp()
  const server = http.createServer(app)
  server.requestTimeout = config.httpRequestTimeout

  server.listen(config.port, '0.0.0.0', async () => {
    const { version } = getBuildInfo()
    logger.info(`Server [${version}] started on http://127.0.0.1:${config.port}`)

    console.debug(figlet)

    logMemory()
  })
}
