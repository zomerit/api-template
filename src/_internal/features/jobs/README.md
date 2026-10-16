# Background jobs

Use this — and nothing else — to do work later, on a schedule, or outside the request.
**Requires the Background jobs service** (when it is off, `run()` throws `ServiceOffError`; ask with
`request_service`).

```ts
// src/features/orders/jobs/send-receipt.ts
import { defineJob } from '@internal/features/jobs'

export const sendReceipt = defineJob({
  name: 'send-receipt',
  retries: 3, // default 3
  timeoutSeconds: 60, // default 60, at most 900
  run: async ({ orderId }: { orderId: string }, ctx) => {
    /* ctx.runId, ctx.attempt, ctx.signal (aborted at the timeout), ctx.log */
  },
})

// src/features/digest/jobs/weekly-digest.ts — a recurring job takes no payload
export const weeklyDigest = defineJob({
  name: 'weekly-digest',
  schedule: { cron: '0 9 * * 1', timeZone: 'Europe/Amsterdam' }, // or { every: '15 minutes' }
  run: async () => {},
})
```

List every job in `src/jobs.ts` — a job not listed there never runs:

```ts
export const jobs = [sendReceipt, weeklyDigest]
```

Start one: `await sendReceipt.run({ orderId })`, `{ delay: '10 minutes' }`, `{ at: date }`,
`{ dedupeKey: 'receipt:42' }` (queued at most once, ever). `cancel(runId)` stops one not yet started.

## Rules

- **Handlers are idempotent**: a run may happen twice (a retry, a worker that died mid-run).
  Use `dedupeKey` for "once" intent and `ctx.runId` to mark what a run already did.
- **Pass ids, not records** (payloads are at most 64 KB); read the record when the job runs.
- **Anything that may take more than a few seconds** runs in a job, never in the request.
  Longer than 15 minutes: split it into jobs that queue the next.
- **Per-user times** ("09:30 in each user's time zone"): one `every: '15 minutes'` job that finds
  what is due and queues a job per user — never a schedule per user.
- Never `setTimeout`, `setInterval`, `node-cron` or a queue SDK for app work.
- Retries back off 30 s, 2 min, 10 min, 30 min, then hourly. A run out of attempts is **dead**: the
  owner sees it in the Studio, and on Rehearsal and Live it opens a Monitor incident.
- The Build Server runs jobs only while it is awake; a missed schedule runs once when it wakes.
- Tests: call `job.definition.run(payload, ctx)` directly, or `drainForTests()` to run queued jobs.
