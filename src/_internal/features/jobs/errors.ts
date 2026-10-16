/** A job list or a `run()` call the plugin can't accept (RFC 0133 §5). The message names the fix. */
export class JobsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JobsError'
  }
}
