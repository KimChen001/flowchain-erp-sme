import assert from 'node:assert/strict'
import test from 'node:test'
import { buildRuntimeGovernedReport } from './runtime-report-read-model.mjs'
import { NOT_IN_FULL, ON_TIME, SHIPPED_LATE, summarizeSalesPromises } from './sales-promises.mjs'

// One figure, one meaning: an order is judged once, against the day promised
// to its customer (server/domain/sales-promises.mjs).
const group = (day, outcome, count, extra = {}) => ({ day, outcome, count, customer: 'Harbor Homes', currency: 'USD', ...extra })
const GROUPS = [
  group('2026-08-14', 'on_time', 4), group('2026-08-20', 'late', 1),
  group('2026-09-02', 'on_time', 2, { customer: 'Pine Street', currency: 'EUR' }), group('2026-09-09', 'overdue', 2), group('2026-09-10', 'short', 1),
  group('2026-10-20', 'waiting', 7), group('2026-08-15', 'undated', 9),
]
const options = { now: new Date('2026-10-05T16:00:00Z'), timeZone: 'America/New_York', salesPromises: GROUPS }
const order = { id: 'SO-1', orderNumber: 'SO-1', customerName: 'Harbor Homes', workflowStatus: 'confirmed', currency: 'USD', orderDate: '2026-08-01', lines: [{ sku: 'A', orderedQuantity: 5, fulfilledQuantity: 5, unit: 'pcs', amount: 50 }] }
const report = (filters = {}, extra = {}, more = {}) => buildRuntimeGovernedReport({ salesOrders: [order], ...more }, { subject: 'sales', filters, ...extra }, options)
const kpi = (result, id) => result.kpis.find((item) => item.id === id)

test('orders not due yet, or without a shipping day, are left out of the rate', () => {
  const all = summarizeSalesPromises(GROUPS)
  assert.deepEqual([all.onTime, all.total, all.rate, all.overdue], [6, 10, 60, 2])
  assert.deepEqual(all.months, [
    { name: '2026-08', [ON_TIME]: 4, [SHIPPED_LATE]: 1, [NOT_IN_FULL]: 0 },
    { name: '2026-09', [ON_TIME]: 2, [SHIPPED_LATE]: 0, [NOT_IN_FULL]: 3 },
  ])
})

test('dates choose orders by promised day and never change what is overdue today', () => {
  const august = summarizeSalesPromises(GROUPS, { from: '2026-08-01', to: '2026-08-31' })
  assert.deepEqual([august.rate, august.overdue], [80, 2])
  assert.equal(summarizeSalesPromises(GROUPS, { currency: 'EUR' }).overdue, 0)
  assert.equal(summarizeSalesPromises(GROUPS, { customer: 'Pine Street' }).rate, null, 'two orders are too few for a rate')
  assert.equal(summarizeSalesPromises([]), null)
  assert.equal(summarizeSalesPromises(null), null)
})

test('the sales report leads with how orders met their promised dates', () => {
  const result = report()
  assert.deepEqual(result.kpis.map((item) => item.id), ['sales_order_amount', 'sales_order_count', 'shipped_on_time_rate', 'overdue_sales_order_count'])
  assert.equal(kpi(result, 'shipped_on_time_rate').currentValue, 60)
  assert.equal(kpi(result, 'overdue_sales_order_count').currentValue, 2)
  const ids = result.charts.map((item) => item.id)
  assert.ok(ids.includes('sales_promised_dates') && !ids.includes('sales_shipped_in_full'))
})

test('a status chosen in the report narrows the promised-date figures to its orders', () => {
  const line = (fulfilledQuantity) => [{ sku: 'A', orderedQuantity: 5, fulfilledQuantity, unit: 'pcs', amount: 50 }]
  const orders = [...[1, 2, 3, 4, 5].map((n) => ({ ...order, id: `S${n}`, orderNumber: `S${n}`, status: 'fulfilled', lines: line(5) })), { ...order, id: 'P1', orderNumber: 'P1', status: 'partially_fulfilled', lines: line(2) }]
  const salesPromises = [group('2026-08-14', 'on_time', 4, { orderIds: ['S1', 'S2', 'S3', 'S4'] }), group('2026-08-20', 'late', 1, { orderIds: ['S5'] }), group('2026-09-09', 'overdue', 1, { orderIds: ['P1'] })]
  const figures = (context, filters) => { const result = buildRuntimeGovernedReport(context, { subject: 'sales', filters }, { ...options, salesPromises }); return ['sales_order_count', 'shipped_on_time_rate', 'overdue_sales_order_count'].map((id) => kpi(result, id).currentValue) }
  assert.deepEqual(figures({ salesOrders: orders }, {}), [6, 66.7, 1])
  assert.deepEqual(figures({ salesOrders: orders }, { status: 'fulfilled' }), [5, 80, 0], 'a shipped order is not overdue')
  assert.deepEqual(figures({ salesOrders: orders }, { status: 'partially_fulfilled' }), [1, null, 1])
  // The same from the database's totals, which name each group's orders.
  const salesOrderGroups = [{ date: '2026-08-01', customer: 'Harbor Homes', currency: 'USD', status: 'fulfilled', count: 5, amount: 250, orderIds: ['S1', 'S2', 'S3', 'S4', 'S5'] }, { date: '2026-08-01', customer: 'Harbor Homes', currency: 'USD', status: 'partially_fulfilled', count: 1, amount: 50, orderIds: ['P1'] }]
  assert.deepEqual(figures({ salesOrders: [], salesOrderGroups }, { status: 'fulfilled' }), [5, 80, 0])
})

test('too few orders due give no rate and say why', () => {
  const few = kpi(report({ from: '2026-09-01', to: '2026-09-05' }), 'shipped_on_time_rate')
  assert.deepEqual([few.currentValue, few.dataStatus, few.limitations], [null, 'incomplete', ['insufficient_orders']])
  const none = kpi(report({ from: '2026-01-01', to: '2026-01-31' }), 'shipped_on_time_rate')
  assert.deepEqual([none.currentValue, none.dataStatus], [null, 'no_records'])
})

test('the rate compares with the period before; the overdue count does not', () => {
  const groups = [...GROUPS, group('2026-07-10', 'on_time', 9), group('2026-07-11', 'late', 1)]
  const result = buildRuntimeGovernedReport({ salesOrders: [order] }, { subject: 'sales', comparison: 'previous_period', filters: { from: '2026-08-01', to: '2026-08-31' } }, { ...options, salesPromises: groups })
  const rate = kpi(result, 'shipped_on_time_rate')
  assert.deepEqual([rate.currentValue, rate.comparisonValue, rate.comparisonDelta], [80, 90, -10])
  assert.equal(kpi(result, 'overdue_sales_order_count').comparisonValue, null)
})

test('without promised dates, or for a reader without sales orders, the report keeps its other figures', () => {
  const plain = buildRuntimeGovernedReport({ salesOrders: [order] }, { subject: 'sales' }, { ...options, salesPromises: [] })
  assert.deepEqual(plain.kpis.map((item) => item.id), ['sales_order_count', 'open_sales_demand', 'sales_order_amount', 'order_fulfillment_rate'])
  assert.ok(plain.charts.some((item) => item.id === 'sales_shipped_in_full'))
  const restricted = report({}, {}, { salesOrders: [], restrictedSubjects: ['sales_orders'] })
  assert.ok(restricted.kpis.every((item) => item.currentValue === null))
})
