/**
 * The Email service plugin (RFC 0132) — the only supported way for a generated app to send mail.
 * See README.md for when and how.
 *
 *   sendEmail({ to, subject, html?, text?, tag?, dedupeKey? })   send (captured on Build, members-only on Rehearsal)
 *   emailLayout({ title, body, button? })                       { html, text } in the platform's mail layout
 *
 * Never add an email SDK, SMTP settings or a provider key.
 */
export { sendEmail, setEmailTransportForTests, type SendEmailInput, type SendEmailResult } from './send-email'
export { emailLayout, type EmailLayoutInput } from './layout'
export { EmailError, type EmailErrorCode } from './errors'
export { setEmailConfigForTests } from './config'
export { emailMessages, emailSuppressions, type EmailMessageRow, type EmailStatus } from './schema'
