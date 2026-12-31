import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, PasswordCodeRequest, PasswordRequest, SignUpRequest } from '@/generated'
import { setCognitoSendForTests } from './lib/cognito-password'
import { resetEmailLimit } from './lib/native-sign-in'
import password from './password'
import passwordCode from './password-code'
import signUp from './sign-up'
import methods from './methods'

const state = vi.hoisted(() => ({ signUpMode: 'invite' as 'open' | 'invite', sessions: [] as string[] }))

vi.mock('@/app', () => ({ logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
vi.mock('@/config', () => ({
  get config() {
    return {
      authTokenSecret: 'test-secret',
      auth: { refreshTtlSeconds: 100, signUpMode: state.signUpMode, providers: ['Google'] },
      homePageUrl: 'https://web.acme.com',
      corsAllowedOrigins: '',
      oidc: {
        issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Abc123',
        clientId: 'client-1',
        clientSecret: 'secret-1',
      },
    }
  },
}))
vi.mock('./lib/sign-in-with-code', () => ({
  sessionFromIdToken: async (idToken: string) => {
    state.sessions.push(idToken)
    return {}
  },
}))

const headers = { 'content-type': 'application/json', origin: 'https://web.acme.com' }
const post = <T>(body: unknown) => ({ headers, body }) as unknown as T

describe('POST /auth/password', () => {
  let answer: (command: string) => Promise<Record<string, unknown>>

  beforeEach(() => {
    resetEmailLimit()
    state.sessions = []
    state.signUpMode = 'invite'
    answer = async () => ({ AuthenticationResult: { IdToken: 'h.e30.s', RefreshToken: 'rt' } })
    setCognitoSendForTests(async (command) => answer(command))
  })
  afterEach(() => setCognitoSendForTests(undefined))

  it('signs in: the refresh cookie, no token, and the account resolved', async () => {
    const res = (await password(post<PasswordRequest>({ email: 'jane@acme.com', password: 'pw' }))) as HttpResponse
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'signed-in' })
    expect(JSON.stringify(res.body)).not.toContain('token')
    expect(res.headers?.['Set-Cookie']).toContain('session_refresh=')
    expect(state.sessions).toEqual(['h.e30.s'])
  })

  it('400s a malformed request before calling Cognito', async () => {
    const res = (await password(post<PasswordRequest>({ email: 'not-an-email', password: 'pw' }))) as HttpResponse
    expect(res.status).toBe(400)
  })

  it('401s wrong credentials in the shell’s words', async () => {
    answer = async () => {
      throw Object.assign(new Error('Incorrect username or password.'), { name: 'NotAuthorizedException' })
    }
    const res = (await password(post<PasswordRequest>({ email: 'jane@acme.com', password: 'x' }))) as HttpResponse
    expect(res).toMatchObject({ status: 401, body: { code: 'invalid-credentials' } })
  })

  it('429s the sixth attempt on one email', async () => {
    answer = async () => {
      throw Object.assign(new Error(''), { name: 'NotAuthorizedException' })
    }
    for (let i = 0; i < 5; i++) await password(post<PasswordRequest>({ email: 'jane@acme.com', password: 'x' }))
    const res = (await password(post<PasswordRequest>({ email: 'jane@acme.com', password: 'x' }))) as HttpResponse
    expect(res.status).toBe(429)
  })

  it('refuses a post from another site', async () => {
    const res = (await password({
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: { email: 'jane@acme.com', password: 'pw' },
    } as unknown as PasswordRequest)) as HttpResponse
    expect(res.status).toBe(403)
  })
})

describe('POST /auth/password/code', () => {
  let answer: (command: string) => Promise<Record<string, unknown>>
  const signedIn = { AuthenticationResult: { IdToken: 'h.e30.s', RefreshToken: 'rt' } }
  const enter = (code: string, challenge = 'dXVpZC0x.sess') =>
    passwordCode(post<PasswordCodeRequest>({ email: 'jane@acme.com', challenge, code })) as Promise<HttpResponse>

  beforeEach(() => {
    resetEmailLimit()
    state.sessions = []
    answer = async (command) =>
      command === 'InitiateAuth' ? { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 'sess' } : signedIn
    setCognitoSendForTests(async (command) => answer(command))
  })
  afterEach(() => setCognitoSendForTests(undefined))

  it('signs in an account with two-step sign-in: password, then the code', async () => {
    const first = (await password(
      post<PasswordRequest>({ email: 'jane@acme.com', password: 'pw' })
    )) as HttpResponse
    // The status an app without a code screen already knows, plus what one with it needs.
    expect(first.body).toEqual({
      status: 'other-challenge',
      challengeName: 'SOFTWARE_TOKEN_MFA',
      challenge: expect.any(String),
    })
    expect(first.headers?.['Set-Cookie']).toBeUndefined()
    expect(state.sessions).toEqual([])

    const second = await enter('123 456', (first.body as { challenge: string }).challenge)
    expect(second.status).toBe(200)
    expect(second.body).toEqual({ status: 'signed-in' })
    expect(second.headers?.['Set-Cookie']).toContain('session_refresh=')
    expect(state.sessions).toEqual(['h.e30.s'])
  })

  it('400s anything but six digits before calling Cognito', async () => {
    const calls = vi.fn(async () => signedIn)
    answer = calls
    for (const code of ['', '12345', '1234567', 'abcdef']) expect((await enter(code)).status).toBe(400)
    expect((await enter('123456', '')).status).toBe(400)
    expect(calls).not.toHaveBeenCalled()
  })

  it('429s the sixth code for one account, whatever email comes with it', async () => {
    answer = async () => {
      throw Object.assign(new Error(''), { name: 'CodeMismatchException' })
    }
    const guess = (email: string) =>
      passwordCode(
        post<PasswordCodeRequest>({ email, challenge: 'dXVpZC0x.sess', code: '000000' })
      ) as Promise<HttpResponse>
    for (let i = 0; i < 5; i++) {
      expect(await guess(`jane${i}@acme.com`)).toMatchObject({ status: 400, body: { code: 'invalid-code' } })
    }
    expect((await guess('someone@acme.com')).status).toBe(429)
  })

  it('refuses a post from another site', async () => {
    const res = (await passwordCode({
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: { email: 'jane@acme.com', challenge: 'dXVpZC0x.sess', code: '123456' },
    } as unknown as PasswordCodeRequest)) as HttpResponse
    expect(res.status).toBe(403)
  })
})

describe('POST /auth/sign-up', () => {
  beforeEach(() => {
    resetEmailLimit()
    setCognitoSendForTests(async () => ({ CodeDeliveryDetails: { Destination: 'j***@acme.com' } }))
  })
  afterEach(() => setCognitoSendForTests(undefined))

  it('403s while sign-up is by invitation', async () => {
    state.signUpMode = 'invite'
    const res = (await signUp(post<SignUpRequest>({ email: 'jane@acme.com', password: 'pw' }))) as HttpResponse
    expect(res).toMatchObject({ status: 403, body: { code: 'sign-up-closed' } })
  })

  it('202s with the masked destination when open', async () => {
    state.signUpMode = 'open'
    const res = (await signUp(post<SignUpRequest>({ email: 'jane@acme.com', password: 'pw' }))) as HttpResponse
    expect(res).toMatchObject({ status: 202, body: { status: 'confirm', destination: 'j***@acme.com' } })
  })
})

describe('GET /auth/methods', () => {
  it('says what the sign-in screen offers', async () => {
    state.signUpMode = 'invite'
    setCognitoSendForTests(async () => {
      throw new Error('no DescribeUserPool here')
    })
    const res = await methods({} as never)
    expect(res).toMatchObject({ password: true, signUp: 'invite', providers: ['Google'] })
    setCognitoSendForTests(undefined)
  })
})
