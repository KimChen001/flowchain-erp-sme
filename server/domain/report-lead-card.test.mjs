import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LEADS, OFF_AT_FIRST, canPick, chartsOff, drawnFigures, leadChart, saysNothing } from '../../src/modules/reports/leadCard.ts'

// A dashboard opens on one leading card (owner 12/29, layout notes): its main
// figures over their chart, which a click narrows to one of several.
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const chart = {
  id: LEADS.overview.chart, title: 'Purchases and sales by month', type: 'bar', unit: 'currency', currencyCode: 'GBP', drilldownPath: '/app/reports/sales', crossFilter: 'period',
  seriesKeys: ['Committed PO amount', 'Sales order amount'], colors: ['#2563eb', '#14b8a6'], partialPeriods: [{ period: '2026-12', reason: 'to_date' }],
  data: [{ name: '2026-10', 'Committed PO amount': 5, 'Sales order amount': 9 }, { name: '2026-11', 'Committed PO amount': 6, 'Sales order amount': 8 }],
}
const amounts = Object.keys(LEADS.overview.figures)
const figure = (id, label, extra = {}) => ({ id, label, unit: 'currency', currencyCode: 'GBP', drilldownPath: `/app/reports/${id}`, description: `What ${label} counts.`, trend: null, ...extra })

test('with nothing picked the chart shows purchases and sales, its colors named by the figures over it', () => {
  const shown = leadChart(LEADS.overview, chart, amounts, undefined)
  assert.deepEqual([shown.title, shown.seriesKeys, shown.legend], [chart.title, chart.seriesKeys, false])
  assert.deepEqual(Object.values(LEADS.overview.figures).slice(0, 2).map((item) => item.color), chart.colors)
  assert.match(read('src/modules/reports/charts/chartOptions.ts'), /const named = keys\.length > 1 && chart\.legend !== false;/)
})

test('a picked amount is drawn alone over the same months, and its title opens its own area', () => {
  const sales = leadChart(LEADS.overview, chart, amounts, figure('sales_order_amount', 'Sales order amount'))
  assert.deepEqual([sales.id, sales.title, sales.seriesKeys, sales.colors, sales.drilldownPath], [LEADS.overview.chart, 'Sales order amount', ['Sales order amount'], ['#14b8a6'], '/app/reports/sales_order_amount'])
  assert.equal(sales.data, chart.data)
  assert.deepEqual(sales.partialPeriods, chart.partialPeriods)
})

test('supplier invoices, not a series of the chart, are drawn from the months of their own figure', () => {
  const invoices = figure('invoice_amount', 'Supplier invoice amount', { trend: [{ period: '2026-11', value: 4 }, { period: '2026-12', value: 3 }] })
  const shown = leadChart(LEADS.overview, chart, amounts, invoices)
  assert.deepEqual(shown.data, [{ name: '2026-10', 'Supplier invoice amount': 0 }, { name: '2026-11', 'Supplier invoice amount': 4 }, { name: '2026-12', 'Supplier invoice amount': 3 }])
  assert.equal(canPick(LEADS.overview, chart, amounts, invoices), true)
})

test('an amount with no months to draw stays a plain figure', () => {
  assert.equal(canPick(LEADS.overview, chart, amounts, figure('invoice_amount', 'Supplier invoice amount')), false)
  assert.equal(canPick(LEADS.overview, { ...chart, data: [] }, amounts, figure('sales_order_amount', 'Sales order amount')), false)
  assert.equal(canPick(LEADS.overview, chart, amounts, figure('low_stock_sku', 'Below safety stock (on hand)')), false)
})

