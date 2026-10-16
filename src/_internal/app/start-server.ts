import { config } from '@/config'
import { figlet } from '@/constants'
import http from 'http'
import { createApp } from './create-app'
import { getBuildInfo } from './get-build-info'
import { logMemory } from './log-memory'
import { isInteractive, logger } from './logger'
import { listenReclaimingPort } from './reclaim-port'
import { isServiceOn } from '../features/services'

export async function startServer() {
  const app = await createApp()
  const server = http.createServer(app)
  server.requestTimeout = config.httpRequestTimeout

  await listenReclaimingPort(server, async () => {
    const { version } = getBuildInfo()
    logger.info(`Server [${version}] started on http://127.0.0.1:${config.port}`)

    // The banner is ANSI-colored art: only worth printing to a terminal
    if (isInteractive) console.debug(figlet)

    logMemory()
  })

  // RFC 0134 §6 — without the Event API (the Build Server, a local checkout) this process serves live updates.
  if (isServiceOn('live')) {
    const [{ attachLiveSocket }, { liveConfig }] = await Promise.all([
      import('../features/live'),
      import('../features/live/config'),
    ])
    if (liveConfig().transport === 'local') attachLiveSocket(server)
  }

  // RFC 0133 §6 — on a container, locally and on the Build Server, background jobs run in this process.
  const jobs = isServiceOn('jobs') ? (await import('../features/jobs')).startJobLoop() : null

  // ECS/Fargate sends SIGTERM on deploy/scale-in (then SIGKILL after the stop
  // timeout) — stop accepting connections and let in-flight requests drain
  // instead of dropping them mid-response.
  let shuttingDown = false
  const shutdown = (signal: string) => {
    // A second signal (Ctrl-C twice, SIGTERM then SIGINT) must not close the server again.
    if (shuttingDown) return
    shuttingDown = true
    logger.info(`${signal} received — draining connections ...`)
    void jobs?.stop()
    server.close(() => {
      logger.info('Server closed gracefully')
      process.exit(0)
    })
    // Hard exit before the orchestrator's SIGKILL if a long stream never ends.
    setTimeout(() => {
      logger.warn('Drain timeout exceeded — exiting with open connections')
      process.exit(0)
    }, 25_000).unref()
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}
