import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { type ApiOperation, createOperationMatcher } from '@internal/utils/openapi-matchers'
import { NextFunction, Request, RequestHandler, Response } from 'express'
import { verifySessionToken } from '@internal/features/auth/lib/session-token'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import { OpenAPI } from 'openapi-types'

export type RouteClass = 'auth' | 'public' | 'authed' | 'oauth'

// Matched on the served path, which carries the `/api` prefix codegen adds to every spec path
// (`/api/auth/callback`); the bare form is accepted too.
const AUTH_PATH = /^(\/api)?\/auth(\/|$)/

// The auth routes that take nothing guessable: the sign-in redirect's two ends, the sign-in methods,
// logout and the cookie refresh. One sign-in round trip makes four or five of these, so at the auth
// limit a person who logged out and back in a few times was refused (429) at the login page.
// RFC 0153 §11.4 — AI connectors. `/mcp` and the discovery documents count per account in Postgres
// (and AI clients call from a few shared addresses), so the per-address limiter stays out of them.
const MCP_PATH = /^\/(?:mcp|\.well-known\/oauth-[a-z-]+(?:\/mcp)?)\/?$/
// The OAuth endpoints: one shared address may sign in and refresh for many people.
const OAUTH_PATH = /^(\/api)?\/oauth\//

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
  if (OAUTH_PATH.test(apiPath)) return 'oauth'
  if (NO_SECRET_AUTH_PATH.test(apiPath)) return 'public'
  if (AUTH_PATH.test(apiPath)) return 'auth'
  const requiresAuth = (operation?.security ?? []).some((s) => s.bearerAuth)
  return requiresAuth ? 'authed' : 'public'
}

/**
 * Whose budget an `authed` request spends: the signed-in account's, when the request carries a
 * session token that verifies, otherwise the client IP's.
 *
 * Counting signed-in traffic per IP made everyone behind one address share 1,000 requests: an
 * office, or one person with a few Studio tabs open, ran it out and the next tab opened on "Too
 * many requests". The limiter runs before `authMiddleware`, so it checks the token itself — a
 * forged or expired one is refused there with a 401 and is counted against its IP here, never
 * against an account it names.
 */
export function authedRateLimitKey(req: Request, secret = config.authTokenSecret): string {
  const header = req.headers.authorization
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined
  const accountId = token ? verifySessionToken(token, secret)?.acc : undefined
  return accountId ? `account:${accountId}` : ipKeyGenerator(req.ip ?? '')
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
    oauth: rateLimit({
      ...config.security.rateLimits.oauth,
      max: config.security.rateLimits.oauth.max * multiplier,
    }),
    authed: rateLimit({
      ...config.security.rateLimits.authed,
      max: config.security.rateLimits.authed.max * multiplier,
      keyGenerator: (req) => authedRateLimitKey(req),
    }),
  }

  return (req: Request, res: Response, next: NextFunction) => {
    if (MCP_PATH.test(req.path)) return next()
    const found = findOperation(req.method, req.path)
    const routeClass = resolveRouteClass(req.path, found?.operation)
    limiters[routeClass](req, res, next)
  }
}
