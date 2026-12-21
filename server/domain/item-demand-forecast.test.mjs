import assert from 'node:assert/strict'
import test from 'node:test'
import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'
import { ITEM_DEMAND_REASONS, UPPER_QUANTILE, forecastWeeklyDemand, summarizeBacktest, weeklyDemand } from './item-demand-forecast.mjs'

const TZ = 'America/New_York'

// 10 units shipped at noon New York time on each day from `from` to `to`.
function dailyLines(from, to, quantity = 10) {
  const lines = []
  for (let day = from; day <= to; day = addCalendarDays(day, 1)) lines.push({ unit: 'pcs', quantity, postedAt: `${day}T17:00:00.000Z` })
  return lines
}

// weeks of `values`, the last one ending on 2026-02-28.
function weeksOf(values) {
  return values.map((shipped, index) => {
    const end = addCalendarDays('2026-02-28', -7 * (values.length - 1 - index))
    return { start: addCalendarDays(end, -6), end, shipped }
  })
}

test('weekly totals end yesterday, oldest first, from the first shipment on', () => {
  // Jan 1 to Feb 28 is 59 days: 8 whole weeks back from Feb 28; the 3 oldest
  // days are an incomplete week and are dropped.
  const weeks = weeklyDemand({ lines: dailyLines('2026-01-01', '2026-02-28'), stockUnit: 'pcs', today: '2026-03-01', timeZone: TZ })
  assert.equal(weeks.length, 8)
  assert.deepEqual(weeks[0], { start: '2026-01-04', end: '2026-01-10', shipped: 70 })
  assert.deepEqual(weeks.at(-1), { start: '2026-02-22', end: '2026-02-28', shipped: 70 })
  assert.ok(weeks.every((week) => week.shipped === 70))
})

test('lines in another unit are not counted', () => {
  const lines = [...dailyLines('2026-02-22', '2026-02-28'), { unit: 'box', quantity: 99, postedAt: '2026-02-27T17:00:00.000Z' }]
  const weeks = weeklyDemand({ lines, stockUnit: 'pcs', today: '2026-03-01', timeZone: TZ })
  assert.deepEqual(weeks, [{ start: '2026-02-22', end: '2026-02-28', shipped: 70 }])
})

test('next week and the last 12 weeks are forecast in one call per level, each from the history before it', async () => {
  const values = Array.from({ length: 20 }, (_, index) => 10 + index)
  const calls = []
  // The median is the last week's total, the 5-in-6 level 5 more.
  const client = { quantiles: async (series, q) => { calls.push({ q, lengths: series.map((s) => s.length) }); return { values: series.map((s) => s.at(-1) + (q === 0.5 ? 0 : 5)), model: 'timesfm' } } }
  const forecast = await forecastWeeklyDemand(weeksOf(values), { client })
  assert.equal(forecast.status, 'ok')
  assert.equal(forecast.model, 'timesfm')
  assert.deepEqual(calls.map((call) => call.q).sort(), [0.5, UPPER_QUANTILE].sort())
  // 12 past weeks (indexes 8..19), each cut just before it, then the whole history.
  assert.deepEqual(calls[0].lengths, [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
  assert.equal(forecast.backtest.length, 12)
  assert.deepEqual(forecast.backtest[0], { start: weeksOf(values)[8].start, end: weeksOf(values)[8].end, actual: 18, median: 17, upper: 22, naive: 15.5 })
  assert.deepEqual(forecast.next, { start: '2026-03-01', end: '2026-03-07', median: 29, upper: 34 })
  // Each week is 1 above the median and 2.5 above the 4-week average.
  const shipped = values.slice(8).reduce((a, b) => a + b, 0)
  assert.equal(forecast.summary.weeks, 12)
  assert.equal(forecast.summary.wape, 12 / shipped)
  assert.equal(forecast.summary.naiveWape, 30 / shipped)
  assert.equal(forecast.summary.coveredWeeks, 12)
  assert.equal(forecast.summary.coverageTarget, UPPER_QUANTILE)
})

test('a short history forecasts only the weeks that have 8 weeks before them', async () => {
  const client = { quantiles: async (series) => ({ values: series.map(() => 5), model: 'm' }) }
  const forecast = await forecastWeeklyDemand(weeksOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), { client })
  assert.equal(forecast.status, 'ok')
  assert.deepEqual(forecast.backtest.map((row) => row.actual), [9, 10])
})

test('no forecast, with the reason, when it cannot be made', async () => {
  assert.deepEqual(await forecastWeeklyDemand(weeksOf([1, 2, 3]), { client: null }), { status: 'unavailable', reason: ITEM_DEMAND_REASONS.notConfigured })
  const client = { quantiles: async () => ({ values: [1], model: 'm' }) }
  assert.deepEqual(await forecastWeeklyDemand(weeksOf([1, 2, 3, 4, 5, 6, 7]), { client }), { status: 'unavailable', reason: ITEM_DEMAND_REASONS.notEnoughHistory, weeks: 7, minWeeks: 8 })
  const down = { quantiles: async () => ({ values: null, error: 'timeout' }) }
  assert.deepEqual(await forecastWeeklyDemand(weeksOf([1, 2, 3, 4, 5, 6, 7, 8, 9]), { client: down }), { status: 'unavailable', reason: ITEM_DEMAND_REASONS.unavailable, error: 'timeout' })
  // A reply with the wrong number of values is not used.
  assert.equal((await forecastWeeklyDemand(weeksOf([1, 2, 3, 4, 5, 6, 7, 8, 9]), { client })).reason, ITEM_DEMAND_REASONS.unavailable)
})

test('the summary leaves out weeks without a forecast and has no rate without shipments', () => {
  assert.deepEqual(summarizeBacktest([
    { actual: 10, median: 8, upper: 12, naive: 9 },
    { actual: 20, median: null, upper: null, naive: 18 },
    { actual: 14, median: 15, upper: 13, naive: null },
  ]), { weeks: 2, wape: 3 / 24, naiveWape: 1 / 10, coveredWeeks: 1, coverageTarget: UPPER_QUANTILE })
  assert.equal(summarizeBacktest([{ actual: 0, median: 0, upper: 1, naive: 0 }]).wape, null)
})
