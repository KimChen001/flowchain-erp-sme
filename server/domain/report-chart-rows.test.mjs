import assert from 'node:assert/strict'
import test from 'node:test'
import { fillChartRows } from '../../src/modules/reports/chartRows.ts'
import { buildRuntimeGovernedReport } from './runtime-report-read-model.mjs'
import { analyticsCopy } from '../../src/modules/reports/analyticsCopy.ts'

const rowsOf = (spans) => spans.reduce((rows, span) => {
  const last = rows.at(-1)
  if (last && last.reduce((a, b) => a + b, 0) < 12) last.push(span)
  else rows.push([span])
  return rows
}, [])

test('report rows keep the widths that fit and leave no empty space', () => {
  assert.deepEqual(fillChartRows([8, 4, 7, 5, 12]), [8, 4, 7, 5, 12])
  // Stock by days, by class, slow stock, status, then two wide lists.
  assert.deepEqual(fillChartRows([7, 5, 7, 5, 6, 7]), [7, 5, 7, 5, 6, 6])
  assert.deepEqual(fillChartRows([7]), [12])
  assert.deepEqual(fillChartRows([4, 7, 5]), [5, 7, 12])
  assert.deepEqual(fillChartRows([4, 4]), [6, 6])
  // Hiding any charts leaves whole rows, in the same order and number.
  const wanted = [8, 4, 7, 5, 7, 5, 12, 6, 6, 4, 8]
  for (let mask = 0; mask < 2 ** wanted.length; mask += 1) {
    const shown = wanted.filter((_, index) => mask & (1 << index))
    const spans = fillChartRows(shown)
    assert.equal(spans.length, shown.length)
    for (const row of rowsOf(spans)) {
      assert.equal(row.reduce((a, b) => a + b, 0), 12, `${shown} -> ${spans}`)
      assert.ok(row.every((span) => span >= 4), `${shown} -> ${spans}`)
    }
  }
})

test('a chart card has one short line, in both languages, and the whole note when enlarged', () => {
  const context = { purchaseOrders: [], salesOrders: [], supplierInvoices: [], receipts: [], suppliers: [], items: [], inventoryItems: [] }
  let seen = 0
  for (const subject of ['overview', 'procurement', 'sales', 'inventory', 'finance', 'suppliers']) {
    for (const chart of buildRuntimeGovernedReport(context, { subject }).charts) {
      const line = chart.brief || chart.description
      if (!line) continue
      seen += 1
      assert.ok(line.length <= 100, `${chart.id}: ${line}`)
      if (!chart.brief) continue
      assert.ok(chart.description.length > chart.brief.length, chart.id)
      for (const note of [chart.brief, chart.description]) assert.match(analyticsCopy(note, 'zh-CN'), /[\u4e00-\u9fff]/, note)
    }
  }
  assert.ok(seen > 5)
})
