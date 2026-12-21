import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ai } from '../ai'
import { reportServiceOff } from '../../app/monitor-reporter'
import { ServiceOffError, ServicesConfigError } from './errors'

// `api/src/services.json` — the services this app uses (RFC 0127). Zomerit is its only writer.
// Absent file → legacy mode: Files and Notifications count as on, AI is on when configured.

export type ServiceKey = 'files' | 'notifications' | 'email' | 'ai' | 'jobs' | 'live' | 'search' | 'mcp'
/** Catalog order — a service after the ones it requires (search needs ai and jobs). */
export const SERVICE_KEYS: readonly ServiceKey[] = [
  'files',
  'notifications',
  'email',
  'ai',
  'jobs',
  'live',
  'search',
  'mcp',
]

declare const __SERVICES_JSON__: string
declare const __MCP_DECLARED__: boolean

/** Whether the app has `src/mcp.ts`: baked by tsup on a server, read from disk under tsx. */
function mcpDeclared(): boolean {
  try {
    return __MCP_DECLARED__
  } catch {
    return existsSync(resolve('src/mcp.ts'))
  }
}

/**
 * `src/services.json` as tsup baked it into the bundle (`''` when the app had none). `undefined`
 * under tsx (dev, tests), where the identifier is not defined and the file is read instead.
 */
function bakedServices(): string | undefined {
  try {
    return __SERVICES_JSON__
  } catch {
    return undefined
  }
}

export function parseServices(raw: unknown): ServiceKey[] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ServicesConfigError('must be an object like { "services": ["files"] }')
  }
  const list = (raw as { services?: unknown }).services
  if (!Array.isArray(list)) throw new ServicesConfigError('/services must be an array')
  const seen = new Set<string>()
  for (const entry of list) {
    if (typeof entry !== 'string' || !(SERVICE_KEYS as readonly string[]).includes(entry)) {
      throw new ServicesConfigError(`/services has an unknown service ${JSON.stringify(entry)}`)
    }
    if (seen.has(entry)) throw new ServicesConfigError(`/services lists "${entry}" twice`)
    seen.add(entry)
  }
  return list as ServiceKey[]
}

/** `null` = legacy mode: the project has no services.json. */
export function loadServices(path?: string): ServiceKey[] | null {
  const baked = path === undefined ? bakedServices() : undefined
  let text: string
  if (baked !== undefined) {
    if (!baked) return null
    text = baked
  } else {
    const file = resolve(path ?? 'src/services.json')
    if (!existsSync(file)) return null
    text = readFileSync(file, 'utf8')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new ServicesConfigError(`is not valid JSON (${(error as Error).message})`)
  }
  return parseServices(raw)
}

let loaded: { services: ServiceKey[] | null } | undefined

function current(): ServiceKey[] | null {
  loaded ??= { services: loadServices() }
  return loaded.services
}

/** Test seam: forget the cached file (or pin the list). */
export function resetServices(services?: ServiceKey[] | null): void {
  loaded = services === undefined ? undefined : { services }
}

export function isLegacyServices(): boolean {
  return current() === null
}

export function isServiceOn(key: ServiceKey): boolean {
  const services = current()
  if (services) return services.includes(key)
  if (key === 'files' || key === 'notifications') return true
  if (key === 'ai') return ai.isConfigured()
  // RFC 0153 §17 — a legacy app (Zomerit's own api) serves AI connectors once it declares tools.
  if (key === 'mcp') return mcpDeclared()
  return false
}

/** The services that are on, in catalog order (legacy answers included). */
export function activeServices(): ServiceKey[] {
  return SERVICE_KEYS.filter(isServiceOn)
}

/** Throws ServiceOffError, and reports it to Monitor, when the service is off. */
export function requireService(key: ServiceKey, where: string): void {
  if (isServiceOn(key)) return
  reportServiceOff(key, where)
  throw new ServiceOffError(key, where)
}
