import { FileServiceError, getFile, getFileUrl } from '@internal/features/files'
import { GetFileUrlsRequest, GetFileUrlsResponse, HttpResponse, HttpStatus } from '@/generated'
import { authorizeFile } from './lib/authorize-file'

const MAX_IDS_PER_CALL = 50

export default async (req: GetFileUrlsRequest): Promise<GetFileUrlsResponse> => {
  const { fileIds } = req.body

  if (fileIds.length > MAX_IDS_PER_CALL) {
    return new HttpResponse(HttpStatus.BAD_REQUEST, `At most ${MAX_IDS_PER_CALL} file ids per call.`)
  }

  try {
    const entries = await Promise.all(
      fileIds.map(async (fileId): Promise<[string, string] | null> => {
        const file = await getFile(fileId)
        if (!file || file.status !== 'ready') return null
        if (!(await authorizeFile(file, req.user.acc))) return null
        return [fileId, await getFileUrl(fileId)]
      })
    )

    return { urls: Object.fromEntries(entries.filter((entry): entry is [string, string] => entry !== null)) }
  } catch (e) {
    if (e instanceof FileServiceError) return new HttpResponse(e.status, e.message)
    throw e
  }
}
