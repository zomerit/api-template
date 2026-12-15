import packageJson from '@/../package.json'
import { createRouter } from '@/app'
import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT, ORIGIN_HEADER_VALUE } from '@/constants'
import { HttpStatus, openapi } from '@/generated'
import { authMiddleware } from '@internal/features/auth/lib/auth-middleware'
import compression from 'compression'
import cors from 'cors'
import express, { NextFunction, Request, Response } from 'express'
import { middleware as OpenApiValidator } from 'express-openapi-validator'
import morgan from 'morgan'
import sourceMapSupport from 'source-map-support'
import { reportServerError } from './monitor-reporter'
import { rateLimitByRouteClass } from './rate-limit-classes'
import { securityHeaders } from './security-headers'
import { logger } from './logger'
import { isServiceOn } from '@internal/features/services'

export type CreateAppOptions = {
  /**
   * Routes outside the OpenAPI contract on the `/api` router — after auth and the streaming
   * routes, before the request validator and the generated catch-all. They authenticate themselves.
   */
  registerApiRoutes?: (router: express.Router) => void | Promise<void>
  /**
   * Routes on the root app, mounted just ahead of the `/api` router so they win over the
   * generated catch-all — for paths that are not under `/api` at all (e.g. a public static bundle).
   */
  registerAppRoutes?: (app: express.Application) => void | Promise<void>
}

/** The connection string with its password masked, safe to put in a log line. */
function redactDatabaseUrl(url: string): string {
  return url.replace(/(\/\/[^:/@]+:)[^@]*@/, '$1***@')
}

/** Warms up the pool and boots the access plugin, or logs why the database is unreachable and throws. */
async function connectDatabase(databaseUrl: string): Promise<void> {
  try {
    // Warm up the connection pool (Drizzle is lazy; this forces the first connection).
    const { db } = await import('@/app') // Dynamic import to make sure config is initialized before using db
    await db.execute('select 1')
    logger.info('Database connection established!')
    // Access plugin (RFC 0112): load access.json and reconcile declared roles. No file → inert.
    const { bootAccess } = await import('@internal/features/access')
    await bootAccess()
  } catch (error) {
    logDatabaseFailure(error, databaseUrl)
    throw error
  }
}

function logDatabaseFailure(error: unknown, databaseUrl: string): void {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('ECONNREFUSED')) {
    logger.error(
      '❌ Database connection failed (ECONNREFUSED)\n\n' +
        'PostgreSQL is not running. To fix:\n' +
        '  1. Start PostgreSQL: cd database && docker-compose up -d\n' +
        '  2. Verify connection: docker ps | grep postgres\n\n' +
        `Database URL: ${redactDatabaseUrl(databaseUrl)}`
    )
  } else if (message.includes('authentication failed') || message.includes('FATAL')) {
    logger.error(
      '❌ Database authentication failed\n\n' +
        `Database URL: ${redactDatabaseUrl(databaseUrl)}\n\n` +
        'Check that the credentials in your .env file match the database setup.'
    )
  } else {
    logger.error(`❌ Database connection failed: ${message}`)
  }
}

