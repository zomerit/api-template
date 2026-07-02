import { logger } from '@/app'
import { config } from '@/config'
import { LogoutRequest, LogoutResponse } from '@/generated'
import { sessionStore } from './lib'

export default async (req: LogoutRequest): Promise<LogoutResponse> => {
  logger.debug('logout ...', req.user)

  // Invalidate server-side session first
  const sessionDeleted = sessionStore.delete(req.user.sid)
  if (sessionDeleted) {
    logger.info(`Session invalidated for user ${req.user.email} (sid: ${req.user.sid})`)
  } else {
    logger.warn(`Session not found for deletion (sid: ${req.user.sid})`)
  }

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
  } catch (error: any) {
    logger.error(`Failed to generate OIDC end session URL: ${error.message}`)
    throw new Error(`Failed to generate logout URL: ${error.message}`)
  }
}
