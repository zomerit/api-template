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

  const actions = parseActions(section(raw, 'actions'))
  const resources = parseResources(section(raw, 'resources'), actions)
  const checkPair = pairChecker(actions, resources)
  const permissions = parsePermissions(section(raw, 'permissions'), checkPair)
  const roles = parseRoles(section(raw, 'roles'), permissions, checkPair)

  const defaultRole = (raw.defaultRole ?? 'user') as string
  if (typeof defaultRole !== 'string' || !roles[defaultRole]) {
    throw new AccessConfigError(`names undeclared role "${String(defaultRole)}"`, '/defaultRole')
  }
  if (defaultRole === 'admin')
    throw new AccessConfigError('new accounts cannot join "admin" by default', '/defaultRole')

  return { actions, resources, permissions, roles, defaultRole }
}

/** One top-level section of access.json — an object (`{}` when absent) whose keys are kebab-case. */
function section(raw: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = raw[key] ?? {}
  if (!isObject(value)) throw new AccessConfigError('must be an object', pointer(key))
  for (const k of Object.keys(value)) {
    if (!KEBAB.test(k))
      throw new AccessConfigError(`"${k}" must be kebab-case (lowercase letters, digits, hyphens)`, pointer(key, k))
  }
  return value
}

/** Throws when following `edges` from any node of `graph` comes back to a node on the path. */
function assertAcyclic<T>(
  graph: Record<string, T>,
  edges: (decl: T) => string[] | undefined,
  describe: (node: string) => string,
  at: (key: string) => string
): void {
  for (const key of Object.keys(graph)) {
    const stack = new Set<string>()
    const visit = (node: string) => {
      if (stack.has(node)) throw new AccessConfigError(describe(node), at(key))
      stack.add(node)
      for (const next of edges(graph[node]) ?? []) visit(next)
      stack.delete(node)
    }
    visit(key)
  }
}

// Actions — defaults first, then the file's.
function parseActions(rawActions: Record<string, unknown>): Record<string, ActionDecl> {
  const actions: Record<string, ActionDecl> = { ...DEFAULT_ACTIONS }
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
  assertAcyclic(
    actions,
    (decl) => decl.implies,
    (action) => `implication cycle through "${action}"`,
    (key) => pointer('actions', key, 'implies')
  )
  return actions
}

// Resources — plus the built-in `access` resource.
function parseResources(
  rawResources: Record<string, unknown>,
  actions: Record<string, ActionDecl>
): Record<string, ResourceDecl> {
  const resources: Record<string, ResourceDecl> = {}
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
  return resources
}

type CheckPair = (value: unknown, at: string) => Pair

function pairChecker(actions: Record<string, ActionDecl>, resources: Record<string, ResourceDecl>): CheckPair {
  const checkResource = (resource: string, type: string, at: string) => {
    if (!resources[type])
      throw new AccessConfigError(`resource "${resource}" has undeclared type "${type}"`, `${at}/resource`)
    if (/^\*|\*.+|.\*$/.test(resource.replace(/\/\*$/, ''))) {
      throw new AccessConfigError(`"*" may only be the last segment of "${resource}"`, `${at}/resource`)
    }
  }
  const checkAction = (action: string, resource: string, type: string, at: string) => {
    if (!actions[action]) throw new AccessConfigError(`undeclared action "${action}"`, `${at}/action`)
    if (resource !== '*' && !resources[type].actions.includes(action)) {
      throw new AccessConfigError(`action "${action}" is not listed on resource "${type}"`, `${at}/action`)
    }
  }
  return (value, at) => {
    if (!isObject(value) || typeof value.action !== 'string' || typeof value.resource !== 'string') {
      throw new AccessConfigError('needs "action" and "resource"', at)
    }
    const { action, resource } = value as Pair
    const type = resource.split('/')[0]
    if (resource !== '*') checkResource(resource, type, at)
    if (action !== '*') checkAction(action, resource, type, at)
    return { action, resource }
  }
}

function parsePermissions(
  rawPermissions: Record<string, unknown>,
  checkPair: CheckPair
): Record<string, PermissionDecl> {
  const permissions: Record<string, PermissionDecl> = {}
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
  return permissions
}

// Roles — plus the built-ins.
function parseRoles(
  rawRoles: Record<string, unknown>,
  permissions: Record<string, PermissionDecl>,
  checkPair: CheckPair
): Record<string, RoleDecl> {
  const roles: Record<string, RoleDecl> = {}
  for (const [key, value] of Object.entries(rawRoles)) {
    if (!isObject(value) || typeof value.name !== 'string') {
      throw new AccessConfigError('needs a "name"', pointer('roles', key))
    }
    roles[key] = value as unknown as RoleDecl
  }
  roles.admin ??= { name: 'Admin' }
  roles.user ??= { name: 'User' }

  for (const [key, role] of Object.entries(roles)) checkRole(key, role, roles, permissions, checkPair)
  assertAcyclic(
    roles,
    (role) => role.includes,
    (role) => `role include cycle through "${role}"`,
    (key) => pointer('roles', key, 'includes')
  )
  return roles
}

function checkRole(
  key: string,
  role: RoleDecl,
  roles: Record<string, RoleDecl>,
  permissions: Record<string, PermissionDecl>,
  checkPair: CheckPair
): void {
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
