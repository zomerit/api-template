import { logger } from '@/app'
import { UserSession } from '@/generated'
import { createOperationMatcher } from '@internal/utils/openapi-matchers'
import { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken' // or your own auth logic
import { OpenAPI } from 'openapi-types'

export function authMiddleware(openapi: OpenAPI.Document, jwtSecret: string) {
  // Matchers are precompiled once; the per-request match is stashed on `req`
  // so the OpenAPI router downstream doesn't have to resolve the path again.
  const findOperation = createOperationMatcher(openapi)

  return (req: Request & { user?: any }, res: Response, next: NextFunction) => {
    const found = findOperation(req.method, req.path)
    // 1. If not defined in spec, skip
    if (!found) return next()
    ;(req as any).operationMatch = found
    const operation = found.operation

    // 2. Check if auth is required
    // - If security is undefined or empty array, auth is not required
    // - If security contains bearerAuth, auth is required
    const security = operation.security
    if (!security || security.length === 0) {
      return next() // No security required for this route
    }
    const requiresAuth = security.some((s: any) => s.bearerAuth)
    if (!requiresAuth) {
      return next() // This route doesn't require bearerAuth
    }

    // 3. Validate Bearer token
    const header = req.headers.authorization
    if (!header?.startsWith('Bearer ')) {
      logger.warn('Missing or invalid Authorization header, url: ' + req.url + ', header: ' + header)
      return res.status(401).json({ error: 'Missing or invalid Authorization header' })
    }

    // 4. Verify token
    const [, token] = header.split(' ')
    try {
      req.user = jwt.verify(token, jwtSecret) as UserSession
    } catch {
      logger.warn('Invalid token:' + token)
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
