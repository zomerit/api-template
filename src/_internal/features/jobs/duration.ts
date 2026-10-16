export type DurationUnit = 'second' | 'seconds' | 'minute' | 'minutes' | 'hour' | 'hours' | 'day' | 'days'
/** `'10 minutes'`, `'1 hour'`, `'2 days'`. */
export type Duration = `${number} ${DurationUnit}`

const UNIT_MS: Record<string, number> = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }

/** Milliseconds in a duration; throws on anything that isn't `<number> <unit>`. */
export function durationMs(value: string): number {
  const match = /^(\d{1,6}(?:\.\d{1,3})?) (second|minute|hour|day)s?$/.exec(value.trim())
  if (!match) throw new Error(`"${value}" is not a duration like "10 minutes" or "1 hour".`)
  return Math.round(Number(match[1]) * UNIT_MS[match[2]])
}
