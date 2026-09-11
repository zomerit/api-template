import { logger } from '@/app'
import { config } from '@/config'
import { WEB_LOGIN_CALLBACK_PATH } from '@/constants'
import { getOrCreateAccount } from '@/features'
import { CallbackRequest, CallbackResponse, HttpResponse, HttpStatus } from '@/generated'
import type { Account } from '@/db'
import { joinURL } from 'ufo'
import { createSession, createSessionExchangeToken, decodeToken, decodeAuthState, resolveLoginOrigin } from './lib'

export default async (req: CallbackRequest): Promise<CallbackResponse> => {
  try {
    const tokenRequestData = {
      grant_type: 'authorization_code',
      client_id: config.oidc.clientId,
      redirect_uri: config.oidc.loginCallbackUrl,
      code: req.params.code,
    }

    logger.info('auth/callback:', tokenRequestData)

    //TODO: use access_token, refresh_token
    const { id_token, expires_in } = await config.oidc.client.grant(tokenRequestData)

    const { email, first_name, last_name, sub } = await decodeToken(
      config.oidc.issuer,
      config.oidc.authTimeTolerance,
      id_token
    )

    let account: Account | null = null
    try {
      account = await getOrCreateAccount(email, first_name, last_name)
    } catch (error) {
      logger.error('getOrCreateAccount error', { error })
      return new HttpResponse(HttpStatus.INTERNAL_SERVER_ERROR, 'Account retrieval failed')
    }

    // Create a session for the user
    const session = createSession({
      acc: account.id,
      sub,
      email,
      firstName: account.firstName,
      lastName: account.lastName,
      expiresIn: expires_in,
      roles: [],
    })

    // Route back to the app that started login (carried in `state`), falling back to
    // homePageUrl. Guards against open redirects — see resolveLoginOrigin.
    const { back } = decodeAuthState(req.params.state)
    const origin = resolveLoginOrigin(back, config.homePageUrl, config.corsAllowedOrigins)
    const redirectUrl = joinURL(origin, `${WEB_LOGIN_CALLBACK_PATH}?sid=${createSessionExchangeToken(session)}`)
    logger.info(`SIGNIN: User '${email}' logged in. redirecting to ${redirectUrl}`)
    return new HttpResponse(HttpStatus.TEMPORARY_REDIRECT, { redirectUrl })
  } catch (error) {
    // The OIDC client surfaces a transport failure as an axios-shaped error: a `response` when
    // the provider answered, a `request` when it never did.
    const err = error as {
      message?: string
      request?: unknown
      response?: { status?: number; statusText?: string; data?: unknown }
    }
    logger.error('login callback:' + err.message)

    // Log detailed error information
    if (err.response) {
      logger.error(`Token exchange failed with status ${err.response.status}: ${err.response.statusText}`)
      logger.error(`Error response data: ${JSON.stringify(err.response.data)}`)
    } else if (err.request) {
      logger.error(`Token exchange request failed: ${err.message}`)
    } else {
      logger.error(`Auth callback error`, { error })
    }

    // Check if URL already has query parameters
    return new HttpResponse(HttpStatus.INTERNAL_SERVER_ERROR, err.message)
  }
}
