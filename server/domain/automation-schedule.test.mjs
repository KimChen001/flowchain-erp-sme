import assert from 'node:assert/strict'
import test from 'node:test'
import { AUTOMATION_RETRY_MS, AUTOMATION_RUN_TRIES, duePeriod, nextPeriod, runWanted, workspaceClock } from './automation-schedule.mjs'

// When a standing instruction is due, by the workspace's own clock
// (docs/ai-onboarding-and-automation-design.md §4.4).

const NEW_YORK = 'America/New_York'
const at = (iso) => new Date(iso)
const due = (trigger, now, { since = '2020-01-01T00:00:00Z', timeZone = NEW_YORK } = {}) => duePeriod({ trigger, switchedOnAt: at(since) }, { now: at(now), timeZone })
const monday8 = { frequency: 'weekly', weekday: 1, time: '08:00' }
const daily = (time) => ({ frequency: 'daily', weekday: null, time })

test('the workspace clock, not the server, says the day and the time', () => {
  assert.deepEqual(workspaceClock(at('2026-12-28T04:30:00Z'), NEW_YORK), { day: '2026-12-27', time: '23:30' })
  assert.deepEqual(workspaceClock(at('2026-12-28T05:00:00Z'), NEW_YORK), { day: '2026-12-28', time: '00:00' })
  assert.deepEqual(workspaceClock(at('2026-12-28T04:30:00Z'), 'Asia/Shanghai'), { day: '2026-12-28', time: '12:30' })
  assert.deepEqual(workspaceClock(at('2026-12-28T05:00:00Z'), 'Nowhere/Land'), { day: '2026-12-28', time: '00:00' })
})

test('a weekly rule is due from its minute on, and a missed one is made up once', () => {
  // Monday 28 December 2026, 08:00 in New York is 13:00 UTC.
  assert.equal(due(monday8, '2026-12-28T12:59:59Z'), '2026-12-21')
  assert.equal(due(monday8, '2026-12-28T13:00:00Z'), '2026-12-28')
  assert.equal(due(monday8, '2027-01-03T23:00:00Z'), '2026-12-28')
  // Down since before two Mondays: only the last one.
  assert.equal(due(monday8, '2027-01-13T13:00:00Z'), '2027-01-11')
  assert.equal(due({ ...monday8, weekday: 7 }, '2026-12-28T13:00:00Z'), '2026-12-27')
  assert.equal(due(monday8, '2026-12-28T00:30:00Z', { timeZone: 'Asia/Shanghai' }), '2026-12-28')
})

test('a period before the rule was switched on or changed was never asked for', () => {
  assert.equal(due(monday8, '2026-12-28T15:00:00Z', { since: '2026-12-28T14:00:00Z' }), null)
  assert.equal(due(monday8, '2026-12-28T13:00:30Z', { since: '2026-12-28T13:00:10Z' }), null, 'switched on in the very minute')
  assert.equal(due(monday8, '2026-12-28T13:00:00Z', { since: '2026-12-28T12:59:00Z' }), '2026-12-28')
  assert.equal(due(daily('08:00'), '2026-12-28T12:00:00Z', { since: '2026-12-28T02:00:00Z' }), null)
})

test('the next run is the first of its days still to come', () => {
  const next = (trigger, now) => nextPeriod(trigger, { now: at(now), timeZone: NEW_YORK })
  // Monday 28 December 2026, 07:59 and 08:00 in New York.
  assert.equal(next(monday8, '2026-12-28T12:59:00Z'), '2026-12-28')
  assert.equal(next(monday8, '2026-12-28T13:00:00Z'), '2027-01-04')
  assert.equal(next(monday8, '2026-12-23T15:00:00Z'), '2026-12-28')
  assert.equal(next(daily('08:00'), '2026-12-31T13:00:00Z'), '2027-01-01')
  // Still Sunday in New York, already Monday in UTC.
  assert.equal(next(monday8, '2026-12-28T03:00:00Z'), '2026-12-28')
})

test('a change of clocks neither skips a day nor runs it twice', () => {
  // 14 March 2027: 01:59 is followed by 03:00. 02:30 never shows.
  assert.equal(due(daily('02:30'), '2027-03-14T06:59:00Z'), '2027-03-13')
  assert.equal(due(daily('02:30'), '2027-03-14T07:00:00Z'), '2027-03-14')
  // 7 November 2027: 01:00 to 01:59 comes twice. Every minute of that night
  // gives one of two days, and the later day is there from the first 01:30.
  const seen = []
  for (let minute = 0; minute < 240; minute += 1) {
    const day = due(daily('01:30'), new Date(Date.UTC(2027, 10, 7, 4, minute)).toISOString())
    if (!seen.includes(day)) seen.push(day)
  }
  assert.deepEqual(seen, ['2027-11-06', '2027-11-07'])
  assert.equal(due(daily('01:30'), '2027-11-07T05:30:00Z'), '2027-11-07')
})

test('a failed run is tried again after a while and given up after three tries', () => {
  const now = at('2026-12-28T13:30:00Z')
  const failed = (attempts, ago) => ({ state: 'failed', attempts, finishedAt: new Date(now.getTime() - ago) })
  assert.equal(runWanted(null, now), true)
  assert.equal(runWanted({ state: 'done', attempts: 1 }, now), false)
  assert.equal(runWanted({ state: 'skipped', attempts: 1 }, now), false)
  assert.equal(runWanted({ state: 'running', attempts: 9 }, now), true, 'the lock tells whether someone is at work')
  assert.equal(runWanted(failed(1, AUTOMATION_RETRY_MS - 1), now), false)
  assert.equal(runWanted(failed(1, AUTOMATION_RETRY_MS), now), true)
  assert.equal(runWanted(failed(AUTOMATION_RUN_TRIES, AUTOMATION_RETRY_MS * 9), now), false)
})
