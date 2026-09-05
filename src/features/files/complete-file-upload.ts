import { bindFile, completeUpload, FileServiceError, getFile, type FileEntity } from '@internal/features/files'
import { CompleteFileUploadRequest, CompleteFileUploadResponse, HttpResponse, HttpStatus } from '@/generated'

export default async (req: CompleteFileUploadRequest): Promise<CompleteFileUploadResponse> => {
  const { fileId } = req.params
  const entity = req.body?.entity as FileEntity | undefined

  try {
    const existing = await getFile(fileId)
    if (!existing || existing.ownerId !== req.user.acc) {
      return new HttpResponse(HttpStatus.NOT_FOUND, 'That file could not be found.')
    }

    if (entity) await bindFile(fileId, { entity })
    const ref = await completeUpload(fileId)

    return { id: ref.id, filename: ref.filename, contentType: ref.contentType, sizeBytes: ref.sizeBytes }
  } catch (e) {
    if (e instanceof FileServiceError) return new HttpResponse(e.status, e.message)
    throw e
  }
}
