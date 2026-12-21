import { OpenAPI } from 'openapi-types'
import { match, type MatchFunction } from 'path-to-regexp'

const SUPPORTED_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

/** A declared parameter, in the slice the framework reads: its name and schema type. */
export type ApiParameter = { name?: string; in?: string; required?: boolean; schema?: { type?: string } }

/**
 * The slice of an OpenAPI operation the framework reads — `openapi-types` models the spec as a
 * V2/V3 union, but auth, rate limiting and routing only ever look at these four, one of which
 * (`x-roles`) is our own extension.
 */
export type ApiOperation = {
  operationId?: string
  security?: Record<string, unknown>[]
  parameters?: ApiParameter[]
  'x-roles'?: string[]
  /** RFC 0112 — `{ action, resource }`; `{param}` in `resource` is filled from the path. */
  'x-access'?: { action: string; resource: string }
  /** RFC 0124 — a Zomerit-signed Studio token may open this operation (the people and access-admin ones). */
  'x-studio'?: boolean
  /** RFC 0127 — the service this operation belongs to; answers 409 `service_off` while it is off. */
  'x-service'?: 'files' | 'notifications' | 'email' | 'ai' | 'jobs' | 'live' | 'search'
}

export type OperationMatch = {
  apiPath: string
  operationId?: string
  /** The OpenAPI operation object (security, x-roles, parameters, …). */
  operation: ApiOperation
  /** Path params extracted from the URL, coerced per the declared schema type. */
  pathParams: Record<string, unknown>
  /** Declared parameter name → schema type, for coercing merged query params too. */
  paramTypes: Record<string, string>
}

export type OperationMatcher = (method: string, requestPath: string) => OperationMatch | null

/** Coerce a raw string param to its declared OpenAPI schema type. Undeclared or
 * non-primitive types pass through untouched — no numeric guessing (an id like
 * "0123" or "1e5" must stay a string unless the spec says it's a number). */
export function coerceParamValue(value: unknown, type: string | undefined): unknown {
  if (typeof value !== 'string') return value
  if (type === 'integer' || type === 'number') {
    const num = Number(value)
    return isNaN(num) ? value : num
  }
  if (type === 'boolean') {
    if (value.toLowerCase() === 'true') return true
    if (value.toLowerCase() === 'false') return false
  }
  return value
}

/**
 * Precompile one matcher per (method, path) in the spec, sorted so static segments
 * win over templated ones ("/pack/public-export" before "/pack/{id}") — declaration
 * order in the merged spec is not a reliable contract.
 *
 * This is the single source of truth for request→operation resolution; the auth
 * middleware resolves once per request and the router reuses the result.
 */
export function createOperationMatcher(openapi: OpenAPI.Document): OperationMatcher {
  type CompiledEntry = {
    method: string
    apiPath: string
    operationId?: string
    operation: ApiOperation
    matcher: MatchFunction<Record<string, string>>
    paramTypes: Record<string, string>
  }

  const matchers: CompiledEntry[] = Object.entries(openapi.paths || {})
    .flatMap(([apiPath, item]) =>
      SUPPORTED_METHODS.filter((method) => item?.[method])
        .map((method) => {
          const operation = item![method]! as ApiOperation
          try {
            // Parameter schema types, from both path-item-level and operation-level params.
            const paramTypes: Record<string, string> = {}
            const pathItemParams = (item as { parameters?: ApiParameter[] }).parameters ?? []
            for (const param of [...pathItemParams, ...(operation.parameters ?? [])]) {
              if (param?.name && param?.schema?.type) paramTypes[param.name] = param.schema.type
            }
            return {
              method,
              apiPath,
              operationId: operation.operationId,
              operation,
              matcher: match<Record<string, string>>(apiPath.replace(/\{([^{}]+)\}/g, ':$1')), // OpenAPI path → Express path
              paramTypes,
            }
          } catch (error) {
            console.error(`Error creating matcher for path: ${apiPath}`, error)
            return null
          }
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    )
    .sort((a, b) => {
      const sa = a.apiPath.split('/')
      const sb = b.apiPath.split('/')
      for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
        const pa = sa[i]?.startsWith('{') ? 1 : 0
        const pb = sb[i]?.startsWith('{') ? 1 : 0
        if (pa !== pb) return pa - pb
      }
      return 0
    })

  return (method, requestPath) => {
    const m = method.toLowerCase()
    for (const entry of matchers) {
      if (entry.method !== m) continue
      const matched = entry.matcher(requestPath)
      if (!matched) continue
      const pathParams: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(matched.params)) {
        pathParams[key] = coerceParamValue(value, entry.paramTypes[key])
      }
      return {
        apiPath: entry.apiPath,
        operationId: entry.operationId,
        operation: entry.operation,
        pathParams,
        paramTypes: entry.paramTypes,
      }
    }
    return null
  }
}
