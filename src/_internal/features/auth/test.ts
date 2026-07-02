import { HttpResponse, HttpStatus, TestRequest, TestResponse } from '@/generated'
import { config } from '@/config'
import { getOrCreateAccount } from '@/features'
import * as jwt from 'jsonwebtoken'
import { createSession } from './lib'

export default async (req: TestRequest): Promise<TestResponse> => {
  if (process.env.NODE_ENV !== 'dev') {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Unauthorized')
  }

  const account = await getOrCreateAccount(req.body.email, null, null)

  // Create a session for the user
  const session = createSession({
    acc: account.id,
    sub: account.id,
    email: req.body.email,
    firstName: account.firstName,
    lastName: account.lastName,
    expiresIn: 15 * 60 * 1000, // 15 minutes
    roles: [],
  })

  const token = jwt.sign(session, config.authTokenSecret)

  return { token }
}
