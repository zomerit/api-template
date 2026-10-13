import { asc, eq } from 'drizzle-orm'
import { db } from '@/app'
import type { GetTourProgressRequest, GetTourProgressResponse } from '@/generated'
import { tourProgress } from './schema'

/** GET /tours/progress — the caller's progress with each Quick help tour (RFC 0126 §11). */
export default async (req: GetTourProgressRequest): Promise<GetTourProgressResponse> => {
  const rows = await db
    .select()
    .from(tourProgress)
    .where(eq(tourProgress.accountId, req.user.acc))
    .orderBy(asc(tourProgress.updatedAt))

  return {
    items: rows.map((row) => ({
      tourId: row.tourId,
      version: row.version,
      status: row.status,
      step: row.step,
      variant: row.variant,
      updatedAt: row.updatedAt.toISOString(),
    })),
  }
}
