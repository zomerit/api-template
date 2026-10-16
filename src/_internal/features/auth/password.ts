import { PasswordRequest, PasswordResponse } from '@/generated'
import { passwordSignIn } from './lib/cognito-password'
import {
  answerOutcome,
  clientIp,
  failure,
  field,
  guardAuthPost,
  invalid,
  isEmail,
  overEmailLimit,
  passwordField,
  tooManyAttempts,
} from './lib/native-sign-in'
import { sessionFromIdToken } from './lib/sign-in-with-code'

/**
 * Email-and-password sign-in for the iOS app's native screen (RFC 0135 §5.3). Answers with the
 * refresh cookie and no token; an invited person's first sign-in answers `new-password-required`.
 */
export default async (req: PasswordRequest): Promise<PasswordResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)

  const email = field(req.body, 'email').trim()
  const password = passwordField(req.body, 'password')
  if (!isEmail(email) || !password) return invalid('Enter your email and password.')
  if (overEmailLimit(email)) return failure(tooManyAttempts())

  try {
    const outcome = await passwordSignIn(email, password, { ip: clientIp(req.headers) })
    return await answerOutcome(outcome, req.headers, sessionFromIdToken)
  } catch (error) {
    return failure(error)
  }
}
