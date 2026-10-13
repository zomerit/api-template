import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../ai', () => ({ ai: { isConfigured: () => false } }))
vi.mock('../../app/monitor-reporter', () => ({ reportServiceOff: vi.fn() }))

import { reportServiceOff } from '../../app/monitor-reporter'
import { ServiceOffError, ServicesConfigError } from './errors'
import { isLegacyServices, isServiceOn, loadServices, requireService, resetServices } from './load-services'

const write = (content: string) => {
  const file = join(mkdtempSync(join(tmpdir(), 'services-')), 'services.json')
  writeFileSync(file, content)
  return file
}

afterEach(() => resetServices())

describe('loadServices', () => {
  it('returns null (legacy mode) when the file is missing', () => {
    expect(loadServices(join(tmpdir(), 'no-such-services.json'))).toBeNull()
  })
  it('reads an empty list and a valid list', () => {
    expect(loadServices(write('{"services":[]}'))).toEqual([])
    expect(loadServices(write('{"services":["files","notifications"]}'))).toEqual(['files', 'notifications'])
  })
  it.each([
    ['invalid JSON', '{'],
    ['a non-object', '[]'],
    ['a non-array', '{"services":"files"}'],
    ['an unknown key', '{"services":["queue"]}'],
    ['a duplicate', '{"services":["files","files"]}'],
  ])('rejects %s', (_label, text) => {
    expect(() => loadServices(write(text))).toThrow(ServicesConfigError)
  })
})

describe('isServiceOn', () => {
  it('in legacy mode treats Files and Notifications as on and Email as off', () => {
    resetServices(null)
    expect(isLegacyServices()).toBe(true)
    expect(isServiceOn('files')).toBe(true)
    expect(isServiceOn('notifications')).toBe(true)
    expect(isServiceOn('email')).toBe(false)
    expect(isServiceOn('ai')).toBe(false)
  })
  it('follows the file otherwise', () => {
    resetServices(['notifications'])
    expect(isServiceOn('notifications')).toBe(true)
    expect(isServiceOn('files')).toBe(false)
  })
})

describe('requireService', () => {
  it('throws ServiceOffError and reports once per call when off', () => {
    resetServices([])
    expect(() => requireService('files', 'saveFile')).toThrow(ServiceOffError)
    expect(reportServiceOff).toHaveBeenCalledWith('files', 'saveFile')
  })
  it('passes when on', () => {
    resetServices(['files'])
    expect(() => requireService('files', 'saveFile')).not.toThrow()
  })
})
