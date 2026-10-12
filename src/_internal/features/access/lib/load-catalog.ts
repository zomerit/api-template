import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Catalog, Pair } from './evaluate'

// `api/src/access.json` — the app's access vocabulary and declared roles (RFC 0112 §7). Absent
// file → the plugin is inert (`loadAccess` returns null). The JSON Schema beside this feature
// (`access.schema.json`) is for editors; the rules here are what the api enforces at boot.

export type ActionDecl = { label?: string; implies?: string[] }
export type ResourceDecl = { label?: string; actions: string[]; records?: boolean }
export type PermissionDecl = { label: string; description?: string; grants: Pair[] }
export type StatementDecl = { permission: string } | Pair
export type RoleDecl = {
  name: string
  description?: string
  includes?: string[]
  allow?: StatementDecl[]
  deny?: StatementDecl[]
}
export type AccessDeclaration = {
  actions: Record<string, ActionDecl>
  resources: Record<string, ResourceDecl>
  permissions: Record<string, PermissionDecl>
  roles: Record<string, RoleDecl>
  defaultRole: string
}

export class AccessConfigError extends Error {
  constructor(
    message: string,
    /** JSON pointer into access.json, e.g. `/roles/finance/allow/0`. */
    public readonly pointer: string
  ) {
    super(`access.json ${pointer || '/'}: ${message}`)
    this.name = 'AccessConfigError'
  }
}

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

const DEFAULT_ACTIONS: Record<string, ActionDecl> = {
  view: { label: 'View' },
  edit: { label: 'Edit', implies: ['view'] },
  run: { label: 'Run', implies: ['view'] },
  delete: { label: 'Delete', implies: ['edit'] },
}

/** Who may manage access (RFC 0112 §13 Q4): `edit` on this resource. */
export const ACCESS_RESOURCE = 'access'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const pointer = (...parts: (string | number)[]) => parts.map((part) => `/${part}`).join('')

declare const __ACCESS_JSON__: string

/**
 * `src/access.json` as tsup baked it into the bundle (`''` when the app had none) — a deployed
 * server ships only `dist/`, so the file on disk is never there. `undefined` under tsx (dev, tests),
 * where the identifier is not defined and the file is read instead.
 */
function bakedAccess(): string | undefined {
  try {
    return __ACCESS_JSON__
  } catch {
    return undefined
  }
}

export function loadAccess(path?: string): AccessDeclaration | null {
  const baked = path === undefined ? bakedAccess() : undefined
  let text: string
  if (baked !== undefined) {
    if (!baked) return null
    text = baked
  } else {
    const file = resolve(path ?? 'src/access.json')
    if (!existsSync(file)) return null
    text = readFileSync(file, 'utf8')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new AccessConfigError(`is not valid JSON (${(error as Error).message})`, '')
  }
  return parseAccess(raw)
}

