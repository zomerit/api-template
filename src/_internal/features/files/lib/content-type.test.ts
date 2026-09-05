import { describe, expect, it } from 'vitest'
import { FILES_DEFAULT_ALLOWED_CONTENT_TYPES } from '@/constants'
import { isContentTypeAllowed, normalizeContentType } from './content-type'

describe('normalizeContentType', () => {
  it('drops parameters and lower-cases', () => {
    expect(normalizeContentType('TEXT/CSV; charset=utf-8')).toBe('text/csv')
  })
})

describe('isContentTypeAllowed', () => {
  it('matches exact types, families, and the wildcard', () => {
    expect(isContentTypeAllowed('image/png', 'image/png')).toBe(true)
    expect(isContentTypeAllowed('image/png', 'image/*')).toBe(true)
    expect(isContentTypeAllowed('image/png', '*')).toBe(true)
    expect(isContentTypeAllowed('application/pdf', 'image/*')).toBe(false)
  })

  it('lets a deny entry beat the wildcard that would otherwise allow it', () => {
    expect(isContentTypeAllowed('application/x-sh', '*,!application/x-sh')).toBe(false)
    expect(isContentTypeAllowed('image/png', '*,!application/x-sh')).toBe(true)
  })

  it('ignores charset parameters when matching', () => {
    expect(isContentTypeAllowed('text/csv; charset=utf-8', 'text/csv')).toBe(true)
  })

  it('allows ordinary uploads and refuses executables under the shipped default', () => {
    for (const type of ['image/png', 'application/pdf', 'text/csv', 'application/json']) {
      expect(isContentTypeAllowed(type, FILES_DEFAULT_ALLOWED_CONTENT_TYPES)).toBe(true)
    }
    for (const type of ['application/x-msdownload', 'application/x-sh', 'application/x-executable']) {
      expect(isContentTypeAllowed(type, FILES_DEFAULT_ALLOWED_CONTENT_TYPES)).toBe(false)
    }
  })

  it('refuses everything when the expression allows nothing', () => {
    expect(isContentTypeAllowed('image/png', '')).toBe(false)
  })
})
