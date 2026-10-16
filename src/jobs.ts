import type { Job } from '@internal/features/jobs'

// The app's background jobs (Background jobs service, RFC 0133). A job not listed here never runs.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- jobs differ in payload
export const jobs: Job<any>[] = []
