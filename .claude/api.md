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

**Release** a new template version (from the sapilon repo root):

```bash
bash scripts/release-templates.sh                # all three, bump patch
bash scripts/release-templates.sh --api-only     # also --web-only / --workspace-only
bash scripts/release-templates.sh --skip-check   # skip the smoke test
```

Templates are resolved at `../templates/` relative to the sapilon root (override with `TEMPLATES_ROOT=`). Per template, the script: aborts on uncommitted changes; syncs the convention doc from sapilon `.claude/` into the template's `.claude/` (web.md / api.md / agent.md) and commits it if changed; skips if HEAD is already tagged; runs `scripts/smoke.sh` unless `--skip-check` (web-template's smoke additionally does an **isolated** `npm ci` + build from a `git archive` of HEAD in a temp dir, catching deps missing from the template's own `package.json`/lock); auto-increments the patch from the latest `v<major>.<minor>` tag (`v1.3 → v1.4`); creates an annotated tag and pushes commit + tag to `origin`.
