import { describe, expect, it } from 'vitest'
import { chunkText } from './chunk'

describe('chunkText (RFC 0136 §5)', () => {
  it('keeps a short document whole, title first', () => {
    expect(chunkText('Late parcel', 'It came three weeks late.')).toEqual(['Late parcel\n\nIt came three weeks late.'])
  })

  it('cuts a long document near 3,000 characters with an overlap', () => {
    const paragraph = 'The parcel was late again. '.repeat(40).trim()
    const chunks = chunkText(undefined, Array.from({ length: 8 }, () => paragraph).join('\n\n'))
    expect(chunks.length).toBeGreaterThan(2)
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(3_400)
    expect(chunks[1].slice(0, 100)).toContain('late')
  })

  it('splits one huge sentence by size', () => {
    const chunks = chunkText(undefined, 'x'.repeat(10_000))
    expect(chunks.length).toBeGreaterThanOrEqual(4)
  })
})
