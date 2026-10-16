/** A channel name, pattern or payload the plugin can't accept (RFC 0134 §5). A code mistake: it throws. */
export class LiveError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LiveError'
  }
}
