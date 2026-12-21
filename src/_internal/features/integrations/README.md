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

The route Zomerit calls (`/api/_internal/integration-events/:key`) is already mounted. Register handlers at
startup. Handlers must be idempotent (`event.id` is stable across retries). An event type with no handler
is acknowledged and dropped. A handler that throws makes Zomerit retry.

## Your users' own accounts

Some integrations (their guide says so) are connected by each person of your app — their own
calendar, their own meetings — not by the owner on the Integrations page. Pass `{ endUser }`, your
own id for the person, to every call:

```ts
const endUser = account.id

// Send the browser to the provider's consent screen. It returns to `returnTo` (a path of this app)
// with `?connected=<key>`, or `?error=<code>` when the person said no.
const url = await integrations.connectUrl('zoom', { endUser, scopes: ['meeting:write:meeting'], returnTo: '/settings' })

if (await integrations.isConnected('zoom', { endUser })) {
  await integrations.request('zoom', { method: 'POST', path: '/users/me/meetings', body }, { endUser })
}

await integrations.grantedScopes('zoom', { endUser }) // what they agreed to
await integrations.disconnect('zoom', { endUser }) // revokes at the provider
await integrations.disconnectAll({ endUser }) // when you delete their account
```

- The connection belongs to that person: it acts as them, and nobody else's call can use it.
- Ask for the fewest `scopes` a feature needs, and ask again later for more: the person's earlier
  grants stay.
- A request whose scope was not granted throws `integration_consent_required` before it reaches the
  provider. When the scope needs a tenant admin (Microsoft's transcripts), the error carries
  `adminConsentUrl`, or `integrations.adminConsentUrl(key, { endUser })` gives it ahead of time:
  show the person a link to send their admin.
- A person's connection can expire (`integration_expired`): ask them to connect again.
- Delete a person's connections when you delete their account.
