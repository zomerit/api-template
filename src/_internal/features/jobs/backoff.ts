const STEPS_MS = [30_000, 120_000, 600_000, 1_800_000]
const LAST_MS = 3_600_000

/** Delay before retry number `attempt` (1-based): 30 s, 2 min, 10 min, 30 min, then hourly; ±20%. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = STEPS_MS[attempt - 1] ?? LAST_MS
  return Math.round(base * (0.8 + random() * 0.4))
}
