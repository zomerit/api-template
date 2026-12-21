/** What `scripts/check-rls.ts` tells whoever started a test run (RFC 0147 §6.2). */

export type PolicyTable = { schema: string; table: string; forced: boolean; owned: boolean }
export type LoginRow = { role: string; rolsuper: boolean; rolbypassrls: boolean }

/**
 * What to tell whoever started the run, or `null` when row-level security does what its tables say.
 * `given` is true when a server handed this run its database (a hosted run), false when the login
 * is the checkout's own `api/.env` — the two have different people to fix it.
 */
export function rlsProblem(tables: PolicyTable[], login: LoginRow, given: boolean): string | null {
  if (tables.length === 0) return null

  if (login.rolsuper || login.rolbypassrls) {
    const names = tables.map((t) => `"${t.table}"`).join(', ')
    const why = login.rolsuper ? 'a superuser' : 'a role with BYPASSRLS'
    return [
      `The run's database login, "${login.role}", is ${why}. The row-level security policies on ${names} do not apply to it,`,
      'so no tenant-isolation test could pass or fail honestly here. No test failed, and nothing is wrong with the',
      "project's code.",
      given
        ? 'This is Zomerit\'s to fix: send it as "Report a bug" from Help, which is never charged.'
        : "The role in api/.env bypasses row-level security. Use the project's own role.",
    ].join('\n')
  }

  const unforced = tables.filter((t) => t.owned && !t.forced)
  if (unforced.length > 0) {
    return [
      'These tables have row-level security switched on but not forced, so their policies do not apply to the app:',
      ...unforced.map((t) => `  ALTER TABLE "${t.table}" FORCE ROW LEVEL SECURITY;`),
      'The app owns its tables, and an owner skips policies without FORCE. Add each statement to the migration that creates the policy.',
    ].join('\n')
  }
  return null
}
