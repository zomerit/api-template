import { createUpload, FileServiceError, type FileEntity, type FileVisibility } from '@internal/features/files'
import { CreateFileUploadRequest, CreateFileUploadResponse, HttpResponse } from '@/generated'

export default async (req: CreateFileUploadRequest): Promise<CreateFileUploadResponse> => {
  const { filename, contentType, sizeBytes, visibility, entity } = req.body

  try {
    // `ownerId` always comes from the session — a client that could name the owner could plant
    // a file on another user.
    const result = await createUpload({
      filename,
      contentType,
      sizeBytes,
      visibility: (visibility as FileVisibility | undefined) ?? 'private',
      ownerId: req.user.acc,
      entity: entity as FileEntity | undefined,
    })
    return result
  } catch (e) {
    if (e instanceof FileServiceError) return new HttpResponse(e.status, e.message)
    throw e
  }
}
