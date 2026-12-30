import assert from 'node:assert/strict'
import test from 'node:test'
import { coverParts, needsOrdering } from '../../src/modules/sales/shortageCover.ts'

const read = (line, language = 'en-US', stockScope = 'all') =>
  coverParts({ lineId: 'L', short: 24, stock: 0, orders: [], uncovered: 24, ...line }, { language, stockScope, quantity: String, day: (value) => value.slice(5) })
    .map((part) => `${part.before}${part.order?.number || ''}${part.after}`).join(' · ')
const order = (number, quantity, more = {}) => ({ id: number, number, quantity, dueDay: '2027-01-05', late: false, approved: true, ...more })

test('stock, each order with its day, then what is not on order', () => {
  const line = { stock: 7, orders: [order('PO-1', 5, { dueDay: '2026-12-20', late: true }), order('PO-2', 11)], uncovered: 1 }
  assert.equal(read(line), '7 in stock · 5 on PO-1 was due 12-20 · 11 on PO-2 due 01-05 · 1 not on order')
  assert.equal(read(line, 'zh-CN'), '现货 7 · PO-1 原定 12-20 到 5，未到货 · PO-2 预计 01-05 到 11 · 1 未采购')
})

test('one source that covers the whole shortage needs no quantity', () => {
  assert.equal(read({ stock: 24, uncovered: 0 }), 'In stock')
  assert.equal(read({ stock: 24, uncovered: 0 }, 'zh-CN'), '有现货')
  assert.equal(read({ orders: [order('PO-1', 24)], uncovered: 0 }), 'PO-1 due 01-05')
  assert.equal(read({ orders: [order('PO-1', 24)], uncovered: 0 }, 'zh-CN'), 'PO-1 预计 01-05 到')
})

test('an order without a day, one still to be approved, and the orders not named', () => {
  assert.equal(read({ orders: [order('PO-1', 24, { dueDay: null })], uncovered: 0 }), 'PO-1, no date yet')
  assert.equal(read({ orders: [order('PO-1', 4, { approved: false }), order('PO-2', 4, { dueDay: null }), order('PO-3', 16)], uncovered: 0 }), '4 on PO-1, not approved yet · 4 on PO-2, no date yet · 1 more order')
  assert.equal(read({ orders: [order('PO-1', 4, { approved: false }), order('PO-2', 4, { dueDay: null }), order('PO-3', 16)], uncovered: 0 }, 'zh-CN'), 'PO-1 的 4 尚未批准 · PO-2 的 4 未定交期 · 另有 1 张采购单')
})

test('nothing anywhere, and what the reader may not see stays unsaid', () => {
  assert.equal(read({}), 'None in stock, none on order')
  assert.equal(read({}, 'zh-CN'), '无现货，无在途采购')
  // A reader of some warehouses is told about theirs only.
  assert.equal(read({}, 'en-US', 'reader'), 'None in your warehouses, none on order')
  assert.equal(read({ orders: null, uncovered: null }), 'None in stock')
  assert.equal(read({ stock: null, uncovered: null }), 'None on order')
  assert.equal(read({ stock: null, orders: null, uncovered: null }), '')
  assert.equal(read({ stock: null, orders: null, uncovered: null, otherUnit: true }), '')
})

test('the reorder list is offered only while something is still to be ordered or cannot be told', () => {
  const cover = (...uncovered) => ({ orderId: 'SO', stockScope: 'all', canReserve: false, lines: uncovered.map((value) => ({ lineId: 'L', short: 1, stock: 0, orders: [], uncovered: value })) })
  assert.equal(needsOrdering(cover(0, 0)), false)
  assert.equal(needsOrdering(cover(0, 2)), true)
  assert.equal(needsOrdering(cover(null)), true)
  assert.equal(needsOrdering(null), true)
})
