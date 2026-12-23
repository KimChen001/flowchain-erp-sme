import assert from 'node:assert/strict'
import test from 'node:test'
import { linesOnPurchaseOrder } from './open-purchase-order.mjs'
import { planPurchaseOrderRevision, priceInForceAt, purchaseOrderRevisionWrites, recheckPurchaseOrderRevision } from './purchase-order-revision.mjs'

const line = (id, extra = {}) => ({ id, version: 3, itemId: `I-${id}`, sku: `SKU-${id}`, itemName: `Item ${id}`, unit: 'EA', orderedQuantity: '10.0000', receivedQuantity: '0.0000', unitPrice: '5.0000', amount: '50.0000', metadata: { promisedDate: '2027-01-10', targetWarehouseId: 'W1' }, ...extra })
const order = (extra = {}) => ({ id: 'PO-1', status: 'issued', receivingBaseStatus: 'issued', amount: '100.0000', expectedDate: new Date('2027-01-10T12:00:00Z'), metadata: { targetWarehouseId: 'W1' }, lines: [line('A'), line('B')], ...extra })
const facts = (extra = {}) => ({ invoiced: new Map(), openReceipts: new Map(), items: new Map([['I-NEW', { id: 'I-NEW', sku: 'SKU-NEW', name: 'New item', unit: 'BOX' }]]), warehouses: new Map([['W1', { id: 'W1', name: 'Main' }], ['W2', { id: 'W2', name: 'East' }]]), ...extra })
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true }
const change = (purchaseOrderLineId, extra) => ({ lines: [{ purchaseOrderLineId, ...extra }] })
const plan = (po, input, given) => planPurchaseOrderRevision(po, input, given || facts(), { lineIdFactory: () => 'L-NEW' })
const newLine = { itemId: 'I-NEW', quantity: '2', unitPrice: '7.5', promisedDate: '2027-01-05' }

test('only a change that makes the order bigger needs approval', () => {
  const needs = (input) => plan(order(), input).approvalRequired
  assert.equal(needs(change('A', { quantity: '8' })), false)
  assert.equal(needs(change('A', { remove: true })), false)
  assert.equal(needs(change('A', { unitPrice: '4' })), false)
  assert.equal(needs({ warehouseId: 'W2' }), false)
  assert.equal(needs(change('A', { quantity: '11' })), true)
  assert.equal(needs(change('A', { unitPrice: '5.01' })), true)
  assert.equal(needs({ addedLines: [newLine] }), true)
  // A higher quantity needs it even when another line brings the amount down.
  assert.equal(needs({ lines: [{ purchaseOrderLineId: 'A', quantity: '11' }, { purchaseOrderLineId: 'B', quantity: '1' }] }), true)
  // A higher price offset by a lower quantity leaves the amount no higher.
  assert.equal(needs(change('A', { quantity: '5', unitPrice: '10' })), false)
})

test('the change records before and after, and the order amount moves by its lines', () => {
  // The recorded amount differs from the lines by a rounding; it stays so.
  const result = plan(order({ amount: '100.0100' }), change('A', { quantity: '8', unitPrice: '4.5' }))
  assert.deepEqual(result.changes.lines, [{ purchaseOrderLineId: 'A', sku: 'SKU-A', itemName: 'Item A', unit: 'EA', quantity: { from: '10.0000', to: '8.0000' }, unitPrice: { from: '5.0000', to: '4.5000' }, amount: { from: '50.0000', to: '36.0000' } }])
  assert.deepEqual(result.amount, { from: '100.0100', to: '86.0100' })
  assert.equal(result.pricesTouched, true)
  assert.equal(plan(order(), change('A', { quantity: '8' })).pricesTouched, false)
  assert.throws(() => plan(order(), change('A', { quantity: '10', unitPrice: '5.0' })), code('PURCHASE_ORDER_REVISION_UNCHANGED'))
  assert.throws(() => plan(order(), {}), code('PURCHASE_ORDER_REVISION_UNCHANGED'))
})

