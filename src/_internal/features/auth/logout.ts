import { logger } from '@/app'
import { config } from '@/config'
import { LogoutRequest, LogoutResponse } from '@/generated'

export default async (req: LogoutRequest): Promise<LogoutResponse> => {
  // Sessions are stateless (signed tokens) — there is no server-side session to
  // invalidate; the bearer token simply expires. Logout means ending the OIDC
  // session and dropping the token client-side.
  logger.info(`Logout requested for user ${req.user.email} (sid: ${req.user.sid})`)

  // Generate OIDC end session URL
  if (!config.oidc || !config.oidc.client) {
    logger.error('OIDC client not initialized')
    throw new Error('OIDC client not configured')
  }

  try {
    const url = config.oidc.client.endSessionUrl({
      redirect_uri: config.oidc.loginCallbackUrl,
      post_logout_redirect_uri: config.homePageUrl,
      response_type: 'code',
      state: crypto.randomUUID(),
    })

    logger.info(`OIDC logout URL generated, redirecting to: ${url}`)
    return { redirectUrl: url }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error(`Failed to generate OIDC end session URL: ${message}`)
    throw new Error(`Failed to generate logout URL: ${message}`)
  }
}
