import { config } from '@/config'
import { GetOauthServerRequest, GetOauthServerResponse } from '@/generated'
import { requireMcp } from './load-mcp'

/** RFC 0153 §8.2 — what the Connected apps panel shows: the address, the scopes, the tools. */
export default async (_req: GetOauthServerRequest): Promise<GetOauthServerResponse> => {
  const definition = await requireMcp('Connected apps')
  return {
    mcpUrl: config.mcp.url,
    appTitle: definition.title,
    scopes: definition.scopes.map(({ name, label }) => ({ name, label })),
    tools: definition.tools.map(({ name, title, scope }) => ({ name, title, scope })),
  }
}
