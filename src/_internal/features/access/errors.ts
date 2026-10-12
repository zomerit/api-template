/** Thrown by `requireAccess`; the router answers it with a 403 and the action/resource. */
export class AccessDeniedError extends Error {
  readonly status = 403
  constructor(
    readonly action: string,
    readonly resource: string
  ) {
    super('Forbidden')
    this.name = 'AccessDeniedError'
  }
}

/** Thrown when sign-in or refresh meets a suspended account (RFC 0124 §8.3); the routes answer 403. */
export class AccountSuspendedError extends Error {
  readonly status = 403
  constructor() {
    super('This account is suspended')
    this.name = 'AccountSuspendedError'
  }
}
