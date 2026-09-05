# API conventions (backend)

> Normative rules. Rationale lives in the RFCs: `docs/rfc/0012` (IDs, `HttpResponse`, schema/migrations,
> enums), `0007` (OpenAPI contract & codegen), `0003` (template sync/upgrade).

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

---

## Template sync

`api/`, `web/`, and the workspace root are bootstrapped from `api-template`, `web-template`, and `workspace-template`, each versioned with annotated git tags (`v1.0`, `v1.1`, …). The template repos live **beside** the sapilon checkout at `~/Develop/templates/` — deliberately outside the monorepo, so npm treats them as standalone packages (inside the workspace, hoisted `node_modules` masked missing dependencies).

**Bootstrap** a new project (from inside the template repo): `./bootstrap.sh <target-dir>` — copies tracked files honouring `.templateignore` and writes `<target-dir>/.base-version` (the base tag/SHA `upgrade.sh` diffs from).

> `.templateignore` — glob patterns (one per line, `#` comments) of files that must never reach bootstrapped projects. Update it when adding a sapilon-specific file that should stay out of the template (e.g. `scripts/*`, `src/features/jobs/*`).

**Upgrade** an existing project — 3-way merge of template changes:

```bash
~/Develop/templates/api-template/upgrade.sh api/ ~/Develop/templates/api-template v1.2
~/Develop/templates/web-template/upgrade.sh web/ ~/Develop/templates/web-template v1.2
~/Develop/templates/workspace-template/upgrade.sh . ~/Develop/templates/workspace-template v1.2
```

Rules: `_internal/` is taken wholesale (never merged); added files copied only if absent (no overwrite); modified files 3-way-merged via `git merge-file` (conflicts left in-place, printed as `CONFLICT: <file>`); deleted files removed; `.templateignore` files skipped. Resolve conflicts and commit after.

**Release** a new **platform** version (from the sapilon repo root). Versioning is **lockstep**: the three templates share one version. Each release computes a single unified tag — `max(latest tag across the three) + 1` minor, starting the unified stream at `v2.0` (a deliberate break from the old per-repo `v1.x` streams) — and tags **all three** repos with it.

```bash
bash scripts/release-templates.sh                # release the platform (one version, all three)
bash scripts/release-templates.sh --skip-check   # skip unit tests + smoke
bash scripts/release-templates.sh --impact internal  # override release-notes impact
```

The `--api-only` / `--web-only` / `--workspace-only` flags are **gone** — a lockstep release is atomic. Which templates changed is detected automatically (HEAD vs their latest tag): only changed templates run `scripts/smoke.sh` and get a `.template-notes/<tag>.json`; unchanged templates are tagged at the same HEAD (tag-only). If nothing changed, the script exits without releasing.

Templates are resolved at `../templates/` relative to the sapilon root (override with `TEMPLATES_ROOT=`). The script: aborts on uncommitted changes in any template; syncs each convention doc from sapilon `.claude/` into the template's `.claude/` (web.md / api.md / agent.md), committing it if changed (a doc change counts as a change); runs sapilon's own `npm run test:unit` (the `_internal` snapshotted into the templates comes from this repo, so a red monorepo means a broken snapshot); smoke-checks changed templates before creating any tags (each smoke run includes that template's own `npm test`) (web-template's smoke additionally does an **isolated** `npm ci` + build from a `git archive` of HEAD in a temp dir, catching deps missing from the template's own `package.json`/lock); generates release notes per changed template; tags all three with the unified version and pushes commits + tags to `origin`; then emits **one** platform-level broadcast (`announce-platform-release.ts`) aggregating the changed templates' notes — replacing the old per-template announcements.
