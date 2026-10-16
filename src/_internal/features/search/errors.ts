/** A collection or query the plugin can't accept (RFC 0136 §5). */
export class SearchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SearchError'
  }
}
