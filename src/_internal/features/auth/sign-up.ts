import { config } from '@/config'
import { HttpResponse, HttpStatus, SignUpRequest, SignUpResponse } from '@/generated'
import { AuthRouteError, signUp } from './lib/cognito-password'
import {
  failure,
  field,
  guardAuthPost,
  invalid,
  isEmail,
  overEmailLimit,
  passwordField,
  tooManyAttempts,
} from './lib/native-sign-in'

/**
 * Starts a sign-up from the iOS app — only when the app's sign-up is open (RFC 0121). Cognito
 * emails a code; an email that already has an account is answered exactly like a new one.
 */
export default async (req: SignUpRequest): Promise<SignUpResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)
  if (config.auth.signUpMode !== 'open') {
    return failure(new AuthRouteError('sign-up-closed', HttpStatus.FORBIDDEN, 'Sign-up is by invitation only.'))
  }

  const email = field(req.body, 'email').trim()
  const password = passwordField(req.body, 'password')
  if (!isEmail(email) || !password) return invalid('Enter your email and a password.')
  if (overEmailLimit(email)) return failure(tooManyAttempts())

  try {
    const { destination } = await signUp({
      email,
      password,
      firstName: field(req.body, 'firstName', 100).trim(),
      lastName: field(req.body, 'lastName', 100).trim(),
    })
    return new HttpResponse(HttpStatus.ACCEPTED, { body: { status: 'confirm', destination } })
  } catch (error) {
    return failure(error)
  }
}
