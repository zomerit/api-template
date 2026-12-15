import type { HttpResponse, UserSession } from '@/generated'
import { AccessDeniedError } from '@internal/features/access/errors'
import { sessionRoles } from '@internal/features/auth/lib/auth-middleware'
import { accessRefusal, hasRequiredRole, type GuardedOperation } from '@internal/features/auth/lib/operation-guards'
import { isServiceOn, serviceName, type ServiceKey } from '@internal/features/services'
import { ServiceOffError } from '@internal/features/services/errors'

/** One call of an operation, as a tool or a job makes it: no Express request behind it. */
export type InvokeRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Path parameters, by the names the spec gives them (`{taskId}` → `taskId`). */
  params?: Record<string, string>
  query?: Record<string, unknown>
  body?: unknown
}

/** What the operation answered: its body on success; its status, sentence and `code` otherwise. */
export type OperationResult<T> =
  { ok: true; status: number; data: T } | { ok: false; status: number; message: string; code?: string }

type OperationSpec = GuardedOperation & { operationId?: string; 'x-service'?: ServiceKey }

let specs: Map<string, OperationSpec> | null = null

async function operationSpec(operationId: string): Promise<OperationSpec | undefined> {
  if (!specs) {
    const { openapi } = await import('@/generated')
    const map = new Map<string, OperationSpec>()
    for (const methods of Object.values((openapi as { paths: Record<string, Record<string, unknown>> }).paths)) {
      for (const op of Object.values(methods)) {
        const spec = op as OperationSpec
        if (spec && typeof spec === 'object' && spec.operationId) map.set(spec.operationId, spec)
      }
    }
    specs = map
  }
  return specs.get(operationId)
}

const isHttpResponse = (value: unknown): value is HttpResponse =>
  !!value && typeof value === 'object' && (value as { __httpResponse?: boolean }).__httpResponse === true

function refused(status: number, message: string, code?: string): OperationResult<never> {
  return { ok: false, status, message, ...(code ? { code } : {}) }
}

/** A handler's `HttpResponse` as a result: its body under 400, its problem from 400 up. */
function fromHttpResponse<T>(response: HttpResponse): OperationResult<T> {
  if (response.status < 400) return { ok: true, status: response.status, data: response.body as T }
  const body = response.body
  if (!body || typeof body !== 'object') return refused(response.status, String(body ?? ''))
  const problem = body as { message?: unknown; error?: unknown; code?: unknown }
  const message =
    typeof problem.message === 'string'
      ? problem.message
      : typeof problem.error === 'string'
        ? problem.error
        : JSON.stringify(body)
  return refused(response.status, message, typeof problem.code === 'string' ? problem.code : undefined)
}

/**
 * RFC 0153 §9.4 — runs one of the app's operations in-process as `session`, behind the same gates a
 * request meets in `authMiddleware`: `x-service` (409), `x-roles` (403) and `x-access` (403). The
 * operation's own checks (ownership, sharing) then decide as they always do. A tool calls this —
 * never the database — so access is decided in one place.
 */
export async function invokeOperation<T = unknown>(
  operationId: string,
  req: InvokeRequest,
  session: UserSession
): Promise<OperationResult<T>> {
  const spec = await operationSpec(operationId)
  if (!spec) throw new Error(`invokeOperation: no operation "${operationId}" in the OpenAPI document`)

  const service = spec['x-service']
  if (service && !isServiceOn(service)) {
    return refused(409, `${serviceName(service)} is off for this app.`, 'service_off')
  }
  const params = req.params ?? {}
  const roles = await sessionRoles(session.roles, session.acc, session.email)
  if (!hasRequiredRole(roles, spec['x-roles'])) return refused(403, 'Forbidden: insufficient role')
  const denied = await accessRefusal(spec, params, session.acc)
  if (denied) return refused(403, `Not allowed to ${denied.action} ${denied.resource}`, 'forbidden')

  const { handlers } = await import('@/generated')
  const handler = (handlers as Record<string, ((request: unknown) => Promise<unknown>) | undefined>)[operationId]
  if (typeof handler !== 'function') throw new Error(`invokeOperation: no handler for "${operationId}"`)

  const query = req.query ?? {}
  try {
    const result = await handler({
      path: '',
      method: req.method,
      query,
      headers: {},
      user: { ...session, roles },
      params: { ...query, ...params },
      body: req.body,
    })
    return isHttpResponse(result) ? fromHttpResponse<T>(result) : { ok: true, status: 200, data: result as T }
  } catch (error) {
    // The router's own translations (`create-router.ts`) for what a handler may throw.
    if (error instanceof AccessDeniedError) return refused(403, `Not allowed to ${error.action} ${error.resource}`)
    if (error instanceof ServiceOffError) return refused(error.status, error.message, error.code)
    throw error
  }
}

/** Test seam: forget the cached operation list. */
export function resetInvokeOperationForTests(): void {
  specs = null
}
