import assert from 'assert'
import { custom, Issuer } from 'openid-client'
import { joinURL } from 'ufo'
import { trimTrailing } from '../utils/trim-trailing'
import {
  API_LOGIN_CALLBACK_PATH,
  OIDC_AUTH_TIME_TOLERANCE,
  OIDC_HTTP_TIMEOUT_MS,
  SSM_PARAM__OIDC_CLIENT_ID,
  SSM_PARAM__OIDC_CLIENT_SECRET,
  SSM_PARAM__OIDC_ISSUER,
  SSM_PARAM__OIDC_SCOPES,
} from '../constants'

/**
 * Initializes an OpenID Connect (OIDC) client with the provided configuration.
 *
 * This function discovers the OIDC issuer and creates a configured client for authentication flows.
 * It validates all required configuration parameters before initializing the client.
 *
 * @param config - The OIDC client configuration containing issuer URL, client credentials, redirect URI, and scopes
 * @returns A configured OIDC client instance ready for authentication operations
 * @throws {AssertionError} If any required configuration parameter is missing
 * @throws {Error} If the OIDC issuer discovery fails
 */
export async function initOidcConfig(ssmParams: Record<string, string>, homePageUrl: string) {
  const ssmParamKeys = [
    SSM_PARAM__OIDC_ISSUER,
    SSM_PARAM__OIDC_CLIENT_ID,
    SSM_PARAM__OIDC_CLIENT_SECRET,
    SSM_PARAM__OIDC_SCOPES,
  ]
  for (const key of ssmParamKeys) {
    assert(ssmParams[key], `OIDC ${key} is required, check ssm param .../${key}`)
  }

  const issuer = ssmParams[SSM_PARAM__OIDC_ISSUER]
  const clientId = ssmParams[SSM_PARAM__OIDC_CLIENT_ID]
  const clientSecret = ssmParams[SSM_PARAM__OIDC_CLIENT_SECRET]
  const scopes = ssmParams[SSM_PARAM__OIDC_SCOPES]
  const loginCallbackUrl = joinURL(homePageUrl, API_LOGIN_CALLBACK_PATH)

  // openid-client gives every call to the provider 3.5 s. Cognito's token endpoint sometimes takes
  // longer, and a sign-in whose code grant times out cannot be retried: the code may already be
  // spent. Applies to discovery, the token grant and revocation alike.
  custom.setHttpOptionsDefaults({ timeout: OIDC_HTTP_TIMEOUT_MS })

  try {
    const oidcIssuer = await Issuer.discover(issuer)
    const client = new oidcIssuer.Client({
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uris: [loginCallbackUrl],
      response_types: ['code'],
      scopes,
      id_token_signed_response_alg: 'RS256',
      token_endpoint_auth_method: 'client_secret_basic',
    })
    return {
      client,
      clientId,
      clientSecret,
      issuer,
      scopes,
      loginCallbackUrl,
      authTimeTolerance: OIDC_AUTH_TIME_TOLERANCE,
      // Each provider puts its keys somewhere else (Cognito `/.well-known/jwks.json`, Keycloak
      // `/protocol/openid-connect/certs`); discovery says where. Cognito's path is the fallback.
      jwksUri: oidcIssuer.metadata.jwks_uri ?? `${trimTrailing(issuer, '/')}/.well-known/jwks.json`,
    }
  } catch (error) {
    throw new Error(`Failed to discover OIDC issuer: ${issuer}`, { cause: error })
  }
}
