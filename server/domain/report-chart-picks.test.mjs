import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { REPORT_DRILL_FILTERS, buildRuntimeGovernedReport } from './runtime-report-read-model.mjs'
import { statusCodeLabel } from '../../src/i18n/statusLabels.ts'
import { metricStateLabel } from '../../src/modules/reports/metricDisplay.ts'

// A bar or a slice a reader can point at answers a click: it shows its items,
// or opens the one it stands for.
const item = (sku, onHandQuantity, unitPrice, perDay, abc, safetyStock = 0, reorderPoint = 0) => ({ sku, onHandQuantity, unitPrice, perDay, abc, safetyStock, reorderPoint })
const ITEMS = [
  item('FAST', 80, 10, 4, 'A'), item('MID', 60, 3, 1, 'A', 5, 100), item('SLOW', 120, 5, 1, 'B'), item('OLD', 400, 1, 1, 'C'),
  item('DEAD', 50, 2, 0, null), item('LOW', 3, 4, 1, 'B', 10, 20), item('OUT', 0, 1, 5, 'C', 10, 20), item('NO-PRICE', 7, null, 3, 'C'),
]
const context = {
  purchaseOrders: [], supplierInvoices: [], receipts: [], suppliers: [],
  items: ITEMS.map(({ sku, safetyStock, reorderPoint }) => ({ id: `I-${sku}`, sku, itemName: sku, unit: 'pcs', safetyStock, reorderPoint })),
  inventoryItems: ITEMS.map(({ sku, onHandQuantity }) => ({ sku, itemName: sku, unit: 'pcs', onHandQuantity, reservedQuantity: 0 })),
  salesOrders: [{ id: 'SO-1', orderNumber: 'SO-1', customerName: 'Harbor Homes', status: 'confirmed', workflowStatus: 'confirmed', currency: 'GBP', orderDate: '2026-12-01', lines: [{ sku: 'FAST', orderedQuantity: 5, fulfilledQuantity: 0, unit: 'pcs', amount: 50 }] }],
}
const stockFacts = { status: 'ok', currency: 'GBP', items: new Map(ITEMS.map(({ sku, unitPrice, perDay, abc }) => [sku, { unitPrice, perDay, abc }])) }
const report = (filters = {}, options = { stockFacts }, subject = 'inventory') => buildRuntimeGovernedReport(context, { subject, filters }, options)
const ids = (result) => result.details.map((row) => row.id).sort()
const chart = (result, id) => result.charts.find((entry) => entry.id === id)

test('a slice of the stock status chart leaves the items it counts', () => {
  const statuses = chart(report(), 'inventory_stock_status')
  assert.equal(statuses.crossFilter, 'stock')
  assert.deepEqual(statuses.data.map((row) => row.name).sort(), ['below_reorder_point', 'below_safety_stock', 'ok', 'out_of_stock'])
  for (const row of statuses.data) assert.equal(report({ stock: row.filterValue }).details.length, row.value, row.name)
  assert.deepEqual(ids(report({ stock: 'below_safety_stock' })), ['LOW'])
  assert.deepEqual(ids(report({ stock: 'below_reorder_point' })), ['MID'])
})

test('a bar of the stock value charts leaves the items it adds up', () => {
  const whole = report()
  const cover = chart(whole, 'inventory_value_by_cover')
  assert.equal(cover.crossFilter, 'stock')
  assert.deepEqual(cover.data.map((row) => [row.name, ids(report({ stock: row.filterValue }))]), [
    ['0–30', ['FAST', 'LOW']], ['30–90', ['MID']], ['90–180', ['SLOW']], ['180+', ['OLD']], ['No sales', ['DEAD']],
  ])
  for (const row of cover.data) assert.equal(report({ stock: row.filterValue }).kpis[0].currentValue, row.value, row.name)
  const classes = chart(whole, 'inventory_value_by_class')
  assert.equal(classes.crossFilter, 'stock')
  assert.deepEqual(classes.data.map((row) => [row.name, ids(report({ stock: row.filterValue }))]), [['A', ['FAST', 'MID']], ['B', ['LOW', 'SLOW']], ['C', ['OLD']]])
  // The figure for stock that does not sell opens those items.
  const unsold = whole.kpis.find((entry) => entry.id === 'stock_unsold_value')
  assert.deepEqual([unsold.currentValue, unsold.drilldownPath], [100, '/app/reports/inventory?stock=not_sold'])
  // They last no number of days, and the card says why instead of calling the data incomplete.
  const days = report({ stock: 'not_sold' }).kpis.find((entry) => entry.id === 'stock_cover_days')
  assert.deepEqual([days.currentValue, days.dataStatus, metricStateLabel(days, whole.dataScope)], [null, 'no_records', 'No sales in 13 weeks'])
})

test('no item is said to be slow or unsold without the facts to tell', () => {
  for (const stock of ['cover_30', 'not_sold', 'class_a']) assert.deepEqual(ids(report({ stock }, {})), [], stock)
  assert.deepEqual(ids(report({ stock: 'below_safety_stock' }, {})), ['LOW'], 'a stock status needs none')
})

