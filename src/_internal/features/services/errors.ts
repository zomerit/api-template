import type { ServiceKey } from './load-services'

const NAMES: Record<ServiceKey, string> = {
  files: 'Files',
  notifications: 'Notifications',
  email: 'Email',
  ai: 'AI',
  jobs: 'Background jobs',
  live: 'Live updates',
  search: 'AI search',
  mcp: 'AI connectors',
}

export const serviceName = (key: ServiceKey): string => NAMES[key]

/**
 * Thrown when code uses a service the project hasn't turned on (RFC 0127 §6.4). The message is
 * written for the agent: it names the fix. Routes answer 409 with the same `service_off` code.
 */
export class ServiceOffError extends Error {
  readonly code = 'service_off'
  readonly status = 409

  constructor(
    readonly service: ServiceKey,
    where: string
  ) {
    super(
      `${serviceName(service)} is off for this project, so ${where} can't run. Ask the user to turn it on with request_service, or remove this call.`
    )
    this.name = 'ServiceOffError'
  }
}

export class ServicesConfigError extends Error {
  constructor(message: string) {
    super(`services.json ${message}`)
    this.name = 'ServicesConfigError'
  }
}
