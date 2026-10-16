import { Cron } from 'croner'
import { durationMs, type Duration } from './duration'
import { JobsError } from './errors'

export type Schedule = { cron: string; timeZone?: string } | { every: Duration }

export function validateSchedule(name: string, schedule: Schedule): void {
  if ('every' in schedule) {
    if (durationMs(schedule.every) < 60_000)
      throw new JobsError(`The job "${name}" runs every ${schedule.every}; the shortest is 1 minute.`)
    return
  }
  if (schedule.cron.trim().split(/\s+/).length !== 5) {
    throw new JobsError(
      `The job "${name}" has the schedule "${schedule.cron}"; use five fields: minute hour day month weekday.`
    )
  }
  try {
    new Cron(schedule.cron, { timezone: schedule.timeZone ?? 'UTC', paused: true })
  } catch (error) {
    throw new JobsError(`The job "${name}" has a schedule croner can't read: ${(error as Error).message}`)
  }
}

/** The next slot strictly after `from` — a missed slot is not caught up (RFC 0133 §5). */
export function nextSlot(schedule: Schedule, from: Date): Date {
  if ('every' in schedule) {
    const step = durationMs(schedule.every)
    return new Date(Math.floor(from.getTime() / step) * step + step)
  }
  const next = new Cron(schedule.cron, { timezone: schedule.timeZone ?? 'UTC', paused: true }).nextRun(from)
  if (!next) throw new JobsError(`The schedule "${schedule.cron}" never runs again.`)
  return next
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function zoneName(timeZone: string): string {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC'
  return `${timeZone.slice(timeZone.lastIndexOf('/') + 1).replace(/_/g, ' ')} time`
}

/** A schedule in the owner's words: "Every Monday at 09:00, Amsterdam time" (RFC 0133 §8). */
export function describeSchedule(schedule: Schedule): string {
  if ('every' in schedule) return `Every ${schedule.every.replace(/^1 (\w+?)s?$/, '$1')}`
  const [minute, hour, dom, month, dow] = schedule.cron.trim().split(/\s+/)
  const zone = zoneName(schedule.timeZone ?? 'UTC')
  const at = /^\d+$/.test(minute) && /^\d+$/.test(hour) ? `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}` : null
  const step = /^\*\/(\d+)$/.exec(minute)
  if (step && hour === '*' && dom === '*' && month === '*' && dow === '*') return `Every ${step[1]} minutes`
  if (at && dom === '*' && month === '*' && dow === '*') return `Every day at ${at}, ${zone}`
  if (at && dom === '*' && month === '*' && /^[0-7]$/.test(dow))
    return `Every ${DAYS[Number(dow) % 7]} at ${at}, ${zone}`
  if (at && dom === '*' && month === '*' && dow === '1-5') return `Every weekday at ${at}, ${zone}`
  if (at && /^\d+$/.test(dom) && month === '*' && dow === '*') return `On day ${dom} of every month at ${at}, ${zone}`
  return `On the schedule "${schedule.cron}", ${zone}`
}
