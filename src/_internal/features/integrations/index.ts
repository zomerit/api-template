/**
 * The Integrations plugin — the only supported way for a generated app to use a company's other
 * systems (Slack, Stripe, Google Calendar, Telegram, …) that the owner connected on the
 * Integrations page. See README.md for when and how.
 *
 *   integrations.request(key, { method, path, query?, headers?, body? })   call the provider's API
 *   integrations.isConnected(key)                                           degrade gracefully
 *   integrations.on(key, eventType, handler)                                receive the provider's events
 */
import { isConnected, request } from './client'
import { on } from './events'

export const integrations = { request, isConnected, on }

export { IntegrationError } from './errors'
export { registerIntegrationEventsRoute } from './events'
export type { IntegrationRequest, IntegrationResponse } from './client'
export type { EventHandler, IntegrationEvent } from './events'
