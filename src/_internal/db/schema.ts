// The platform migration track: tables the `_internal` plugins own and ship their own migrations
// for. The SQL lives beside this file as `NNNN_<name>.sql` and is replaced wholesale on a platform
// update, so it is never merged into, or numbered against, the app's own `db/` migrations.
// Sapilon's runners apply it before the app's migrations and journal each file in
// `sapilon_migrations` as `platform/NNNN_<name>.sql`.
//
// Rules for a platform migration:
// - It never references an app table — `accounts` included. App migrations may reference platform
//   tables (they run after), never the other way round.
// - It is never edited once released: add the next number.
// - Its tables are exported here and NOT re-exported from the app's `src/db/schema.ts`, so
//   `db:generate` never writes a copy of them into the app's own migrations.
// - A service's tables (Files, Notifications; RFC 0127) ship in `<service>/NNNN_*.sql` beside this
//   file, applied only while `src/services.json` lists the service. Their schemas are registered on
//   `db` (`app/db.ts`) and pushed by `db:deploy` only while the service is on.
export {
  accessAudit,
  accessInvitations,
  accessPeople,
  accessRoleMembers,
  accessRoles,
  accessSource,
  accessStatements,
  type AccessInvitationRow,
  type AccessRoleRow,
  type AccessStatementRow,
} from '../features/access/schema'
export { tourProgress, type TourProgressRow } from '../features/tours/schema'
