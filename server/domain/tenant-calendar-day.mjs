// The tenant's calendar day. "Today" and "overdue" follow the workspace
// timezone, not UTC: at 22:00 in New York it is already tomorrow in UTC, and
// an order due today must not turn overdue then.
export const DEFAULT_TENANT_TIMEZONE = 'America/New_York'

// One formatter per timezone: building an Intl.DateTimeFormat costs far more
// than using one, and the reorder list asks for the day of every shipment line
// (a year of public data made the list take seconds). An unknown timezone
// throws here and is never cached.
const dayFormatters = new Map()
function dayFormatter(zone) {
  let formatter = dayFormatters.get(zone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dayFormatters.set(zone, formatter)
  }
  return formatter
}

// A report asks for the day of every date on every document, and formatting is
// most of what it does, so each quarter of an hour is formatted once. A zone's
// day changes only on a quarter hour (the offsets since 1972 are all whole
// quarters; earlier instants are formatted each time). Emptied when full.
const QUARTER_HOUR = 15 * 60 * 1000
const QUARTERS_SINCE = Date.UTC(1973, 0, 1)
const REMEMBERED_DAYS = 50000
const rememberedDays = new Map()
function dayInZone(zone, instant) {
  const format = () => {
    const parts = Object.fromEntries(dayFormatter(zone).formatToParts(instant).map((part) => [part.type, part.value]))
    return `${parts.year}-${parts.month}-${parts.day}`
  }
  const time = Number(instant)
  if (!(time >= QUARTERS_SINCE)) return format()
  let days = rememberedDays.get(zone)
  if (!days || days.size >= REMEMBERED_DAYS) rememberedDays.set(zone, days = new Map())
  const quarter = Math.floor(time / QUARTER_HOUR)
  let day = days.get(quarter)
  if (!day) days.set(quarter, day = format())
  return day
}

// The calendar day of an instant in a timezone, as YYYY-MM-DD. An unknown
// timezone falls back to the product default, then to UTC.
export function tenantCalendarDay(instant, timeZone = DEFAULT_TENANT_TIMEZONE) {
  try {
    return dayInZone(timeZone || DEFAULT_TENANT_TIMEZONE, instant)
  } catch {
    try {
      return dayInZone(DEFAULT_TENANT_TIMEZONE, instant)
    } catch {
      return instant.toISOString().slice(0, 10)
    }
  }
}

// Whether a text is a real day written YYYY-MM-DD: 2026-02-30 is not. Worked
// out from the digits, since reports ask it of every date they read and
// building a Date for each took longer than the figures.
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
export function isCalendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const year = Number(value.slice(0, 4)), month = Number(value.slice(5, 7)), day = Number(value.slice(8))
  const leap = month === 2 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  return month >= 1 && month <= 12 && day >= 1 && day <= MONTH_DAYS[month - 1] + (leap ? 1 : 0)
}

// The workspace calendar day of a stored instant: a creation, arrival or
// posting time. A PO entered at 21:00 in New York on Sep 30 is 01:00 UTC on
// Oct 1, and belongs to September. A bare YYYY-MM-DD is already a calendar
// day and is kept as it is. '' when the value is not a real date or time.
// Date-only fields (expected, promised and invoice dates, stored at 00:00 or
// 12:00 UTC) are not instants: they are read with reportCalendarDay instead,
// so they do not move a day earlier in US timezones.
export function instantCalendarDay(value, timeZone = DEFAULT_TENANT_TIMEZONE) {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const candidate = value.trim()
    return isCalendarDay(candidate) ? candidate : ''
  }
  const instant = value instanceof Date ? value : new Date(String(value))
  return Number.isFinite(instant.getTime()) ? tenantCalendarDay(instant, timeZone) : ''
}
