import { HttpResponse, HttpStatus } from '@/generated'

/** The email Studio routes answer only Sapilon's Studio (RFC 0132 §9): the aside reads them per server. */
export function studioOnly(req: { studio?: unknown }): HttpResponse | null {
  return req.studio ? null : new HttpResponse(HttpStatus.FORBIDDEN, 'Only the Studio can ask this')
}
