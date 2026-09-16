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

## Database — IDs

Always use UUID v7 for every primary and foreign key `id` column — `uuid().default(sql\`gen_uuid_v7()\`)`(time-ordered, keeps B-tree indexes sequential). Never`integer()`autoincrement; FK columns referencing an`id`must also be`uuid()`.

## Returning HTTP responses

For non-JSON responses (errors, redirects, plain-text), use the `HttpResponse` **class** — never a plain object literal. The generated response union (e.g. `GetTaskResponse = TaskDto | HttpResponse`) is a class type; TS rejects object literals against it even when shapes match.

```ts
import { HttpResponse, HttpStatus } from '@/generated'

return new HttpResponse(HttpStatus.NOT_FOUND, 'Task not found') // ✅
return { status: HttpStatus.NOT_FOUND, message: 'Task not found' } // ❌
```

## Database — Schema and migrations

Schema: `api/src/db/schema.ts` (hand-written). Generated output (migrations, snapshots, pulled relations): `api/db/`. Config at `api/src/db/drizzle.config.ts`, invoked via `api/scripts/drizzle.sh` — never call `drizzle-kit` directly. All four scripts load `.env` automatically.

| Task                                   | Command               |
| -------------------------------------- | --------------------- |
| Generate a migration after `schema.ts` | `npm run db:generate` |
| Apply pending migrations               | `npm run db:deploy`   |
| Pull current DB state into schema      | `npm run db:pull`     |
| Open Drizzle Studio                    | `npm run db:studio`   |

**Enums:** Postgres enum types are **PascalCase** (`OrgSize`, `TaskStatus`). New enums follow the same casing — `casing: 'snake_case'` applies to column names only, not enums.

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

The service does **not** have to be enabled for file features to work. Where no storage has
been provisioned — the Build server, a local checkout — the plugin falls back to a local
transport that keeps objects on disk and serves them from api routes, so the same code runs
unchanged once the service is enabled. Never work around a missing capability by inventing a
URL or writing bytes yourself: if a call throws, the message says what is wrong.
