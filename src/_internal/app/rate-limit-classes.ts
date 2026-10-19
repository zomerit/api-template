import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { type ApiOperation, createOperationMatcher } from '@internal/utils/openapi-matchers'
import { NextFunction, Request, RequestHandler, Response } from 'express'
import rateLimit from 'express-rate-limit'
import { OpenAPI } from 'openapi-types'

export type RouteClass = 'auth' | 'public' | 'authed'

// Matched on the served path, which carries the `/api` prefix codegen adds to every spec path
// (`/api/auth/callback`); the bare form is accepted too.
const AUTH_PATH = /^(\/api)?\/auth(\/|$)/

// The auth routes that take nothing guessable: the sign-in redirect's two ends, the sign-in methods,
// logout and the cookie refresh. One sign-in round trip makes four or five of these, so at the auth
// limit a person who logged out and back in a few times was refused (429) at the login page.
const NO_SECRET_AUTH_PATH = /^(\/api)?\/auth\/(authorize-url|callback|methods|logout|refresh)\/?$/

// Same graduated behaviour the single global limiter had before RFC 0062 §5 split it by
// class: real limits apply in deployed environments; local dev gets a large multiplier so
// a dev/test loop hammering the same route doesn't trip the limiter mid-session.
const DEV_LIMIT_MULTIPLIER = 100

/**
 * RFC 0062 §5 — a route's rate-limit class, resolved the same way `authMiddleware` resolves
 * auth requirements: match the request to its OpenAPI operation first (whether `security`
 * requires `bearerAuth` is the "authed" signal), falling back to the `/auth/*` path prefix
 * for the login/signup/token-refresh surface that is unauthenticated by nature but still the
 * classic brute-force target.
 */
export function resolveRouteClass(apiPath: string, operation: ApiOperation | undefined): RouteClass {
  if (NO_SECRET_AUTH_PATH.test(apiPath)) return 'public'
  if (AUTH_PATH.test(apiPath)) return 'auth'
  const requiresAuth = (operation?.security ?? []).some((s) => s.bearerAuth)
  return requiresAuth ? 'authed' : 'public'
}

/**
 * One `express-rate-limit` instance per class (limits from `config.security.rateLimits`,
 * never inline numbers), dispatched per-request by matching the same OpenAPI document the
 * auth middleware and router already resolve against. In-memory counters only make sense in
 * a long-lived process — same guard `create-app.ts` already applies to the old single limiter.
 */
export function rateLimitByRouteClass(openapi: OpenAPI.Document): RequestHandler {
  const findOperation = createOperationMatcher(openapi)
  const multiplier = config.env === ENVIRONMENT_DEVELOPMENT ? DEV_LIMIT_MULTIPLIER : 1

  const limiters: Record<RouteClass, RequestHandler> = {
    auth: rateLimit({ ...config.security.rateLimits.auth, max: config.security.rateLimits.auth.max * multiplier }),
    public: rateLimit({
      ...config.security.rateLimits.public,
      max: config.security.rateLimits.public.max * multiplier,
    }),
    authed: rateLimit({
      ...config.security.rateLimits.authed,
      max: config.security.rateLimits.authed.max * multiplier,
    }),
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const found = findOperation(req.method, req.path)
    const routeClass = resolveRouteClass(req.path, found?.operation)
    limiters[routeClass](req, res, next)
  }
}
