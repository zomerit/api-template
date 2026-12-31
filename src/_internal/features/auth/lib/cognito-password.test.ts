import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answerNewPassword,
  answerTwoStepCode,
  AuthRouteError,
  challengeAccount,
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
    expect(await passwordSignIn('a@b.co', 'temp')).toMatchObject({ kind: 'new-password' })
  })

  it('names any other challenge', async () => {
    answer = async () => ({ ChallengeName: 'MFA_SETUP', Session: 's' })
    expect(await passwordSignIn('a@b.co', 'pw')).toEqual({ kind: 'challenge', name: 'MFA_SETUP' })
  })

  describe('answering a challenge', () => {
    // What Cognito answers for an email sign-in: its own username comes back beside the session.
    const asked = (name: string) => ({
      ChallengeName: name,
      Session: 'sess.with.dots',
      ChallengeParameters: { USER_ID_FOR_SRP: 'uuid-1' },
    })
    const signedIn = {
      AuthenticationResult: { IdToken: idToken({ 'cognito:username': 'uuid-1' }), RefreshToken: 'rt' },
    }
    async function challengeOf(response: Record<string, unknown>): Promise<string> {
      answer = async () => response
      const outcome = await passwordSignIn(' Jane@Acme.com', 'pw')
      if (outcome.kind !== 'code' && outcome.kind !== 'new-password') throw new Error(`got ${outcome.kind}`)
      calls.length = 0
      answer = async () => signedIn
      return outcome.session
    }

    it('answers with the authenticator code, as the pool’s own username and never the email', async () => {
      const challenge = await challengeOf(asked('SOFTWARE_TOKEN_MFA'))
      const outcome = await answerTwoStepCode('jane@acme.com', challenge, '123456', { ip: '1.2.3.4' })

      expect(outcome).toMatchObject({ kind: 'tokens', refreshToken: 'rt', username: 'uuid-1' })
      expect(calls).toEqual([
        {
          command: 'RespondToAuthChallenge',
          input: {
            ChallengeName: 'SOFTWARE_TOKEN_MFA',
            ClientId: 'client-1',
            Session: 'sess.with.dots',
            ChallengeResponses: {
              USERNAME: 'uuid-1',
              SOFTWARE_TOKEN_MFA_CODE: '123456',
              SECRET_HASH: secretHash('uuid-1', 'client-1', 'secret-1'),
            },
            UserContextData: { IpAddress: '1.2.3.4' },
          },
        },
      ])
    })

    it('sets an invited person’s password the same way, and may be asked for a code after it', async () => {
      const challenge = await challengeOf(asked('NEW_PASSWORD_REQUIRED'))
      answer = async () => asked('SOFTWARE_TOKEN_MFA')
      const outcome = await answerNewPassword('jane@acme.com', challenge, 'N3w-pass')

      expect(outcome.kind).toBe('code')
      expect(calls[0].input).toMatchObject({
        ChallengeName: 'NEW_PASSWORD_REQUIRED',
        Session: 'sess.with.dots',
        ChallengeResponses: { USERNAME: 'uuid-1', NEW_PASSWORD: 'N3w-pass' },
      })
    })

    // RFC 0156 — the pool requires a name, and an invitation may be sent without one.
    it('brings a stand-in name with the password of someone invited without one, and only then', async () => {
      const response = (missing: string[]) => ({
        ...asked('NEW_PASSWORD_REQUIRED'),
        ChallengeParameters: { USER_ID_FOR_SRP: 'uuid-1', requiredAttributes: JSON.stringify(missing) },
      })
      const answered = async (missing: string[]) => {
        const challenge = await challengeOf(response(missing))
        expect(challengeAccount(challenge, 'jane@acme.com')).toBe('uuid-1')
        await answerNewPassword(' Jane@Acme.com', challenge, 'N3w-pass')
        return calls[0].input as { Session: string; ChallengeResponses: Record<string, string> }
      }
      const hash = secretHash('uuid-1', 'client-1', 'secret-1')

      const nameless = await answered(['userAttributes.name'])
      expect(nameless.Session).toBe('sess.with.dots')
      expect(nameless.ChallengeResponses).toEqual({
        USERNAME: 'uuid-1',
        NEW_PASSWORD: 'N3w-pass',
        'userAttributes.name': 'jane',
        SECRET_HASH: hash,
      })
      // A pool that requires both names lists what it misses, in its own order.
      expect((await answered(['userAttributes.family_name', 'userAttributes.given_name'])).ChallengeResponses).toEqual({
        USERNAME: 'uuid-1',
        NEW_PASSWORD: 'N3w-pass',
        'userAttributes.given_name': ' ',
        'userAttributes.family_name': ' ',
        SECRET_HASH: hash,
      })
      expect((await answered(['userAttributes.family_name'])).ChallengeResponses).toEqual({
        USERNAME: 'uuid-1',
        NEW_PASSWORD: 'N3w-pass',
        'userAttributes.family_name': ' ',
        SECRET_HASH: hash,
      })
      // Cognito would let a stand-in replace the name they were invited with.
      expect((await answered([])).ChallengeResponses).toEqual({
        USERNAME: 'uuid-1',
        NEW_PASSWORD: 'N3w-pass',
        SECRET_HASH: hash,
      })
    })

    it('falls back to the email when Cognito names no username, or the challenge carries none', async () => {
      const challenge = await challengeOf({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 'sess' })
      await answerTwoStepCode('Jane@acme.com', challenge, '123456')
      await answerTwoStepCode('Jane@acme.com', 'a-bare-session', '123456')

      const hash = secretHash('jane@acme.com', 'client-1', 'secret-1')
      expect(calls.map(({ input }) => [input.Session, input.ChallengeResponses])).toEqual([
        ['sess', { USERNAME: 'jane@acme.com', SOFTWARE_TOKEN_MFA_CODE: '123456', SECRET_HASH: hash }],
        ['a-bare-session', { USERNAME: 'jane@acme.com', SOFTWARE_TOKEN_MFA_CODE: '123456', SECRET_HASH: hash }],
      ])
    })

    it('says what went wrong with a code from an app, not one from an email', async () => {
      const refusal = async (name: string, message = '') => {
        answer = async () => {
          throw cognitoError(name, message)
        }
        return answerTwoStepCode('jane@acme.com', 'dXVpZC0x.sess', '000000').catch((error: AuthRouteError) => error)
      }
      expect(await refusal('CodeMismatchException')).toMatchObject({
        code: 'invalid-code',
        status: 400,
        message: expect.not.stringContaining('email'),
      })
      expect(await refusal('ExpiredCodeException', 'Your software token has already been used once.')).toMatchObject({
        code: 'expired-code',
        message: expect.stringContaining('already used'),
      })
      expect(
        await refusal('NotAuthorizedException', 'Invalid session for the user, session is expired.')
      ).toMatchObject({ code: 'challenge-expired', status: 401 })
      expect(await refusal('NotAuthorizedException', 'Password attempts exceeded')).toMatchObject({
        code: 'too-many-attempts',
      })
    })

    it('tells an invited person who took too long to sign in again, not that a password was wrong', async () => {
      answer = async () => {
        throw cognitoError('NotAuthorizedException', 'Invalid session for the user, session is expired.')
      }
      await expect(answerNewPassword('jane@acme.com', 'dXVpZC0x.sess', 'N3w-pass')).rejects.toMatchObject({
        code: 'challenge-expired',
        status: 401,
      })
    })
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

  // RFC 0156 — older pools require `name`, newer ones both parts: Cognito refuses a sign-up that lacks one.
  it('signs up with every name either kind of pool requires, a stand-in where none was given', async () => {
    const attributes = async (names: { firstName?: string; lastName?: string }) => {
      calls.length = 0
      await signUp({ email: ' Jan@X.com', password: 'pw', ...names })
      const sent = calls[0].input.UserAttributes as { Name: string; Value: string }[]
      return Object.fromEntries(sent.map(({ Name, Value }) => [Name, Value]))
    }
    expect(await attributes({ firstName: 'Jan', lastName: 'van der Berg' })).toEqual({
      email: 'jan@x.com',
      name: 'Jan van der Berg',
      given_name: 'Jan',
      family_name: 'van der Berg',
    })
    expect(await attributes({ firstName: 'Jan', lastName: '' })).toEqual({
      email: 'jan@x.com',
      name: 'Jan',
      given_name: 'Jan',
      family_name: ' ',
    })
    expect(await attributes({})).toEqual({ email: 'jan@x.com', name: 'jan', given_name: ' ', family_name: ' ' })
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
