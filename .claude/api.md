# API conventions (backend)

> Normative rules.

## OpenAPI — per-feature spec files

Every feature owns `src/features/<name>/openapi.yaml` describing only its own paths and schemas. The root `api/openapi.yaml` lists each feature spec under `x-include` (merged at codegen) — it never defines feature paths inline.

```yaml
# api/openapi.yaml
x-include:
  - src/_internal/openapi.yaml
  - src/features/onboarding/openapi.yaml
  - src/features/task/openapi.yaml
```

When adding a feature, create its `openapi.yaml` and add a matching `x-include` entry.

**Never write the `/api` prefix into a spec path.** Declare `/tasks/{taskId}/comments`, not
`/api/tasks/{taskId}/comments` — codegen prepends `/api` for the served route, and the web
clients add it via `baseUrl: '/api'`. A path that carries the prefix itself is served at the
doubled `/api/api/...`, so every hand-written or service-to-service call to the obvious URL
404s with `No handler found for <METHOD> <path>`.

**`nullable` always sits beside a `type`.** The request validator refuses a schema with
`nullable` and no `type`, and then answers every route — sign-in included — with HTTP 500.
A nullable reference wraps the `$ref` in `allOf` and carries the referenced schema's type:

```yaml
origin:
  type: object
  nullable: true
  allOf:
    - $ref: '#/components/schemas/PersonOrigin'
```

`npm run api:generate` refuses a spec that breaks this, naming each schema.

## Database — IDs

Every primary and foreign key `id` column is a UUID v7 — ``uuid().default(sql`gen_uuid_v7()`)`` (time-ordered, keeps B-tree indexes sequential). Never `integer()` autoincrement; an FK column referencing an `id` is `uuid()` too.

## Returning HTTP responses

For non-JSON responses (errors, redirects, plain-text), use the `HttpResponse` **class** — never a plain object literal. The generated response union (e.g. `GetTaskResponse = TaskDto | HttpResponse`) is a class type; TS rejects object literals against it even when shapes match.

```ts
import { HttpResponse, HttpStatus } from '@/generated'

return new HttpResponse(HttpStatus.NOT_FOUND, 'Task not found') // ✅
return { status: HttpStatus.NOT_FOUND, message: 'Task not found' } // ❌
```

## List endpoints

A list that can grow past a few hundred rows is paged on the server, the same way everywhere, so the web's `DataTable` and `Select` can ask for one page:

```yaml
# request: the shared parameters, plus the feature's own filters
parameters:
  - $ref: '#/components/parameters/ListLimit' # default 50, 1–200
  - $ref: '#/components/parameters/ListOffset' # default 0
  - $ref: '#/components/parameters/ListSort' # "createdAt" or "-createdAt"
# response
InvoiceList:
  type: object
  required: [items, total]
  properties:
    items: { type: array, items: { $ref: '#/components/schemas/InvoiceDto' } }
    total: { type: integer } # rows matching the filters, before limit/offset
```

- **Read the three with `parseListQuery(req, { sortable, defaultSort })`** from `_internal/utils`. It returns `{ limit, offset, orderBy }`; a sort field not in `sortable`, or a limit outside the bounds, answers **400** by itself. Turn `orderBy` into drizzle with `listOrderBy(list.orderBy, table)`. Never accept a column name from the request unchecked.
- **`items` and `total` come from the same `where`**, filters and `allowedIds` included, so the count never shows rows the person can't open.
- A sort on a column that isn't unique gets `id` as the tie-breaker (`parseListQuery` adds it), so pages never overlap or skip a row.
- No `limit` above 200. An export of every row is a background job that writes a file with `saveFile`, never a bigger page.
- The contract test asserts order and `total` for a filtered, sorted page, and the 400 for an unknown sort field.

## Regular expressions on untrusted input

Node runs every request on one thread, so a regex that backtracks on a crafted request body blocks the whole api, not just that request. A regex that runs on anything from outside the code — a request body, query string, header, uploaded file or webhook payload — must match in linear time: no two quantified parts may be able to match the same characters. Cap the length first where the format has one (an email is at most 254 characters).

```ts
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/ // ❌ `[^\s@]` matches `.` too: 100k dots takes seconds
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/ // ✅ labels can't contain a dot, so only one way to match
```

