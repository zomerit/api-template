import { handlers, HttpResponse, HttpStatus } from '@/generated'
import { coerceParamValue, createOperationMatcher, type OperationMatch } from '@internal/utils/openapi-matchers'
import express, { Request, Response } from 'express'
import { OpenAPI } from 'openapi-types'
import { logger } from './logger'
import { AccessDeniedError, AccountSuspendedError } from '@internal/features/access/errors'
import { reportServerError } from './monitor-reporter'

/**
 * Initializes an Express router that dynamically maps OpenAPI paths to handler modules.
 */
export function createRouter(openapi: OpenAPI.Document) {
  const router = express.Router()

  // Precompiled once; the auth middleware resolves each request against the same
  // matcher and stashes the result on `req` so we don't match twice.
  const findOperation = createOperationMatcher(openapi)

  // Catch-all route for all API requests defined in OpenAPI
  router.use(async (req: Request, res: Response) => {
    let found: OperationMatch | null = null
    try {
      found = req.operationMatch ?? findOperation(req.method, req.path)
      if (!found) {
        logger.warn(`No handler found for ${req.method} ${req.path}`)
        if (!res.headersSent) {
          return res.status(HttpStatus.NOT_FOUND).send(`No handler found for ${req.method} ${req.path}`)
        }
        return
      }

      const { operationId, pathParams, paramTypes } = found

      // Coerce query params by their declared schema type only — no numeric
      // guessing (an id like "0123" must stay a string unless the spec says number).
      const queryParams: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(req.query)) {
        queryParams[key] = coerceParamValue(value, paramTypes[key])
      }

      const request = {
        path: req.path,
        method: req.method,
        body: req.body,
        query: req.query,
        headers: req.headers,
        user: req.user,
        studio: req.studio,
        params: { ...req.params, ...queryParams, ...pathParams },
      }

      if (!operationId) {
        if (!res.headersSent) {
          return res.status(HttpStatus.INTERNAL_SERVER_ERROR).send(`No operationId found for ${req.method} ${req.path}`)
        }
        return
      }

      const handler = (handlers as Record<string, ((request: unknown) => Promise<unknown>) | undefined>)[operationId]
      if (typeof handler !== 'function') {
        if (!res.headersSent) {
          return res
            .status(HttpStatus.INTERNAL_SERVER_ERROR)
            .send(`Handler ${operationId} must export a default function`)
        }
        return
      }

      const response = (await handler(request)) as HttpResponse | undefined

      if (res.headersSent) return

      if (response?.__httpResponse) {
        // Set headers if provided — a redirect's too (the login callback sets a cookie on one).
        if (response.headers) {
          Object.entries(response.headers).forEach(([key, value]) => {
            res.setHeader(key, String(value))
          })
        }
        if (response.redirectUrl) {
          logger.debug(`Redirecting to ${response.redirectUrl}`)
          return res.status(response.status).location(response.redirectUrl).send(response.body)
        }
        return res.status(response.status).send(response.body)
      } else {
        return res.status(200).json(response)
      }
    } catch (error) {
      // `requireAccess` inside a handler (RFC 0112) — the same 403 the `x-access` gate answers.
      if (error instanceof AccessDeniedError) {
        if (!res.headersSent) {
          res.status(HttpStatus.FORBIDDEN).json({ error: 'Forbidden', action: error.action, resource: error.resource })
        }
        return
      }
      // Sign-in or refresh met a suspended account (RFC 0124 §8.3).
      if (error instanceof AccountSuspendedError) {
        if (!res.headersSent) res.status(HttpStatus.FORBIDDEN).send('This account is suspended')
        return
      }
      logger.error('Router error:', error)
      if (!res.headersSent) {
        // pg surfaces the reason as a `code` on the error (or on its `cause` when wrapped).
        const err = error as { code?: string; cause?: { code?: string } } | null
        const code = err?.code ?? err?.cause?.code
        const isDbUnavailable =
          code === 'ECONNREFUSED' || // pg: connection refused
          code === 'ETIMEDOUT' || // pg: connection timed out
          code === 'ENOTFOUND' // pg: host not found

        const response = isDbUnavailable
          ? new HttpResponse(HttpStatus.SERVICE_UNAVAILABLE, 'Database unavailable')
          : new HttpResponse(HttpStatus.INTERNAL_SERVER_ERROR, 'Internal server error')
        res.status(response.status).send(response.body)
      }
      // A handler that threw never reaches the app's error middleware — the 500 is answered
      // here — so this is where it has to be reported. The spec path is the route pattern.
      reportServerError(error, req, found?.apiPath)
    }
  })

  return router
}
