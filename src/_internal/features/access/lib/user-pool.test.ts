import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userPool } from './user-pool'

const state = vi.hoisted(() => ({
  issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Abc123' as string | undefined,
  sent: [] as Record<string, unknown>[],
}))

vi.mock('@/app', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('@/config', () => ({
  config: {
    region: 'eu-west-1',
    get oidc() {
      return state.issuer ? { issuer: state.issuer } : undefined
    },
  },
}))
vi.mock('@aws-sdk/client-cognito-identity-provider', () => ({
  CognitoIdentityProviderClient: class {
    async send(command: { input: Record<string, unknown> }) {
      state.sent.push(command.input)
    }
  },
  AdminCreateUserCommand: class {
    constructor(readonly input: Record<string, unknown>) {}
  },
}))

const attributes = () =>
  Object.fromEntries((state.sent[0].UserAttributes as { Name: string; Value: string }[]).map((a) => [a.Name, a.Value]))

describe('userPool.invite — names (RFC 0156)', () => {
  beforeEach(() => {
    state.issuer = 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Abc123'
    state.sent = []
  })

  it('gives the pool the full name it requires and both parts, so they come back as typed', async () => {
    await userPool.invite({
      email: 'jw@acme.com',
      name: 'Jan Willem de Vries',
      firstName: 'Jan Willem',
      lastName: 'de Vries',
    })
    expect(state.sent[0]).toMatchObject({ UserPoolId: 'eu-west-1_Abc123', Username: 'jw@acme.com' })
    expect(attributes()).toEqual({
      email: 'jw@acme.com',
      email_verified: 'true',
      name: 'Jan Willem de Vries',
      given_name: 'Jan Willem',
      family_name: 'de Vries',
    })
  })

  it('sends only the names it was given: without one, the sign-in page asks the person', async () => {
    await userPool.invite({ email: 'a@acme.com', name: 'Fin', firstName: 'Fin', lastName: undefined })
    expect(attributes()).toEqual({ email: 'a@acme.com', email_verified: 'true', name: 'Fin', given_name: 'Fin' })

    state.sent = []
    await userPool.invite({ email: 'a@acme.com', name: null })
    expect(attributes()).toEqual({ email: 'a@acme.com', email_verified: 'true' })
  })

  it('splits a lone full name for a new person, and never when sending the invitation again', async () => {
    await userPool.invite({ email: 'jan@acme.com', name: 'Jan van der Berg' })
    expect(attributes()).toMatchObject({ name: 'Jan van der Berg', given_name: 'Jan', family_name: 'van der Berg' })

    state.sent = []
    await userPool.invite({ email: 'jan@acme.com', name: 'Jan Willem de Vries', resend: true })
    expect(state.sent[0]).toMatchObject({ MessageAction: 'RESEND' })
    expect(attributes()).toEqual({ email: 'jan@acme.com', email_verified: 'true', name: 'Jan Willem de Vries' })
  })

  it('does nothing where the app has no pool', async () => {
    state.issuer = undefined
    await userPool.invite({ email: 'a@acme.com', firstName: 'Ada' })
    expect(state.sent).toEqual([])
  })
})
