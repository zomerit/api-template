import { describe, expect, it } from 'vitest'
import { trimTrailing } from './trim-trailing'

describe('trimTrailing', () => {
  it('drops every trailing copy of the character', () => {
    expect(trimTrailing('https://a.com///', '/')).toBe('https://a.com')
    expect(trimTrailing('a.b...', '.')).toBe('a.b')
  })

  it('leaves the rest alone', () => {
    expect(trimTrailing('/a/b', '/')).toBe('/a/b')
    expect(trimTrailing('', '/')).toBe('')
    expect(trimTrailing('///', '/')).toBe('')
  })
})
