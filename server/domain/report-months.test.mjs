import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chartOption } from '../../src/modules/reports/charts/chartOptions.ts'
import { axisMonth, isMonth, isMonthly, monthName } from '../../src/modules/reports/charts/months.ts'

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const context = (locale = 'en-GB') => ({
  copy: value => value,
  category: (chart, name) => isMonth(name) && isMonthly(chart) ? monthName(name, locale) : name,
  format: value => String(value),
  compact: value => String(value),
  ratio: (count, total) => `${count} of ${total}`,
  language: 'en-US',
  locale,
})
const months = ['2026-11', '2026-12', '2027-01', '2027-02']
const chart = (extra = {}) => ({ id: 'x', title: 'Spend', type: 'bar', unit: 'number', seriesKeys: ['a', 'b'], data: months.map(name => ({ name, a: 1, b: 2 })), partialPeriods: [{ period: '2027-02', reason: 'to_date' }], ...extra })
const ticks = axis => axis.data.map((name, index) => axis.axisLabel.formatter(name, index))

test('a month reads by its name in the regional format, never as 2026-12', () => {
  assert.equal(monthName('2026-12', 'en-GB'), 'Dec 2026')
  assert.equal(monthName('2026-12', 'zh-CN'), '2026年12月')
  assert.deepEqual(['2026-12', '2026-13', '2026-12-01', '21137'].map(isMonth), [true, false, false, false])
  // The year is said once: under the first month and each January.
  assert.deepEqual(months.map((month, index) => axisMonth(month, index, 'en-US')), ['Nov\n2026', 'Dec', 'Jan\n2027', 'Feb'])
})

test('only a chart of months is read as one', () => {
  assert.equal(isMonthly(chart()), true)
  assert.equal(isMonthly(chart({ data: [{ name: '2026-12' }, { name: 'Undated' }], seriesKeys: ['a'] })), true)
  assert.equal(isMonthly(chart({ data: [{ name: '2026-12' }, { name: 'SKU-9' }], seriesKeys: ['a'] })), false)
  assert.equal(isMonthly(chart({ data: [{ name: 'Acme' }], seriesKeys: ['2026-11', '2026-12'] })), true)
})

test('bars and lines by month name the months, and the month to date says so on the axis and in the tooltip', () => {
  for (const type of ['bar', 'combo']) {
    const { xAxis } = chartOption(chart({ type }), context())
    assert.deepEqual(xAxis.data, ['Nov 2026', 'Dec 2026', 'Jan 2027', 'Feb 2027\n(to date)'], type)
    assert.deepEqual(ticks(xAxis), ['Nov\n2026', 'Dec', 'Jan\n2027', 'Feb\n(to date)'], type)
  }
  const heat = chartOption(chart({ type: 'heatmap', data: [{ name: 'Acme', '2026-11': 1, '2026-12': 2 }], seriesKeys: ['2026-11', '2026-12'], partialPeriods: [{ period: '2026-11', reason: 'range' }] }), context())
  assert.deepEqual(heat.xAxis.data, ['Nov 2026\n(part month)', 'Dec 2026'])
  // A long series lets the chart choose which labels fit, each with its year.
  const long = Array.from({ length: 24 }, (_, index) => `${2025 + Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`)
  const { xAxis } = chartOption(chart({ data: long.map(name => ({ name, a: 1, b: 2 })), partialPeriods: [] }), context())
  assert.equal(xAxis.axisLabel.formatter, undefined)
  assert.equal(xAxis.data[1], 'Feb 2025')
})

test('bars that carry their value have no scale beside them', () => {
  const single = extra => chartOption(chart({ seriesKeys: ['value'], partialPeriods: [], data: [{ name: 'A', value: 3 }, { name: 'B', value: 4 }], ...extra }), context())
  assert.equal(single({}).yAxis.axisLabel.show, false)
  assert.equal(single({ type: 'horizontal_bar' }).xAxis.axisLabel.show, false)
  assert.equal(chartOption(chart({ type: 'heatmap', data: [{ name: 'Acme', '2026-11': 1 }], seriesKeys: ['2026-11'] }), context()).visualMap.show, false)
  assert.equal(chartOption(chart({ type: 'waterfall', data: [{ name: 'Ordered', value: 4 }], totals: ['Ordered'] }), context()).xAxis.axisLabel.show, false)
  // Two series carry no values, so they keep the scale.
  assert.notEqual(chartOption(chart(), context()).yAxis.axisLabel.show, false)
})

test('a chart card says nothing twice: no line on the month to date, none under its title, stored months in the CSV', () => {
  const card = read('src/modules/reports/VisualCard.tsx')
  assert.doesNotMatch(card, /partial-note|partialPeriods|chart\.brief/)
  assert.match(card, /isMonth\(name\) \? name : context\.category\(from, name\)/)
  assert.doesNotMatch(read('src/modules/reports/analyticsCopy.ts'), /not a whole month/)
})
