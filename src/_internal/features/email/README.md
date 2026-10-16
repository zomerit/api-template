# Email

Use this — and nothing else — to send the app's own mail: receipts, invitations, notices.
**Requires the Email service** (when it is off, `sendEmail` throws `ServiceOffError`; ask with
`request_service`).

```ts
import { emailLayout, sendEmail, EmailError } from '@internal/features/email'

const { html, text } = emailLayout({
  title: 'Your order has shipped',
  body: `Hi ${name},\n\nOrder **#${order.number}** left our warehouse today.`,
  button: { label: 'Track your order', url: trackUrl },
})
await sendEmail({
  to: customer.email,
  subject: `Order #${order.number} has shipped`,
  html,
  text,
  tag: 'order-shipped',
  dedupeKey: `order-shipped:${order.id}`,
})
```

## Where mail goes

- **Build Server, local checkout:** captured, never sent. The Studio's Sent mail list shows it.
- **Rehearsal:** delivered only to people in the project; mail to anyone else is `held`.
- **Live:** delivered, unless the address bounced or complained before (`suppressed`).

## Rules

- `emailLayout` for the HTML; write the words in Markdown, never table HTML of your own.
- `dedupeKey` for anything sent from a job or a retry: the same key is sent once.
- At most 50 recipients a message. Mail to many people goes from Background jobs, one per job.
- No attachments: link to a file with `getFileUrl` instead.
- Errors throw `EmailError` with a `code`: `invalid_address`, `too_many_recipients`,
  `content_too_large`, `daily_limit_reached`, `sending_paused`, `email_unavailable`.
- **Never** add an email SDK, SMTP settings or a provider key.
- Tests: `setEmailTransportForTests(fake)` and `setEmailConfigForTests({ transport: 'ses', … })`.
