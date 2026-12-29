import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LEAD_CHART, LEAD_FIGURES, canLead, leadChart } from '../../src/modules/reports/overviewLead.ts'

// The overview opens on one leading card (owner 12/29, layout notes): the
// amounts, and the chart of their months, which a click narrows to one amount.
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const chart = {
  id: LEAD_CHART, title: 'Purchases and sales by month', type: 'bar', unit: 'currency', currencyCode: 'GBP', drilldownPath: '/app/reports/sales', crossFilter: 'period',
  seriesKeys: ['Committed PO amount', 'Sales order amount'], colors: ['#2563eb', '#14b8a6'], partialPeriods: [{ period: '2026-12', reason: 'to_date' }],
  data: [{ name: '2026-10', 'Committed PO amount': 5, 'Sales order amount': 9 }, { name: '2026-11', 'Committed PO amount': 6, 'Sales order amount': 8 }],
}
const figure = (id, label, extra = {}) => ({ id, label, unit: 'currency', currencyCode: 'GBP', drilldownPath: `/app/reports/${id}`, description: `What ${label} counts.`, trend: null, ...extra })

test('with nothing picked the chart shows purchases and sales, its colors named by the figures over it', () => {
  const shown = leadChart(chart, undefined)
  assert.deepEqual([shown.title, shown.seriesKeys, shown.legend], [chart.title, chart.seriesKeys, false])
  assert.deepEqual(Object.values(LEAD_FIGURES).slice(0, 2).map((item) => item.color), chart.colors)
  assert.match(read('src/modules/reports/charts/chartOptions.ts'), /const named = keys\.length > 1 && chart\.legend !== false;/)
})

test('a picked amount is drawn alone over the same months, and its title opens its own area', () => {
  const sales = leadChart(chart, figure('sales_order_amount', 'Sales order amount'))
  assert.deepEqual([sales.id, sales.title, sales.seriesKeys, sales.colors, sales.drilldownPath], [LEAD_CHART, 'Sales order amount', ['Sales order amount'], ['#14b8a6'], '/app/reports/sales_order_amount'])
  assert.equal(sales.data, chart.data)
  assert.deepEqual(sales.partialPeriods, chart.partialPeriods)
})

test('supplier invoices, not a series of the chart, are drawn from the months of their own figure', () => {
  const invoices = figure('invoice_amount', 'Supplier invoice amount', { trend: [{ period: '2026-11', value: 4 }, { period: '2026-12', value: 3 }] })
  const shown = leadChart(chart, invoices)
  assert.deepEqual(shown.data, [{ name: '2026-10', 'Supplier invoice amount': 0 }, { name: '2026-11', 'Supplier invoice amount': 4 }, { name: '2026-12', 'Supplier invoice amount': 3 }])
  assert.equal(canLead(chart, invoices), true)
})

test('an amount with no months to draw stays a plain figure', () => {
  assert.equal(canLead(chart, figure('invoice_amount', 'Supplier invoice amount')), false)
  assert.equal(canLead({ ...chart, data: [] }, figure('sales_order_amount', 'Sales order amount')), false)
  assert.equal(canLead(chart, figure('low_stock_sku', 'Below safety stock (on hand)')), false)
})

test('a view saved with another first chart, or as a table, keeps the plain rows', () => {
  const page = read('src/modules/reports/BiDashboard.tsx')
  assert.match(page, /const leading = report && view === "overview" && visualization !== "table" && shownCharts\[0\]\?\.id === LEAD_CHART \? shownCharts\[0\] : null;/)
  assert.match(page, /\{!lead && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">\{report\.kpis\.slice\(0, 4\)/)
})
