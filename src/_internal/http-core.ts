import { HttpStatus } from './http-status-codes'

export type HttpRequest = {
  path: string
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS' | 'HEAD'
  query: any
  headers: any
  user: UserSession
}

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
