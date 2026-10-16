// RFC 0136 §5 — a document becomes passages of about 3,000 characters, split on paragraphs, then
// sentences, then words, with 300 characters carried over so a sentence across a cut is found
// from either side. The title leads the first passage.

const TARGET = 3_000
const OVERLAP = 300

function pieces(text: string): string[] {
  const out: string[] = []
  for (const paragraph of text.split(/\n{2,}/)) {
    const p = paragraph.trim()
    if (!p) continue
    if (p.length <= TARGET) out.push(p)
    else {
      for (const sentence of p.split(/(?<=[.!?])\s+/)) {
        if (sentence.length <= TARGET) out.push(sentence)
        else for (let i = 0; i < sentence.length; i += TARGET) out.push(sentence.slice(i, i + TARGET))
      }
    }
  }
  return out
}

export function chunkText(title: string | undefined, text: string): string[] {
  const chunks: string[] = []
  let current = title?.trim() ? `${title.trim()}\n\n` : ''
  for (const piece of pieces(text)) {
    if (current.length + piece.length + 2 > TARGET && current.trim()) {
      chunks.push(current.trim())
      current = `${current.slice(-OVERLAP).replace(/^\S*\s/, '')}\n\n`
    }
    current += `${piece}\n\n`
  }
  if (current.trim()) chunks.push(current.trim())
  return chunks.length ? chunks : [title?.trim() || ' ']
}
