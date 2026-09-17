import { beforeEach, describe, expect, it, vi } from 'vitest'

const { filesConfig } = vi.hoisted(() => ({
  filesConfig: {
    mode: 'local' as 'local' | 's3',
    provisionedEnv: false,
    appKey: 'app',
    bucket: '',
    localDir: `${process.env.TMPDIR ?? '/tmp'}/app-files-select-${process.pid}`,
    urlTtlSeconds: 900,
    maxSizeMb: 25,
  },
}))

vi.mock('@/config', () => ({ config: { region: 'eu-west-1', files: filesConfig } }))
vi.mock('@/app', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { filesDriver, resetFilesDriver } from './index'

beforeEach(() => {
  resetFilesDriver()
  filesConfig.mode = 'local'
  filesConfig.provisionedEnv = false
  filesConfig.bucket = ''
})

describe('filesDriver', () => {
  it('uses the local transport where nothing is provisioned — the Build server', () => {
    expect(filesDriver().mode).toBe('local')
  })

  it('uses the bucket once the environment has one', () => {
    filesConfig.mode = 's3'
    filesConfig.provisionedEnv = true
    filesConfig.bucket = 'proj-prod-files-1234'

    expect(filesDriver().mode).toBe('s3')
  })

  /**
   * The case that shipped to Live: the File service was never enabled for the environment, so
   * no files-* params existed and the plugin quietly fell back to the local transport. It then
   * handed the browser upload URLs pointing at routes that cannot work there. Failing here says
   * what is wrong instead.
   */
  it('refuses the local transport on a provisioned server rather than standing in for storage', () => {
    filesConfig.provisionedEnv = true

    expect(() => filesDriver()).toThrowError(/File storage is not set up/i)
  })
})
