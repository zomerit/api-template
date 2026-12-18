# api-template

Generic Express 5 + TypeScript + Drizzle backend boilerplate.

## Stack

- **Express 5** + TypeScript
- **Drizzle ORM** + PostgreSQL — UUID v7 primary keys (``uuid().default(sql`gen_uuid_v7()`)``)
- **OIDC authentication** via `openid-client`
- **OpenAPI contract-first** — types auto-generated into `src/generated/`
- **WebSocket** activity stream
- **Lambda + ECS** deployment support in `src/_internal/`

## Bootstrap a new project

Clone this repo once and keep it as a local template source:

```bash
git clone https://github.com/zomerit/api-template.git ~/templates/api-template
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
| `package.json` | `name` and `description` fields |
| `.env` | `DATABASE_URL`, `PROJECT_NAME` |
| `src/db/schema.ts` | add your models |
| `db/` | generated migrations — via `npm run db:generate`, never by hand |
| `src/features/` | add your feature handlers |
| `src/generated/` | regenerate via `npm run api:generate` after editing `openapi.yaml` |

## Feature conventions

- UUID v7 for all PKs: ``id: uuid().default(sql`gen_uuid_v7()`).primaryKey().notNull()``
- Return errors with `new HttpResponse(HttpStatus.NOT_FOUND, 'message')` — never plain objects
- One file per handler in `src/features/<name>/`, barrel-exported from `src/features/<name>/index.ts`
- Generate migrations with `npm run db:generate`; it writes `db/NNNN_<name>.sql` plus its
  journal and snapshot under `db/meta/`. Never edit `db/meta/` by hand.

## Contributing

Bug reports and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for how
these templates are built and merged downstream, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
for how we treat each other, and [SECURITY.md](SECURITY.md) for reporting a vulnerability
privately.

## License

[MIT](LICENSE) — use it for anything, including commercially. No warranty.
