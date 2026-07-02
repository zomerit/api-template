# api-template

Generic Express 5 + TypeScript + Prisma backend boilerplate.

## Stack

- **Express 5** + TypeScript
- **Prisma 7** + PostgreSQL — UUID v7 primary keys (`@default(uuid(7))`)
- **OIDC authentication** via `openid-client`
- **OpenAPI contract-first** — types auto-generated into `src/generated/`
- **WebSocket** activity stream
- **Lambda + ECS** deployment support in `src/_internal/`

## Bootstrap a new project

Clone this repo once and keep it as a local template source:

```bash
git clone git@github.com:farhadjalali/api-template.git ~/templates/api-template
```

Then bootstrap your project's `api/` folder:

```bash
~/templates/api-template/bootstrap.sh ~/my-project/api
cd ~/my-project
git init && git add . && git commit -m "initial commit"
```

`bootstrap.sh` copies all template files into `api/`, writes `api/.base-version`,
and places `upgrade.sh` at the workspace root.

## Upgrade an existing project

Pull the latest template, then run the upgrade script from your workspace root:

```bash
cd ~/templates/api-template && git pull
cd ~/my-project
./upgrade.sh api/ ~/templates/api-template v1.1
```

Resolve any `CONFLICT:` lines printed, then commit. `_internal/` is always
replaced wholesale; your feature code is 3-way merged.

## Project-specific customization

After bootstrapping, update these files for your project:

| File | What to change |
|---|---|
| `package.json` | `name` field |
| `.env` | `DATABASE_URL`, `PROJECT_NAME` |
| `prisma/schema.prisma` | add your models |
| `prisma/migrations/` | add your migration SQL |
| `src/features/` | add your feature handlers |
| `src/generated/` | regenerate via `npm run api:generate` after editing `openapi.yaml` |

## Feature conventions

- UUID v7 for all PKs: `@id @default(uuid(7)) @db.Uuid`
- Return errors with `new HttpResponse(HttpStatus.NOT_FOUND, 'message')` — never plain objects
- One file per handler in `src/features/<name>/`, barrel-exported from `src/features/<name>/index.ts`
- Hand-write migrations in `prisma/migrations/<timestamp>_<slug>/migration.sql`
