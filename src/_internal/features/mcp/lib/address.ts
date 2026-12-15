import { config } from '@/config'

/** The server's one MCP address (RFC 0153 §11.1): what people paste into their AI app. */
export function mcpUrl(): string {
  return config.mcp.url
}
