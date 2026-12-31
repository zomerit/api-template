import { PasswordCodeRequest, PasswordCodeResponse } from '@/generated'
import { answerTwoStepCode, challengeAccount } from './lib/cognito-password'
import {
  answerOutcome,
  clientIp,
  failure,
  field,
  guardAuthPost,
  invalid,
  isEmail,
  overEmailLimit,
  tooManyAttempts,
} from './lib/native-sign-in'
import { sessionFromIdToken } from './lib/sign-in-with-code'

/** The second step of a password sign-in: a code from the person's authenticator app (RFC 0135 §5.6). */
export default async (req: PasswordCodeRequest): Promise<PasswordCodeResponse> => {
  const refused = guardAuthPost(req.headers)
  if (refused) return failure(refused)

  const email = field(req.body, 'email').trim()
  const challenge = field(req.body, 'challenge', 4096)
  const code = field(req.body, 'code', 16).replace(/\s/g, '')
  if (!isEmail(email) || !challenge || !/^\d{6}$/.test(code)) {
    return invalid('Enter the 6-digit code from your authenticator app.')
  }
  // By the challenge's account: a new email with every guess would otherwise start a new count.
  if (overEmailLimit(challengeAccount(challenge, email))) return failure(tooManyAttempts())

  try {
    const outcome = await answerTwoStepCode(email, challenge, code, { ip: clientIp(req.headers) })
    return await answerOutcome(outcome, req.headers, sessionFromIdToken)
  } catch (error) {
    return failure(error)
  }
}
