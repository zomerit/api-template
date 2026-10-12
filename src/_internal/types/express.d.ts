import type { StudioPrincipal, UserSession } from '../http-core'
import type { OperationMatch } from '../utils/openapi-matchers'

/**
 * What the framework hangs off an Express request. `@types/express-jwt` already declares
 * `Request.user?: Express.User` with `User` as an empty interface — merging our session shape
 * into `User` types every `req.user` read without a cast, and `operationMatch` carries the
 * OpenAPI operation the auth middleware resolved so the router downstream doesn't match twice.
 */
declare global {
  namespace Express {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- merges into the empty `User` declared by @types/express-jwt
    interface User extends UserSession {}

    interface Request {
      operationMatch?: OperationMatch
      /** RFC 0124 — the Studio principal of a verified Sapilon-signed token. */
      studio?: StudioPrincipal
    }
  }
}
