// The access evaluator (RFC 0112 §6). Pure — no imports beyond types — because the api and the
// web compile this identical file (the web copy is propagated by `prepare-templates`, never
// edited). Default deny; any matching deny wins; otherwise any matching allow; otherwise deny.

export type Effect = 'allow' | 'deny'
/** `resource` is a path (`report`, `report/42`, `admin-panel/*`) or `*`; `action` may be `*`. */
export type Pair = { action: string; resource: string }
export type EffectivePair = Pair & { effect: Effect; /** The permission it came from, when it did. */ via?: string }
export type Compiled = { allow: EffectivePair[]; deny: EffectivePair[] }

export type Catalog = {
  actions: Record<string, { implies?: string[] }>
  permissions: Record<string, { grants: Pair[] }>
}
export type RawStatement = { effect: Effect } & ({ permission: string } | Pair)

/** What a list endpoint may show: everything, nothing, these ids, or everything but these ids. */
export type AllowedIds = 'all' | 'none' | string[] | { allExcept: string[] }

/** Every action reachable through `implies`, transitively, excluding the action itself. */
function closure(start: string, next: (action: string) => string[]): string[] {
  const seen = new Set<string>()
  const queue = [start]
  while (queue.length > 0) {
    for (const reached of next(queue.pop()!)) {
      if (reached !== start && !seen.has(reached)) {
        seen.add(reached)
        queue.push(reached)
      }
    }
  }
  return [...seen]
}

/**
 * Expands permissions and implication: allow flows down (`allow edit` also allows `view`), deny
 * flows up (`deny view` also denies everything that implies `view`) — RFC 0112 §5.4.
 */
export function compile(statements: RawStatement[], catalog: Catalog): Compiled {
  const implies = (action: string) => catalog.actions[action]?.implies ?? []
  const impliedBy = (action: string) =>
    Object.keys(catalog.actions).filter((candidate) => implies(candidate).includes(action))

  const out: Compiled = { allow: [], deny: [] }
  for (const statement of statements) {
    const pairs: (Pair & { via?: string })[] =
      'permission' in statement
        ? (catalog.permissions[statement.permission]?.grants ?? []).map((grant) => ({
            ...grant,
            via: (statement as { permission: string }).permission,
          }))
        : [{ action: statement.action, resource: statement.resource }]

    for (const pair of pairs) {
      const actions =
        pair.action === '*'
          ? ['*']
          : [pair.action, ...closure(pair.action, statement.effect === 'allow' ? implies : impliedBy)]
      for (const action of actions) {
        out[statement.effect].push({ action, resource: pair.resource, effect: statement.effect, via: pair.via })
      }
    }
  }
  return out
}

/**
 * Does a statement's resource pattern cover `resource`? `*` covers everything; `a/*` covers
 * anything below `a` but not `a`; a plain `a` covers `a` and everything below it, so a grant on a
 * type is a grant on every record of it (RFC 0112 §5.3).
 */
export function matchResource(pattern: string, resource: string): boolean {
  if (pattern === '*') return true
  if (pattern.endsWith('/*')) return resource.startsWith(pattern.slice(0, -1))
  return resource === pattern || resource.startsWith(`${pattern}/`)
}

const matches = (pair: Pair, action: string, resource: string) =>
  (pair.action === '*' || pair.action === action) && matchResource(pair.resource, resource)

/** RFC 0112 §6.2 — any matching deny → false; any matching allow → true; else false. */
export function decide(compiled: Compiled, action: string, resource: string): boolean {
  return explain(compiled, action, resource).decision
}

/** The decision and the statement that made it — what Check access shows (RFC 0112 §8). */
export function explain(
  compiled: Compiled,
  action: string,
  resource: string
): { decision: boolean; by?: EffectivePair } {
  const deny = compiled.deny.find((pair) => matches(pair, action, resource))
  if (deny) return { decision: false, by: deny }
  const allow = compiled.allow.find((pair) => matches(pair, action, resource))
  if (allow) return { decision: true, by: allow }
  return { decision: false }
}

/** A pattern that reaches every record of `type` — `report` and `report/*` are equivalent for records (§5.3). */
const coversType = (pattern: string, type: string) => matchResource(pattern, type) || pattern === `${type}/*`

/** `id` when `resource` names exactly one record directly under `type`, else null. */
function recordId(resource: string, type: string): string | null {
  if (!resource.startsWith(`${type}/`)) return null
  const rest = resource.slice(type.length + 1)
  return rest && rest !== '*' && !rest.includes('/') ? rest : null
}

/** RFC 0112 §6.4 — which records of `type` the action reaches, explicit denies removed. */
export function allowedIds(compiled: Compiled, action: string, type: string): AllowedIds {
  const reach = (pairs: EffectivePair[]) => pairs.filter((pair) => pair.action === '*' || pair.action === action)

  // A deny on the whole type (or on everything) leaves nothing, whatever else allows.
  const deniedRecords: string[] = []
  for (const pair of reach(compiled.deny)) {
    if (coversType(pair.resource, type)) return 'none'
    const id = recordId(pair.resource, type)
    if (id) deniedRecords.push(id)
  }

  const allowed = reach(compiled.allow)
  if (allowed.some((pair) => coversType(pair.resource, type))) {
    return deniedRecords.length > 0 ? { allExcept: deniedRecords } : 'all'
  }

  const ids = new Set<string>()
  for (const pair of allowed) {
    const id = recordId(pair.resource, type)
    if (id && !deniedRecords.includes(id)) ids.add(id)
  }
  return ids.size > 0 ? [...ids] : 'none'
}
