import fs from 'fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FILES_DEFAULT_ALLOWED_CONTENT_TYPES } from '@/constants'

// A fake `files` row: the shape is whatever the plugin writes, so only the columns the
// assertions read back are typed (the rest stay `unknown` rather than making the row `any`).
type FileRow = Record<string, unknown> & { key?: string; status?: string; visibility?: string }

// `vi.hoisted` runs ahead of the mock factories below, which is the only way they can share
// state with the test body — plain consts up here are still in their temporal dead zone when
// the factories run.
const { localDir, FILE_ID, filesConfig, state, thenable } = vi.hoisted(() => {
  const filesConfig = {
    mode: 'local' as 'local' | 's3',
    appKey: 'my-app',
    bucket: '',
    publicBaseUrl: '',
    maxSizeMb: 25,
    quotaGb: 10,
    // Set from the shipped default in `beforeEach`, which can reach the real constant.
    allowedContentTypes: '',
    localDir: `${process.env.TMPDIR ?? '/tmp'}/app-files-caps-${process.pid}`,
    urlTtlSeconds: 900,
  }

  // A stand-in for the app's database. The plugin only ever uses the core query builder, so
  // the surface to fake is small: one aggregate for the quota check, plain row reads and
  // writes for everything else.
  const state = { usedBytes: '0', rows: [] as FileRow[] }

  const thenable = (value: unknown) => {
    const chain = Promise.resolve(value) as Promise<unknown> & Record<string, unknown>
    chain.where = () => thenable(value)
    chain.limit = () => thenable(value)
    chain.returning = () => thenable(value)
    return chain
  }

  return {
    localDir: filesConfig.localDir,
    FILE_ID: '0199a0f0-0000-7000-8000-000000000001',
    filesConfig,
    state,
    thenable,
  }
})

vi.mock('@/config', () => ({
  config: { region: 'eu-west-1', authTokenSecret: 'test-secret', files: filesConfig },
}))

vi.mock('@/app', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  db: {
    execute: async () => ({ rows: [{ id: FILE_ID }] }),
    // `select({ total })` is the quota aggregate; a bare `select()` reads rows.
    select: (fields?: unknown) => ({ from: () => thenable(fields ? [{ total: state.usedBytes }] : state.rows) }),
    insert: () => ({
      values: (row: FileRow) => {
        const stored = { ownerId: null, entityTable: null, entityId: null, createdAt: new Date(), ...row }
        state.rows = [stored]
        return thenable([stored])
      },
    }),
    update: () => ({
      set: (patch: FileRow) => {
        state.rows = state.rows.map((row) => ({ ...row, ...patch }))
        return thenable(state.rows)
      },
    }),
    delete: () => {
      state.rows = []
      return thenable([])
    },
  },
}))

import { bindFile } from './bind-file'
import { completeUpload } from './complete-upload'
import { createUpload } from './create-upload'
import { deleteFile } from './delete-file'
import { LocalFilesDriver } from './drivers/local-driver'
import { getFile, getFileUrl } from './get-file-url'
import { saveFile } from './save-file'
import { resetServices } from '../services'

const driver = new LocalFilesDriver()

beforeEach(() => {
  // The plugin refuses to run while Files is off (RFC 0127); a project's services.json must not decide this suite.
  resetServices(['files'])
  state.usedBytes = '0'
  state.rows = []
  Object.assign(filesConfig, { maxSizeMb: 25, quotaGb: 10, allowedContentTypes: FILES_DEFAULT_ALLOWED_CONTENT_TYPES })
})
afterAll(async () => {
  await fs.rm(localDir, { recursive: true, force: true })
})

