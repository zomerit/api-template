/** `src/mcp.ts` declares something the platform can't serve; the message names it (RFC 0153 §7). */
export class McpConfigError extends Error {
  constructor(message: string) {
    super(`src/mcp.ts: ${message}`)
    this.name = 'McpConfigError'
  }
}

/**
 * An OAuth refusal in the shape RFC 6749 §5.2 gives it: `error` is one of OAuth's codes, and
 * `description` is a sentence for the developer of the client.
 */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400
  ) {
    super(`${error}: ${description}`)
    this.name = 'OAuthError'
  }

  toJSON() {
    return { error: this.error, error_description: this.description }
  }
}
