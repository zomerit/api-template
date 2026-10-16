import { PasswordNewRequest, PasswordNewResponse } from '@/generated'
import { answerNewPassword } from './lib/cognito-password'
import {
  answerOutcome,
  clientIp,
  failure,
  field,
  guardAuthPost,
  invalid,
  isEmail,
  passwordField,
} from './lib/native-sign-in'
import { sessionFromIdToken } from './lib/sign-in-with-code'

/** Sets the password an invited person chooses at their first sign-in, and signs them in (RFC 0135 §5.1). */
export default async (req: PasswordNewRequest): Promise<PasswordNewResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)

  const email = field(req.body, 'email').trim()
  const challenge = field(req.body, 'challenge', 4096)
  const newPassword = passwordField(req.body, 'newPassword')
  if (!isEmail(email) || !challenge || !newPassword) return invalid('Choose a new password.')

  try {
    const outcome = await answerNewPassword(email, challenge, newPassword, { ip: clientIp(req.headers) })
    return await answerOutcome(outcome, req.headers, sessionFromIdToken)
  } catch (error) {
    return failure(error)
  }
}
