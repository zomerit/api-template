import { handlers, HttpResponse, HttpStatus } from '@/generated'
import { coerceParamValue, createOperationMatcher, type OperationMatch } from '@internal/utils/openapi-matchers'
import express, { Request, Response } from 'express'
import { OpenAPI } from 'openapi-types'
import { logger } from './logger'
import { AccessDeniedError, AccountSuspendedError } from '@internal/features/access/errors'
import { ServiceOffError } from '@internal/features/services/errors'
import { ListQueryError } from '@internal/utils/list-query'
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
        sendIfOpen(res, HttpStatus.NOT_FOUND, `No handler found for ${req.method} ${req.path}`)
        return
      }

      const { operationId } = found
      if (!operationId) {
        sendIfOpen(res, HttpStatus.INTERNAL_SERVER_ERROR, `No operationId found for ${req.method} ${req.path}`)
        return
      }

      const handler = (handlers as Record<string, ((request: unknown) => Promise<unknown>) | undefined>)[operationId]
      if (typeof handler !== 'function') {
        sendIfOpen(res, HttpStatus.INTERNAL_SERVER_ERROR, `Handler ${operationId} must export a default function`)
        return
      }

      const response = (await handler(handlerRequest(req, found))) as HttpResponse | undefined
      if (!res.headersSent) sendResponse(res, response)
    } catch (error) {
      handleRouteError(error, req, res, found)
    }
  })

  return router
}

function sendIfOpen(res: Response, status: number, body: string) {
  if (!res.headersSent) res.status(status).send(body)
}

/** What a generated handler receives: the request, its params coerced by their declared types. */
function handlerRequest(req: Request, { pathParams, paramTypes }: OperationMatch) {
  // Coerce query params by their declared schema type only — no numeric
  // guessing (an id like "0123" must stay a string unless the spec says number).
  const queryParams: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(req.query)) {
    queryParams[key] = coerceParamValue(value, paramTypes[key])
  }

  return {
    path: req.path,
    method: req.method,
    body: req.body,
    query: req.query,
    headers: req.headers,
    user: req.user,
    studio: req.studio,
    params: { ...req.params, ...queryParams, ...pathParams },
  }
}

/** Writes a handler's result: an `HttpResponse` as it says, anything else as a 200 JSON body. */
function sendResponse(res: Response, response: HttpResponse | undefined) {
  if (!response?.__httpResponse) {
    res.status(200).json(response)
    return
  }
  // Set headers if provided — a redirect's too (the login callback sets a cookie on one).
  for (const [key, value] of Object.entries(response.headers ?? {})) {
    res.setHeader(key, String(value))
  }
  if (response.redirectUrl) {
    logger.debug(`Redirecting to ${response.redirectUrl}`)
    res.status(response.status).location(response.redirectUrl).send(response.body)
    return
  }
  res.status(response.status).send(response.body)
}

function handleRouteError(error: unknown, req: Request, res: Response, found: OperationMatch | null) {
  // `requireAccess` inside a handler (RFC 0112) — the same 403 the `x-access` gate answers.
  if (error instanceof AccessDeniedError) {
    if (!res.headersSent) {
      res.status(HttpStatus.FORBIDDEN).json({ error: 'Forbidden', action: error.action, resource: error.resource })
    }
    return
  }
  // Sign-in or refresh met a suspended account (RFC 0124 §8.3).
  if (error instanceof AccountSuspendedError) {
    sendIfOpen(res, HttpStatus.FORBIDDEN, 'This account is suspended')
    return
  }
  // A handler reached a service that is off (RFC 0127 §6.4) — the same 409 the `x-service` gate
  // answers. A client condition, not a server fault: `requireService` already reported it to Monitor.
  if (error instanceof ServiceOffError) {
    logger.warn(`Router: ${error.message} → [${req.method}] ${req.path} ${error.status}`)
    if (!res.headersSent) {
      res.status(error.status).json({ code: error.code, service: error.service, message: error.message })
    }
    return
  }
  // A list endpoint refused `limit`, `offset` or `sort` (RFC 0151 §4.2) — the caller's mistake, said plainly.
  if (error instanceof ListQueryError) {
    if (!res.headersSent)
      res.status(HttpStatus.BAD_REQUEST).json({ code: 'invalid_list_query', message: error.message })
    return
  }
  logger.error('Router error:', error)
  if (isDbUnavailable(error)) sendIfOpen(res, HttpStatus.SERVICE_UNAVAILABLE, 'Database unavailable')
  else sendIfOpen(res, HttpStatus.INTERNAL_SERVER_ERROR, 'Internal server error')
  // A handler that threw never reaches the app's error middleware — the 500 is answered
  // here — so this is where it has to be reported. The spec path is the route pattern.
  reportServerError(error, req, found?.apiPath)
}

function isDbUnavailable(error: unknown): boolean {
  // pg surfaces the reason as a `code` on the error (or on its `cause` when wrapped).
  const err = error as { code?: string; cause?: { code?: string } } | null
  const code = err?.code ?? err?.cause?.code
  return (
    code === 'ECONNREFUSED' || // pg: connection refused
    code === 'ETIMEDOUT' || // pg: connection timed out
    code === 'ENOTFOUND' // pg: host not found
  )
}
