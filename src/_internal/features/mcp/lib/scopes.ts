import type { McpDefinition, McpScope, ToolDefinition } from '../declare'

/** The scopes a grant reaches: each granted one and everything it includes, transitively. */
export function expandScopes(granted: readonly string[], declared: readonly McpScope[]): Set<string> {
  const byName = new Map(declared.map((s) => [s.name, s]))
  const reached = new Set<string>()
  const visit = (name: string) => {
    if (reached.has(name) || !byName.has(name)) return
    reached.add(name)
    for (const included of byName.get(name)?.includes ?? []) visit(included)
  }
  for (const name of granted) visit(name)
  return reached
}

/**
 * A `scope` parameter (space-separated, RFC 6749 §3.3) against the declaration: unknown names are
 * dropped; none at all means every declared scope (RFC 0153 §10.4).
 */
export function parseRequestedScopes(param: unknown, declared: readonly McpScope[]): string[] {
  const names = new Set(declared.map((s) => s.name))
  const asked = typeof param === 'string' ? param.split(/\s+/).filter((s) => names.has(s)) : []
  const unique = [...new Set(asked)]
  return unique.length > 0 ? unique : declared.map((s) => s.name)
}

/** The tools a set of granted scopes reaches, in the declaration's order. */
export function reachableTools(definition: McpDefinition, granted: readonly string[]): ToolDefinition[] {
  const reached = expandScopes(granted, definition.scopes)
  return definition.tools.filter((tool) => reached.has(tool.scope))
}

/** Every declared scope, space-separated — what a challenge asks for. */
export function allScopes(definition: McpDefinition): string {
  return definition.scopes.map((s) => s.name).join(' ')
}
