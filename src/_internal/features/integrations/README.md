# Integrations

Use this — and nothing else — to reach Slack, Stripe, Google Workspace, Notion, GitHub, Jira,
HubSpot, Zendesk, Twilio, Shopify or any other tool on the **Integrations** page. The owner connects
them there; the app never holds a provider key.

```ts
import { integrations, IntegrationError } from '@internal/features/integrations'

if (!(await integrations.isConnected('slack'))) return // tell the user to connect Slack on the Integrations page

const res = await integrations.request('slack', {
  method: 'POST',
  path: '/chat.postMessage',
  body: { channel: '#sales', text: `Deal closed: ${deal.name}` },
})
// res = { status, headers, body } — the provider's own answer, unchanged
```

- **Paths and bodies are the provider's real API.** Each integration's guide (in the docs under
  `integrations/<key>`) lists what is reachable. Anything not listed is refused.
- **A provider error is a normal return** (`res.status >= 400`) — read it as the provider's error.
  Slack answers `200` with `{ ok: false }`: check `body.ok`.
- **A gateway failure throws `IntegrationError`** with a `code`:
  - `integration_not_connected` / `integration_expired` — tell the user to connect or reconnect it on the Integrations page.
  - `integration_request_not_allowed` — the message names the closest allowed request; fix the code.
  - `rate_limited` — retry after `retryAfterSeconds`.
  - `integrations_unavailable` — this environment has no key (publish, or restart the Build Server).
- **Never** put a provider token in `.env`, never ask the user for a key in chat, never add a
  provider SDK for these systems.

## Events

```ts
integrations.on('slack', 'app_mention', async (event) => {
  await reply(event.payload) // event.payload is the provider's payload
})
```

The route Sapilon calls (`/api/_internal/integration-events/:key`) is already mounted. Register handlers at
startup. Handlers must be idempotent (`event.id` is stable across retries). An event type with no handler
is acknowledged and dropped. A handler that throws makes Sapilon retry.
