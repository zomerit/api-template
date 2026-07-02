import { UserSession } from '@/generated'

export function getUserTitle(user: UserSession): string {
  return [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
}
