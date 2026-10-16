import { HttpResponse, HttpStatus } from '@/generated'

/** The jobs Studio routes answer only Sapilon's Studio (RFC 0133 §8). */
export function studioOnly(req: { studio?: unknown }): HttpResponse | null {
  return req.studio ? null : new HttpResponse(HttpStatus.FORBIDDEN, 'Only the Studio can ask this')
}
