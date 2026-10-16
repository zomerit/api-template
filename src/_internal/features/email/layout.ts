import { emailConfig } from './config'
import { escapeHtml, markdownToHtml, markdownToText } from './markdown'

export type EmailLayoutInput = {
  title: string
  /** Markdown: paragraphs, **bold**, _italic_, [links](https://…), - and 1. lists. */
  body: string
  button?: { label: string; url: string }
  /** The line inbox lists show after the subject. */
  preheader?: string
  /** Default: "You received this because you have an account at <app>." */
  footer?: string
}

// Colours chosen to keep 4.5:1 on white and on the dark backgrounds clients force.
const INK = '#1f2328'
const MUTED = '#59636e'
const ACCENT = '#0b57d0'
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

/**
 * The platform's mail layout (RFC 0132 §5): a 600px table with inline styles, the app's name and
 * logo on top, the body, an optional button and a footer. The agent writes words; this owns the
 * HTML that has to survive Gmail and Outlook.
 */
export function emailLayout(input: EmailLayoutInput): { html: string; text: string } {
  const cfg = emailConfig()
  const app = cfg.fromName
  const footer = input.footer ?? `You received this because you have an account at ${app}.`
  const button =
    input.button && /^https:\/\//i.test(input.button.url)
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 8px 0;"><tr><td style="border-radius:6px;background:${ACCENT};">` +
        `<a href="${escapeHtml(input.button.url)}" style="display:inline-block;padding:12px 22px;font-family:${FONT};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(input.button.label)}</a>` +
        `</td></tr></table>`
      : ''
  const header = cfg.logoUrl
    ? `<img src="${escapeHtml(cfg.logoUrl)}" alt="${escapeHtml(app)}" height="40" style="display:block;height:40px;width:auto;border:0;">`
    : `<div style="font-family:${FONT};font-size:18px;font-weight:700;color:${INK};">${escapeHtml(app)}</div>`
  const body = markdownToHtml(input.body, {
    p: `margin:0 0 16px 0;font-family:${FONT};font-size:16px;line-height:24px;color:${INK};`,
    list: `margin:0 0 16px 0;padding-left:22px;font-family:${FONT};font-size:16px;line-height:24px;color:${INK};`,
    link: `color:${ACCENT};text-decoration:underline;`,
  })
  const preheader = input.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(input.preheader)}</div>`
    : ''

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(input.title)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:8px;">
<tr><td style="padding:28px 32px 8px 32px;">${header}</td></tr>
<tr><td style="padding:16px 32px 8px 32px;">
<h1 style="margin:0 0 16px 0;font-family:${FONT};font-size:22px;line-height:30px;color:${INK};">${escapeHtml(input.title)}</h1>
${body}
${button}
</td></tr>
<tr><td style="padding:16px 32px 28px 32px;border-top:1px solid #e3e6ea;font-family:${FONT};font-size:13px;line-height:20px;color:${MUTED};">${escapeHtml(footer)}</td></tr>
</table>
</td></tr></table>
</body></html>`

  const text = [
    input.title,
    '',
    markdownToText(input.body),
    ...(input.button && /^https:\/\//i.test(input.button.url)
      ? ['', `${input.button.label}: ${input.button.url}`]
      : []),
    '',
    '—',
    footer,
  ].join('\n')

  return { html, text }
}
