import { config } from '@/config'
import { createHmac } from 'node:crypto'

/**
 * Email-and-password sign-in against the app's Cognito pool, for the iOS app's native sign-in
 * screen (RFC 0135 §5.3). The pool's app client has a secret, so these calls carry a
 * `SECRET_HASH` only the api can compute — nobody else can use the password flow, even with the
 * client id.
 *
 * Every Cognito exception becomes an `AuthRouteError` with a code the shell understands and a
 * sentence written for the person signing in. Nothing here logs a password, a code or a token.
 */

export type CognitoOutcome =
  | { kind: 'tokens'; idToken: string; refreshToken: string; username: string }
  | { kind: 'new-password'; session: string }
  | { kind: 'challenge'; name: string }

export type AuthRouteErrorCode =
  | 'invalid-credentials'
  | 'not-confirmed'
  | 'too-many-attempts'
  | 'invalid-password'
  | 'invalid-code'
  | 'expired-code'
  | 'sign-up-closed'
  | 'invalid-request'
  | 'unavailable'

export class AuthRouteError extends Error {
  constructor(
    readonly code: AuthRouteErrorCode,
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'AuthRouteError'
  }
}

type CognitoCommand = { input: Record<string, unknown> }
type Send = (command: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>

let sendOverride: Send | undefined

/** Tests only — answer Cognito calls with a stub. `command` is the SDK command's name. */
export function setCognitoSendForTests(send: Send | undefined): void {
  sendOverride = send
}

/** `https://cognito-idp.<region>.amazonaws.com/<poolId>` → its region and pool id. */
export function poolOf(issuer: string): { region: string; poolId: string } | null {
  const match = issuer.match(/cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([\w-]+)\/?$/)
  return match ? { region: match[1], poolId: match[2] } : null
}

/** Cognito's `SECRET_HASH`: base64 HMAC-SHA256 of username + client id, keyed by the client secret. */
export function secretHash(username: string, clientId: string, clientSecret: string): string {
  return createHmac('sha256', clientSecret)
    .update(username + clientId)
    .digest('base64')
}

function oidc() {
  const settings = config.oidc
  if (!settings) throw new AuthRouteError('unavailable', 503, 'Sign-in is not set up for this app.')
  const pool = poolOf(settings.issuer)
  if (!pool) throw new AuthRouteError('unavailable', 503, 'Sign-in is not set up for this app.')
  return { ...settings, ...pool }
}

async function send(command: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (sendOverride) return sendOverride(command, input)
  const sdk = (await import('@aws-sdk/client-cognito-identity-provider')) as unknown as Record<
    string,
    new (input: Record<string, unknown>) => CognitoCommand
  >
  const { CognitoIdentityProviderClient } = await import('@aws-sdk/client-cognito-identity-provider')
  const client = new CognitoIdentityProviderClient({ region: oidc().region })
  const Command = sdk[`${command}Command`]
  return (await client.send(new Command(input) as never)) as unknown as Record<string, unknown>
}

const normalizeEmail = (email: string) => email.trim().toLowerCase()

function hashFor(username: string) {
  const { clientId, clientSecret } = oidc()
  return secretHash(username, clientId, clientSecret)
}

function contextData(ip: string | undefined) {
  // Threat protection (where the owner turns it on) should see the person's address, not the server's.
  return ip ? { UserContextData: { IpAddress: ip } } : {}
}

/** The Cognito username an id token carries — what `SECRET_HASH` is computed over on refresh. */
function usernameOf(idToken: string): string {
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'))
    return String(payload['cognito:username'] ?? payload.sub ?? '')
  } catch {
    return ''
  }
}

function outcomeOf(response: Record<string, unknown>): CognitoOutcome {
  const result = response.AuthenticationResult as { IdToken?: string; RefreshToken?: string } | undefined
  if (result?.IdToken && result.RefreshToken) {
    return {
      kind: 'tokens',
      idToken: result.IdToken,
      refreshToken: result.RefreshToken,
      username: usernameOf(result.IdToken),
    }
  }
  const challenge = String(response.ChallengeName ?? '')
  if (challenge === 'NEW_PASSWORD_REQUIRED' && typeof response.Session === 'string') {
    return { kind: 'new-password', session: response.Session }
  }
  if (challenge) return { kind: 'challenge', name: challenge }
  throw new AuthRouteError('unavailable', 503, 'Sign-in could not be completed. Please try again.')
}

/** The Pre sign-up guard's own words (RFC 0121 §9), without Cognito's wrapper. */
function triggerMessage(message: string): string {
  return message.replace(/^\s*Pre ?Sign ?Up failed with error\s*/i, '').trim() || 'Sign-up is closed for this app.'
}

