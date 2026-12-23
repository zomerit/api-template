/**
 * AI connectors (RFC 0153): the app as an MCP server, with its own OAuth 2.1 sign-in. The app
 * declares its scopes and tools in `src/mcp.ts` with `defineMcp` / `defineTool`; the platform serves
 * `/mcp`, the discovery documents and `/api/oauth/*`. Requires the AI connectors service.
 */
export {
  defineMcp,
  defineTool,
  type McpConnection,
  type McpDefinition,
  type McpIcon,
  type McpScope,
  type ToolContext,
  type ToolDefinition,
  type ToolLink,
  type ToolResult,
} from './declare'
export { McpConfigError, OAuthError } from './errors'
export { loadMcp, setMcpForTests } from './load-mcp'
export { disconnectAll } from './lib/tokens'
export { invokeOperation, type InvokeRequest, type OperationResult } from '@internal/app/invoke-operation'

/** The server's one MCP address (RFC 0153 §11.1). */
export { mcpUrl } from './lib/address'
