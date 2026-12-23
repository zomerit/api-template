import type { UserSession } from '@/generated'
import type { InvokeRequest, OperationResult } from '@internal/app/invoke-operation'
import { McpConfigError } from './errors'

// RFC 0153 §7 — what a project declares in `src/mcp.ts`: its scopes and its tools.

export type McpScope = {
  /** `[a-z][a-z0-9_:-]{0,39}`, e.g. `read`. */
  name: string
  /** What the person reads on the consent page: "Read your topics". */
  label: string
  /** Scopes this one carries with it: `write` includes `read`. */
  includes?: string[]
}

export type McpConnection = {
  id: string
  kind: 'oauth' | 'personal'
  /** The client's own name (Claude), or the personal token's name. */
  clientName: string
}

export type ToolContext = {
  /** The person, as the app's handlers know them. Roles are empty: never `staff` (RFC D11). */
  session: UserSession
  scopes: string[]
  connection: McpConnection
  /** Whatever `principal()` returned for this person. */
  context: Record<string, unknown>
  /** Runs one of the app's operations as the person, behind its `x-access` and `x-roles`. */
  invoke: <T = unknown>(operationId: string, req: InvokeRequest) => Promise<OperationResult<T>>
}

export type ToolLink = { label: string; url: string }

export type ToolResult =
  | {
      /** What the model reads: a string, or anything JSON. */
      content: unknown
      /** Records, when the tool declares an `output` schema. */
      structured?: Record<string, unknown>
      /** Where the answer came from; a path is made absolute against the app's address. */
      links?: ToolLink[]
      isError?: boolean
    }
  | { error: string }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a tool's input is whatever its schema says
export type ToolDefinition<I = any> = {
  /** `[a-z][a-z0-9_]{0,63}` — what the model calls. */
  name: string
  /** What people read in their client: "Search topics". */
  title: string
  /** Two or three plain sentences for the model, with an example. */
  description: string
  /** The scope a connection needs for this tool. */
  scope: string
  /** JSON Schema of the input, `type: 'object'`. Checked before `run`. */
  input: Record<string, unknown>
  output?: Record<string, unknown>
  readOnly?: boolean
  destructive?: boolean
  idempotent?: boolean
  /** Reaches beyond the app (other people, other systems). False unless said: the specification's default is true. */
  openWorld?: boolean
  run: (input: I, ctx: ToolContext) => Promise<ToolResult>
}

/** An icon a client may show for the app or a tool (SEP-973, specification 2025-11-25). */
export type McpIcon = {
  /**
   * An absolute URL, a data URI, or a path made absolute against the app's address. Prefer a path: a
   * 2026-07-28 client is sent the icons with every answer.
   */
  src: string
  mimeType?: string
  /** Each as `WIDTHxHEIGHT`, e.g. `512x512`, or `any` for one that scales. Omitted means any size. */
  sizes?: string[]
  theme?: 'light' | 'dark'
}

export type McpDefinition = {
  /** The server's name in `server/discover`: `otopic`. */
  name: string
  /** The app's name as people know it: `Otopic`. */
  title: string
  version?: string
  /** One line about the app, for a client that lists it (SEP-973). */
  description?: string
  /** The app's page for people (SEP-973): an absolute URL, or a path on the app's address. */
  websiteUrl?: string
  /** Icons a client may show beside the app's name (SEP-973). */
  icons?: McpIcon[]
  instructions?: string | ((ctx: { scopes: string[]; context: Record<string, unknown> }) => string)
  scopes: McpScope[]
  /** One sentence on the consent page about what a client can't do. */
  consentNote?: string
  /** The home app's consent route, without `:requestId`. Default `/connect`. */
  consentPath?: string
  /** `[a-z]{2,8}`: tokens read `<prefix>_at_…`, so secret scanners can name the app. Default `mcp`. */
  tokenPrefix?: string
  /** Browser origins, besides the app's own, that may call `/mcp`. */
  allowedOrigins?: string[]
  limits?: { perMinute?: number; perDay?: number }
  /** Refuse an account the app closed (return null), or give tools what they need about the person. */
  principal?: (accountId: string) => Promise<{ context?: Record<string, unknown> } | null>
  tools: ToolDefinition[]
}

export const DEFAULT_LIMITS = { perMinute: 60, perDay: 3000 }
export const MAX_LIMITS = { perMinute: 300, perDay: 20_000 }

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/
const SCOPE_NAME = /^[a-z][a-z0-9_:-]{0,39}$/
const TOKEN_PREFIX = /^[a-z]{2,8}$/
const ICON_SIZE = /^(?:\d{1,5}x\d{1,5}|any)$/

