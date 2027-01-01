import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readLastSalesPrices } from './sales-last-price.mjs'
import { fillPrices } from '../../src/modules/sales/lastPriceFill.ts'

// The unit price of a new order line comes from the last sale (2026-12-31):
// a new employee had to open old orders one by one to copy it.

const actor = { tenantId: 'T1', user: { id: 'U1' }, authenticated: true, complete: true, permissionCodes: new Set(['sales_order.read']) }
const order = (id, customerId, createdAt, more = {}) => ({ id, orderNumber: `SO-${id}`, tenantId: 'T1', customerId, currency: 'GBP', workflowStatus: 'confirmed', createdAt: new Date(createdAt), orderDate: null, ...more })
const line = (id, salesOrder, unitPrice, more = {}) => ({ id, itemId: 'I1', salesOrderId: salesOrder.id, orderedQuantity: '6.0000', unit: 'pcs', unitPrice, metadata: null, salesOrder, ...more })

function database(lines) {
  const asked = []
  return {
    asked,
    tenant: { findUnique: async () => ({ timezone: 'America/Los_Angeles' }) },
    salesOrderLine: { findMany: async ({ where, take }) => {
      asked.push(where)
      const o = where.salesOrder
      return lines
        .filter((row) => row.itemId === where.itemId && Number(row.unitPrice) > where.unitPrice.gt && row.salesOrder.tenantId === o.tenantId && row.salesOrder.currency === o.currency)
        .filter((row) => !o.workflowStatus.notIn.includes(row.salesOrder.workflowStatus) && (o.customerId === undefined || row.salesOrder.customerId === o.customerId))
        .filter((row) => (o.orderDate === null ? !row.salesOrder.orderDate : Boolean(row.salesOrder.orderDate)))
        .sort((a, b) => (b.salesOrder.orderDate || b.salesOrder.createdAt) - (a.salesOrder.orderDate || a.salesOrder.createdAt)).slice(0, take)
    } },
  }
}
const ask = (lines, params = {}) => readLastSalesPrices({ prisma: database(lines), actor, params: { itemIds: 'I1', customerId: 'C1', currency: 'GBP', ...params } }).then((answer) => answer.prices.I1)

test("the customer's own last price comes before a later one another customer paid", async () => {
  const lines = [line('a', order('1', 'C1', '2026-11-01T12:00:00Z'), '12.7500'), line('b', order('2', 'C1', '2026-12-01T03:00:00Z'), '11.9500'), line('c', order('3', 'C2', '2026-12-20T12:00:00Z'), '9.0000')]
  assert.deepEqual(await ask(lines), { unitPrice: '11.9500', quantity: '6.0000', unit: 'pcs', orderId: '2', orderNumber: 'SO-2', day: '2026-11-30', sameCustomer: true })
  // A customer who never bought it: the latest price anyone paid, said to be so.
  const other = await ask(lines, { customerId: 'C9' })
  assert.equal(other.orderNumber, 'SO-3')
  assert.equal(other.sameCustomer, false)
})

test('only what was sold counts', async () => {
  const lines = [
    line('a', order('1', 'C1', '2026-12-01T12:00:00Z', { workflowStatus: 'draft' }), '1.0000'),
    line('b', order('2', 'C1', '2026-12-02T12:00:00Z', { workflowStatus: 'cancelled' }), '2.0000'),
    line('c', order('3', 'C1', '2026-12-03T12:00:00Z', { currency: 'EUR' }), '3.0000'),
    line('d', order('4', 'C1', '2026-12-04T12:00:00Z'), '0.0000'),
    line('e', order('5', 'C1', '2026-12-05T12:00:00Z'), '5.0000', { metadata: { removedAt: '2026-12-06' } }),
    line('f', order('6', 'C1', '2026-12-06T12:00:00Z', { tenantId: 'T2' }), '6.0000'),
  ]
  assert.equal(await ask(lines), null)
  assert.deepEqual(await readLastSalesPrices({ prisma: database(lines), actor, params: { itemIds: '', customerId: 'C1', currency: 'GBP' } }), { prices: {} })
})

test('an imported order counts by the day it was placed, not the day it came in', async () => {
  const lines = [line('a', order('1', 'C1', '2026-12-30T12:00:00Z', { orderDate: new Date('2026-03-01T12:00:00Z') }), '4.0000'), line('b', order('2', 'C1', '2026-06-01T12:00:00Z'), '5.0000')]
  assert.equal((await ask(lines)).orderNumber, 'SO-2')
})

test('the prices are read only with the right to read sales orders', async () => {
  await assert.rejects(readLastSalesPrices({ prisma: database([]), actor: { ...actor, permissionCodes: new Set() }, params: { itemIds: 'I1', customerId: 'C1', currency: 'GBP' } }))
})

test('a price is filled in once, and never over what the person typed', () => {
  const filled = new Map(), last = { unitPrice: '12.7500', sameCustomer: true }
  const fill = (unitPrice, { customer = 'C1', price = last, itemId = 'I1', loading = false } = {}) => fillPrices([{ key: 'L1', itemId, unitPrice }], filled, customer, 'GBP', () => (loading ? undefined : price))
  assert.deepEqual(fill('', { itemId: '' }), {})
  assert.deepEqual(fill('', { loading: true }), {})
  assert.deepEqual(fill(''), { L1: '12.75' })
  // Cleared to type another: it stays cleared.
  assert.deepEqual(fill(''), {})
  // Another customer: what was filled in goes, then theirs comes.
  assert.deepEqual(fill('12.75', { customer: 'C2', loading: true }), { L1: '' })
  assert.deepEqual(fill('', { customer: 'C2', price: { unitPrice: '9.0000' } }), { L1: '9' })
  // An item never sold does not keep the price of the one before it.
  assert.deepEqual(fill('9', { customer: 'C2', itemId: 'I2', price: null }), { L1: '' })
  // Typed by the person: kept, whatever is chosen after.
  assert.deepEqual(fill('7.5', { customer: 'C2', itemId: 'I3' }), {})
  assert.deepEqual(fill('7.5', { customer: 'C3', itemId: 'I3' }), {})
})

test('the order form and the change dialog both use it', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  for (const path of ['src/modules/sales/OutboundWorkbench.tsx', 'src/modules/sales/SalesOrderChangePanel.tsx']) {
    assert.match(read(path), /useFilledPrices\(\{/)
    assert.match(read(path), /<LastPriceNote /)
  }
  assert.match(read('server/routes/sales-order-workbench.routes.mjs'), /'\/api\/sales\/last-prices'/)
})
