import { HttpResponse, HttpStatus, PasswordResetRequest, PasswordResetResponse } from '@/generated'
import { resetPassword } from './lib/cognito-password'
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

/** Sets a new password with the emailed code. The app then signs in with it (RFC 0135 §5.1). */
export default async (req: PasswordResetRequest): Promise<PasswordResetResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)

  const email = field(req.body, 'email').trim()
  const code = field(req.body, 'code', 16).trim()
  const newPassword = passwordField(req.body, 'newPassword')
  if (!isEmail(email) || !code || !newPassword) return invalid('Enter the code and a new password.')
  if (overEmailLimit(email)) return failure(tooManyAttempts())

  try {
    await resetPassword(email, code, newPassword)
    return new HttpResponse(HttpStatus.NO_CONTENT, '')
  } catch (error) {
    return failure(error)
  }
}
