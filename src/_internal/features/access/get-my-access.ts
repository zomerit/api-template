import { db } from '@/app'
import { GetMyAccessRequest, GetMyAccessResponse, HttpResponse, HttpStatus } from '@/generated'
import { accessFor } from './lib/access-for'
import { getDeclaration } from './lib/state'

/** GET /access/me — the caller's compiled allows and denies, so the web can hide what the api would refuse. */
export default async (req: GetMyAccessRequest): Promise<GetMyAccessResponse> => {
  if (!getDeclaration()) return new HttpResponse(HttpStatus.NOT_FOUND, 'This app has no access model')
  const { compiled, roles } = await accessFor(db, req.user.acc)
  const strip = (pairs: { action: string; resource: string }[]) =>
    pairs.map(({ action, resource }) => ({ action, resource }))
  return { roles, compiled: { allow: strip(compiled.allow), deny: strip(compiled.deny) } }
}
