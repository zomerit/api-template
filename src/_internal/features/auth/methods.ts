import { config } from '@/config'
import { MethodsRequest, MethodsResponse } from '@/generated'
import { DEFAULT_PASSWORD_POLICY, passwordPolicy } from './lib/cognito-password'

/**
 * What the iOS app's sign-in screen offers (RFC 0135 §5.1): password sign-in, whether sign-up is
 * open, the other providers, and the pool's password rules. Read on every launch, so a change on
 * the Authentication page reaches installed apps without a new build.
 */
export default async (_req: MethodsRequest): Promise<MethodsResponse> => ({
  password: Boolean(config.oidc),
  signUp: config.auth.signUpMode,
  providers: config.auth.providers,
  passwordPolicy: config.oidc ? await passwordPolicy() : DEFAULT_PASSWORD_POLICY,
})