export function defineTool<I>(tool: ToolDefinition<I>): ToolDefinition<I> {
  return tool
}

/** Checks the declaration at boot; a problem stops the api with a sentence naming it. */
export function defineMcp(definition: McpDefinition): McpDefinition {
  const fail = (message: string): never => {
    throw new McpConfigError(message)
  }
  if (!definition.name?.trim()) fail('`name` is required')
  if (!definition.title?.trim()) fail('`title` is required')
  if (!definition.scopes?.length) fail('declare at least one scope')

  const scopes = new Set<string>()
  for (const scope of definition.scopes) {
    if (!SCOPE_NAME.test(scope.name)) fail(`scope "${scope.name}" must match ${SCOPE_NAME}`)
    if (scopes.has(scope.name)) fail(`scope "${scope.name}" is declared twice`)
    if (!scope.label?.trim()) fail(`scope "${scope.name}" needs a label people can read`)
    scopes.add(scope.name)
  }
  for (const scope of definition.scopes) {
    for (const included of scope.includes ?? []) {
      if (!scopes.has(included)) fail(`scope "${scope.name}" includes "${included}", which isn't declared`)
    }
  }

  const names = new Set<string>()
  for (const tool of definition.tools ?? []) {
    if (!TOOL_NAME.test(tool.name)) fail(`tool "${tool.name}" must match ${TOOL_NAME}`)
    if (names.has(tool.name)) fail(`tool "${tool.name}" is declared twice`)
    names.add(tool.name)
    if (!scopes.has(tool.scope)) fail(`tool "${tool.name}" needs scope "${tool.scope}", which isn't declared`)
    if (!tool.title?.trim() || !tool.description?.trim()) fail(`tool "${tool.name}" needs a title and a description`)
    if (tool.input?.type !== 'object') fail(`tool "${tool.name}": \`input\` must be a JSON Schema with type "object"`)
    if (tool.output && tool.output.type !== 'object') fail(`tool "${tool.name}": \`output\` must have type "object"`)
    if (typeof tool.run !== 'function') fail(`tool "${tool.name}" needs a \`run\` function`)
  }

  for (const icon of definition.icons ?? []) {
    if (!icon.src?.trim()) fail('each icon needs a `src`')
    for (const size of icon.sizes ?? []) {
      if (!ICON_SIZE.test(size)) fail(`icon size "${size}" must look like 512x512, or be "any"`)
    }
  }
  if (definition.websiteUrl !== undefined && !/^(https:\/\/|\/)/.test(definition.websiteUrl)) {
    fail('`websiteUrl` must be an https URL or a path like /about')
  }
  if (definition.tokenPrefix !== undefined && !TOKEN_PREFIX.test(definition.tokenPrefix)) {
    fail(`\`tokenPrefix\` must be 2–8 lowercase letters`)
  }
  if (definition.consentPath !== undefined && !/^\/[A-Za-z0-9/_-]*[A-Za-z0-9_-]$/.test(definition.consentPath)) {
    fail('`consentPath` must be a path like /connect')
  }
  const { perMinute, perDay } = definition.limits ?? {}
  if (perMinute !== undefined && !(Number.isInteger(perMinute) && perMinute >= 1 && perMinute <= MAX_LIMITS.perMinute))
    fail(`\`limits.perMinute\` must be 1–${MAX_LIMITS.perMinute}`)
  if (perDay !== undefined && !(Number.isInteger(perDay) && perDay >= 1 && perDay <= MAX_LIMITS.perDay))
    fail(`\`limits.perDay\` must be 1–${MAX_LIMITS.perDay}`)
  for (const origin of definition.allowedOrigins ?? []) {
    let parsed: URL | null = null
    try {
      parsed = new URL(origin)
    } catch {
      parsed = null
    }
    if (!parsed || parsed.origin !== origin)
      fail(`allowed origin "${origin}" must be an origin like https://example.com`)
  }
  return definition
}

/** The declaration's settings with their defaults filled in. */
export function settingsOf(definition: McpDefinition) {
  return {
    tokenPrefix: definition.tokenPrefix ?? 'mcp',
    consentPath: definition.consentPath ?? '/connect',
    perMinute: definition.limits?.perMinute ?? DEFAULT_LIMITS.perMinute,
    perDay: definition.limits?.perDay ?? DEFAULT_LIMITS.perDay,
    allowedOrigins: definition.allowedOrigins ?? [],
  }
}
