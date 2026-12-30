import assert from 'node:assert/strict'
import test from 'node:test'
import { shortLineCover } from './sales-order-cover.mjs'

const today = '2026-12-27'
const line = (id, itemId, orderedQuantity, more = {}) => ({ id, itemId, sku: `SKU-${itemId}`, orderedQuantity, reservedQuantity: 0, fulfilledQuantity: 0, unit: 'EA', ...more })
const po = (number, itemId, remaining, dueDay, committed = true) => ({ id: number, number, itemId, remaining, dueDay, committed })
const units = new Map([['A', 'EA'], ['B', 'EA']])

test('a short line takes stock first, then the purchase orders by due day, then what is left', () => {
  const [cover, ...others] = shortLineCover({
    lines: [line('1', 'A', 30, { reservedQuantity: 4, fulfilledQuantity: 1 }), line('2', 'B', 5, { reservedQuantity: 5 })],
    units, stock: new Map([['A', 6]]), today,
    incoming: [po('PO-3', 'A', 100, '', false), po('PO-2', 'A', 7, '2027-01-05'), po('PO-1', 'A', 4, '2026-12-20'), po('PO-9', 'B', 9, '2026-12-28')],
  })
  // A line reserved in full is not short.
  assert.deepEqual(others, [])
  assert.equal(cover.short, 25)
  assert.equal(cover.stock, 6)
  // Late is a day already past on an order agreed with the supplier.
  assert.deepEqual(cover.orders, [
    { id: 'PO-1', number: 'PO-1', quantity: 4, dueDay: '2026-12-20', late: true, approved: true },
    { id: 'PO-2', number: 'PO-2', quantity: 7, dueDay: '2027-01-05', late: false, approved: true },
    { id: 'PO-3', number: 'PO-3', quantity: 8, dueDay: null, late: false, approved: false },
  ])
  assert.equal(cover.uncovered, 0)
})

test('two lines of one item share its stock and its deliveries', () => {
  const cover = shortLineCover({ lines: [line('1', 'A', 8), line('2', 'A', 8)], units, stock: new Map([['A', 10]]), incoming: [po('PO-1', 'A', 3, '2027-01-05')], today })
  assert.deepEqual(cover.map((row) => [row.stock, row.orders.map((order) => order.quantity), row.uncovered]), [[8, [], 0], [2, [3], 3]])
})

test('only as many orders as the shortage takes, and none when stock covers it', () => {
  const incoming = [po('PO-1', 'A', 5, '2027-01-05'), po('PO-2', 'A', 5, '2027-01-06')]
  assert.deepEqual(shortLineCover({ lines: [line('1', 'A', 5)], units, stock: new Map(), incoming, today })[0].orders.map((order) => order.number), ['PO-1'])
  assert.deepEqual(shortLineCover({ lines: [line('1', 'A', 5)], units, stock: new Map([['A', 5]]), incoming, today })[0].orders, [])
})

test('what the reader may not see is left unsaid, never shown as none', () => {
  const lines = [line('1', 'A', 5)]
  const noOrders = shortLineCover({ lines, units, stock: new Map([['A', 2]]), incoming: null, today })[0]
  assert.deepEqual([noOrders.stock, noOrders.orders, noOrders.uncovered], [2, null, null])
  const noStock = shortLineCover({ lines, units, stock: null, incoming: [po('PO-1', 'A', 9, '')], today })[0]
  assert.deepEqual([noStock.stock, noStock.orders.map((order) => order.quantity), noStock.uncovered], [null, [5], null])
})

test('a line in another unit than the item is kept in has no figures', () => {
  const [cover] = shortLineCover({ lines: [line('1', 'A', 5, { unit: 'CASE' })], units, stock: new Map([['A', 50]]), incoming: [], today })
  assert.deepEqual([cover.otherUnit, cover.stock, cover.orders, cover.uncovered], [true, null, null, null])
  assert.equal(shortLineCover({ lines: [line('1', 'A', 5, { unit: 'ea' })], units, stock: new Map([['A', 50]]), incoming: [], today })[0].stock, 5)
})
