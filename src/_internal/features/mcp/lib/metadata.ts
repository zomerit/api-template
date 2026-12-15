import { config } from '@/config'
import type { McpDefinition } from '../declare'

// RFC 0153 §10.2 — the two discovery documents. The issuer is the origin of the MCP address (D5), so
// everything a client does happens on one host.

export function oauthEndpoint(path: string): string {
  return `${config.mcp.issuer}/api/oauth/${path}`
}

/** RFC 9728 — where to sign in for the MCP address. */
export function protectedResourceMetadata(definition: McpDefinition) {
  return {
    resource: config.mcp.url,
    authorization_servers: [config.mcp.issuer],
    scopes_supported: definition.scopes.map((s) => s.name),
    bearer_methods_supported: ['header'],
    resource_name: definition.title,
  }
}

/** RFC 8414 — the authorization server's endpoints and what it supports. */
export function authorizationServerMetadata(definition: McpDefinition) {
  return {
    issuer: config.mcp.issuer,
    authorization_endpoint: oauthEndpoint('authorize'),
    token_endpoint: oauthEndpoint('token'),
    registration_endpoint: oauthEndpoint('register'),
    revocation_endpoint: oauthEndpoint('revoke'),
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: definition.scopes.map((s) => s.name),
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }
}

/** Where the 401 sends a client: the path-suffixed resource metadata of the MCP address. */
export function resourceMetadataUrl(): string {
  const url = new URL(config.mcp.url)
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname === '/' ? '' : url.pathname}`
}

/** RFC 6750 §3 challenges: the 401 (no usable token) and the 403 step-up (RFC 0153 §9.3). */
export function bearerChallenge(args: {
  scope: string
  error?: 'invalid_token' | 'insufficient_scope'
  description?: string
}): string {
  const parts = [`resource_metadata="${resourceMetadataUrl()}"`, `scope="${args.scope}"`]
  if (args.error) parts.unshift(`error="${args.error}"`)
  if (args.description) parts.push(`error_description="${args.description.replace(/["\\]/g, '')}"`)
  return `Bearer ${parts.join(', ')}`
}
