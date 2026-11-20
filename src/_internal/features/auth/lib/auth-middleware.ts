import { logger } from '@/app'
import { config } from '@/config'
import { canAccount, isAccessEnabled } from '@internal/features/access'
import { validateAccessOperations } from '@internal/features/access/lib/validate-operations'
import { isServiceOn, serviceName } from '@internal/features/services'
import { reportServiceOff } from '@internal/app/monitor-reporter'
import { createOperationMatcher, type OperationMatch } from '@internal/utils/openapi-matchers'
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

    // 1b. A service that is off answers 409 before anything else (RFC 0127 §6.4) — the web app and
    // the agent see why, instead of a bare 404.
    const service = operation['x-service']
    if (service && !isServiceOn(service)) {
      reportServiceOff(service, `${req.method} ${found.apiPath}`)
      return res.status(409).json({
        code: 'service_off',
        service,
        message: `${serviceName(service)} is off for this project. Ask the user to turn it on with request_service.`,
      })
    }

    // 2. Check if auth is required: only when `security` lists bearerAuth.
    if (!(operation.security ?? []).some((s) => s.bearerAuth)) return next()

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
      const principal = studioPrincipal(token, operation)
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
    req.user = { ...session, roles: await sessionRoles(session.roles, session.acc, session.email) }

    // 5. Role-based check
    if (!hasRequiredRole(req.user.roles, operation['x-roles'])) {
      return res.status(403).json({ error: 'Forbidden: insufficient role' })
    }

    // 6. Access check (RFC 0112): `x-access` is decided against the database, never the token.
    let refused: { action: string; resource: string } | null
    try {
      refused = await accessRefusal(found, session.acc)
    } catch (error) {
      return next(error) // express 4 does not catch a rejected async middleware
    }
    if (refused) return res.status(403).json({ error: 'Forbidden', ...refused })

    next()
  }
}

/** The Studio principal, only on an `x-studio` operation; null for anything it may not open. */
function studioPrincipal(token: string, operation: OperationMatch['operation']) {
  if (operation['x-studio'] !== true) return null
  return verifyStudioToken(token, config.studio?.publicKeys ?? {}, config.studio?.audience ?? '')
}

/** True when the operation names no `x-roles`, or the caller has one of them. */
function hasRequiredRole(roles: string[] | undefined, required: string[] | undefined): boolean {
  if (!required?.length) return true
  return Boolean(roles?.some((role) => required.includes(role)))
}

/** The action and resource an `x-access` operation refuses this account, or null when allowed. */
async function accessRefusal(found: OperationMatch, accountId: string | undefined) {
  const required = found.operation['x-access']
  if (!required) return null
  const resource = interpolate(required.resource, found.pathParams)
  const allowed = isAccessEnabled() && (await canAccount(accountId, required.action, resource))
  return allowed ? null : { action: required.action, resource }
}

/** Fills `{param}` placeholders from the matched path params; a missing one stays visibly unfilled and so matches nothing. */
function interpolate(template: string, params: Record<string, unknown>): string {
  return template.replace(/\{([^{}]+)\}/g, (_, name: string) => (name in params ? String(params[name]) : `{${name}}`))
}

/**
 * The token's own roles plus `staff` for an account on `config.auth.staffAccountIds`. Decided per
 * request rather than baked into the token, so taking someone off the list takes effect at once.
 * `config.auth.staffGuard`, when set, must also agree; one that answers false or fails withholds
 * the role, and the person carries on as an ordinary account.
 */
export async function sessionRoles(
  tokenRoles: string[] | undefined,
  accountId: string | undefined,
  email = ''
): Promise<string[]> {
  const roles = new Set(tokenRoles ?? [])
  if (accountId && (config.auth?.staffAccountIds ?? []).includes(accountId) && (await staffAllowed(accountId, email)))
    roles.add('staff')
  return [...roles]
}

async function staffAllowed(acc: string, email: string): Promise<boolean> {
  const guard = config.auth?.staffGuard
  if (!guard) return true
  try {
    return await guard({ acc, email })
  } catch (error) {
    logger.warn(`Staff role withheld: the staff check failed (${String(error)})`)
    return false
  }
}
