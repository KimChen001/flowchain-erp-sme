import test from 'node:test'
import assert from 'node:assert/strict'
import { instantCalendarDay, isCalendarDay, tenantCalendarDay } from './tenant-calendar-day.mjs'

const pad = (value, length = 2) => String(value).padStart(length, '0')

test('a calendar day is a day the calendar has, as a Date would read it', () => {
  const byDate = (value) => {
    const parsed = new Date(`${value}T12:00:00Z`)
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
  }
  for (const year of [1900, 2000, 2024, 2025, 2026, 2100]) {
    for (let month = 0; month <= 13; month += 1) {
      for (let day = 0; day <= 32; day += 1) {
        const value = `${pad(year, 4)}-${pad(month)}-${pad(day)}`
        assert.equal(isCalendarDay(value), byDate(value), value)
      }
    }
  }
  for (const value of ['', null, undefined, 20260101, '2026-1-1', '2026-01-01T00:00:00Z', ' 2026-01-01', '2026/01/01']) assert.equal(isCalendarDay(value), false, String(value))
})

// The day of an instant is remembered by the quarter hour, so it must not
// differ from formatting each instant on its own: around midnight, on the days
// the clocks change, and in zones a half or three quarters of an hour off.
test('a remembered day is the day the zone has at that instant', () => {
  const zones = ['America/New_York', 'America/Los_Angeles', 'Asia/Kathmandu', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Chatham', 'Asia/Shanghai', 'UTC']
  const starts = ['1960-01-01', '1972-12-31', '1986-01-01', '2026-03-08', '2026-04-05', '2026-10-04', '2026-11-01', '2026-12-31']
  for (const zone of zones) {
    const fresh = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    for (const start of starts) {
      const from = Date.parse(`${start}T00:00:00Z`)
      for (let minute = 0; minute < 36 * 60; minute += 7) {
        for (const extra of [0, 59_999]) {
          const instant = new Date(from + minute * 60_000 + extra)
          const parts = Object.fromEntries(fresh.formatToParts(instant).map((part) => [part.type, part.value]))
          assert.equal(tenantCalendarDay(instant, zone), `${parts.year}-${parts.month}-${parts.day}`, `${zone} ${instant.toISOString()}`)
        }
      }
    }
  }
})

test('an unknown timezone reads as the default one, and a stored day stays that day', () => {
  const lateEvening = new Date('2026-10-01T01:00:00Z')
  assert.equal(tenantCalendarDay(lateEvening, 'Nowhere/Else'), '2026-09-30')
  assert.equal(instantCalendarDay('2026-10-01T01:00:00Z'), '2026-09-30')
  assert.equal(instantCalendarDay('2026-10-01'), '2026-10-01')
  assert.equal(instantCalendarDay('2026-02-30'), '')
  assert.equal(instantCalendarDay('soon'), '')
})
