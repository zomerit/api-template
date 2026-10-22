/**
 * A failure of the integrations gateway itself (not of the provider): the code says what to do.
 * `integration_not_connected` / `integration_expired` → tell the user to connect or reconnect it on
 * the Integrations page; `integration_request_not_allowed` → the message names the closest allowed
 * request, fix the code; `rate_limited` → retry after `retryAfterSeconds`;
 * `integration_consent_required` → the person connected without a scope the request needs — ask them
 * to connect again with it, or send a tenant admin `adminConsentUrl` when there is one.
 */
export class IntegrationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
    readonly retryAfterSeconds?: number,
    readonly adminConsentUrl?: string
  ) {
    super(message)
    this.name = 'IntegrationError'
  }
}
