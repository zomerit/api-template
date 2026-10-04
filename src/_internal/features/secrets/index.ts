/**
 * The Secrets plugin — the way an app reads a key for a system outside the Integrations catalog
 * (a weather API, a payment gateway nobody has catalogued). The owner adds the value on the
 * Secrets page; the platform delivers it per environment. See README.md.
 *
 *   secrets.get('OPENWEATHER_API_KEY')   the value, or throws SecretMissingError
 *   secrets.has('OPENWEATHER_API_KEY')   degrade gracefully
 */
import { config } from '@/config'

const ENVIRONMENT_NAME: Record<string, string> = { prod: 'Live', stage: 'Rehearsal', dev: 'the Build Server' }

export class SecretMissingError extends Error {
  constructor(
    readonly secretName: string,
    readonly environment: string
  ) {
    super(
      `${secretName} isn't set for ${environment}. Ask the owner to add it on the Secrets page (Explorer → Services → Secrets).`
    )
    this.name = 'SecretMissingError'
  }
}

let testValues: Record<string, string> | undefined

/** Test runs only (NODE_ENV=test): replaces what `get`/`has` see. Pass `undefined` to restore. */
export function setSecretsForTests(values: Record<string, string> | undefined): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setSecretsForTests is for test runs only')
  testValues = values
}

function lookup(name: string): string | undefined {
  if (testValues) return testValues[name]
  return config.secrets?.[name] ?? process.env[name]
}

function environmentName(): string {
  return ENVIRONMENT_NAME[config.env] ?? 'this checkout'
}

export const secrets = {
  get(name: string): string {
    const value = lookup(name)
    if (value === undefined || value === '') throw new SecretMissingError(name, environmentName())
    return value
  },
  has(name: string): boolean {
    const value = lookup(name)
    return value !== undefined && value !== ''
  },
}
