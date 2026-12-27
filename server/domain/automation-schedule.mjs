import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'
import { DEFAULT_TENANT_TIMEZONE, tenantCalendarDay } from './tenant-calendar-day.mjs'

// When a standing instruction is due (docs/ai-onboarding-and-automation-design.md
// §4.4). A period is a day of the workspace, written YYYY-MM-DD, and its run
// carries that day as its key.
//
// Everything is compared as the workspace's own clock reads, never turned into
// an instant, so a change of clocks needs no rule of its own: 02:30 on the day
// that skips it is due when the clock says 03:00, and 01:30 on the day that
// has it twice is due the first time, and the day is then already run.

// A failed run is tried again after a while, and given up after a few tries.
export const AUTOMATION_RUN_TRIES = 3
export const AUTOMATION_RETRY_MS = 10 * 60_000

const clocks = new Map()
function clockOf(timeZone) {
  let clock = clocks.get(timeZone)
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    clocks.set(timeZone, clock)
  }
  return clock
}

// The workspace's day and time at an instant: { day: '2026-12-28', time:
// '08:00' }. An unknown timezone falls back as tenantCalendarDay does.
export function workspaceClock(instant, timeZone) {
  let clock
  try { clock = clockOf(timeZone || DEFAULT_TENANT_TIMEZONE) } catch { clock = clockOf(DEFAULT_TENANT_TIMEZONE) }
  return { day: tenantCalendarDay(instant, timeZone), time: clock.format(instant) }
}

const isoWeekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7

// The latest period a rule is due for, or null. Only the latest: a server that
// was down for three Mondays makes up the last one, once. A period before the
// rule was switched on or last changed was never asked for.
export function duePeriod({ trigger, switchedOnAt }, { now, timeZone }) {
  const clock = workspaceClock(now, timeZone)
  let day = clock.time >= trigger.time ? clock.day : addCalendarDays(clock.day, -1)
  if (trigger.frequency === 'weekly') day = addCalendarDays(day, -((isoWeekday(day) - trigger.weekday + 7) % 7))
  const since = workspaceClock(switchedOnAt, timeZone)
  return `${day} ${trigger.time}` > `${since.day} ${since.time}` ? day : null
}

// The day a rule that is on runs next, for its owner to read. A period that is
// due and not yet started is duePeriod's, not this one's.
export function nextPeriod(trigger, { now, timeZone }) {
  const clock = workspaceClock(now, timeZone)
  const day = clock.time < trigger.time ? clock.day : addCalendarDays(clock.day, 1)
  return trigger.frequency === 'weekly' ? addCalendarDays(day, (trigger.weekday - isoWeekday(day) + 7) % 7) : day
}

// Whether the timer should start (or start again) the run of a due period.
// run: the period's run so far, or none. A run still marked running belongs to
// a process at work, which holds the workspace's lock, or to one that died.
export function runWanted(run, now) {
  if (!run || run.state === 'running') return true
  if (run.state !== 'failed' || run.attempts >= AUTOMATION_RUN_TRIES) return false
  return now.getTime() - (run.finishedAt?.getTime() ?? 0) >= AUTOMATION_RETRY_MS
}
