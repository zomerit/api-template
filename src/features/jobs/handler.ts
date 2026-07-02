import { logger } from '@/app'
import type { JobEvent } from './types'

// Dispatch a background job event. Add a `case` per `job/*` variant as you
// introduce them; the default warns about unhandled types.
export async function handleJobEvent(event: JobEvent): Promise<void> {
  switch (event.type) {
    default:
      logger.warn(`[jobs] unhandled job event: ${event.type}`)
  }
}
