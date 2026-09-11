import { logger } from '@/app'
import { UserSession } from '@/generated'
import { createOperationMatcher } from '@internal/utils/openapi-matchers'
import { NextFunction, Request, RequestHandler, Response } from 'express'
import jwt from 'jsonwebtoken' // or your own auth logic
import { OpenAPI } from 'openapi-types'

export function authMiddleware(openapi: OpenAPI.Document, jwtSecret: string): RequestHandler {
  // Matchers are precompiled once; the per-request match is stashed on `req`
  // so the OpenAPI router downstream doesn't have to resolve the path again.
  const findOperation = createOperationMatcher(openapi)

  return (req: Request, res: Response, next: NextFunction) => {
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

    // 4. Verify token
    const [, token] = header.split(' ')
    try {
      req.user = jwt.verify(token, jwtSecret) as UserSession
    } catch {
      logger.warn(`Invalid token, url: ${req.url}`)
      return res.status(401).json({ error: 'Invalid token' })
    }

    // 5. Role-based check
    const requiredRoles = operation['x-roles'] || []
    if (requiredRoles.length > 0) {
      if (!req.user.roles || !req.user.roles.some((role: string) => requiredRoles.includes(role))) {
        return res.status(403).json({ error: 'Forbidden: insufficient role' })
      }
    }

    next()
  }
}
