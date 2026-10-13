import { db } from '@/app'
import { HttpResponse, HttpStatus, type PutTourProgressRequest, type PutTourProgressResponse } from '@/generated'
import { tourProgress } from './schema'

/**
 * PUT /tours/progress/{tourId} — record the caller's progress with one tour. One row per person and
 * tour: a replay updates it in place and keeps when they first met the tour (`created_at`).
 */
export default async (req: PutTourProgressRequest): Promise<PutTourProgressResponse> => {
  const { tourId } = req.params
  const { version, status, step, variant } = req.body
  const values = { version, status, step: step ?? null, variant, updatedAt: new Date() }

  await db
    .insert(tourProgress)
    .values({ accountId: req.user.acc, tourId, ...values })
    .onConflictDoUpdate({ target: [tourProgress.accountId, tourProgress.tourId], set: values })

  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