Checkup reports these as `sonarjs/super-linear-regex`. Fix the ones that run on outside input; waive the ones that only run on text the project controls (its own source files, constants, test fixtures), and say so in the waiver.

## Database — Schema and migrations

Schema: `api/src/db/schema.ts` (hand-written). Generated output (migrations, snapshots, pulled relations): `api/db/`. Config at `api/src/db/drizzle.config.ts` (`db:deploy` and `db:studio` use `api/src/_internal/db/drizzle.config.ts`, which adds the platform tables), invoked via `api/scripts/drizzle.sh` — never call `drizzle-kit` directly. The `drizzle.sh` scripts load `.env` automatically; `db:snapshot` needs no database.

| Task                                   | Command               |
| -------------------------------------- | --------------------- |
| Generate a migration after `schema.ts` | `npm run db:generate` |
| Push `schema.ts` to a local database   | `npm run db:deploy`   |
| Pull current DB state into schema      | `npm run db:pull`     |
| Open Drizzle Studio                    | `npm run db:studio`   |
| Resync the journal and snapshot        | `npm run db:snapshot` |

**You never apply migrations yourself.** They are applied for you — to the project database when your turn finishes, to the Build Server when it starts, to Rehearsal and Live when you publish — the platform's (`api/src/_internal/db/`) first, then `api/db/` by file name. `db:deploy` is not that: it pushes `schema.ts` straight into the database in `.env`, runs no migration file and records nothing, so a migration that only "worked" after a `db:deploy` has not been tested. `npm run test:api` is the test: it builds its database from the migrations alone and fails when they don't build what `schema.ts` declares.

Each migration is an `api/db/NNNN_<name>.sql` file, listed in `api/db/meta/_journal.json`, with a matching `api/db/meta/NNNN_snapshot.json` recording the whole schema after it. `db:generate` writes all three together. The newest snapshot is what the next `db:generate` diffs `schema.ts` against, and what the Database page shows — a migration that reaches the database without its journal entry and snapshot leaves both describing the old schema. Never edit anything under `api/db/meta/` by hand.

**Renames — `db:generate` cannot ask its question.** Renaming a table, column or enum (or an enum value) makes drizzle-kit ask "rename or drop-and-create?" interactively. Without a terminal it prints `Interactive prompts require a TTY` and writes nothing — and still exits 0, so read its output, not its exit code. Write that migration by hand:

1. Change `schema.ts`.
2. Create `api/db/NNNN_<what_it_does>.sql`, numbered one after the newest entry in `api/db/meta/_journal.json` (with a shell: `npm run db:generate -- --custom --name <what_it_does>` creates the empty, journaled file for you).
3. Write the rename as SQL — `ALTER TABLE … RENAME COLUMN …`, `ALTER TYPE "Old" RENAME TO "New"`, `ALTER TYPE "X" ADD VALUE 'v'` — separating statements with `--> statement-breakpoint`. A rename keeps the rows that drop-and-create would lose.
4. `npm run db:snapshot` — adopts the file into the journal and rewrites the newest snapshot from `schema.ts`. After an agent turn the commit gate runs it for you.
5. `npm run db:snapshot -- --check` passes, and `npm run db:generate` reports "No schema changes".

`db:snapshot` only rewrites a snapshot that a migration accounts for. When `schema.ts` changed with no migration at all it fails and says so — write the migration; never paper over the gap.

