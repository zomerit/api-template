import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CompleteFileUploadRequest,
  CreateFileUploadRequest,
  GetFileUrlsRequest,
  HttpResponse,
} from '@/generated'
import { HttpStatus } from '@/generated'

const { fakeFiles, state } = vi.hoisted(() => {
  type FakeFile = {
    id: string
    filename: string
    contentType: string
    sizeBytes: number
    visibility: 'public' | 'private' | 'tmp'
    ownerId: string | null
    entity: { table: string; id: string } | null
    status: 'pending' | 'ready'
  }

  const state = { files: new Map<string, FakeFile>() }

  class FakeFileServiceError extends Error {
    status: number
    code: string
    constructor(message: string, status: number, code: string) {
      super(message)
      this.status = status
      this.code = code
    }
  }

  const fakeFiles = {
    createUpload: vi.fn(
      async (args: Partial<FakeFile> & { filename: string; contentType: string; sizeBytes: number }) => {
        const id = `file-${state.files.size + 1}`
        state.files.set(id, {
          id,
          filename: args.filename,
          contentType: args.contentType,
          sizeBytes: args.sizeBytes,
          visibility: (args.visibility as FakeFile['visibility']) ?? 'private',
          ownerId: args.ownerId ?? null,
          entity: (args.entity as FakeFile['entity']) ?? null,
          status: 'pending',
        })
        return { fileId: id, uploadUrl: `https://upload/${id}`, headers: { 'Content-Type': args.contentType } }
      }
    ),
    completeUpload: vi.fn(async (fileId: string) => {
      const file = state.files.get(fileId)
      if (!file) throw new FakeFileServiceError('That file could not be found.', 404, 'not_found')
      file.status = 'ready'
      return file
    }),
    bindFile: vi.fn(async (fileId: string, args: { entity?: FakeFile['entity'] | null }) => {
      const file = state.files.get(fileId)
      if (!file) throw new FakeFileServiceError('That file could not be found.', 404, 'not_found')
      if ('entity' in args) file.entity = args.entity ?? null
      return file
    }),
    getFile: vi.fn(async (fileId: string) => state.files.get(fileId) ?? null),
    getFileUrl: vi.fn(async (fileId: string) => `https://signed/${fileId}`),
    FileServiceError: FakeFileServiceError,
  }

  return { fakeFiles, state }
})

vi.mock('@internal/features/files', () => fakeFiles)

import completeFileUpload from './complete-file-upload'
import createFileUpload from './create-file-upload'
import getFileUrls from './get-file-urls'

const userSession = (acc: string) => ({
  acc,
  email: 'a@example.com',
  firstName: 'A',
  lastName: 'B',
  expiresAt: 0,
  createdAt: 0,
  sub: acc,
  sid: 's1',
})

/** `GetFileUrlsDto.urls` is `unknown` on the wire contract — the map shape lives here. */
const urlsOf = (res: unknown) => (res as { urls: Record<string, string | undefined> }).urls

/** The refusal arm of a response union. */
const statusOf = (res: unknown) => (res as HttpResponse).status

beforeEach(() => {
  state.files.clear()
  vi.clearAllMocks()
})

describe('POST /files/uploads', () => {
  it('always takes ownerId from the session, never the request body', async () => {
    const res = await createFileUpload({
      // `ownerId` is deliberately not on the contract — the point of the test is that a body
      // claiming one is ignored in favour of the session.
      body: { filename: 'a.png', contentType: 'image/png', sizeBytes: 10, ownerId: 'someone-else' },
      user: userSession('owner-1'),
    } as unknown as CreateFileUploadRequest)

    expect('fileId' in res).toBe(true)
    expect(fakeFiles.createUpload).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'owner-1' }))
  })
})

describe('POST /files/uploads/{fileId}/complete', () => {
  it('binds the entity and finalizes the file', async () => {
    const { fileId } = await fakeFiles.createUpload({
      filename: 'a.png',
      contentType: 'image/png',
      sizeBytes: 10,
      ownerId: 'owner-1',
    })

    const res = await completeFileUpload({
      params: { fileId },
      body: { entity: { table: 'tasks', id: 'task-1' } },
      user: userSession('owner-1'),
    } as CompleteFileUploadRequest)

    expect(res).toMatchObject({ id: fileId, filename: 'a.png' })
    expect(fakeFiles.bindFile).toHaveBeenCalledWith(fileId, { entity: { table: 'tasks', id: 'task-1' } })
  })

  it('refuses to complete a file owned by someone else', async () => {
    const { fileId } = await fakeFiles.createUpload({
      filename: 'a.png',
      contentType: 'image/png',
      sizeBytes: 10,
      ownerId: 'owner-1',
    })

    const res = await completeFileUpload({
      params: { fileId },
      body: {},
      user: userSession('owner-2'),
    } as CompleteFileUploadRequest)
    expect(statusOf(res)).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('POST /files/urls', () => {
  it('resolves the owner’s own private file', async () => {
    const { fileId } = await fakeFiles.createUpload({
      filename: 'a.png',
      contentType: 'image/png',
      sizeBytes: 10,
      ownerId: 'owner-1',
    })
    await fakeFiles.completeUpload(fileId)

    const res = await getFileUrls({ body: { fileIds: [fileId] }, user: userSession('owner-1') } as GetFileUrlsRequest)
    expect(urlsOf(res)[fileId]).toBe(`https://signed/${fileId}`)
  })

  it('omits a private file for a non-owner rather than erroring', async () => {
    const { fileId } = await fakeFiles.createUpload({
      filename: 'a.png',
      contentType: 'image/png',
      sizeBytes: 10,
      ownerId: 'owner-1',
    })
    await fakeFiles.completeUpload(fileId)

    const res = await getFileUrls({ body: { fileIds: [fileId] }, user: userSession('stranger') } as GetFileUrlsRequest)
    expect(urlsOf(res)[fileId]).toBeUndefined()
  })

  it('lets a stranger read a public file', async () => {
    const { fileId } = await fakeFiles.createUpload({
      filename: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 10,
      ownerId: 'owner-1',
      visibility: 'public',
    })
    await fakeFiles.completeUpload(fileId)

    const res = await getFileUrls({ body: { fileIds: [fileId] }, user: userSession('stranger') } as GetFileUrlsRequest)
    expect(urlsOf(res)[fileId]).toBe(`https://signed/${fileId}`)
  })

  it('omits a file that is still pending', async () => {
    const { fileId } = await fakeFiles.createUpload({
      filename: 'a.png',
      contentType: 'image/png',
      sizeBytes: 10,
      ownerId: 'owner-1',
    })

    const res = await getFileUrls({ body: { fileIds: [fileId] }, user: userSession('owner-1') } as GetFileUrlsRequest)
    expect(urlsOf(res)[fileId]).toBeUndefined()
  })

  it('rejects a request over the id cap', async () => {
    const fileIds = Array.from({ length: 51 }, (_, i) => `file-${i}`)
    const res = await getFileUrls({ body: { fileIds }, user: userSession('owner-1') } as GetFileUrlsRequest)
    expect(statusOf(res)).toBe(HttpStatus.BAD_REQUEST)
  })
})
