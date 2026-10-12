import { GetAccessStudioRequest, GetAccessStudioResponse, HttpResponse, HttpStatus } from '@/generated'
import { getDeclaration } from './lib/state'

/** GET /access/studio — the handshake Sapilon's Studio uses to learn this server can be managed (RFC 0124 §6.4). */
export default async (req: GetAccessStudioRequest): Promise<GetAccessStudioResponse> => {
  if (!getDeclaration()) return new HttpResponse(HttpStatus.NOT_FOUND, 'This app has no access model')
  if (!req.studio) return new HttpResponse(HttpStatus.FORBIDDEN, 'Only the Studio can ask this')
  return { version: 1 }
}