test('a bar of one item opens it', () => {
  const skus = new Set(ITEMS.map(({ sku }) => sku))
  const plain = report({}, {})
  for (const entry of [chart(report(), 'inventory_value_beyond'), chart(plain, 'inventory_on_hand_by_sku'), chart(plain, 'inventory_stock_position'), chart(plain, 'inventory_available_to_promise'), chart(report({}, {}, 'sales'), 'sales_open_demand')]) {
    assert.equal(entry.crossFilter, 'item', entry.id)
    assert.ok(entry.data.length && entry.data.every((row) => skus.has(row.filterValue ?? row.name)), entry.id)
  }
  const page = readFileSync(new URL('../../src/modules/reports/BiDashboard.tsx', import.meta.url), 'utf8')
  assert.match(page, /if \(key === "item"\) \{ drill\(`\/app\/master-data\/items\/\$\{encodeURIComponent\(value\)\}`\)/)
  assert.match(page, /if \(key === "stock" && view === "overview"\) \{ drill\(`\/app\/reports\/inventory\?stock=\$\{value\}`\)/)
})

test('every stock filter has its words in both languages', () => {
  const page = readFileSync(new URL('../../src/modules/reports/BiDashboard.tsx', import.meta.url), 'utf8')
  const named = (name) => page.match(new RegExp(`const ${name}: [^=]+= \\{(.*)\\};`))[1]
  for (const value of REPORT_DRILL_FILTERS.stock) {
    const own = ['FILTER_VALUE_LABELS_EN', 'FILTER_VALUE_LABELS'].map((name) => new RegExp(`[ {]${value}: "`).test(named(name)))
    assert.equal(own[0], own[1], value)
    if (!own[0]) for (const language of ['en-US', 'zh-CN']) assert.ok(statusCodeLabel(value, language), value)
  }
})

test('an outcome, a supplier or its band on the finance charts leaves its invoices', () => {
  const line = { sku: 'FAST', itemName: 'Fast', orderedQuantity: 2, unitPrice: 5, amount: 10 }
  const invoice = (id, supplier, matchStatus, status = 'matched') => ({ id, invoiceNumber: id, supplierName: supplier, status, matchStatus, invoiceDate: '2026-12-02', totalAmount: 10, currency: 'GBP' })
  const books = { ...context, purchaseOrders: [{ id: 'PO-1', supplierName: 'Alpha', status: 'issued', orderDate: '2026-12-01', currency: 'GBP', totalAmount: 10, lines: [line] }], supplierInvoices: [invoice('B-1', 'Alpha', 'matched'), invoice('B-2', 'Alpha', 'exception', 'submitted'), invoice('B-3', 'Beta', 'matched')] }
  const finance = (filters = {}) => buildRuntimeGovernedReport(books, { subject: 'finance', filters: { from: '2026-12-01', to: '2026-12-31', ...filters } }, {})
  const outcome = chart(finance(), 'finance_match_outcome')
  assert.equal(outcome.crossFilter, 'match')
  assert.deepEqual(outcome.data.map((row) => [row.filterValue, row.value]), [['matched', 2], ['exception', 1]])
  for (const row of outcome.data) assert.equal(finance({ match: row.filterValue }).details.length, row.value, row.name)
  const flow = chart(finance(), 'finance_invoice_flow')
  assert.equal(flow.crossFilter, 'supplier')
  assert.deepEqual(flow.links.map((link) => [link.source, link.supplier, link.match, link.value]).sort(), [['Alpha', 'Alpha', 'exception', 1], ['Alpha', 'Alpha', 'matched', 1], ['Beta', 'Beta', 'matched', 1]])
  assert.deepEqual(flow.data.map((row) => row.filterValue).sort(), ['Alpha', 'Alpha', 'Beta'])
  assert.equal(finance({ supplier: 'Alpha' }).details.length, 2)
})

test('an item inside a supplier opens, unless its name stands for two', () => {
  const lines = [{ sku: 'FAST', itemName: 'Fast', orderedQuantity: 2, unitPrice: 5, amount: 10 }, { sku: 'MID', itemName: 'Mug', orderedQuantity: 1, unitPrice: 4, amount: 4 }, { sku: 'OLD', itemName: 'Mug', orderedQuantity: 1, unitPrice: 3, amount: 3 }]
  const books = { ...context, purchaseOrders: [{ id: 'PO-1', supplierName: 'Alpha', status: 'issued', orderDate: '2026-12-01', currency: 'GBP', totalAmount: 17, lines }] }
  const spend = chart(buildRuntimeGovernedReport(books, { subject: 'procurement', filters: {} }, {}), 'procurement_spend_treemap')
  assert.deepEqual(spend.breakdown.Alpha, [{ name: 'Fast', value: 10, filterValue: 'FAST' }, { name: 'Mug', value: 7, filterValue: '' }])
})

test('a mark that does nothing on a click keeps the arrow', () => {
  const at = (path) => readFileSync(new URL(`../../src/modules/reports/${path}`, import.meta.url), 'utf8')
  assert.match(at('charts/EChart.tsx'), /!answers\.current\?\.\(event as ECElementEvent\)\) instance\.getZr\(\)\.setCursorStyle\("default"\)/)
  assert.match(at('VisualCard.tsx'), /clickable=\{event => Boolean\(picked\(event\)\) \|\| zooms\(event\)\}/)
})