describe('createUpload', () => {
  it('hands back a working upload URL, never a placeholder', async () => {
    const { fileId, uploadUrl, headers } = await createUpload({
      filename: 'receipt.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    })

    expect(fileId).toBe(FILE_ID)
    expect(headers).toEqual({ 'Content-Type': 'application/pdf' })
    // The one regression that matters: a URL the browser cannot actually PUT to.
    expect(uploadUrl).not.toContain('placeholder')
    expect(uploadUrl).toMatch(/^\/api\/_files\/local\/.+[?&]token=[a-f0-9]{64}$/)
  })

  it('writes a pending row keyed per RFC 0073 §4', async () => {
    await createUpload({
      filename: 'receipt.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
      entity: { table: 'topics', id: 'topic-1' },
    })

    expect(state.rows[0]).toMatchObject({
      key: `my-app/private/${FILE_ID}/receipt.pdf`,
      status: 'pending',
      visibility: 'private',
      entityTable: 'topics',
      entityId: 'topic-1',
    })
  })

  it('defaults to private — public delivery is always asked for explicitly', async () => {
    await createUpload({ filename: 'a.png', contentType: 'image/png', sizeBytes: 10 })
    expect(state.rows[0].visibility).toBe('private')
  })

  it('rejects a file over the size cap, with a message meant for the user', async () => {
    filesConfig.maxSizeMb = 1
    await expect(
      createUpload({ filename: 'big.pdf', contentType: 'application/pdf', sizeBytes: 2 * 1024 * 1024 })
    ).rejects.toThrow('This file is too large — the maximum file size is 1 MB.')
    expect(state.rows).toHaveLength(0)
  })

  it('rejects a content type the service does not accept', async () => {
    await expect(createUpload({ filename: 'run.sh', contentType: 'application/x-sh', sizeBytes: 10 })).rejects.toThrow(
      'Files of type "application/x-sh" are not allowed.'
    )
  })

  it('rejects an upload that would take the project past its storage quota', async () => {
    filesConfig.quotaGb = 1
    state.usedBytes = String(1024 * 1024 * 1024 - 5)
    await expect(createUpload({ filename: 'a.png', contentType: 'image/png', sizeBytes: 100 })).rejects.toThrow(
      /Your storage is full \(1 GB\)/
    )
  })
})

describe('completeUpload', () => {
  it('refuses to finalize a row whose object never landed', async () => {
    await createUpload({ filename: 'receipt.pdf', contentType: 'application/pdf', sizeBytes: 1024 })
    await expect(completeUpload(FILE_ID)).rejects.toThrow('The upload did not finish — please try again.')
    expect(state.rows[0].status).toBe('pending')
  })

  it('flips the row to ready once the object is there', async () => {
    const { fileId } = await createUpload({ filename: 'receipt.pdf', contentType: 'application/pdf', sizeBytes: 1024 })
    await driver.put(state.rows[0].key!, Buffer.from('pdf-bytes'), 'application/pdf')

    const ref = await completeUpload(fileId)
    expect(ref).toMatchObject({ id: FILE_ID, filename: 'receipt.pdf', status: 'ready', sizeBytes: 1024 })
  })

  it('is idempotent', async () => {
    await createUpload({ filename: 'receipt.pdf', contentType: 'application/pdf', sizeBytes: 1024 })
    await driver.put(state.rows[0].key!, Buffer.from('pdf-bytes'), 'application/pdf')

    await completeUpload(FILE_ID)
    await expect(completeUpload(FILE_ID)).resolves.toMatchObject({ status: 'ready' })
  })

  it('reports a file that was never created', async () => {
    await expect(completeUpload(FILE_ID)).rejects.toThrow('That file could not be found.')
  })
})

describe('bindFile', () => {
  it('attaches an entity to a file that had none', async () => {
    const { fileId } = await createUpload({ filename: 'shot.png', contentType: 'image/png', sizeBytes: 10 })
    const ref = await bindFile(fileId, { entity: { table: 'tasks', id: 'task-1' } })
    expect(ref.entity).toEqual({ table: 'tasks', id: 'task-1' })
  })

  it('clears an entity with null', async () => {
    const { fileId } = await createUpload({
      filename: 'shot.png',
      contentType: 'image/png',
      sizeBytes: 10,
      entity: { table: 'tasks', id: 'task-1' },
    })
    const ref = await bindFile(fileId, { entity: null })
    expect(ref.entity).toBeNull()
  })

  it('leaves columns not present in args untouched', async () => {
    const { fileId } = await createUpload({
      filename: 'shot.png',
      contentType: 'image/png',
      sizeBytes: 10,
      ownerId: 'user-1',
    })
    const ref = await bindFile(fileId, { entity: { table: 'tasks', id: 'task-1' } })
    expect(ref.ownerId).toBe('user-1')
  })

  it('throws on an unknown file id', async () => {
    await expect(bindFile(FILE_ID, { entity: null })).rejects.toThrow('That file could not be found.')
  })
})

describe('saveFile → getFileUrl → deleteFile', () => {
  it('round-trips a file the app produced itself', async () => {
    const ref = await saveFile({ data: 'id,name\n1,Ada\n', filename: 'export.csv', contentType: 'text/csv' })
    expect(ref).toMatchObject({ status: 'ready', filename: 'export.csv', contentType: 'text/csv' })

    const key = state.rows[0].key!
    expect(await driver.exists(key)).toBe(true)

    const url = await getFileUrl(ref.id)
    expect(url).toContain(encodeURIComponent(key))
    expect(url).toMatch(/token=[a-f0-9]{64}/)

    await deleteFile(ref.id)
    expect(await driver.exists(key)).toBe(false)
    expect(state.rows).toHaveLength(0)
  })

  it('serves a public file from a stable URL with no signature', async () => {
    const ref = await saveFile({ data: 'x', filename: 'logo.png', contentType: 'image/png', visibility: 'public' })
    const url = await getFileUrl(ref.id)

    expect(state.rows[0].key).toBe(`my-app/public/${FILE_ID}/logo.png`)
    expect(url).not.toContain('token=')
  })

  it('will not issue a URL for a file that is still pending', async () => {
    await createUpload({ filename: 'receipt.pdf', contentType: 'application/pdf', sizeBytes: 10 })
    await expect(getFileUrl(FILE_ID)).rejects.toThrow('The upload did not finish — please try again.')
  })

  it('exposes metadata for the app to authorize against, without a URL', async () => {
    const ref = await saveFile({
      data: 'x',
      filename: 'contract.pdf',
      contentType: 'application/pdf',
      ownerId: 'user-1',
    })
    await expect(getFile(ref.id)).resolves.toMatchObject({ ownerId: 'user-1', filename: 'contract.pdf' })
  })

  it('answers a file that does not exist with null rather than throwing', async () => {
    await expect(getFile(FILE_ID)).resolves.toBeNull()
  })
})
