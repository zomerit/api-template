import { HttpResponse, HttpStatus, TestRequest, TestResponse } from '@/generated'
import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { getOrCreateAccount } from '@/features'
import { addAccountToRole, resolveSessionRoles } from '@internal/features/access'
import { activeServices } from '@internal/features/services'
import { createSession, signSessionToken } from './lib'

export default async (req: TestRequest): Promise<TestResponse> => {
  if (config.env !== ENVIRONMENT_DEVELOPMENT) {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Unauthorized')
  }

  // The names only name a new account (the dev sign-in page's "New test user", or an invited person); an
  // existing one keeps its own.
  const account = await getOrCreateAccount(req.body.email, req.body.firstName, req.body.lastName)

  // "New test user as <role>" (RFC 0112 §11). The first account of an app is the admin whatever it asks
  // for, so `resolveSessionRoles` places it first; the chosen role is added on top.
  await resolveSessionRoles(account.id, req.body.email)
  if (req.body.roleKey) await addAccountToRole(account.id, req.body.roleKey)
  const roles = await resolveSessionRoles(account.id, req.body.email)

  // Create a session for the user
  const session = createSession({
    acc: account.id,
    sub: account.id,
    email: req.body.email,
    firstName: account.firstName ?? '',
    lastName: account.lastName ?? '',
    // The configured session lifetime, like a real sign-in: a shorter one would make the Build
    // Server preview (signed in through this route on every boot) reload itself when it lapsed.
    roles,
  })

  const token = signSessionToken(session)

  // The services too, like a real sign-in: without them the web assumes every service is on.
  return { token, services: activeServices() }
}
