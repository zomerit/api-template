import { logger } from '@/app'
import { config } from '@/config'
import { HttpResponse, HttpStatus, SessionRequest, SessionResponse } from '@/generated'
import * as jwt from 'jsonwebtoken'
import { sessionStore } from './lib'

export default async (req: SessionRequest): Promise<SessionResponse> => {
  const { sid } = req.body
  const session = sessionStore.get(sid)

  if (!session) {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Session not found')
  }

  // Check if session is expired
  if (new Date().getTime() > session.expiresAt) {
    sessionStore.delete(sid)
    logger.debug(`Session expired: ${sid}`)
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Session expired')
  }

  // // Security check: make sure this request is maximum 1 minute old
  // if (new Date().getTime() - session.createdAt.getTime() > 60000) {
  //   logger.debug(`Session is too old: ${sessionId}`)
  //   return null
  // }

  const token = jwt.sign(session, config.authTokenSecret)

  return { token }
}
