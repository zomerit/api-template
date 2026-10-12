import { logger } from '@/app'
import { config } from '@/config'
import { canAccount, isAccessEnabled } from '@internal/features/access'
import { validateAccessOperations } from '@internal/features/access/lib/validate-operations'
import { createOperationMatcher } from '@internal/utils/openapi-matchers'
import { NextFunction, Request, RequestHandler, Response } from 'express'
import { OpenAPI } from 'openapi-types'
import { verifySessionToken } from './session-token'
import { isStudioToken, verifyStudioToken } from './studio-token'

export function authMiddleware(openapi: OpenAPI.Document, jwtSecret: string): RequestHandler {
  // Matchers are precompiled once; the per-request match is stashed on `req`
  // so the OpenAPI router downstream doesn't have to resolve the path again.
  const findOperation = createOperationMatcher(openapi)
  // An `x-access` that names a type or action the app never declared is a boot error (RFC 0112 §9).
  validateAccessOperations(openapi)

  return async (req: Request, res: Response, next: NextFunction) => {
    const found = findOperation(req.method, req.path)
    // 1. If not defined in spec, skip
    if (!found) return next()
    req.operationMatch = found
    const operation = found.operation

    // 2. Check if auth is required
    // - If security is undefined or empty array, auth is not required
    // - If security contains bearerAuth, auth is required
    const security = operation.security
    if (!security || security.length === 0) {
      return next() // No security required for this route
    }
    const requiresAuth = security.some((s) => s.bearerAuth)
    if (!requiresAuth) {
      return next() // This route doesn't require bearerAuth
    }

    // 3. Validate Bearer token
    const header = req.headers.authorization
    if (!header?.startsWith('Bearer ')) {
      // A caller that brings no credentials is a client condition, not a server anomaly — a tab
      // that outlived its token, a probe, a curl without a header — so this stays at debug next
      // to the 401 on the request line. The header's value never gets logged: when it is present
      // but malformed it is still someone's credential.
      logger.debug(`Unauthenticated request, url: ${req.url}, header: ${header ? 'malformed' : 'absent'}`)
      return res.status(401).json({ error: 'Missing or invalid Authorization header' })
    }

    // 4. Verify token — signature and expiry. A 401 on a request that carried a token is what
    // sends the browser back through sign-in.
    const [, token] = header.split(' ')

    // 3b. A Sapilon-signed Studio token (RFC 0124 §6.2) opens only `x-studio` operations. Anything
    // else — wrong audience, expired, unknown key, an operation it may not reach — is a plain 401,
    // never a fall-through to the session path.
    if (isStudioToken(token)) {
      const principal =
        operation['x-studio'] === true
          ? verifyStudioToken(token, config.studio?.publicKeys ?? {}, config.studio?.audience ?? '')
          : null
      if (!principal) {
        logger.debug(`Invalid Studio token, url: ${req.url}`)
        return res.status(401).json({ error: 'Invalid or expired token' })
      }
      req.studio = principal
      return next()
    }

    const session = verifySessionToken(token, jwtSecret)
    if (!session) {
      logger.debug(`Invalid or expired token, url: ${req.url}`)
      return res.status(401).json({ error: 'Invalid or expired token' })
    }
    req.user = { ...session, roles: sessionRoles(session.roles, session.acc) }

    // 5. Role-based check
    const requiredRoles = operation['x-roles'] || []
    if (requiredRoles.length > 0) {
      if (!req.user.roles || !req.user.roles.some((role: string) => requiredRoles.includes(role))) {
        return res.status(403).json({ error: 'Forbidden: insufficient role' })
      }
    }

    // 6. Access check (RFC 0112): `x-access` is decided against the database, never the token.
    const required = operation['x-access']
    if (required) {
      const resource = interpolate(required.resource, found.pathParams)
      let allowed = false
      try {
        allowed = isAccessEnabled() && (await canAccount(session.acc, required.action, resource))
      } catch (error) {
        return next(error) // express 4 does not catch a rejected async middleware
      }
      if (!allowed) {
        return res.status(403).json({ error: 'Forbidden', action: required.action, resource })
      }
    }

    next()
  }
}

/** Fills `{param}` placeholders from the matched path params; a missing one stays visibly unfilled and so matches nothing. */
function interpolate(template: string, params: Record<string, unknown>): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => (name in params ? String(params[name]) : `{${name}}`))
}

/**
 * The token's own roles plus `staff` for an account on `config.auth.staffAccountIds`. Decided per
 * request rather than baked into the token, so taking someone off the list takes effect at once.
 */
export function sessionRoles(tokenRoles: string[] | undefined, accountId: string | undefined): string[] {
  const roles = new Set(tokenRoles ?? [])
  if (accountId && (config.auth?.staffAccountIds ?? []).includes(accountId)) roles.add('staff')
  return [...roles]
}
