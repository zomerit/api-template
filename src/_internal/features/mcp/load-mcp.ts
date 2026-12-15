import { requireService } from '@internal/features/services'
import { defineMcp, type McpDefinition } from './declare'
import { OAuthError } from './errors'

// RFC 0153 §7 — the app's `src/mcp.ts`, loaded once. tsup stubs the module (`mcp = null`) for an app
// without one, and a tsx run without the file lands in the catch.

let override: { definition: McpDefinition | null } | null = null
let loaded: Promise<McpDefinition | null> | null = null

async function appMcp(): Promise<McpDefinition | null> {
  if (override) return override.definition
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment -- the module is the app's, and optional
    // @ts-ignore -- resolves in projects that have src/mcp.ts; the build stubs it elsewhere
    const mod = (await import('@/mcp')) as { mcp?: unknown }
    if (!mod.mcp) return null
    // Checked again here as well as in `defineMcp`, so a hand-built object can't skip the checks.
    return defineMcp(mod.mcp as McpDefinition)
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || /Cannot find module/.test(String(error)))
      return null
    throw error
  }
}

export function loadMcp(): Promise<McpDefinition | null> {
  loaded ??= appMcp().catch((error) => {
    loaded = null
    throw error
  })
  return loaded
}

/** The declaration, or an OAuth `temporarily_unavailable` when the app declares no tools yet. */
export async function requireMcp(where: string): Promise<McpDefinition> {
  requireService('mcp', where)
  const definition = await loadMcp()
  if (!definition) {
    throw new OAuthError('temporarily_unavailable', 'This app has no AI connector tools yet (src/mcp.ts).', 503)
  }
  return definition
}

/** Test seam: serve this declaration instead of `src/mcp.ts` (null = none). Undefined forgets it. */
export function setMcpForTests(definition: McpDefinition | null | undefined): void {
  override = definition === undefined ? null : { definition }
  loaded = null
}
