import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { CreateOauthTestTokenRequest, CreateOauthTestTokenResponse, HttpResponse, HttpStatus } from '@/generated'
import { settingsOf } from './declare'
import { requireMcp } from './load-mcp'
import { createPersonalToken } from './lib/tokens'

/**
 * RFC 0153 §19 — a token for a project's own tests, like `/auth/test`: served only with NODE_ENV=dev.
 * A short personal token for the signed-in test account, with the scopes asked for (all by default).
 */
export default async (req: CreateOauthTestTokenRequest): Promise<CreateOauthTestTokenResponse> => {
  if (config.env !== ENVIRONMENT_DEVELOPMENT) return new HttpResponse(HttpStatus.NOT_FOUND, 'Not found')
  const definition = await requireMcp('test tokens')
  const declared = definition.scopes.map((s) => s.name)
  const asked = req.body?.scopes?.filter((s) => declared.includes(s)) ?? []
  const made = await createPersonalToken(
    req.user,
    { name: 'test', scopes: asked.length > 0 ? asked : declared, expiresInDays: 1 },
    settingsOf(definition).tokenPrefix
  )
  return { token: made.token }
}