test('a quantity stays at or above what was received and invoiced', () => {
  const received = order({ status: 'partially_received', lines: [line('A', { receivedQuantity: '4' }), line('B')] })
  assert.throws(() => plan(received, change('A', { quantity: '3.9999' })), code('PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED'))
  assert.equal(plan(received, change('A', { quantity: '4' })).changes.lines[0].quantity.to, '4.0000')
  const billed = facts({ invoiced: new Map([['A', 60_000n]]) })
  assert.throws(() => plan(received, change('A', { quantity: '5' }), billed), code('PURCHASE_ORDER_QUANTITY_BELOW_INVOICED'))
  assert.equal(plan(received, change('A', { quantity: '6' }), billed).changes.lines[0].quantity.to, '6.0000')
  assert.throws(() => plan(received, change('A', { unitPrice: '4' }), billed), code('PURCHASE_ORDER_PRICE_INVOICED'))
  assert.throws(() => plan(received, change('A', { remove: true })), code('PURCHASE_ORDER_LINE_RECEIVED'))
  assert.throws(() => plan(order(), change('A', { remove: true }), billed), code('PURCHASE_ORDER_LINE_INVOICED'))
  for (const bad of ['0', '-1', 'x', '1.00001']) assert.throws(() => plan(order(), change('A', { quantity: bad })), code('PURCHASE_ORDER_QUANTITY_INVALID'))
})

test('a receipt being prepared holds the line, except for a higher quantity', () => {
  const held = facts({ openReceipts: new Map([['A', 'GRN-1']]) })
  for (const extra of [{ quantity: '9' }, { unitPrice: '4' }, { remove: true }]) assert.throws(() => plan(order(), change('A', extra), held), (error) => code('PURCHASE_ORDER_HAS_OPEN_RECEIPTS')(error) && /GRN-1/.test(error.message))
  assert.equal(plan(order(), change('A', { quantity: '12' }), held).approvalRequired, true)
  assert.equal(plan(order(), change('B', { quantity: '9' }), held).approvalRequired, false)
})

test('closed and removed lines do not change, and the order keeps a line', () => {
  const closed = order({ lines: [line('A', { receivedQuantity: '1', metadata: { closedAt: '2026-12-01T00:00:00Z' } }), line('B')] })
  assert.throws(() => plan(closed, change('A', { quantity: '12' })), code('PURCHASE_ORDER_LINE_ALREADY_CLOSED'))
  const removed = order({ lines: [line('A', { orderedQuantity: '0', amount: '0', metadata: { closedAt: 'x', removedAt: 'x' } }), line('B')] })
  assert.throws(() => plan(removed, change('A', { quantity: '12' })), code('PURCHASE_ORDER_LINE_NOT_FOUND'))
  assert.throws(() => plan(removed, change('B', { remove: true })), code('PURCHASE_ORDER_LINE_REQUIRED'))
  assert.equal(plan(removed, { ...change('B', { remove: true }), addedLines: [newLine] }).changes.added.length, 1)
  // With goods on the other line the order simply ends there.
  assert.equal(plan(closed, change('B', { remove: true })).changes.removed[0].quantity, '10.0000')
})

test('an added line needs an item, a quantity, a price and a date', () => {
  const add = (extra) => plan(order(), { addedLines: [{ ...newLine, ...extra }] })
  assert.deepEqual(add({}).changes.added, [{ purchaseOrderLineId: 'L-NEW', itemId: 'I-NEW', sku: 'SKU-NEW', itemName: 'New item', unit: 'BOX', quantity: '2.0000', unitPrice: '7.5000', amount: '15.0000', promisedDate: '2027-01-05' }])
  assert.throws(() => add({ itemId: 'nope' }), code('PURCHASE_ORDER_ITEM_NOT_FOUND'))
  assert.throws(() => add({ unitPrice: '' }), code('PURCHASE_ORDER_PRICE_INVALID'))
  assert.throws(() => add({ promisedDate: '2027-02-30' }), code('PROMISED_DATE_INVALID'))
})

test('the warehouse changes only before anything is received', () => {
  assert.deepEqual(plan(order(), { warehouseId: 'W2' }).changes.warehouse, { from: { id: 'W1', name: 'Main' }, to: { id: 'W2', name: 'East' } })
  assert.throws(() => plan(order({ lines: [line('A', { receivedQuantity: '1' }), line('B')] }), { warehouseId: 'W2' }), code('PURCHASE_ORDER_WAREHOUSE_RECEIVED'))
  assert.throws(() => plan(order(), { warehouseId: 'W9' }), code('WAREHOUSE_NOT_FOUND'))
})

