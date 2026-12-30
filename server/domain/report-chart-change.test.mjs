import assert from 'node:assert/strict'
import test from 'node:test'
import * as echarts from 'echarts'
import { chartChange } from '../../src/modules/reports/charts/chartChange.ts'

const bars = (rows, extra = {}) => ({ xAxis: { type: 'category', data: rows.map(([name]) => name) }, yAxis: { type: 'value' }, series: [{ type: 'bar', data: rows.map(([, value]) => ({ value })), ...extra }] })
const draw = () => echarts.init(null, null, { renderer: 'svg', ssr: true, width: 400, height: 300 })
const set = (chart, next, drawn) => { const { option, settings } = chartChange(next, drawn); chart.setOption(option, settings) }

test('bars move to the new figures and nothing of the old chart stays', () => {
  const first = { ...bars([['Acme', 5], ['Bolt', 3]], { label: { show: true } }), legend: { show: true }, title: { text: '8' } }
  first.series.push({ type: 'line', data: [1, 2] })
  const second = bars([['Bolt', 3]])
  assert.deepEqual(chartChange(first, null).settings, { notMerge: true })
  const { option, settings } = chartChange(second, first)
  assert.ok(settings.replaceMerge.includes('series'))
  assert.deepEqual([option.series[0].id, option.series[0].label], ['bar-0', null])
  const chart = draw()
  set(chart, first, null); set(chart, second, first)
  const now = chart.getOption()
  assert.deepEqual(now.series.filter(Boolean).map((item) => [item.id, item.data.length]), [['bar-0', 1]])
  assert.deepEqual(now.xAxis.filter(Boolean).map((axis) => axis.data), [['Bolt']])
  assert.equal((now.title || []).filter(Boolean).length, 0)
  chart.dispose()
})

test('the option given is left as it is', () => {
  const option = bars([['Acme', 5]])
  chartChange(option, option)
  assert.equal('id' in option.series[0], false)
})

test('a zoomed block, a flow, a calendar and a web are drawn afresh', () => {
  const rows = bars([['Acme', 5]])
  for (const other of [{ series: [{ type: 'treemap' }] }, { series: [{ type: 'sankey' }] }, { calendar: {}, series: [{ type: 'heatmap' }] }, { media: [], series: [{ type: 'radar' }] }]) {
    assert.deepEqual(chartChange(other, rows).settings, { notMerge: true })
    assert.deepEqual(chartChange(rows, other).settings, { notMerge: true })
  }
})