/** Maps a Cognito exception to the shell's codes. Unknown failures are a 503: try again later. */
export function explainCognitoError(error: unknown): AuthRouteError {
  if (error instanceof AuthRouteError) return error
  const { name = '', message = '' } = (error ?? {}) as { name?: string; message?: string }
  switch (name) {
    case 'NotAuthorizedException':
      if (/attempts exceeded/i.test(message)) {
        return new AuthRouteError('too-many-attempts', 429, 'Too many attempts. Wait a few minutes and try again.')
      }
      return new AuthRouteError('invalid-credentials', 401, 'Email or password is incorrect.')
    case 'UserNotFoundException':
      return new AuthRouteError('invalid-credentials', 401, 'Email or password is incorrect.')
    case 'UserNotConfirmedException':
      return new AuthRouteError('not-confirmed', 403, 'Confirm your email first — we sent you a code.')
    case 'PasswordResetRequiredException':
      return new AuthRouteError('not-confirmed', 403, 'Reset your password to continue — use “Forgot password?”.')
    case 'TooManyRequestsException':
    case 'LimitExceededException':
    case 'TooManyFailedAttemptsException':
      return new AuthRouteError('too-many-attempts', 429, 'Too many attempts. Wait a few minutes and try again.')
    case 'InvalidPasswordException':
      return new AuthRouteError(
        'invalid-password',
        400,
        message.replace(/^Password does not conform to policy:\s*/i, '') || 'Choose a stronger password.'
      )
    case 'CodeMismatchException':
      return new AuthRouteError('invalid-code', 400, 'That code is not right. Check the email and try again.')
    case 'ExpiredCodeException':
      return new AuthRouteError('expired-code', 400, 'That code has expired. Ask for a new one.')
    case 'UserLambdaValidationException':
      return new AuthRouteError('sign-up-closed', 403, triggerMessage(message))
    case 'InvalidParameterException':
      if (/USER_PASSWORD_AUTH|flow not enabled/i.test(message)) {
        // The pool predates RFC 0135 — its next publish turns the flow on.
        return new AuthRouteError(
          'unavailable',
          503,
          'Password sign-in is not on for this app yet. Publish it once more.'
        )
      }
      return new AuthRouteError('invalid-request', 400, 'Check the details and try again.')
    case 'NotAuthorizedExceptionSignUp':
      return new AuthRouteError('sign-up-closed', 403, 'Sign-up is by invitation only.')
    default:
      return new AuthRouteError('unavailable', 503, 'Sign-in is unavailable right now. Please try again.')
  }
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw explainCognitoError(error)
  }
}

export function passwordSignIn(email: string, password: string, ctx: { ip?: string } = {}): Promise<CognitoOutcome> {
  return guarded(async () => {
    const username = normalizeEmail(email)
    const response = await send('InitiateAuth', {
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: oidc().clientId,
      AuthParameters: { USERNAME: username, PASSWORD: password, SECRET_HASH: hashFor(username) },
      ...contextData(ctx.ip),
    })
    return outcomeOf(response)
  })
}

export function answerNewPassword(
  email: string,
  challenge: string,
  newPassword: string,
  ctx: { ip?: string } = {}
): Promise<CognitoOutcome> {
  return guarded(async () => {
    const username = normalizeEmail(email)
    const response = await send('RespondToAuthChallenge', {
      ChallengeName: 'NEW_PASSWORD_REQUIRED',
      ClientId: oidc().clientId,
      Session: challenge,
      ChallengeResponses: { USERNAME: username, NEW_PASSWORD: newPassword, SECRET_HASH: hashFor(username) },
      ...contextData(ctx.ip),
    })
    return outcomeOf(response)
  })
}

/** Sends a reset code. Never says whether the email exists — an unknown one is a quiet success. */
export async function forgotPassword(email: string): Promise<void> {
  try {
    const username = normalizeEmail(email)
    await send('ForgotPassword', { ClientId: oidc().clientId, Username: username, SecretHash: hashFor(username) })
  } catch (error) {
    const name = (error as { name?: string })?.name
    if (name === 'UserNotFoundException' || name === 'InvalidParameterException' || name === 'NotAuthorizedException') {
      return
    }
    throw explainCognitoError(error)
  }
}

export function resetPassword(email: string, code: string, newPassword: string): Promise<void> {
  return guarded(async () => {
    const username = normalizeEmail(email)
    await send('ConfirmForgotPassword', {
      ClientId: oidc().clientId,
      Username: username,
      ConfirmationCode: code.trim(),
      Password: newPassword,
      SecretHash: hashFor(username),
    })
  })
}

export type SignUpInput = { email: string; password: string; firstName?: string; lastName?: string }

