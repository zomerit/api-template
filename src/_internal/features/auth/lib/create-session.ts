import { logger } from '@/app'
import { UserSession } from '@/generated'
import { v4 as uuidv4 } from 'uuid'
import { sessionStore } from './session-store'

/**
 * Create a new session for a user
 */

export function createSession(args: {
  acc: string
  sub: string
  email: string
  firstName: string
  lastName: string
  expiresIn: number
  roles: string[]
}): UserSession {
  const { acc, sub, email, firstName, lastName, expiresIn, roles } = args
  const sid = uuidv4()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + expiresIn * 1000)

  const session: UserSession = {
    sid,
    acc,
    email,
    expiresAt: expiresAt.getTime(),
    createdAt: now.getTime(),
    firstName,
    lastName,
    roles,
    sub,
  }

  sessionStore.set(sid, session)
  logger.debug(`Session created for user ${acc}: ${sid}`)

  return session
}
