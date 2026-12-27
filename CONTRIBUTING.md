# Contributing to api-template

Thanks for considering a contribution. This is an **Express 5 + TypeScript + Drizzle**
backend template: projects are generated from it, and then kept in sync with it, so changes
here reach every downstream project.

## Local setup

```bash
git clone https://github.com/zomerit/api-template.git
cd api-template
npm install
cp .env.sample .env     # then set DATABASE_URL to a local Postgres
```

| Task | Command |
| --- | --- |
| Run the dev server | `npm run dev` |
| Unit tests | `npm test` |
| Types | `npm run typecheck` |
| Lint | `npm run lint` |
| Generate a migration | `npm run db:generate` |

`npm test` needs no database. `npm run test:api` builds a scratch database from the
migrations and is the real test of a schema change.

## How these templates work

A template is not a library. Nothing installs it — `bootstrap.sh` **copies** it into a new
project, and `upgrade.sh` later 3-way merges template changes into that project. Two
consequences shape every change:

- **`_internal/` is replaced wholesale on upgrade.** Downstream projects cannot keep local
  edits there, so that is where shared behaviour belongs.
- **Everything else is 3-way merged.** A change to a file a project is expected to edit
  (routes, features, config, `README`) becomes a merge conflict in every project on upgrade.
  Keep those changes small and obviously worth the conflict.

So prefer a change that is generic. If something is only true for one project, it belongs
in that project, not here.

## `RFC NNNN` in comments

Comments cite internal design documents as `RFC 0112`, `RFC 0127` and so on — zero-padded
four digits. **Those are private to the maintainers and you will not be able to read them.**
They are kept because they let maintainers trace a line of code to the decision behind it;
nothing in the code depends on them, and you never need one to understand a change.

Real IETF RFCs are cited the normal way, unpadded — `RFC 6749` (OAuth 2.0), `RFC 7636`
(PKCE) — and those are public. If a number is four digits starting with `0`, it is internal.

Please don't add new internal RFC citations in a contribution; describe the reasoning in the
comment instead.

## Pull requests

1. Open an issue first for anything beyond a bug fix, so we can agree it belongs in a
   template before you write it.
2. One concern per pull request.
3. Make sure lint, types and tests pass.
4. Conventional commit subjects: `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`.
5. Say what downstream projects will see on their next `upgrade.sh` — especially if the
   change touches a merged (non-`_internal/`) file.

## Reporting bugs

Include the template version (`.base-version` in a generated project, or the tag here), what
you expected, what happened, and the smallest reproduction you can manage. For anything
security-related, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Licence

By contributing you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE) that covers this repository.
