import { HttpResponse, HttpStatus, PasswordForgotRequest, PasswordForgotResponse } from '@/generated'
import { forgotPassword } from './lib/cognito-password'
import { failure, field, guardAuthPost, invalid, isEmail, overEmailLimit, tooManyAttempts } from './lib/native-sign-in'

/**
 * Sends a password reset code. Always 202 — it never says whether the email has an account. A
 * Google-only account gets a password through the pool's migration trigger (RFC 0130).
 */
export default async (req: PasswordForgotRequest): Promise<PasswordForgotResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)

  const email = field(req.body, 'email').trim()
  if (!isEmail(email)) return invalid('Enter your email.')
  if (overEmailLimit(email)) return failure(tooManyAttempts())

  try {
    await forgotPassword(email)
    return new HttpResponse(HttpStatus.ACCEPTED, { body: { status: 'sent' } })
  } catch (error) {
    return failure(error)
  }
}
