import { ListAccessPeopleRequest, ListAccessPeopleResponse } from '@/generated'
import { gate } from './lib/admin'
import { countPeople, listPeople, type PersonStatus } from './lib/people'

/** GET /access/people — accounts and open invitations, newest first, keyset-paged (RFC 0124 §8.1). */
export default async (req: ListAccessPeopleRequest): Promise<ListAccessPeopleResponse> => {
  const denied = await gate(req, 'view')
  if (denied) return denied
  const { q, role, status, cursor, limit } = req.params ?? {}
  const [{ people, nextCursor }, counts] = await Promise.all([
    listPeople({ q, role, status: status as PersonStatus | undefined, cursor, limit }),
    countPeople(),
  ])
  return { people, counts, nextCursor }
}
