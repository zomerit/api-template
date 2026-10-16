import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AuthRouteError,
  explainCognitoError,
  forgotPassword,
  maskEmail,
  passwordPolicy,
  passwordSignIn,
  poolOf,
  refreshWithPasswordFlow,
  resetPasswordPolicyCache,
  secretHash,
  setCognitoSendForTests,
  signUp,
} from './cognito-password'

vi.mock('@/config', () => ({
  config: {
    oidc: {
      issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Abc123',
      clientId: 'client-1',
      clientSecret: 'secret-1',
    },
  },
}))

const idToken = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

function cognitoError(name: string, message = '') {
  return Object.assign(new Error(message), { name })
}

describe('cognito-password', () => {
  const calls: { command: string; input: Record<string, unknown> }[] = []
  let answer: (command: string) => Promise<Record<string, unknown>>

  beforeEach(() => {
    calls.length = 0
    answer = async () => ({})
    setCognitoSendForTests(async (command, input) => {
      calls.push({ command, input })
      return answer(command)
    })
    resetPasswordPolicyCache()
  })
  afterEach(() => setCognitoSendForTests(undefined))

  it('reads the region and pool from the issuer', () => {
    expect(poolOf('https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Abc123')).toEqual({
      region: 'eu-west-1',
      poolId: 'eu-west-1_Abc123',
    })
    expect(poolOf('https://accounts.google.com')).toBeNull()
  })

  it('computes Cognito’s secret hash', () => {
    // HMAC-SHA256("secret-1", "user@x.com" + "client-1"), base64
    expect(secretHash('user@x.com', 'client-1', 'secret-1')).toMatch(/^[A-Za-z0-9+/]+=*$/)
    expect(secretHash('a', 'b', 'c')).not.toEqual(secretHash('a', 'b', 'd'))
  })

  it('signs in with the password flow, the hash and the person’s address', async () => {
    answer = async () => ({
      AuthenticationResult: { IdToken: idToken({ 'cognito:username': 'uuid-1' }), RefreshToken: 'rt' },
    })
    const outcome = await passwordSignIn(' User@X.com ', 'pw', { ip: '1.2.3.4' })
    expect(outcome).toMatchObject({ kind: 'tokens', refreshToken: 'rt', username: 'uuid-1' })
    expect(calls[0].command).toBe('InitiateAuth')
    expect(calls[0].input).toMatchObject({
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: 'client-1',
      AuthParameters: {
        USERNAME: 'user@x.com',
        PASSWORD: 'pw',
        SECRET_HASH: secretHash('user@x.com', 'client-1', 'secret-1'),
      },
      UserContextData: { IpAddress: '1.2.3.4' },
    })
  })

  it('passes an invited person’s first sign-in on as a new-password challenge', async () => {
    answer = async () => ({ ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 'sess' })
    expect(await passwordSignIn('a@b.co', 'temp')).toEqual({ kind: 'new-password', session: 'sess' })
  })

  it('names any other challenge', async () => {
    answer = async () => ({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' })
    expect(await passwordSignIn('a@b.co', 'pw')).toEqual({ kind: 'challenge', name: 'SOFTWARE_TOKEN_MFA' })
  })

  it('maps Cognito’s refusals to the shell’s codes', async () => {
    answer = async () => {
      throw cognitoError('NotAuthorizedException', 'Incorrect username or password.')
    }
    await expect(passwordSignIn('a@b.co', 'x')).rejects.toMatchObject({ code: 'invalid-credentials', status: 401 })

    expect(explainCognitoError(cognitoError('NotAuthorizedException', 'Password attempts exceeded'))).toMatchObject({
      code: 'too-many-attempts',
      status: 429,
    })
    expect(explainCognitoError(cognitoError('UserNotConfirmedException'))).toMatchObject({ code: 'not-confirmed' })
    expect(explainCognitoError(cognitoError('CodeMismatchException'))).toMatchObject({ code: 'invalid-code' })
    expect(explainCognitoError(cognitoError('ExpiredCodeException'))).toMatchObject({ code: 'expired-code' })
    expect(
      explainCognitoError(
        cognitoError('InvalidPasswordException', 'Password does not conform to policy: Password not long enough')
      )
    ).toMatchObject({ code: 'invalid-password', message: 'Password not long enough' })
    expect(
      explainCognitoError(
        cognitoError('UserLambdaValidationException', 'PreSignUp failed with error Sign-up is by invitation only.')
      )
    ).toMatchObject({ code: 'sign-up-closed', message: 'Sign-up is by invitation only.' })
    expect(
      explainCognitoError(
        cognitoError('InvalidParameterException', 'USER_PASSWORD_AUTH flow not enabled for this client')
      )
    ).toMatchObject({ code: 'unavailable', status: 503 })
    expect(explainCognitoError(new Error('socket hang up'))).toBeInstanceOf(AuthRouteError)
  })

  it('never reveals whether an email exists', async () => {
    answer = async () => {
      throw cognitoError('UserNotFoundException')
    }
    await expect(forgotPassword('nobody@x.com')).resolves.toBeUndefined()
    answer = async () => {
      throw cognitoError('UsernameExistsException')
    }
    await expect(signUp({ email: 'taken@x.com', password: 'pw' })).resolves.toEqual({ destination: 't***@x.com' })
  })

  it('refreshes a password-flow token over the username it was issued to', async () => {
    answer = async () => ({ AuthenticationResult: { IdToken: 'id' } })
    expect(await refreshWithPasswordFlow('uuid-1', 'rt')).toEqual({ idToken: 'id', refreshToken: undefined })
    expect(calls[0].input).toMatchObject({
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      AuthParameters: { REFRESH_TOKEN: 'rt', SECRET_HASH: secretHash('uuid-1', 'client-1', 'secret-1') },
    })
  })

  it('reads the password policy once, and falls back to Cognito’s defaults', async () => {
    answer = async () => ({
      UserPool: { Policies: { PasswordPolicy: { MinimumLength: 10, RequireLowercase: true, RequireNumbers: true } } },
    })
    const policy = await passwordPolicy(1000)
    expect(policy).toEqual({ minLength: 10, lowercase: true, uppercase: false, digits: true, symbols: false })
    await passwordPolicy(2000)
    expect(calls).toHaveLength(1)

    resetPasswordPolicyCache()
    answer = async () => {
      throw cognitoError('AccessDeniedException')
    }
    expect((await passwordPolicy(3000)).minLength).toBe(8)
  })

  it('masks an email', () => {
    expect(maskEmail('jane.doe@acme.com')).toBe('j***@acme.com')
  })
})
