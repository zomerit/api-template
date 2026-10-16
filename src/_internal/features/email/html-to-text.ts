const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' }

/** Drops `<tag …>…</tag>` blocks (style, script, head) by scanning, not by a backtracking regex. */
function dropBlocks(html: string, tags: string[]): string {
  let out = html
  for (const tag of tags) {
    let lower = out.toLowerCase()
    let start = lower.indexOf(`<${tag}`)
    while (start !== -1) {
      const close = lower.indexOf(`</${tag}>`, start)
      const end = close === -1 ? out.length : close + tag.length + 3
      out = out.slice(0, start) + out.slice(end)
      lower = out.toLowerCase()
      start = lower.indexOf(`<${tag}`, start)
    }
  }
  return out
}

/** Removes every `<…>`, in one pass. An unclosed `<` keeps the rest of the text. */
function stripTags(html: string): string {
  let out = ''
  let i = 0
  while (i < html.length) {
    const open = html.indexOf('<', i)
    if (open === -1) return out + html.slice(i)
    const close = html.indexOf('>', open)
    if (close === -1) return out + html.slice(i)
    out += html.slice(i, open)
    i = close + 1
  }
  return out
}

/**
 * A plain-text twin for an HTML message, when the caller gave only HTML. Good enough for the text
 * part mail clients fall back to — not a renderer. Links keep their address: `label (https://…)`.
 */
export function htmlToText(html: string): string {
  const marked = dropBlocks(html, ['style', 'script', 'head'])
    .replace(/<a\b([^>]*)>([^<]*)<\/a>/gi, (_m, attrs: string, label: string) => {
      const href = /\bhref="([^"]*)"/i.exec(attrs)?.[1] ?? ''
      const shown = label.trim()
      if (!href) return shown
      return shown && shown !== href ? `${shown} (${href})` : href
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|table)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/li>/gi, '\n')
  const text = stripTags(marked).replace(/&(#39|[a-z]+);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m)
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
