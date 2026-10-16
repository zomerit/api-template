import { HttpResponse, HttpStatus, SignUpConfirmRequest, SignUpConfirmResponse } from '@/generated'
import { confirmSignUp } from './lib/cognito-password'
import { failure, field, guardAuthPost, invalid, isEmail, overEmailLimit, tooManyAttempts } from './lib/native-sign-in'

/** Confirms a sign-up with the emailed code. The app then signs in with the password it still holds. */
export default async (req: SignUpConfirmRequest): Promise<SignUpConfirmResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)

  const email = field(req.body, 'email').trim()
  const code = field(req.body, 'code', 16).trim()
  if (!isEmail(email) || !code) return invalid('Enter the code from the email.')
  if (overEmailLimit(email)) return failure(tooManyAttempts())

  try {
    await confirmSignUp(email, code)
    return new HttpResponse(HttpStatus.NO_CONTENT, '')
  } catch (error) {
    return failure(error)
  }
}
