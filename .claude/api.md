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

---

## Template sync

`api/`, `web/`, and the workspace root are bootstrapped from `api-template`, `web-template`, and `workspace-template`, each versioned with annotated git tags (`v1.0`, `v1.1`, …).

**Bootstrap** a new project (from inside the template repo): `./bootstrap.sh <target-dir>` — copies tracked files honouring `.templateignore` and writes `<target-dir>/.base-version` (the base tag/SHA `upgrade.sh` diffs from).

> `.templateignore` — glob patterns (one per line, `#` comments) of files that must never reach bootstrapped projects. Update it when adding a sapilon-specific file that should stay out of the template (e.g. `scripts/*`, `src/features/jobs/*`).

**Upgrade** an existing project — 3-way merge of template changes:

```bash
~/templates/api-template/upgrade.sh api/ ~/templates/api-template v1.2
~/templates/web-template/upgrade.sh web/ ~/templates/web-template v1.2
~/templates/workspace-template/upgrade.sh . ~/templates/workspace-template v1.2
```

Rules: `_internal/` is taken wholesale (never merged); added files copied only if absent (no overwrite); modified files 3-way-merged via `git merge-file` (conflicts left in-place, printed as `CONFLICT: <file>`); deleted files removed; `.templateignore` files skipped. Resolve conflicts and commit after.

**Release** a new template version (from the sapilon repo root):

```bash
bash templates/release-templates.sh                # all three, bump patch
bash templates/release-templates.sh --api-only     # also --web-only / --workspace-only
bash templates/release-templates.sh --skip-check   # skip the smoke test
```

Per template, the script: aborts on uncommitted changes; skips if HEAD is already tagged; runs `scripts/smoke.sh` (build + dev-server check) unless `--skip-check`; auto-increments the patch from the latest `v<major>.<minor>` tag (`v1.3 → v1.4`); creates an annotated tag and pushes commit + tag to `origin`.

---

## Email (RFC 0046)

To send transactional email (verification, notifications, receipts) from a feature, call
`sendEmail` from `_internal/features/email` — **never** add SMTP credentials, `nodemailer`,
or a third-party ESP SDK (Resend, Postmark, SendGrid). The transport (log in Build, real SES
in Rehearsal/Live) is platform-owned and selected automatically; feature code only composes
the message.

```ts
import { sendEmail } from '@/features/email'

await sendEmail({
  to: user.email,
  subject: 'Welcome to the app',
  html: '<p>Thanks for signing up.</p>',
})
```

Recipients are limited outside Live: the Build sandbox has no SES access (sends are logged,
not delivered) and Rehearsal can only deliver to the project owner's verified address (SES
sandbox mode) — surface this in the app's UX copy where relevant (e.g. "check hasn't gone
Live yet" messaging for test invites). Not a marketing/bulk tool — a per-day send quota is
enforced in the plugin itself.

---

## Testing (RFC 0039)

Tests are **keyed to features by path** — never by annotation or registry:

| Layer                   | Lives at                                   | Runs with                                     |
| ----------------------- | ------------------------------------------ | --------------------------------------------- |
| **unit** (`lib/` logic) | `src/features/<name>/lib/<fn>.test.ts`     | `npm test` (vitest, node only)                |
| **api** (the workhorse) | `src/features/<name>/tests/<case>.test.ts` | `npm run test:api` (live api + fresh test DB) |

**api-layer tests are contract tests.** Each endpoint declared in the feature's
`openapi.yaml` gets assertions for: status codes, response shape, **authorization**
(another user's resources must 404/403), and input validation. Hit the live server with
`fetch` against `process.env.TEST_BASE_URL` — never import handlers directly.

**Deterministic data.** `npm run test:api` (`scripts/test-api.sh`) creates a fresh
`test_*` database, applies the schema from scratch, runs `scripts/seed-test.ts`, and
drops the database afterwards. Tests rely only on seeded rows; when a feature's tests
need data, **extend `seedFeatures()` in `scripts/seed-test.ts` in the same change** —
never assume rows a user's working database happens to contain, and never write tests
that depend on execution order.

**When you edit a feature that has tests, leave them green** — run the feature's unit +
api tests before finishing the turn.
