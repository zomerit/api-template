export type EmailErrorCode =
  | 'invalid_address'
  | 'too_many_recipients'
  | 'content_too_large'
  | 'daily_limit_reached'
  | 'sending_paused'
  | 'email_unavailable'

/** What `sendEmail` throws (RFC 0132 §5). The message is fit to show; the code is what to branch on. */
export class EmailError extends Error {
  constructor(
    readonly code: EmailErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'EmailError'
  }
}
