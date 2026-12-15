import { logger } from '@/app'
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
  type AuthInfo,
  type McpHttpHandler,
} from '@modelcontextprotocol/server'
import type { McpDefinition } from '../declare'
import { buildMcpServer } from './build-server'
import type { McpCaller } from './caller'

// RFC 0153 §9.1 — both eras, statelessly, always JSON. A 2026-07-28 request goes to the SDK's handler;
// a 2025-era one (opening with `initialize`) to the stateless transport, since the handler's own legacy
// leg answers with an event stream.

type Extra = { definition: McpDefinition; caller: McpCaller }

let modern: McpHttpHandler | null = null

function modernHandler(): McpHttpHandler {
  modern ??= createMcpHandler(
    ({ authInfo }) => {
      const extra = authInfo?.extra as Extra
      return buildMcpServer(extra.definition, extra.caller)
    },
    { legacy: 'reject', responseMode: 'json', onerror: (error) => logger.warn(`[mcp] ${error.message}`) }
  )
  return modern
}

export async function serveMcp(
  request: Request,
  definition: McpDefinition,
  caller: McpCaller,
  parsedBody: unknown
): Promise<Response> {
  const authInfo: AuthInfo = {
    token: caller.connection.kind,
    clientId: caller.connection.id,
    scopes: caller.scopes,
    extra: { definition, caller } satisfies Extra,
  }
  if (!(await isLegacyRequest(request, parsedBody))) return modernHandler().fetch(request, { authInfo, parsedBody })
  const server = buildMcpServer(definition, caller)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request, { authInfo, parsedBody })
  } finally {
    await server.close()
  }
}
