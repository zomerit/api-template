import { config } from '@/config'
import { GetMcpStudioRequest, GetMcpStudioResponse } from '@/generated'
import { requireService } from '@internal/features/services'
import { loadMcp } from './load-mcp'
import { connectionCounts } from './lib/connections'

/** RFC 0153 §14 — the Studio's view of AI connectors on this server (Studio token only, `x-studio`). */
export default async (_req: GetMcpStudioRequest): Promise<GetMcpStudioResponse> => {
  requireService('mcp', 'the Studio summary')
  const definition = await loadMcp()
  return {
    mcpUrl: config.mcp.url,
    issuer: config.mcp.issuer,
    declared: Boolean(definition),
    tools: (definition?.tools ?? []).map(({ name, title, scope }) => ({ name, title, scope })),
    scopes: (definition?.scopes ?? []).map(({ name, label }) => ({ name, label })),
    connections: await connectionCounts(),
  }
}