export async function createApp(options: CreateAppOptions = {}): Promise<express.Application> {
  logger.info(`Starting API server [${packageJson.version}] ...`)

  if (config.databaseUrl) await connectDatabase(config.databaseUrl)

  const app = express()
  const apiRouter = express.Router()

  // ⭐ REQUIRED when running behind API Gateway or CloudFront (2 hops on containers: CloudFront + ALB)
  app.set('trust proxy', config.trustProxyHops)

  // ───────────────────────────────────────────────
  // 1️⃣ Setup (source maps, JSON parsing, compression)
  // ───────────────────────────────────────────────
  sourceMapSupport.install({ handleUncaughtExceptions: true })
  app.disable('x-powered-by') // Hide Express fingerprint
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Origin', ORIGIN_HEADER_VALUE)
    next()
  })
  // File service (RFC 0073) — the local transport's upload/download routes, registered only
  // when this environment has no provisioned storage. Mounted here, ahead of the body parsers,
  // so an upload streams straight to disk and a `.json` upload isn't swallowed by express.json.
  if (isServiceOn('files')) {
    const { registerLocalFileRoutes } = await import('@internal/features/files/local-routes')
    registerLocalFileRoutes(app)
  }
  // RFC 0132 §7 — SES delivery events over SNS, which posts text/plain: ahead of the JSON parser.
  if (isServiceOn('email')) {
    const { registerEmailEventRoute } = await import('@internal/features/email/events')
    registerEmailEventRoute(app)
  }

  // Capture the raw request bytes alongside the parsed body so signature-verified webhook routes
  // can recompute an HMAC over the exact payload. The buffer is already held during parsing —
  // this just keeps a reference, no extra copy or behaviour change.
  app.use(
    express.json({
      limit: '5mb',
      verify: (req: Request, _res, buf) => {
        ;(req as Request & { rawBody?: Buffer }).rawBody = buf
      },
    })
  )
  app.use(express.urlencoded({ extended: true }))
  app.use(compression())

  // ───────────────────────────────────────────────
  // 2️⃣ Logging — place *before* CORS & auth to capture full traffic
  // ───────────────────────────────────────────────
  app.use(
    morgan(
      (tokens, req, res) => {
        const msg = [
          `→ [${tokens.method(req, res)}] ${tokens.url(req, res)}`,
          `${tokens.status(req, res)} - ${tokens['response-time'](req, res)} ms`,
          `(${req.ip})`,
        ].join(' ')
        logger.debug(msg)
        return ''
      },
      {
        skip: (req) => {
          return config.logging?.excludedPaths?.includes(req.path) ?? false
        },
      }
    )
  )

  // ───────────────────────────────────────────────
  // 3️⃣ Security headers — must run *before* routes
  // ───────────────────────────────────────────────
  app.use(securityHeaders())
  if (!config.runningOnLambda) {
    // In-memory counters only make sense in a long-lived process. On Lambda every
    // concurrent execution environment keeps its own counter (real limit = N×max,
    // reset on every cold start) — throttling lives on the API Gateway stage there.
    // Per-route-class limits (RFC 0062 §5): auth tight, public moderate, authed generous —
    // resolved the same way `authMiddleware` resolves a request to its OpenAPI operation.
    app.use(rateLimitByRouteClass(openapi))
  }

  // RFC 0153 — AI connectors: `/mcp` and the OAuth discovery documents answer their own CORS (any
  // client for the documents, allowed origins only for `/mcp`), so they go ahead of the app's.
  if (isServiceOn('mcp')) {
    const { registerMcpRoutes } = await import('@internal/features/mcp/routes')
    registerMcpRoutes(app)
  }

  // ───────────────────────────────────────────────
  // 4️⃣ CORS — apply early, before any route or auth
  // ───────────────────────────────────────────────
  // `corsAllowedOrigins` is a comma-separated list — the same shape `resolveLoginOrigin` parses.
  // It has to be split before it reaches `cors`: given a *string*, the middleware echoes it back
  // verbatim as the single `Access-Control-Allow-Origin` value without ever looking at the
  // request's Origin, so a multi-origin list would emit one header no browser accepts. The array
  // form is the one that compares against the request and echoes only the match.
  const allowedOrigins = (config.corsAllowedOrigins ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)

  app.use(
    cors({
      origin: allowedOrigins.length > 0 ? allowedOrigins : '*',
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  )

  // ───────────────────────────────────────────────
  // 5️⃣ Authentication — after parsing, before validation
  // ───────────────────────────────────────────────
  apiRouter.use(authMiddleware(openapi, config.authTokenSecret))

  // ───────────────────────────────────────────────
  // 5️⃣.5 Streaming (SSE) routes — outside the OpenAPI contract, before the
  // validator and the generated catch-all router. They authenticate themselves.
  // ───────────────────────────────────────────────
  if (config.runningOnLambda) {
    // serverless-express buffers the whole response and the API Gateway HTTP
    // integration caps at 30s — token-by-token SSE cannot work on this target.
    // Streaming features require the ECS/Fargate deployment.
    logger.warn('⚠️ Running on Lambda — SSE streaming routes are disabled (buffered responses, 30s gateway timeout).')
  } else {
    const { registerStreamingRoutes } = await import('@/app/streaming-routes')
    registerStreamingRoutes(apiRouter)
  }

  await options.registerApiRoutes?.(apiRouter)

  // Integrations plugin (RFC 0111 §8): where Sapilon forwards verified provider events. Signed with
  // the Sapilon key; answers 404 where the environment has none (Sapilon's own api, a bare checkout).
  const { registerIntegrationEventsRoute } = await import('@internal/features/integrations/events')
  registerIntegrationEventsRoute(apiRouter)

  // ───────────────────────────────────────────────
  // 6️⃣ Validation — before routes
  // ───────────────────────────────────────────────
  apiRouter.use(
    OpenApiValidator({
      // The validator pins its own copy of the OpenAPI document types; ours is the same
      // spec, read through `openapi-types`.
      apiSpec: openapi as unknown as Parameters<typeof OpenApiValidator>[0]['apiSpec'],
      validateRequests: true,
      validateResponses: false,
      ignoreUndocumented: true,
    })
  )

  // ───────────────────────────────────────────────
  // 7️⃣ Swagger UI — served *after* security but before routes
  // ───────────────────────────────────────────────
  if (config.swagger.explorer && !config.runningOnLambda) {
    // Dynamic import keeps swagger-ui's static assets out of the Lambda cold-start
    // module graph; the explorer is a dev/ops surface, not worth the weight there.
    const { default: swaggerUi } = await import('swagger-ui-express')
    app.use(
      config.swagger.path,
      swaggerUi.serve,
      swaggerUi.setup(openapi, {
        explorer: config.swagger.explorer ?? true,
        customSiteTitle: config.swagger.title,
        customCss: config.swagger.customCss,
      })
    )
  }

  // ───────────────────────────────────────────────
  // 8️⃣ Dynamic Routes
  // ───────────────────────────────────────────────
  const router = createRouter(openapi)
  apiRouter.use(router)

  // ───────────────────────────────────────────────
  // 8️⃣.5 Root-level app routes — outside the OpenAPI contract and mounted on the
  // root app *before* apiRouter, so they take priority over the generated catch-all.
  // ───────────────────────────────────────────────
  await options.registerAppRoutes?.(app)

  app.use(apiRouter)

  // ───────────────────────────────────────────────
  // 9️⃣ 404 Not Found handler (before error handler)
  // ───────────────────────────────────────────────
  app.use((_req: Request, res: Response) => {
    if (!res.headersSent) {
      logger.warn(`404 - Route not found: ${_req.method} ${_req.path}`)
      res.status(HttpStatus.NOT_FOUND).json({
        success: false,
        status: HttpStatus.NOT_FOUND,
        message: `Route not found: ${_req.method} ${_req.path}`,
      })
    }
  })

  // ───────────────────────────────────────────────
  // 🔟 Error handling (always last)
  // ───────────────────────────────────────────────
  app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || HttpStatus.INTERNAL_SERVER_ERROR
    logger.error('❌ Unhandled error:', err)
    if (!res.headersSent) {
      // A 4xx message is written for the caller; a 5xx one is whatever threw (a driver error, a
      // file path) and stays in the log outside development.
      const exposeMessage = status < HttpStatus.INTERNAL_SERVER_ERROR || config.env === ENVIRONMENT_DEVELOPMENT
      res.status(status).json({
        success: false,
        status,
        message: exposeMessage ? (err.message ?? 'Internal server error') : 'Internal server error',
        ...(config.env === ENVIRONMENT_DEVELOPMENT && { stack: err.stack }),
      })
    }
    // After the response, never before (RFC 0060 §4.1) — reporting must not add latency to a
    // request that already failed, and a broken reporter must not swallow the real error.
    reportServerError(err, _req)
  })

  return app
}
