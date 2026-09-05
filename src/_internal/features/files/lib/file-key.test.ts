import { describe, expect, it } from 'vitest'
import { buildFileKey, sanitizeFilename } from './file-key'

describe('buildFileKey', () => {
  it('lays the key out as <appKey>/<visibility>/<uuid>/<filename> (RFC 0073 §4)', () => {
    expect(buildFileKey('otopic', 'private', 'abc-123', 'receipt.pdf')).toBe('otopic/private/abc-123/receipt.pdf')
  })

  it('keeps the key on one path level per segment even when the filename carries a path', () => {
    const key = buildFileKey('app', 'public', 'id', '../../etc/passwd')
    expect(key).toBe('app/public/id/passwd')
    expect(key.split('/')).toHaveLength(4)
  })
})

describe('sanitizeFilename', () => {
  it('strips directories and traversal', () => {
    expect(sanitizeFilename('/tmp/../secrets/key.pem')).toBe('key.pem')
    expect(sanitizeFilename('..')).toBe('file')
  })

  it('replaces characters that would give the key a second meaning', () => {
    expect(sanitizeFilename('in?voice#1.pdf')).toBe('in_voice_1.pdf')
  })

  it('keeps spaces, dots and dashes, and caps the length', () => {
    expect(sanitizeFilename('Q4 report-final.v2.pdf')).toBe('Q4 report-final.v2.pdf')
    expect(sanitizeFilename(`${'a'.repeat(400)}.pdf`)).toHaveLength(200)
  })

  it('falls back to a name when nothing survives', () => {
    expect(sanitizeFilename('')).toBe('file')
  })
})
