import { canAccount, isAccessEnabled } from '@internal/features/access'

/** An operation's own guards, as the OpenAPI document declares them. */
export type GuardedOperation = {
  'x-roles'?: string[]
  'x-access'?: { action: string; resource: string }
}

/** True when the operation names no `x-roles`, or the caller has one of them. */
export function hasRequiredRole(roles: string[] | undefined, required: string[] | undefined): boolean {
  if (!required?.length) return true
  return Boolean(roles?.some((role) => required.includes(role)))
}

/** Fills `{param}` placeholders from the matched path params; a missing one stays visibly unfilled and so matches nothing. */
export function interpolate(template: string, params: Record<string, unknown>): string {
  return template.replace(/\{([^{}]+)\}/g, (_, name: string) => (name in params ? String(params[name]) : `{${name}}`))
}

/**
 * The action and resource an `x-access` operation refuses this account, or null when allowed.
 * Shared by `authMiddleware` and `invokeOperation` (RFC 0153 §9.4), so a tool meets the same gate a
 * request does.
 */
export async function accessRefusal(
  operation: GuardedOperation,
  pathParams: Record<string, unknown>,
  accountId: string | undefined
): Promise<{ action: string; resource: string } | null> {
  const required = operation['x-access']
  if (!required) return null
  const resource = interpolate(required.resource, pathParams)
  const allowed = isAccessEnabled() && (await canAccount(accountId, required.action, resource))
  return allowed ? null : { action: required.action, resource }
}