/** Validates a parsed access.json, adds the built-ins, and returns the declaration. Throws {@link AccessConfigError}. */
export function parseAccess(raw: unknown): AccessDeclaration {
  if (!isObject(raw)) throw new AccessConfigError('must be a JSON object', '')

  const section = (key: string): Record<string, unknown> => {
    const value = raw[key] ?? {}
    if (!isObject(value)) throw new AccessConfigError('must be an object', pointer(key))
    return value
  }
  const keysOf = (key: string, value: Record<string, unknown>) => {
    for (const k of Object.keys(value)) {
      if (!KEBAB.test(k))
        throw new AccessConfigError(`"${k}" must be kebab-case (lowercase letters, digits, hyphens)`, pointer(key, k))
    }
  }

  // Actions — defaults first, then the file's.
  const actions: Record<string, ActionDecl> = { ...DEFAULT_ACTIONS }
  const rawActions = section('actions')
  keysOf('actions', rawActions)
  for (const [key, value] of Object.entries(rawActions)) {
    if (!isObject(value)) throw new AccessConfigError('must be an object', pointer('actions', key))
    actions[key] = { ...(actions[key] ?? {}), ...(value as ActionDecl) }
  }
  for (const [key, decl] of Object.entries(actions)) {
    for (const [i, target] of (decl.implies ?? []).entries()) {
      if (!actions[target])
        throw new AccessConfigError(`implies undeclared action "${target}"`, pointer('actions', key, 'implies', i))
    }
  }
  for (const key of Object.keys(actions)) {
    const stack = new Set<string>()
    const visit = (action: string) => {
      if (stack.has(action))
        throw new AccessConfigError(`implication cycle through "${action}"`, pointer('actions', key, 'implies'))
      stack.add(action)
      for (const next of actions[action].implies ?? []) visit(next)
      stack.delete(action)
    }
    visit(key)
  }

  // Resources — plus the built-in `access` resource.
  const resources: Record<string, ResourceDecl> = {}
  const rawResources = section('resources')
  keysOf('resources', rawResources)
  for (const [key, value] of Object.entries(rawResources)) {
    if (!isObject(value) || !Array.isArray(value.actions) || value.actions.length === 0) {
      throw new AccessConfigError('needs an "actions" list', pointer('resources', key))
    }
    for (const [i, action] of (value.actions as unknown[]).entries()) {
      if (typeof action !== 'string' || !actions[action]) {
        throw new AccessConfigError(
          `names undeclared action "${String(action)}"`,
          pointer('resources', key, 'actions', i)
        )
      }
    }
    resources[key] = value as unknown as ResourceDecl
  }
  resources[ACCESS_RESOURCE] ??= { label: 'Who can manage access', actions: ['view', 'edit'] }

  const checkPair = (value: unknown, at: string): Pair => {
    if (!isObject(value) || typeof value.action !== 'string' || typeof value.resource !== 'string') {
      throw new AccessConfigError('needs "action" and "resource"', at)
    }
    const { action, resource } = value as Pair
    const type = resource.split('/')[0]
    if (resource !== '*') {
      if (!resources[type])
        throw new AccessConfigError(`resource "${resource}" has undeclared type "${type}"`, `${at}/resource`)
      if (/^\*|\*.+|.\*$/.test(resource.replace(/\/\*$/, ''))) {
        throw new AccessConfigError(`"*" may only be the last segment of "${resource}"`, `${at}/resource`)
      }
    }
    if (action !== '*') {
      if (!actions[action]) throw new AccessConfigError(`undeclared action "${action}"`, `${at}/action`)
      if (resource !== '*' && !resources[type].actions.includes(action)) {
        throw new AccessConfigError(`action "${action}" is not listed on resource "${type}"`, `${at}/action`)
      }
    }
    return { action, resource }
  }

  // Permissions.
  const permissions: Record<string, PermissionDecl> = {}
  const rawPermissions = section('permissions')
  keysOf('permissions', rawPermissions)
  for (const [key, value] of Object.entries(rawPermissions)) {
    if (
      !isObject(value) ||
      typeof value.label !== 'string' ||
      !Array.isArray(value.grants) ||
      value.grants.length === 0
    ) {
      throw new AccessConfigError('needs "label" and a non-empty "grants" list', pointer('permissions', key))
    }
    const grants = (value.grants as unknown[]).map((grant, i) =>
      checkPair(grant, pointer('permissions', key, 'grants', i))
    )
    permissions[key] = { label: value.label, description: value.description as string | undefined, grants }
  }

  // Roles — plus the built-ins.
  const roles: Record<string, RoleDecl> = {}
  const rawRoles = section('roles')
  keysOf('roles', rawRoles)
  for (const [key, value] of Object.entries(rawRoles)) {
    if (!isObject(value) || typeof value.name !== 'string') {
      throw new AccessConfigError('needs a "name"', pointer('roles', key))
    }
    roles[key] = value as unknown as RoleDecl
  }
  roles.admin ??= { name: 'Admin' }
  roles.user ??= { name: 'User' }

  for (const [key, role] of Object.entries(roles)) {
    if (key === 'admin' && (role.allow?.length || role.deny?.length)) {
      throw new AccessConfigError('"admin" is built in and cannot carry statements', pointer('roles', key))
    }
    for (const [i, includes] of (role.includes ?? []).entries()) {
      if (!roles[includes])
        throw new AccessConfigError(`includes undeclared role "${includes}"`, pointer('roles', key, 'includes', i))
    }
    for (const effect of ['allow', 'deny'] as const) {
      const list = role[effect]
      if (list === undefined) continue
      if (!Array.isArray(list)) throw new AccessConfigError('must be a list', pointer('roles', key, effect))
      list.forEach((statement, i) => {
        const at = pointer('roles', key, effect, i)
        if (isObject(statement) && 'permission' in statement) {
          if (typeof statement.permission !== 'string' || !permissions[statement.permission]) {
            throw new AccessConfigError(`undeclared permission "${String(statement.permission)}"`, `${at}/permission`)
          }
        } else {
          checkPair(statement, at)
        }
      })
    }
  }
  for (const key of Object.keys(roles)) {
    const stack = new Set<string>()
    const visit = (role: string) => {
      if (stack.has(role))
        throw new AccessConfigError(`role include cycle through "${role}"`, pointer('roles', key, 'includes'))
      stack.add(role)
      for (const next of roles[role].includes ?? []) visit(next)
      stack.delete(role)
    }
    visit(key)
  }

  const defaultRole = (raw.defaultRole ?? 'user') as string
  if (typeof defaultRole !== 'string' || !roles[defaultRole]) {
    throw new AccessConfigError(`names undeclared role "${String(defaultRole)}"`, '/defaultRole')
  }
  if (defaultRole === 'admin')
    throw new AccessConfigError('new accounts cannot join "admin" by default', '/defaultRole')

  return { actions, resources, permissions, roles, defaultRole }
}

/** The slice `evaluate.compile` needs. */
export function toCatalog(declaration: AccessDeclaration): Catalog {
  return {
    actions: Object.fromEntries(
      Object.entries(declaration.actions).map(([key, decl]) => [key, { implies: decl.implies }])
    ),
    permissions: Object.fromEntries(
      Object.entries(declaration.permissions).map(([key, decl]) => [key, { grants: decl.grants }])
    ),
  }
}
