import type { OpenAPI } from 'openapi-types'
import type { AccessDeclaration } from './load-catalog'
import { getDeclaration } from './state'

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

/**
 * Every `x-access` in the spec must name a declared resource type and an action listed on it
 * (RFC 0112 §9), so a typo is a boot error rather than a route nobody can reach. A spec that uses
 * `x-access` with no access.json is an error too. Throws naming the operation.
 */
export function validateAccessOperations(openapi: OpenAPI.Document): void {
  const declaration = getDeclaration()
  for (const [path, item] of Object.entries(openapi.paths ?? {})) {
    for (const method of METHODS) {
      const operation = (item as Record<string, any> | undefined)?.[method] // eslint-disable-line @typescript-eslint/no-explicit-any
      const required = operation?.['x-access'] as { action?: string; resource?: string } | undefined
      if (!required) continue
      const name = `${method.toUpperCase()} ${path}${operation.operationId ? ` (${operation.operationId})` : ''}`
      checkAccess(name, required, declaration)
    }
  }
}

function checkAccess(
  name: string,
  required: { action?: string; resource?: string },
  declaration: AccessDeclaration | null
): void {
  if (!declaration) {
    throw new Error(`${name} uses x-access but this api has no src/access.json.`)
  }
  if (typeof required.action !== 'string' || typeof required.resource !== 'string') {
    throw new Error(`${name}: x-access needs an "action" and a "resource".`)
  }
  const type = required.resource.split('/')[0]
  const resource = declaration.resources[type]
  if (!resource) throw new Error(`${name}: x-access names resource "${type}", which access.json does not declare.`)
  if (required.action !== '*' && !resource.actions.includes(required.action)) {
    throw new Error(`${name}: x-access action "${required.action}" is not listed on resource "${type}" in access.json.`)
  }
}
