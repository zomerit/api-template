import { and, eq, inArray } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { accessRoleMembers, accessRoles, accessStatements } from '../schema'
import type { AccessDeclaration, StatementDecl } from './load-catalog'

type Logger = { warn(message: string): void }

/**
 * Brings the `declared` rows in line with access.json (RFC 0112 §5.2), in one transaction, at boot:
 * upsert a role per declared key; replace every declared statement and declared role→role link;
 * a declared role dropped from the file is deleted unless it has account members — then it is
 * kept as an `app` role (members are runtime data; a deploy never drops them). `app` rows and
 * account memberships are never touched. Safe to run on every boot and from several instances.
 */
export async function reconcileDeclared(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: NodePgDatabase<any>,
  declaration: AccessDeclaration,
  log: Logger = console
): Promise<void> {
  await db.transaction(async (tx) => {
    // Two instances booting together would interleave the delete-then-insert below.
    await tx.execute(`select pg_advisory_xact_lock(hashtext('access-reconcile'))`)

    const existing = await tx.select().from(accessRoles).where(eq(accessRoles.source, 'declared'))
    const keys = Object.keys(declaration.roles)

    // 1. Declared roles that left the file.
    const dropped = existing.filter((role) => !keys.includes(role.key))
    for (const role of dropped) {
      const [member] = await tx
        .select()
        .from(accessRoleMembers)
        .where(and(eq(accessRoleMembers.roleId, role.id), eq(accessRoleMembers.memberType, 'account')))
        .limit(1)
      if (member) {
        // Keep the role and what it grants today; it is the app's from here on.
        await tx.update(accessRoles).set({ source: 'app' }).where(eq(accessRoles.id, role.id))
        await tx
          .update(accessStatements)
          .set({ source: 'app' })
          .where(and(eq(accessStatements.subjectType, 'role'), eq(accessStatements.subjectId, role.id)))
        log.warn(`access.json no longer declares role "${role.key}"; it has members, so it is kept as an app role.`)
      } else {
        await tx
          .delete(accessStatements)
          .where(and(eq(accessStatements.subjectType, 'role'), eq(accessStatements.subjectId, role.id)))
        await tx
          .delete(accessRoleMembers)
          .where(and(eq(accessRoleMembers.memberType, 'role'), eq(accessRoleMembers.memberId, role.id)))
        await tx.delete(accessRoles).where(eq(accessRoles.id, role.id)) // members cascade
      }
    }

    // 2. Upsert the declared roles (a rename keeps the id — the key is the identity).
    const ids = new Map<string, string>()
    for (const [key, role] of Object.entries(declaration.roles)) {
      const [row] = await tx
        .insert(accessRoles)
        .values({ key, name: role.name, description: role.description ?? null, source: 'declared' })
        .onConflictDoUpdate({
          target: accessRoles.key,
          set: { name: role.name, description: role.description ?? null },
          setWhere: eq(accessRoles.source, 'declared'),
        })
        .returning({ id: accessRoles.id })
      if (!row) throw new Error(`access.json declares role "${key}" but an app role already uses that key.`)
      ids.set(key, row.id)
    }
    const declaredIds = [...ids.values()]

    // 3. Replace declared statements.
    await tx.delete(accessStatements).where(eq(accessStatements.source, 'declared'))
    const statements = Object.entries(declaration.roles).flatMap(([key, role]) =>
      (['allow', 'deny'] as const).flatMap((effect) =>
        (role[effect] ?? []).map((statement: StatementDecl) => ({
          subjectType: 'role',
          subjectId: ids.get(key)!,
          effect,
          source: 'declared' as const,
          ...('permission' in statement
            ? { permission: statement.permission }
            : { action: statement.action, resource: statement.resource }),
        }))
      )
    )
    if (statements.length > 0) await tx.insert(accessStatements).values(statements)

    // 4. Replace declared role→role links: a row means "member_id is a member of role_id", so
    // "finance includes user" is (user ← finance). Links with an app role at either end are the app's.
    await tx
      .delete(accessRoleMembers)
      .where(
        and(
          eq(accessRoleMembers.memberType, 'role'),
          inArray(accessRoleMembers.roleId, declaredIds),
          inArray(accessRoleMembers.memberId, declaredIds)
        )
      )
    const links = Object.entries(declaration.roles).flatMap(([key, role]) =>
      (role.includes ?? []).map((included) => ({
        roleId: ids.get(included)!,
        memberType: 'role',
        memberId: ids.get(key)!,
      }))
    )
    if (links.length > 0) await tx.insert(accessRoleMembers).values(links).onConflictDoNothing()
  })
}
