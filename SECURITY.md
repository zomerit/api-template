# Security policy

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub: go to the
[Security tab](https://github.com/zomerit/api-template/security/advisories/new) and choose
*Report a vulnerability*. That opens a private advisory visible only to you and the
maintainers.

Include what you can: affected version or commit, what an attacker can do, and the steps
to reproduce it. A proof of concept helps, but a clear description is enough to start.

You can expect an acknowledgement within a week. If a fix is warranted we will agree a
disclosure timeline with you and credit you in the advisory unless you ask us not to.

## Scope

This repository is a **template**. It is the starting point for other projects, so a flaw
here is inherited by every project generated from it after the fix lands — reports against
the template itself are in scope and valuable.

Projects generated from this template are **not** in scope. Their configuration, secrets,
deployment and dependency updates belong to whoever generated them. If you found the issue
in a deployed application, report it to that application's owner.

## For people using this template

The template ships no credentials, and none of its committed files contain secrets.
Once you generate a project from it, the security of that project is yours:

- Keep real values in `.env` (or your secret manager) and never commit them. Every template
  ignores `.env` by default — check that it is still ignored before your first commit.
- Set your own values for anything a template leaves blank. Where a hosted provider is not
  configured, the feature that uses it stays off by design; do not point it at a host you
  do not control.
- Rotate anything that has ever been committed, in any branch, even after you remove it.
  Git history keeps it.
- Keep dependencies patched; run `npm audit` (or your own scanner) on your schedule, not ours.
