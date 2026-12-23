# AI connectors

Use this — and nothing else — to let people use the app from Claude, ChatGPT, Cursor, VS Code and
other AI assistants (RFC 0153). **Requires the AI connectors service** (when it is off, its routes
answer 409; ask with `request_service`).

The platform serves `/mcp`, the OAuth discovery documents and `/api/oauth/*`. The app declares what
an assistant may do:

```ts
// api/src/mcp.ts
import { defineMcp, defineTool } from '@internal/features/mcp'

const listTasks = defineTool({
  name: 'list_tasks',
  title: 'List tasks',
  description: 'The tasks the person can see, newest first. Pass `status` to filter.',
  scope: 'read',
  readOnly: true,
  input: {
    type: 'object',
    properties: { status: { type: 'string', enum: ['open', 'done'] } },
    additionalProperties: false,
  },
  run: async ({ status }, ctx) => {
    const found = await ctx.invoke('tasks/list-tasks', { method: 'GET', query: { status } })
    return found.ok ? { content: found.data } : { error: found.message }
  },
})

export const mcp = defineMcp({
  name: 'tasks-app',
  title: 'Tasks',
  scopes: [
    { name: 'read', label: 'Read your tasks' },
    { name: 'write', label: 'Add and change your tasks', includes: ['read'] },
  ],
  tools: [listTasks],
})
```

- **A tool calls the app's own operations with `ctx.invoke(operationId, …)`**, never the database: the
  operation's `x-access`, `x-roles` and ownership checks decide, as for a request.
- **Leave out anything that reaches other people or can't be undone** (sharing, messaging, inviting,
  deleting) unless the owner asks for it in words. Mark the rest with `readOnly` / `destructive`.
- **`description`, `websiteUrl` and `icons`** in `defineMcp` are what an AI app shows beside the name. A
  path (`/maskable-icon-512x512.png`) is made absolute against the app's address. No `data:` icons: they
  are sent again with every answer.
- **`disconnectAll(accountId)`** when the app deletes an account, as with `removePushDevices`.
- The web app mounts `ConnectConsentPage` at `/connect/:requestId` and `ConnectedApps` on its settings
  page (see `web.md`). It must not route `/mcp` itself.
- **Tests:** sign in with `POST /api/auth/test`, then `POST /api/oauth/test-token` (dev only) for a
  token, and call `POST /mcp` with JSON-RPC (`tools/list`, `tools/call`). In unit tests,
  `setMcpForTests(definition)`.