test('a waiting change is checked again on the order as it is when approved', () => {
  const asked = plan(order(), { lines: [{ purchaseOrderLineId: 'A', quantity: '12' }, { purchaseOrderLineId: 'B', quantity: '4' }], addedLines: [newLine] })
  const again = recheckPurchaseOrderRevision(order({ status: 'partially_received', lines: [line('A', { receivedQuantity: '10' }), line('B')] }), asked, facts())
  assert.deepEqual(again.changes, asked.changes)
  assert.deepEqual(again.amount, asked.amount)
  // As the database gives it back: the keys of every object in another order.
  const stored = JSON.parse(JSON.stringify(asked), (_key, value) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value))
  assert.deepEqual(recheckPurchaseOrderRevision(order(), stored, facts()).amount, asked.amount)
  // More of B arrived than the change leaves on it.
  assert.throws(() => recheckPurchaseOrderRevision(order({ lines: [line('A'), line('B', { receivedQuantity: '5' })] }), asked, facts()), code('PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED'))
  assert.throws(() => recheckPurchaseOrderRevision(order({ lines: [line('A', { orderedQuantity: '11' }), line('B')] }), asked, facts()), code('PURCHASE_ORDER_REVISION_OUTDATED'))
})

const write = (po, input) => { const { changes, amount } = plan(po, input); return purchaseOrderRevisionWrites(po, { id: 'R1', number: 2, changes, amount }, { at: new Date('2026-12-22T15:00:00Z'), actorId: 'u1', reason: 'why' }) }

test('lines added later follow the ones the order started with', () => {
  const added = (id, addedInRevision, addedPosition) => ({ id, metadata: { addedInRevision, addedPosition } })
  const lines = [added('0b', 2, 2), added('0a', 3, 1), { id: 'L1', metadata: {} }, added('9z', 2, 1), { id: 'L2', metadata: { removedAt: '2026-12-22' } }, { id: 'L3' }]
  assert.deepEqual(linesOnPurchaseOrder(lines).map((line) => line.id), ['L1', 'L3', '9z', '0b', '0a'])
})

test('taking effect moves the status, the expected date and the original promise', () => {
  const added = write(order({ lines: [line('A', { metadata: {} }), line('B')] }), { addedLines: [newLine] })
  assert.equal(added.order.expectedDate.toISOString().slice(0, 10), '2027-01-05')
  assert.equal(added.added[0].originalPromisedDate.toISOString().slice(0, 10), '2027-01-05')
  // Line A only read the order's date: it gets that date as its own.
  assert.deepEqual(added.updates, [{ id: 'A', version: 3, data: { metadata: { promisedDate: '2027-01-10' } } }])
  assert.equal('originalPromisedDate' in write(order({ status: 'approved', receivingBaseStatus: 'approved' }), { addedLines: [newLine] }).added[0], false)

  // Down to what was received on every line: nothing more is coming.
  const partly = order({ status: 'partially_received', lines: [line('A', { receivedQuantity: '4' })] })
  assert.equal(write(partly, change('A', { quantity: '4' })).order.status, 'fully_received')
  assert.equal(write(order({ status: 'fully_received', lines: [line('A', { receivedQuantity: '10' })] }), change('A', { quantity: '12' })).order.status, 'partially_received')
  assert.equal(write(order({ status: 'approved', receivingBaseStatus: 'approved' }), change('A', { quantity: '9' })).order.status, 'approved')

  const removed = write(order(), change('A', { remove: true }))
  assert.deepEqual([removed.updates[0].data.orderedQuantity, removed.updates[0].data.amount, removed.updates[0].data.metadata.removedInRevision, removed.order.amount], ['0.0000', '0.0000', 2, '50.0000'])
  const moved = write(order(), { warehouseId: 'W2' })
  assert.equal(moved.metadata.targetWarehouseId, 'W2')
  assert.deepEqual(moved.updates.map((entry) => entry.data.metadata.targetWarehouseId), ['W2', 'W2'])
})

test('goods keep the price that was in force when they were received', () => {
  const at = (day) => new Date(`2026-12-${day}T12:00:00Z`)
  const revision = (day, from, to, id = 'A') => ({ effectiveAt: at(day), changes: { lines: [{ purchaseOrderLineId: id, unitPrice: { from, to } }] } })
  const now = { id: 'A', unitPrice: '7.0000' }
  const revisions = [revision('20', '6.0000', '7.0000'), revision('10', '5.0000', '6.0000'), revision('12', '1', '2', 'B'), revision('15', '6.0000', '6.0000')]
  assert.deepEqual(['05', '10', '11', '21'].map((day) => priceInForceAt(now, revisions, at(day))), ['5.0000', '6.0000', '6.0000', '7.0000'])
  assert.equal(priceInForceAt(now, [], at('05')), '7.0000')
  assert.equal(priceInForceAt(now, revisions, null), '7.0000')
})
