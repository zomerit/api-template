// Background jobs are business-level concepts, so they live in `src/features/*`,
// not `_internal`. Extend `JobEvent` with your own `job/*` variants.

export type JobEvent = {
  type: `job/${string}`
  [key: string]: unknown
}

export function isJobEvent(event: any): event is JobEvent {
  return (
    !!event &&
    typeof event === 'object' &&
    typeof event.type === 'string' &&
    event.type.startsWith('job/')
  )
}
