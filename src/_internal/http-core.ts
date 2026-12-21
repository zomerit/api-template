import { HttpStatus } from './http-status-codes'

/**
 * The raw query-string bag, left deliberately loose: values are whatever the URL carried, coerced
 * per the operation's declared schema types, and handlers read them straight off (`req.query.id`).
 * The *typed* surface is `params` — the generated per-operation request type declares every path
 * and query parameter the spec documents — so reach for this only where the spec doesn't.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
export type QueryParams = any

export type HttpRequest = {
  path: string
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS' | 'HEAD'
  query: QueryParams
  headers: Record<string, string | string[] | undefined>
  user: UserSession
  /** RFC 0124 — set instead of `user` when a Zomerit-signed Studio token opened an `x-studio` operation. */
  studio?: StudioPrincipal
}

/** Zomerit's Studio, acting for one Zomerit account on one server (RFC 0124 §6.2). */
export type StudioPrincipal = { email: string; name: string; sub: string }

export type UserSession = {
  /**
   * User account identifier
   */
  acc: string
  email: string
  firstName: string
  lastName: string
  expiresAt: number
  createdAt: number
  roles?: string[]

  /**
   * User unique identifier
   */
  sub: string

  /**
   * Session identifier
   */
  sid: string
  language?: string
}

export class HttpResponse {
  public readonly __httpResponse = true
  public status: HttpStatus
  public headers?: Record<string, string>
  public body?: unknown
  public redirectUrl?: string

  constructor(
    status: HttpStatus,
    messageOrArgs:
      | string
      | {
          headers?: Record<string, string>
          body?: unknown

          /**
           * Redirects to the given URL. Set the status to 302 (TEMPORARY_REDIRECT) to perform a redirect.
           */
          redirectUrl?: string
        }
  ) {
    this.status = status

    if (typeof messageOrArgs === 'string') {
      this.body = messageOrArgs
    } else {
      this.headers = messageOrArgs.headers
      this.body = messageOrArgs.body
      this.redirectUrl = messageOrArgs.redirectUrl
    }
  }
}