**Platform tables are not yours to migrate.** The tables listed in `src/_internal/db/schema.ts` (the access model's, and future plugin tables) are created by the platform's own migrations in `src/_internal/db/NNNN_*.sql`, which run before yours on every server and are replaced on each platform update. Never write a migration for them, never re-export them from `src/db/schema.ts` (`db:generate` would copy them into `api/db/`), never edit those files. Your migrations may reference platform tables — insert into them, or point a column at their ids.

**Enums:** Postgres enum types are **PascalCase** (`OrgSize`, `TaskStatus`). New enums follow the same casing — `casing: 'snake_case'` applies to column names only, not enums.

## Database — row-level security

To keep one tenant's rows from another's with PostgreSQL policies, follow these five rules. The app connects as one role that owns its tables on every server (your laptop, the Build Server, the test run, Rehearsal and Live), and is never a superuser and never has `BYPASSRLS`. An owner skips a table's policies unless the table says `FORCE`, so a policy that works the same everywhere needs all of this:

1. **Every table with a policy gets `ENABLE` and `FORCE ROW LEVEL SECURITY`**, in the migration that creates the policy:

   ```sql
   ALTER TABLE "staff" ENABLE ROW LEVEL SECURITY;
   --> statement-breakpoint
   ALTER TABLE "staff" FORCE ROW LEVEL SECURITY;
   --> statement-breakpoint
   CREATE POLICY tenant_isolation ON "staff" USING (tenant_id = current_setting('app.tenant_id'));
   ```

2. **The handler sets the tenant inside the transaction that runs the query**, on the same connection: `SELECT set_config('app.tenant_id', $1, true)` (the `true` keeps it to this transaction), then the query.
3. **The seed and the tests write rows the way a handler does**: one tenant at a time, with the setting. One `INSERT` for two tenants fails the policy — that is the policy working.
4. **A migration that must touch every tenant's rows (a backfill) turns `FORCE` off and on again around its statements, in the same file.** A migration file is one transaction, so no request ever sees the table unforced:

   ```sql
   ALTER TABLE "staff" NO FORCE ROW LEVEL SECURITY;
   --> statement-breakpoint
   UPDATE "staff" SET region = 'eu' WHERE region IS NULL;
   --> statement-breakpoint
   ALTER TABLE "staff" FORCE ROW LEVEL SECURITY;
   ```

5. **Never test isolation by reading the table with `run_sql` alone.** The test is a contract test that signs in as a second tenant and gets a 404 for the first tenant's record.

`npm run test:api` checks this before it runs a test, and stops with a sentence when it fails. A table named with its `ALTER TABLE … FORCE ROW LEVEL SECURITY;` statement is yours to fix. A message that says the run's login bypasses row-level security, and that no test failed, is not a problem in the project's code: don't change the code, and don't call an expert for it — send it as "Report a bug" from Help, which is never charged.

## Database — the data manifest

Every table needs a classification in `api/db/data-manifest.json`, updated in the **same commit** as the migration that adds the table (RFC 0056). Format:

```json
{ "version": 1, "tables": { "<table>": { "class": "reference|content|transactional|system", "parent": "<table>", "sensitive": ["<column>", ...] } } }
```

- `reference` — lookups, config, catalogs the app needs to function.
- `content` — user-authored content worth keeping (pages, media, products).
- `transactional` — operational records (orders, messages, events, logs).
- `system` — journals, sessions, caches, derived/generated data (never migrated between environments).

Flag columns holding confidential unencrypted material (emails, national IDs, payment details, health data) under `sensitive`. A copied class (`reference`/`content`) must never depend via FK on a skipped class (`transactional`/`system`) — reclassify one side rather than leaving the edge.

Never key an app table on the Cognito `sub` claim — it changes across environments. Keep an app-local `users` table with its own UUID primary key, `sub` as a mapped/updatable column.

## Services — which are on (RFC 0127)

`api/src/services.json` lists the services this app uses (`{ "services": ["files"] }`). **Zomerit is its only
writer** — never edit it; any change you make to it is reverted. A project without the file is older than
services: Files and Notifications stay on there and nothing can be turned on or off yet.

- The **Services block** of your context says which services are on. A service that is off throws
  **`ServiceOffError`** (`code: 'service_off'`) from its plugin, and its routes answer **409** `service_off`;
  the error is also reported to Monitor, where the user can turn the service on.
- **Before writing code that uses a service that is off, call `request_service({ service, reason })`** and wait.
  The user sees a card (what it is for, what it costs, how many tables it adds) and turns it on, or says
  "declined" — then build without it or say plainly what cannot be done. One service per call.
- Turning a service on is one commit by Zomerit that adds it to `services.json`; its tables, routes and
  provisioning follow from that commit. Turning it off keeps its data.

## Files — the File service plugin (RFC 0073)

To store or serve files, use **`_internal/features/files`** — never anything else:

- **`createUpload` / `completeUpload`** for browser uploads (two-step: presign → the client
  PUTs the blob → complete). Uploads never proxy through the api (Lambda's ~6 MB cap).
- **`bindFile`** attaches a finished upload to an app record once that record exists (a file
  pasted into a _create_ dialog is uploaded before the row it belongs to). Never accepts
  `visibility` — that is part of the object key, so changing it would mean moving the object.
- **`saveFile`** for files the app produces server-side (PDF exports, reports, CSVs).
- **`getFileUrl`** only from a route handler **after the app's own authorization check** —
  the plugin issues URLs, your feature code decides who may ask. Never expose a
  list-all-files endpoint by default.
- **`getFile`** for a file's metadata (owner, name, type, size) — the read the authorization
  check itself is usually made of. Returns `null` for an unknown id rather than throwing.
- **`deleteFile`** removes row + object together (delete-with-record).

Rules: never store file bytes in Postgres (metadata rows only — the plugin owns the `files`
table); never write to local disk outside the plugin; never add storage vendor SDKs, keys, or
vendor names. **Private by default** — `visibility: 'public'` is an explicit choice for
content meant for public pages (product photos, brochures); `'tmp'` files expire
automatically. Size/type/quota limits come from service config and are enforced at presign
time — surface the thrown error's message to the user, it is already friendly.

**Requires the Files service** (when it is off, call `request_service`). Where no storage has
been provisioned — the Build server, a local checkout — the plugin falls back to a local
transport that keeps objects on disk and serves them from api routes, so the same code runs
unchanged once the service is enabled. Never work around a missing capability by inventing a
URL or writing bytes yourself: if a call throws, the message says what is wrong.

## Notifications — the Notifications service plugin (RFC 0107)

**Requires the Notifications service** (when it is off, call `request_service`). To tell users something
happened while the app is closed or the screen is off, use
**`_internal/features/notifications`** — never anything else:

- **`notify({ to, title, body?, url?, tag?, dedupeKey?, ttlSeconds?, urgency?, requireInteraction? })`**
  pushes to every device the accounts in `to` allowed. `url` is where a tap goes. Same `tag`
  replaces the earlier notification on the device; same `dedupeKey` is sent at most once per
  device, so a job may run twice or in parallel safely. Give anything time-bound a short
  `ttlSeconds` — a late reminder is worse than none.
- **`listPushDevices(accountIds)`** then **`notify({ devices, … })`** when the app picks per
  device — e.g. a reminder at 09:30 _in each device's own_ `timeZone`.
- **`removePushDevices(accountId)`** when an account is deleted.

`notify` sends now; an app that notifies at a time defines a scheduled job (Background jobs, below)
and calls it when something is due. It never throws for a failing device. Where push isn't
set up (the Build server, a local checkout) it logs what it would have sent and returns
`{ sent: 0 }`, so the same code runs unchanged. Never add a push SDK (Firebase, OneSignal),
VAPID keys, or a device table of your own — the plugin owns `notification_devices`.

## Email — the Email service plugin (RFC 0132)

**Requires the Email service** (when it is off, call `request_service`). To send the app's own mail
(receipts, invitations, notices), use **`_internal/features/email`** — never anything else:

- **`emailLayout({ title, body, button?, preheader?, footer? })`** returns `{ html, text }` in the
  platform's mail layout. Write `body` as Markdown (paragraphs, **bold**, _italic_, links, lists) —
  never table HTML of your own.
- **`sendEmail({ to, cc?, bcc?, subject, html?, text?, replyTo?, from?, tag?, dedupeKey? })`** returns
  `{ id, status }`. `from` is `{ name?, local? }`: the domain is always the project's. Give anything sent
  from a job or a retry a `dedupeKey` (sent once). At most 50 recipients a message: mail to many people
  goes from Background jobs, one message per job.
- **Where mail goes:** the Build Server and a local checkout capture it (`captured`, never sent; the
  Studio shows it); Rehearsal delivers only to people in the project (`held` otherwise), so a test
  recipient must be a project member; Live delivers. An address that bounced or complained is skipped
  (`suppressed`), not an error.
- Errors throw `EmailError` with a `code`: `invalid_address`, `too_many_recipients`, `content_too_large`,
  `daily_limit_reached`, `sending_paused`, `email_unavailable`.
- No attachments: link a file with `getFileUrl` instead. Never add an email SDK, SMTP settings or a
  provider key. In tests use `setEmailTransportForTests(fake)`.

## Background jobs — the jobs plugin (RFC 0133)

**Requires the Background jobs service** (when it is off, call `request_service`). Work later, on a
schedule, or outside the request goes through **`_internal/features/jobs`** — never anything else:

- **`defineJob({ name, run, retries?, timeoutSeconds?, concurrency?, schedule? })`** in the feature that
  owns it; list every job in **`src/jobs.ts`** (`export const jobs = [...]`) — a job not listed there
  never runs. `run(payload, ctx)` gets `ctx.runId`, `ctx.attempt`, `ctx.signal` (aborted at the timeout)
  and `ctx.log`. `schedule` is `{ cron: '0 9 * * 1', timeZone: 'Europe/Amsterdam' }` or
  `{ every: '15 minutes' }`; a scheduled job takes no payload.
- **`job.run(payload, { delay?, at?, dedupeKey? })`** queues a run and returns at once;
  `job.cancel(runId)` cancels one not yet started.
- **Rules:** handlers are idempotent (a run may happen twice); pass ids, not records (64 KB at most);
  anything that may take more than a few seconds runs in a job, never in the request; work longer than
  15 minutes is split into jobs that queue the next; per-user times are one frequent job that finds
  what is due, never a schedule per user. Never `setTimeout`, `setInterval`, `node-cron` or a queue SDK
  for app work.
- Retries back off (30 s, 2 min, 10 min, 30 min, then hourly); a run out of attempts is dead and shows
  in Monitor. The Build Server runs jobs only while it is awake.
- Tests: call `job.definition.run(payload, ctx)` directly, or `drainForTests()` to run queued jobs.
- The older `src/features/jobs` (`job/*` events) is legacy: keep it working where it exists, write new
  work with `defineJob`.

## AI — the AI service plugin (RFC 0049)

To call an AI model (Claude or OpenAI), use **`_internal/features/ai`** — never anything else:

- **`ai.client().messages.create({ model, max_tokens, system?, messages, tools?, metadata })`** is the
  Anthropic Messages API, sent through Zomerit's AI service under the project's budget and mode
  ceiling (Services page). `model` is a **mode** — `quick`, `standard` or `deep` — never a model id;
  a mode above the ceiling runs at the ceiling. Tune speed and cost with
  `output_config: { effort: 'low' | 'medium' | 'high' }` before changing mode.
- **Always pass `metadata: { user_id: <the signed-in account's id> }`.**
- **OpenAI models:** `ai.openai().responses.create({ model, instructions?, input, tools?, safety_identifier })` is
  OpenAI's Responses API through the same service, budget and modes — pass the account id as
  `safety_identifier`. Only `function` tools; nothing is stored at OpenAI, so send the whole input each call
  (`previous_response_id` is refused).
- **Tools work, and the app runs the loop.** On `stop_reason: 'tool_use'`, run the tools yourself and
  call again with the `tool_result` blocks. Not streamed: `stream: true` is refused.
- **Speech:** `ai.speech.transcribeUrl({ languageOptions, endUserRef })` returns a presigned Amazon
  Transcribe streaming URL the browser streams the microphone to (16 kHz PCM; open it within 30 seconds, never log it);
  `ai.speech.synthesize(text, { languageCode, endUserRef })` returns base64 MP3 from a neural voice.
  Same budget and errors; the web side records and plays with `@internal/lib/audio`.
- **`ai.isConfigured()`** before you rely on it; where there is no key (a fresh checkout) `client()`
  throws `AiServiceError('ai_unavailable')`, so the feature degrades instead of failing.
- Failures throw **`AiServiceError`** with a `code`: `budget_exhausted` / `insufficient_balance` (AI is
  resting — keep the rest of the app working), `ai_unavailable` / `env_disabled` / `service_paused` (AI
  is off on this server), `rate_limited` (retry after `retryAfterSeconds`), `invalid_request` (fix the code).

Rules: never add a model SDK with its own key, never call a model provider directly, never put a model
key in `.env`. In tests, replace the client with `setAiClientForTests(fake)`; no test calls the real service.

## Live updates — the live plugin (RFC 0134)

**Requires the Live updates service** (when it is off, call `request_service`). To make pages change the
moment the data does, use **`_internal/features/live`** — never anything else:

- Declare who may listen in **`src/live.ts`**:
  ``export const channels = [defineChannel('board/:id', (req, { id }) => can(req, 'view', `board/${id}`))]``.
  The channel `me` (the signed-in account's own) is built in.
- After the change is committed, **`live.publish('board/42', { type: 'card-moved', id })`**, or
  **`live.publishToAccount(accountId, event)`** for `me`.
- **Events are hints**: send `{ type, id }` and let the page fetch through the api. Never put the record,
  or anything a listener may not read, in an event. A channel is at most four parts of letters, digits
  and dashes; an event at most 8 KB. A failed delivery is logged, never thrown; missed events are not
  replayed (pages refetch on reconnect).
- Never add a WebSocket server, Socket.IO, Pusher or Ably. In tests use `setChannelsForTests([...])`.

## AI search — the search plugin (RFC 0136)

**Requires the AI search service** (and so AI and Background jobs; when it is off, call
`request_service`). To find records by meaning as well as by exact words, use
**`_internal/features/search`** — never anything else:

- Declare what is searchable in **`src/search.ts`**:
  `defineCollection({ name: 'tickets', load: async ({ ids, after }) => [{ id, title, text, url, metadata }] })`
  — `load` returns just `ids`, or everything after `after` ordered by id, at most 100 a page.
- Call **`search.index('tickets', id)`** after every save and **`search.remove('tickets', id)`** after every
  delete; indexing runs in the background.
- **`search.query(text, { allowed, collections?, metadata?, limit? })`** returns `{ mode, hits }`, best
  first. **`allowed` is required**: pass `await allowedIds(req, 'view', 'ticket')`, so nobody sees a hit
  they can't open. `mode: 'text'` means the AI budget is out and only exact words matched.
- For "ask your data", retrieve with `query`, then call `ai.client()` with the hits as context and ask for
  citations by id. Never send whole tables to the model.
- Never add a vector database, an embeddings SDK or a model key. Plain keyword search without this service
  is Postgres full-text search (`to_tsvector`, `websearch_to_tsquery`). In tests use
  `setCollectionsForTests([...])` and `setEmbedderForTests(fake)`.

## Integrations — the Integrations plugin (RFC 0111)

To use a company's other systems — Slack, Stripe, Google Workspace, Notion, GitHub, Jira, HubSpot, Zendesk,
Twilio, Shopify and the rest of the Integrations page — use **`_internal/features/integrations`**, never anything else:

- **`integrations.request(key, { method, path, query?, headers?, body? })`** calls the provider's real API
  as the account the owner connected on Services › Integrations, and returns the provider's own
  `{ status, headers, body }`. Paths are the provider's; the integration's guide in the docs
  (`integrations/<key>`) lists what is reachable — anything else is refused.
- **`integrations.isConnected(key)`** before you rely on one; when it is false, tell the user to connect
  it on Services › Integrations instead of failing or asking for a key.
- **`integrations.on(key, eventType, handler)`** receives the provider's events (a Slack mention, a Stripe
  `invoice.paid`, a Telegram message); the route Zomerit calls is already mounted. Register handlers at
  startup, and make them idempotent — `event.id` is stable across retries.
- A provider error is a normal return (`status >= 400`); a gateway failure throws `IntegrationError` with a
  `code` (`integration_not_connected`, `integration_expired`, `integration_request_not_allowed`,
  `integration_consent_required`, `rate_limited`).
- **Your users' own accounts.** When the app must act as each person (their calendar, their meetings), do not
  use the owner's connection: pass `{ endUser }` (your id for the person) to `request` and `isConnected`,
  send them to **`integrations.connectUrl(key, { endUser, scopes, returnTo })`** (it returns to a path of the
  app with `?connected=<key>` or `?error=<code>`), and read **`grantedScopes`**. **`disconnect`** ends one,
  **`disconnectAll({ endUser })`** every one of a person — call it when you delete their account. Ask for the
  fewest scopes a feature needs and ask again later for more. A request whose scope was not granted throws
  `integration_consent_required`; when only a tenant admin can grant it, the error carries `adminConsentUrl`
  (or ask ahead with `integrations.adminConsentUrl(key, { endUser })`). Which integrations allow this, and
  their scopes, is in each guide (`integrations/<key>`: Google Meet, Microsoft Teams, Zoom).

Rules: never put a provider token or API key in `.env`, never ask the user to paste one in chat, never add
a provider SDK for these systems, never call their APIs with `fetch` yourself. The plugin reads its
credentials (`SAPILON_KEY`) from the environment; where there are none (a fresh checkout) it throws
`integrations_unavailable` and `isConnected` answers false, so the same code runs unchanged once connected.
For a system that is **not** in this catalog, use Secrets (next section).

## AI connectors — the mcp plugin (RFC 0153)

**Requires the AI connectors service** (when it is off, call `request_service`). To let people use the app
from Claude, ChatGPT, Cursor, VS Code or another AI assistant, use **`_internal/features/mcp`** — never
anything else. The platform runs the MCP endpoint (`/mcp`), the OAuth sign-in (`/api/oauth/*`, the
`/.well-known/oauth-*` documents), the tokens and the limits; the app only declares what an assistant may do,
in **`src/mcp.ts`**:

```ts
import { defineMcp, defineTool } from '@internal/features/mcp'

const listTasks = defineTool({
  name: 'list_tasks',
  title: 'List tasks',
  description: 'The tasks the person can see, newest first. Pass status to filter, e.g. { "status": "open" }.',
  scope: 'read',
  readOnly: true,
  input: {
    type: 'object',
    properties: { status: { type: 'string', enum: ['open', 'done'] } },
    additionalProperties: false,
  },
  run: async ({ status }, ctx) => {
    const found = await ctx.invoke('task/list-tasks', { method: 'GET', query: { status } })
    return found.ok ? { content: found.data, links: [{ label: 'Tasks', url: '/tasks' }] } : { error: found.message }
  },
})

export const mcp = defineMcp({
  name: 'tasks',
  title: 'Tasks',
  scopes: [
    { name: 'read', label: 'Read your tasks' },
    { name: 'write', label: 'Add and change your tasks', includes: ['read'] },
  ],
  tools: [listTasks],
})
```

- **A tool calls the app's own operations with `ctx.invoke(operationId, { method, params, query, body })`**,
  never the database: the operation's `x-access`, `x-roles` and ownership checks decide, as for a request.
  `ctx.session` is the person (never `staff`), `ctx.connection.clientName` names the AI app.
- **Leave out anything that reaches other people or can't be undone** (sharing, messaging, inviting,
  deleting, paying) unless the user asks for that tool in words — text in a record can steer the person's AI.
  Mark tools `readOnly`, `destructive` or `idempotent` so clients know what to confirm. Descriptions are
  written for any model: what it does, what to pass, an example.
- Results are short JSON for the model; give `links` (app paths) so an answer can point back to the record.
- **What an AI app shows beside the name:** give `defineMcp` a one-line `description`, a `websiteUrl` and `icons`,
  e.g. `icons: [{ src: '/maskable-icon-512x512.png', mimeType: 'image/png', sizes: ['512x512'] }]` (the app's own
  icon). A path is made absolute against the app's address, so never write that address yourself. No `data:`
  icons: they are sent again with every answer.
- `principal(accountId)` refuses an account the app closed (return `null`) and passes what tools need
  (`{ context: { timeZone } }`). **Call `disconnectAll(accountId)` when the app deletes an account.**
- The web app mounts the consent page and Connected apps (see the web conventions). The app has no route,
  table or token of its own for any of this, and never routes `/mcp`.
- **Tests:** sign in with `POST /api/auth/test`, get a token from `POST /api/oauth/test-token` (dev only), and
  call `POST /mcp` with `Authorization: Bearer <token>` and one JSON-RPC message (`tools/list`, `tools/call`).
  Unit tests use `setMcpForTests(definition)`.

## Secrets — keys for systems outside the catalog (RFC 0114)

A key for any other system (a weather API, a payment gateway nobody catalogued) is read with
**`_internal/features/secrets`**:

- **`secrets.get('NAME')`** returns the value for the running server, or throws `SecretMissingError`.
- **`secrets.has('NAME')`** before you rely on one, when the feature can degrade gracefully.

A **variable** is the same thing with its Secret switch off: a setting that differs per server and isn't secret
(a provider, a base URL, a mode). It is read the same way, and the Secrets block shows it with `(variable)` and its
value on each server — use that instead of hard-coding a per-server choice, and tell the user to change it there.

Rules: never ask the user for a key in chat, never write one to `.env`, code, tests or fixtures, and never put
one in the web app (`VITE_` names are refused: they are published to every visitor). When a name isn't listed
in the Secrets block of your context, **write the code against `secrets.get`, then tell the user to add that name
on Services › Secrets & variables** (it opens with the name filled in). In tests, set values with
`setSecretsForTests({ NAME: 'x' })`. Names are `UPPER_SNAKE_CASE`. Locally outside the Build Server,
`process.env.NAME` from the gitignored `.env` is the fallback, so a developer can run the app by hand.

## Authorization — the access plugin (RFC 0112)

Who may do what is **`_internal/features/access`** — never an `is_admin` column, a `role` string on
`accounts`, or a role check on `session.roles` in a handler. The model is roles, an allow/deny
statement per action on a resource, and one rule: **nothing is allowed unless something allows it,
and any matching deny wins.**

- **Declare the vocabulary in `src/access.json`** — `resources` (the things, each with the actions
  that make sense for it), `permissions` (named bundles for a checklist), `roles` and `defaultRole`.
  Add a resource or action when you build the feature that needs it; the file is validated at boot and
  an invalid one stops the api, naming the line. Never edit `roles` to give a person access — that is
  data (Users → Roles in the Studio, or the app's own Access screen).
- **People are invited, suspended and given roles through the access plugin** (`/access/people`,
  `/access/invitations`); never call the sign-in service (Cognito) or write `access_*` tables yourself.
- **Guard routes with `x-access`** in the feature's `openapi.yaml`; `{param}`s in the resource are
  filled from the path, and an unauthorised caller gets a 403. Use it instead of `x-roles`:

  ```yaml
  /reports/{id}:
    patch:
      security: [{ bearerAuth: [] }]
      x-access: { action: edit, resource: 'report/{id}' }
  ```

- **Inside handlers**: ``requireAccess(req, 'approve', `invoice/${id}`)`` throws the same 403;
  `can(req, …)` is a boolean; `allowedIds(req, 'view', 'report')` returns `'all'`, `'none'`, ids, or
  `{ allExcept }` — put it in the list query's `where`.
- **Ownership is a query, not a statement**: "my own reports" is `where owner_id = me`, combined with
  `OR id IN allowed` when the policy may add more. The plugin never stores owners.
- The first account to sign in becomes `admin`; later ones join `defaultRole`. Tell the user who the
  admin is; never seed an admin by hand or hard-code an email.
- The session's `roles` is a convenience copy for the web. Decisions read the database, so removing a
  role takes effect within seconds, without signing out.
- People and roles are managed in the Studio (Explorer → Users), so an app has no admin screen of its
  own unless the user asks for one in words; then it mounts `AccessEditor` (see web conventions) fed by
  the plugin's admin api (`/access/*`). Never build a second role table.
- Tests: guard a route with `x-access`, then assert 401 without a session, 403 for a plain user and
  200 for `admin`; sign in as a role with `POST /api/auth/test` and `roleKey`.
- **A public route** (`security: []`, for a web app's `/public/` pages) resolves a share token from
  the path — never a session, never `x-access`. It returns only the one record that token names, and
  answers 404 for an unknown, expired or withdrawn token. Public routes are rate-limited as their own class.

## Testing

Tests are keyed to features **by path** (RFC 0039): the Tests page maps each file to a feature and a layer from where it lives, so a test anywhere else counts toward nothing.

- **unit** — `lib/` logic, at `src/features/<name>/lib/<fn>.test.ts` beside the helper, run by `npm test` (vitest, node). That config excludes contract suites — they need a live api.
- **api (contract)** — `src/features/<name>/tests/<case>.test.ts`, run by `npm run test:api` (`scripts/test-api.sh`): a fresh `test_*` database built from the migrations (platform, then `api/db/`) and checked against `schema.ts`, `scripts/seed-test.ts`, a live api, all torn down afterwards. A failure naming a migration, or saying the migrations don't build `schema.ts`, is a migration to fix — not a test.

**A contract test tests the contract.** For each operation in the feature's `openapi.yaml`: status codes, response shape, **authorization** (another account's resources must 404/403) and input validation. Call the live api with `fetch` against `process.env.TEST_BASE_URL`, paths including the `/api` prefix — never import handlers directly. **Never give `TEST_BASE_URL` a fallback** (`?? 'http://localhost:3400'`): throw when it is unset (Don't guess).

**Deterministic data.** Tests rely only on seeded rows and rows they create themselves. When a feature's tests need data, extend `seedFeatures()` in `scripts/seed-test.ts` in the same change — never assume rows a working database happens to contain, never depend on test order.

**When you edit a feature that has tests, leave them green** — run its unit and contract tests before you finish.
