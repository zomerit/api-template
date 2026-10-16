// A deliberately small Markdown for email bodies (RFC 0132 §5): paragraphs, line breaks, **bold**,
// _italic_ / *italic*, [links](https://…), and - or 1. lists. Everything is HTML-escaped first, so
// nothing the caller passes becomes markup; links must be https: or mailto:.

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const SAFE_URL = /^(https:\/\/|mailto:)/i

function inline(text: string, linkStyle: string): string {
  return escapeHtml(text)
    .replace(/\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/g, (_m, label: string, url: string) =>
      SAFE_URL.test(url) ? `<a href="${url}" style="${linkStyle}">${label}</a>` : label
    )
    .replace(/\*\*([^*\n]{1,500})\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])[_*]([^_*\n]{1,500})[_*](?=$|[\s).,!?:;])/g, '$1<em>$2</em>')
}

function inlineText(text: string): string {
  return text
    .replace(/\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/g, (_m, label: string, url: string) =>
      SAFE_URL.test(url) ? `${label} (${url.replace(/^mailto:/i, '')})` : label
    )
    .replace(/\*\*([^*\n]{1,500})\*\*/g, '$1')
    .replace(/(^|[\s(])[_*]([^_*\n]{1,500})[_*](?=$|[\s).,!?:;])/g, '$1$2')
}

type Block = { kind: 'p'; lines: string[] } | { kind: 'ul' | 'ol'; items: string[] }

function blocks(markdown: string): Block[] {
  const out: Block[] = []
  for (const chunk of markdown.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = chunk.split('\n').filter((l) => l.trim() !== '')
    if (lines.length === 0) continue
    if (lines.every((l) => /^\s*[-*]\s+/.test(l)))
      out.push({ kind: 'ul', items: lines.map((l) => l.replace(/^\s*[-*]\s+/, '')) })
    else if (lines.every((l) => /^\s*\d{1,3}[.)]\s+/.test(l)))
      out.push({ kind: 'ol', items: lines.map((l) => l.replace(/^\s*\d{1,3}[.)]\s+/, '')) })
    else out.push({ kind: 'p', lines })
  }
  return out
}

export function markdownToHtml(markdown: string, styles: { p: string; list: string; link: string }): string {
  return blocks(markdown)
    .map((b) => {
      if (b.kind === 'p') return `<p style="${styles.p}">${b.lines.map((l) => inline(l, styles.link)).join('<br>')}</p>`
      const items = b.items.map((i) => `<li style="margin:0 0 6px 0;">${inline(i, styles.link)}</li>`).join('')
      return `<${b.kind} style="${styles.list}">${items}</${b.kind}>`
    })
    .join('\n')
}

export function markdownToText(markdown: string): string {
  return blocks(markdown)
    .map((b) => {
      if (b.kind === 'p') return b.lines.map(inlineText).join('\n')
      return b.items.map((i, n) => `${b.kind === 'ol' ? `${n + 1}.` : '-'} ${inlineText(i)}`).join('\n')
    })
    .join('\n\n')
}