/** Starts a sign-up. An email that already has an account answers exactly like a new one. */
export async function signUp(input: SignUpInput): Promise<{ destination: string }> {
  const username = normalizeEmail(input.email)
  try {
    const attributes = [
      { Name: 'email', Value: username },
      ...(input.firstName ? [{ Name: 'given_name', Value: input.firstName.trim() }] : []),
      ...(input.lastName ? [{ Name: 'family_name', Value: input.lastName.trim() }] : []),
    ]
    const response = await send('SignUp', {
      ClientId: oidc().clientId,
      Username: username,
      Password: input.password,
      SecretHash: hashFor(username),
      UserAttributes: attributes,
    })
    const details = response.CodeDeliveryDetails as { Destination?: string } | undefined
    return { destination: details?.Destination ?? maskEmail(username) }
  } catch (error) {
    if ((error as { name?: string })?.name === 'UsernameExistsException') return { destination: maskEmail(username) }
    if ((error as { name?: string })?.name === 'NotAuthorizedException') {
      throw new AuthRouteError('sign-up-closed', 403, 'Sign-up is by invitation only.')
    }
    throw explainCognitoError(error)
  }
}

export function confirmSignUp(email: string, code: string): Promise<void> {
  return guarded(async () => {
    const username = normalizeEmail(email)
    await send('ConfirmSignUp', {
      ClientId: oidc().clientId,
      Username: username,
      ConfirmationCode: code.trim(),
      SecretHash: hashFor(username),
    })
  })
}

export async function resendSignUpCode(email: string): Promise<void> {
  try {
    const username = normalizeEmail(email)
    await send('ResendConfirmationCode', {
      ClientId: oidc().clientId,
      Username: username,
      SecretHash: hashFor(username),
    })
  } catch (error) {
    const name = (error as { name?: string })?.name
    if (name === 'UserNotFoundException' || name === 'InvalidParameterException') return
    throw explainCognitoError(error)
  }
}

/**
 * Trades a refresh token issued by `InitiateAuth` for a new id token (`REFRESH_TOKEN_AUTH`). The
 * hash is over the Cognito username the sign-in returned, which the sealed cookie carries.
 * Throws the Cognito exception as is, so `/auth/refresh` can tell a refusal from an outage.
 */
export async function refreshWithPasswordFlow(
  username: string,
  refreshToken: string
): Promise<{ idToken: string; refreshToken?: string }> {
  const response = await send('InitiateAuth', {
    AuthFlow: 'REFRESH_TOKEN_AUTH',
    ClientId: oidc().clientId,
    AuthParameters: { REFRESH_TOKEN: refreshToken, SECRET_HASH: hashFor(username) },
  })
  const result = response.AuthenticationResult as { IdToken?: string; RefreshToken?: string } | undefined
  if (!result?.IdToken) throw new Error('The identity provider returned no id token')
  return { idToken: result.IdToken, refreshToken: result.RefreshToken }
}

/** `jane.doe@acme.com` → `j***@acme.com`. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@')
  return `${local.slice(0, 1)}***@${domain}`
}

/** The pool's password policy, read once and cached; Cognito's defaults when the read is refused. */
export type PasswordPolicy = {
  minLength: number
  lowercase: boolean
  uppercase: boolean
  digits: boolean
  symbols: boolean
}

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  minLength: 8,
  lowercase: true,
  uppercase: true,
  digits: true,
  symbols: true,
}
const POLICY_TTL_MS = 10 * 60_000
let policyCache: { at: number; policy: PasswordPolicy } | undefined

export async function passwordPolicy(now = Date.now()): Promise<PasswordPolicy> {
  if (policyCache && now - policyCache.at < POLICY_TTL_MS) return policyCache.policy
  let policy = DEFAULT_PASSWORD_POLICY
  try {
    const response = await send('DescribeUserPool', { UserPoolId: oidc().poolId })
    const raw = (response.UserPool as { Policies?: { PasswordPolicy?: Record<string, unknown> } } | undefined)?.Policies
      ?.PasswordPolicy
    if (raw) {
      policy = {
        minLength: Number(raw.MinimumLength) || DEFAULT_PASSWORD_POLICY.minLength,
        lowercase: Boolean(raw.RequireLowercase),
        uppercase: Boolean(raw.RequireUppercase),
        digits: Boolean(raw.RequireNumbers),
        symbols: Boolean(raw.RequireSymbols),
      }
    }
  } catch {
    // The runtime role may lack DescribeUserPool; the defaults are Cognito's own.
  }
  policyCache = { at: now, policy }
  return policy
}

/** Tests only. */
export function resetPasswordPolicyCache(): void {
  policyCache = undefined
}
