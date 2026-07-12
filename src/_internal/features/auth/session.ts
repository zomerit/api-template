import { logger } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus, SessionRequest, SessionResponse } from '@/generated'
import * as jwt from 'jsonwebtoken'
import { verifySessionExchangeToken } from './lib'

export default async (req: SessionRequest): Promise<SessionResponse> => {
  const { sid } = req.body

  // `sid` is a short-lived signed exchange token minted by the login callback —
  // stateless, so this request may land on any process/container.
  const session = verifySessionExchangeToken(sid)

  if (!session) {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Session not found')
  }

  // Check if session is expired
  if (new Date().getTime() > session.expiresAt) {
    logger.debug(`Session expired: ${session.sid}`)
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Session expired')
  }

  const token = jwt.sign(session, config.authTokenSecret)

  return { token }
}