test('a view saved with another first chart, or as a table, keeps the plain rows', () => {
  const page = read('src/modules/reports/BiDashboard.tsx')
  assert.match(page, /const leading = plan && report && !pageEmpty && visualization !== "table" && shownCharts\[0\]\?\.id === plan\.chart \? shownCharts\[0\] : null;/)
  assert.match(page, /\{!lead && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">\{report\.kpis\.slice\(0, 4\)/)
})

const trend = { id: 'sales_order_trend', title: 'Sales orders by month', type: 'combo', unit: 'currency', currencyCode: 'GBP', drilldownPath: '/app/sales/orders', seriesKeys: ['Order amount', 'Sales orders'],
  measures: [{ key: 'Order amount', kind: 'bar', unit: 'currency', axis: 0 }, { key: 'Sales orders', kind: 'line', unit: 'number', axis: 1 }], data: [{ name: '2026-11', 'Order amount': 90, 'Sales orders': 3 }] }

test('sales: amount and count name both series, and a picked count is drawn as numbers, not money', () => {
  const shown = Object.keys(LEADS.sales.figures)
  assert.deepEqual(drawnFigures(LEADS.sales, trend, shown), ['sales_order_amount', 'sales_order_count'])
  assert.equal(leadChart(LEADS.sales, trend, shown, undefined).legend, false)
  const count = leadChart(LEADS.sales, trend, shown, figure('sales_order_count', 'Sales orders'))
  assert.deepEqual([count.type, count.unit, count.seriesKeys, count.measures], ['bar', 'number', ['Sales orders'], undefined])
})

test('one figure over a chart of two series keeps the legend and is not a switch', () => {
  const shown = Object.keys(LEADS.procurement.figures)
  const spend = { ...trend, id: 'procurement_spend_trend', seriesKeys: ['Committed amount', 'Purchase orders'] }
  assert.equal(leadChart(LEADS.procurement, spend, shown, undefined), spend)
  assert.equal(canPick(LEADS.procurement, spend, shown, figure('purchase_order_amount', 'Committed PO amount')), false)
})

test("each plan names charts, figures and series the report has, and its rows are whole", async () => {
  const visuals = read('server/domain/report-dashboard-visuals.mjs') + read('server/domain/business-overview.mjs')
  const model = read('server/domain/runtime-report-read-model.mjs')
  for (const [view, lead] of Object.entries(LEADS)) {
    for (const id of [lead.chart, ...lead.layout.map(([name]) => name)]) assert.ok(visuals.includes(`'${id}'`), `${view}: ${id}`)
    for (const [id, { series }] of Object.entries(lead.figures)) {
      assert.ok(model.includes(`'${id}'`) || model.includes(`${id}:`), `${view}: ${id}`)
      if (series) assert.ok(visuals.includes(`'${series}'`), `${view}: ${series}`)
    }
  }
})

// Finance drew four charts that all said 331 of 332 invoices matched (12/30).
test('a chart that repeats another is off until someone turns it on', () => {
  const at = (query) => new URLSearchParams(query)
  assert.deepEqual(chartsOff('finance', at('')), ['finance_match_outcome', 'finance_invoice_status'])
  assert.deepEqual(chartsOff('finance', at('from=2026-01-01')), ['finance_match_outcome', 'finance_invoice_status'])
  assert.deepEqual(chartsOff('overview', at('')), [])
  // A choice in the link is the whole choice, "none" included; a saved view is what it was saved with.
  assert.deepEqual(chartsOff('finance', at('hiddenCharts=finance_match_rate')), ['finance_match_rate'])
  assert.deepEqual(chartsOff('finance', at('hiddenCharts=none')), ['none'])
  assert.deepEqual(chartsOff('finance', at('savedView=v1')), [])
  // Each is a chart the server makes, and none is a board's leading chart.
  const visuals = read('server/domain/report-dashboard-visuals.mjs')
  for (const [view, ids] of Object.entries(OFF_AT_FIRST)) for (const id of ids) {
    assert.ok(visuals.includes(`'${id}'`), id)
    assert.notEqual(LEADS[view]?.chart, id)
  }
})

test('a chart with no records, or a ranking of one, says nothing', () => {
  const none = 'No records in the selected range.'
  assert.ok(read('server/domain/report-dashboard-visuals.mjs').includes(`emptyState: '${none}'`))
  assert.equal(saysNothing({ type: 'horizontal_bar', data: [], emptyState: none }), true)
  assert.equal(saysNothing({ type: 'horizontal_bar', data: [{ name: 'A', value: 1 }], emptyState: none }), false)
  assert.equal(saysNothing({ type: 'pareto', data: [{ name: 'One customer', value: 9 }], emptyState: none }), true)
  assert.equal(saysNothing({ type: 'pareto', data: [{ name: 'A', value: 9 }, { name: 'B', value: 1 }], emptyState: none }), false)
  // Empty for a reason: the card says which.
  assert.equal(saysNothing({ type: 'bar', data: [], emptyState: 'Select a currency to compare amounts.' }), false)
})
