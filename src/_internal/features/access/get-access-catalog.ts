import { GetAccessCatalogRequest, GetAccessCatalogResponse, HttpResponse, HttpStatus } from '@/generated'
import { getDeclaration } from './lib/state'

/** GET /access/catalog — the vocabulary the editor draws its grid and checklist from. */
export default async (_req: GetAccessCatalogRequest): Promise<GetAccessCatalogResponse> => {
  const declaration = getDeclaration()
  if (!declaration) return new HttpResponse(HttpStatus.NOT_FOUND, 'This app has no access model')
  return {
    actions: Object.entries(declaration.actions).map(([key, decl]) => ({
      key,
      label: decl.label ?? key,
      implies: decl.implies ?? [],
    })),
    resources: Object.entries(declaration.resources).map(([key, decl]) => ({
      key,
      label: decl.label ?? key,
      actions: decl.actions,
      records: decl.records ?? false,
    })),
    permissions: Object.entries(declaration.permissions).map(([key, decl]) => ({
      key,
      label: decl.label,
      ...(decl.description && { description: decl.description }),
      grants: decl.grants,
    })),
    defaultRole: declaration.defaultRole,
  }
}
