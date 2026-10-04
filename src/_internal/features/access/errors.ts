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
