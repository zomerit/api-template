import { HttpResponse, HttpStatus, SignUpResendRequest, SignUpResendResponse } from '@/generated'
import { resendSignUpCode } from './lib/cognito-password'
import { failure, field, guardAuthPost, invalid, isEmail, overEmailLimit, tooManyAttempts } from './lib/native-sign-in'

/** Sends the sign-up code again. Always 202 for a well-formed email. */
export default async (req: SignUpResendRequest): Promise<SignUpResendResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)

  const email = field(req.body, 'email').trim()
  if (!isEmail(email)) return invalid('Enter your email.')
  if (overEmailLimit(email)) return failure(tooManyAttempts())

  try {
    await resendSignUpCode(email)
    return new HttpResponse(HttpStatus.ACCEPTED, { body: { status: 'sent' } })
  } catch (error) {
    return failure(error)
  }
}
