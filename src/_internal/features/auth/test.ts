import { HttpResponse, HttpStatus, TestRequest, TestResponse } from '@/generated'
import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { getOrCreateAccount } from '@/features'
import { createSession, signSessionToken } from './lib'

export default async (req: TestRequest): Promise<TestResponse> => {
  if (config.env !== ENVIRONMENT_DEVELOPMENT) {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Unauthorized')
  }

  // The names only name a new account (the dev sign-in page's "New test user"); an existing one keeps its own.
  const account = await getOrCreateAccount(req.body.email, req.body.firstName, req.body.lastName)

  // Create a session for the user
  const session = createSession({
    acc: account.id,
    sub: account.id,
    email: req.body.email,
    firstName: account.firstName ?? '',
    lastName: account.lastName ?? '',
    // The configured session lifetime, like a real sign-in: a shorter one would make the Build
    // Server preview (signed in through this route on every boot) reload itself when it lapsed.
    roles: [],
  })

  const token = signSessionToken(session)

  return { token }
}
