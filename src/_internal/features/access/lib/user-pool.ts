import { logger } from '@/app'
import { config } from '@/config'
import { splitFullName } from '@internal/features/auth/lib/person-name'

// RFC 0124 §9 / RFC 0121 §8 — the app's own Cognito pool, for invitations and suspend. The runtime
// role may touch this pool only. Where there is none (the Build Server, a local checkout) every call
// logs what it would have done instead — an invitation there is just a row, and the dev sign-in page
// lists it.

const emailDomain = (email: string) => email.split('@')[1] ?? '?'

/** `https://cognito-idp.<region>.amazonaws.com/<poolId>` → `<poolId>`; null when there is no OIDC issuer. */
export function poolIdOf(issuer: string | undefined | null): string | null {
  const match = issuer?.match(/cognito-idp\.[a-z0-9-]+\.amazonaws\.com\/([\w-]+)\/?$/)
  return match ? match[1] : null
}

const poolId = () => poolIdOf(config.oidc?.issuer)

async function client() {
  const { CognitoIdentityProviderClient } = await import('@aws-sdk/client-cognito-identity-provider')
  return new CognitoIdentityProviderClient({ region: config.region })
}

export type UserPool = {
  /**
   * Creates the pool user and sends the invitation email (Cognito's), or sends it again. `name` is the full
   * name, which older pools require; newer ones require the parts, so a lone full name is split (RFC 0156).
   * A name that isn't known is left out, and the sign-in page asks for it.
   */
  invite(args: {
    email: string
    name?: string | null
    firstName?: string
    lastName?: string
    resend?: boolean
  }): Promise<void>
  /** Removes a user who never signed in (a revoked invitation). Unknown user is not an error. */
  remove(email: string): Promise<void>
  disable(email: string): Promise<void>
  enable(email: string): Promise<void>
  /** Removes a user whatever their state (a deleted account). Unknown user is not an error. */
  deleteUser(email: string): Promise<void>
}

async function call(action: string, email: string, run: (id: string) => Promise<unknown>): Promise<void> {
  const id = poolId()
  if (!id) {
    logger.info(`Access: no user pool here — would ${action} a user at ${emailDomain(email)}`)
    return
  }
  try {
    await run(id)
  } catch (error) {
    if ((error as { name?: string })?.name === 'UserNotFoundException') return
    throw error
  }
}

export const userPool: UserPool = {
  async invite({ email, name, firstName, lastName, resend }) {
    // Never when sending again: that overwrites what the pool has, and it may have the parts as typed.
    const parts = firstName || lastName || resend ? { firstName, lastName } : splitFullName(name)
    await call('invite', email, async (UserPoolId) => {
      const sdk = await import('@aws-sdk/client-cognito-identity-provider')
      const cognito = await client()
      try {
        await cognito.send(
          new sdk.AdminCreateUserCommand({
            UserPoolId,
            Username: email,
            UserAttributes: [
              { Name: 'email', Value: email },
              { Name: 'email_verified', Value: 'true' },
              ...(name ? [{ Name: 'name', Value: name }] : []),
              ...(parts.firstName ? [{ Name: 'given_name', Value: parts.firstName }] : []),
              ...(parts.lastName ? [{ Name: 'family_name', Value: parts.lastName }] : []),
            ],
            DesiredDeliveryMediums: ['EMAIL'],
            ...(resend && { MessageAction: 'RESEND' as const }),
          })
        )
      } catch (error) {
        // Created before (a resend after the pool user exists) — send the message again instead.
        if ((error as { name?: string })?.name !== 'UsernameExistsException' || resend) throw error
        await cognito.send(
          new sdk.AdminCreateUserCommand({
            UserPoolId,
            Username: email,
            MessageAction: 'RESEND',
            DesiredDeliveryMediums: ['EMAIL'],
          })
        )
      }
    })
  },
  async remove(email) {
    await call('remove', email, async (UserPoolId) => {
      const sdk = await import('@aws-sdk/client-cognito-identity-provider')
      const cognito = await client()
      const user = await cognito.send(new sdk.AdminGetUserCommand({ UserPoolId, Username: email }))
      // Only a user who never completed sign-in is the invitation's; a real user stays.
      if (user.UserStatus !== 'FORCE_CHANGE_PASSWORD') return
      await cognito.send(new sdk.AdminDeleteUserCommand({ UserPoolId, Username: email }))
    })
  },
  async disable(email) {
    await call('disable', email, async (UserPoolId) => {
      const sdk = await import('@aws-sdk/client-cognito-identity-provider')
      await (await client()).send(new sdk.AdminDisableUserCommand({ UserPoolId, Username: email }))
    })
  },
  async enable(email) {
    await call('enable', email, async (UserPoolId) => {
      const sdk = await import('@aws-sdk/client-cognito-identity-provider')
      await (await client()).send(new sdk.AdminEnableUserCommand({ UserPoolId, Username: email }))
    })
  },
  async deleteUser(email) {
    await call('delete', email, async (UserPoolId) => {
      const sdk = await import('@aws-sdk/client-cognito-identity-provider')
      await (await client()).send(new sdk.AdminDeleteUserCommand({ UserPoolId, Username: email }))
    })
  },
}
