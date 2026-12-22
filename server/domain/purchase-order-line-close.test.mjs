import assert from 'node:assert/strict'
import test from 'node:test'
import { committedPurchases } from './committed-purchases.mjs'
import { isOpenPurchaseOrder, purchaseOrderLineRemaining } from './open-purchase-order.mjs'
import { buildProcurementPurchaseOrders } from './procurement-read-model.mjs'
import { openLineUnits, planLineClose } from './purchase-order-line-close.mjs'
import { purchaseOrderReceiptStatus, receivingFulfillmentStatus } from './receiving-transaction-policy.mjs'
import { receiptLineProgress } from './receiving-workbench-query-service.mjs'
import { isClosedShortPurchaseOrder, purchaseOrderAgreedValue } from './report-dashboard-visuals.mjs'

const line = (id, ordered, received, metadata = {}) => ({ id, sku: id, version: 3, orderedQuantity: ordered, receivedQuantity: received, unitPrice: '10', amount: String(Number(ordered) * 10), metadata })
const order = (lines, more = {}) => ({ id: 'PO-1', status: 'partially_received', currency: 'USD', totalAmount: 150, amount: 150, expectedDate: new Date('2027-01-10T12:00:00Z'), lines, ...more })
const close = { reason: 'Discontinued', actorId: 'u1', at: '2026-12-22T12:00:00.000Z' }
const closed = { closedAt: close.at }
const refuses = (run, code) => assert.throws(run, (error) => { assert.equal(error.code, code, error.message); return true })

test('closing a line keeps its quantities and records what was still open', () => {
  const plan = planLineClose(order([line('a', '10', '6', { note: 'keep', promisedDate: '2027-01-10' }), line('b', '5', '0', { promisedDate: '2027-01-20' })]), 'a', close)
  assert.equal(plan.openQuantity, '4.0000')
  assert.deepEqual(plan.line, { id: 'a', version: 3, metadata: { note: 'keep', promisedDate: '2027-01-10', closedAt: close.at, closedById: 'u1', closeReason: 'Discontinued', closedOpenQuantity: '4.0000' } })
  // The order is due when the lines still to come are due.
  assert.equal(plan.expectedDate.toISOString().slice(0, 10), '2027-01-20')
  assert.deepEqual(plan.pins, [])
})

test('a line that only read the order date keeps that date when the order date moves', () => {
  const plan = planLineClose(order([line('a', '10', '0', { promisedDate: '2027-01-05' }), line('b', '5', '0'), line('c', '5', '0', { promisedDate: '2027-01-30' })], { expectedDate: new Date('2027-01-05T12:00:00Z') }), 'a', close)
  assert.equal(plan.expectedDate.toISOString().slice(0, 10), '2027-01-05')
  const moved = planLineClose(order([line('a', '10', '0'), line('b', '5', '0', { promisedDate: '2027-01-30' })]), 'a', close)
  assert.equal(moved.expectedDate.toISOString().slice(0, 10), '2027-01-30')
  assert.equal(moved.line.metadata.promisedDate, '2027-01-10')
})

test('a line with nothing open, closed already, or the last one open is refused', () => {
  refuses(() => planLineClose(order([line('a', '10', '10'), line('b', '5', '0')]), 'a', close), 'PURCHASE_ORDER_LINE_NOTHING_OPEN')
  refuses(() => planLineClose(order([line('a', '10', '6', closed), line('b', '5', '0')]), 'a', close), 'PURCHASE_ORDER_LINE_ALREADY_CLOSED')
  refuses(() => planLineClose(order([line('a', '10', '6'), line('b', '5', '5')]), 'a', close), 'PURCHASE_ORDER_LAST_OPEN_LINE')
  refuses(() => planLineClose(order([line('a', '10', '6'), line('b', '5', '0', closed)]), 'a', close), 'PURCHASE_ORDER_LAST_OPEN_LINE')
  refuses(() => planLineClose(order([line('a', '10', '6'), line('b', '5', '0')]), 'z', close), 'PURCHASE_ORDER_LINE_NOT_FOUND')
})

test('nothing is left to arrive on a closed line, wherever that is counted', () => {
  assert.equal(openLineUnits(line('a', '10', '6', closed)), 0n)
  assert.equal(purchaseOrderLineRemaining(line('a', '10', '6', closed)), 0)
  assert.equal(purchaseOrderLineRemaining({ orderedQuantity: 10, receivedQuantity: 6, closedAt: close.at }), 0)
  assert.equal(isOpenPurchaseOrder(order([line('a', '10', '6', closed), line('b', '5', '0')])), true)
  assert.equal(isOpenPurchaseOrder(order([line('a', '10', '6', closed), line('b', '5', '5')])), false)
})

test('the order is fully received once its other lines are, and open again when a receipt is reversed', () => {
  assert.equal(purchaseOrderReceiptStatus([line('a', '10', '6', closed), line('b', '5', '5')], 'partially_received', 'issued'), 'fully_received')
  assert.equal(purchaseOrderReceiptStatus([line('a', '10', '0', closed), line('b', '5', '3')], 'fully_received', 'issued'), 'partially_received')
  assert.equal(purchaseOrderReceiptStatus([line('a', '10', '0', closed), line('b', '5', '0')], 'partially_received', 'issued'), 'issued')
  assert.equal(receivingFulfillmentStatus([line('a', '10', '6', closed), line('b', '5', '5')]), 'fully_received')
})

test('reports count what was received of a closed line, not what was ordered', () => {
  const open = order([line('a', '10', '6', closed), line('b', '5', '0')])
  assert.deepEqual([isClosedShortPurchaseOrder(open), purchaseOrderAgreedValue(open)], [false, 110])
  const done = order([line('a', '10', '6', closed), line('b', '5', '5')], { status: 'fully_received' })
  assert.deepEqual([isClosedShortPurchaseOrder(done), purchaseOrderAgreedValue(done)], [true, 110])
  assert.deepEqual(committedPurchases([open]).map((row) => [row.amount, row.lines.map((entry) => [entry.quantity, entry.amount])]), [[110, [[6, 60], [5, 50]]]])
  // Without a closed line nothing changes, a hidden price stays unknown.
  assert.equal(purchaseOrderAgreedValue(order([line('a', '10', '6'), line('b', '5', '0')])), 150)
  assert.equal(purchaseOrderAgreedValue(order([{ ...line('a', '10', '6', closed), unitPrice: null, amount: null }, line('b', '5', '0')])), null)
})

test('the order read for the assistant and a receipt still open count nothing on a closed line', () => {
  const read = (closedAt) => buildProcurementPurchaseOrders({ purchaseOrders: [{ po: 'PO-1', status: 'partially_received', totalOrderedQty: 15, totalReceivedQty: 9, lines: [{ poLineId: 'a', quantityOrdered: 10, quantityReceived: 4, closedAt }, { poLineId: 'b', quantityOrdered: 5, quantityReceived: 5 }] }] })[0]
  assert.deepEqual([read(null).openQuantity, read(null).receivingStatus], [6, '部分收货'])
  assert.deepEqual([read(close.at).openQuantity, read(close.at).receivingStatus], [0, '已收货'])
  assert.equal(receiptLineProgress({ posted: false, ordered: 100n, currentReceived: 40n }).remaining, 60n)
  assert.equal(receiptLineProgress({ posted: false, closed: true, ordered: 100n, currentReceived: 40n }).remaining, 0n)
})
