import { CreatePersonalTokenRequest, CreatePersonalTokenResponse, HttpResponse, HttpStatus } from '@/generated'
import { settingsOf } from './declare'
import { requireMcp } from './load-mcp'
import { PERSONAL_DEFAULT_DAYS, createPersonalToken } from './lib/tokens'

/** RFC 0153 §8.2 — a personal token. The answer is the only time it is ever shown. */
export default async (req: CreatePersonalTokenRequest): Promise<CreatePersonalTokenResponse> => {
  const definition = await requireMcp('personal tokens')
  const declared = new Set(definition.scopes.map((s) => s.name))
  const scopes = [...new Set(req.body.scopes)]
  const unknown = scopes.filter((s) => !declared.has(s))
  if (unknown.length > 0) return new HttpResponse(HttpStatus.BAD_REQUEST, `Unknown scope: ${unknown.join(', ')}`)
  const name = req.body.name.trim().replace(/\s+/g, ' ')
  if (!name) return new HttpResponse(HttpStatus.BAD_REQUEST, 'Give the token a name.')
  const expiresInDays = req.body.expiresInDays ?? PERSONAL_DEFAULT_DAYS
  const made = await createPersonalToken(req.user, { name, scopes, expiresInDays }, settingsOf(definition).tokenPrefix)
  return new HttpResponse(HttpStatus.CREATED, {
    body: {
      token: made.token,
      connection: {
        id: made.id,
        kind: 'personal',
        name,
        clientHost: null,
        scopes,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        expiresAt: made.expiresAt.toISOString(),
      },
    },
  })
}
