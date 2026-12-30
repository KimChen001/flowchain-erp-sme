import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TODAY_ATTENTION_FACTS, todayAttention, withPastDueTotals } from './today-attention.mjs'
import { limitationsAfterTotals } from '../services/today-attention-service.mjs'

const row = (kind, detail = {}) => ({ kind, detail })
const owed = (kind, outstanding, currency = 'USD') => row(kind, { outstanding, currency })

test('nothing is said when nothing needs attention', () => {
  assert.deepEqual(todayAttention(), [])
  // Approvals, coming due dates and items to order that still cover their
  // orders have their own places.
  assert.deepEqual(todayAttention({ rows: [row('purchase_request_to_approve'), row('purchase_order_due'), row('bill_to_match'), row('reorder_now', { stockSignal: 'stock_below_reorder' })] }), [])
})

test('the worst comes first, and only three are said', () => {
  const rows = [
    owed('receivable_overdue', 100), owed('payable_overdue', 40.1), owed('payable_overdue', 0.2), row('purchase_order_overdue'), row('purchase_order_overdue'),
    row('reorder_now', { stockSignal: 'stock_shortage' }), row('reorder_now', { stockSignal: 'stock_below_safety' }),
  ]
  // Today's own count: an item can be short with no reorder row.
  assert.deepEqual(todayAttention({ rows, itemsShort: 3 }), [
    { code: 'items_short', count: 3 },
    { code: 'orders_overdue', count: 2 },
    { code: 'payables_overdue', count: 2, amounts: [{ currency: 'USD', amount: 40.3 }] },
  ])
  assert.equal(TODAY_ATTENTION_FACTS, 3)
  assert.deepEqual(todayAttention({ rows: rows.slice(0, 1) }), [{ code: 'receivables_overdue', count: 1, amounts: [{ currency: 'USD', amount: 100 }] }])
})

test('currencies are never added together, and a hidden amount stays hidden', () => {
  assert.deepEqual(todayAttention({ rows: [owed('receivable_overdue', 5, 'EUR'), owed('receivable_overdue', 90), owed('receivable_overdue', 10)] })[0].amounts, [{ currency: 'USD', amount: 100 }, { currency: 'EUR', amount: 5 }])
  assert.deepEqual(todayAttention({ rows: [owed('payable_overdue', 5), owed('payable_overdue', null)] }), [{ code: 'payables_overdue', count: 2, amounts: null }])
})

test('rows cut at their limit are counted by the database, or not mentioned', () => {
  const rows = Array.from({ length: 100 }, () => owed('receivable_overdue', 1))
  const all = { count: 559, amounts: [{ currency: 'EUR', amount: 3 }, { currency: 'GBP', amount: 80688 }] }
  assert.deepEqual(todayAttention({ rows, pastDueTotals: { receivable_overdue: all } }), [{ code: 'receivables_overdue', count: 559, amounts: [{ currency: 'GBP', amount: 80688 }, { currency: 'EUR', amount: 3 }] }])
  assert.deepEqual(todayAttention({ rows, pastDueTotals: { receivable_overdue: null } }), [])
})

test("Today's counts hold every overdue receivable, as the assistant says", () => {
  const work = { total: 190, overdue: 129, byKind: { receivable_overdue: 100, payable_overdue: 13, reorder_now: 4 }, overdueByKind: { receivable_overdue: 100, payable_overdue: 13 }, items: [] }
  const counted = withPastDueTotals(work, { receivable_overdue: { count: 559, amounts: null } })
  assert.deepEqual([counted.total, counted.overdue, counted.byKind], [649, 588, { receivable_overdue: 559, payable_overdue: 13, reorder_now: 4 }])
  assert.deepEqual(counted.overdueByKind, { receivable_overdue: 559, payable_overdue: 13 })
  // Not cut, or not readable: the counts stay as they were read.
  assert.deepEqual(withPastDueTotals(work), work)
  assert.deepEqual(withPastDueTotals(work, { receivable_overdue: null }), work)
  // A receivable paid between the two reads never lowers what is listed.
  assert.equal(withPastDueTotals(work, { receivable_overdue: { count: 99 } }).total, 190)
})

test('a kind counted in full is not said to be incomplete', () => {
  const limitations = ['truncated:receivables', 'truncated:payables', 'truncated:contracts']
  assert.deepEqual(limitationsAfterTotals(limitations, { receivable_overdue: { count: 559 }, payable_overdue: null }), ['truncated:payables', 'truncated:contracts'])
  assert.deepEqual(limitationsAfterTotals(limitations, {}), limitations)
})

test('every fact has its line, its one and its question in both languages', () => {
  const i18n = readFileSync(new URL('../../src/i18n/I18n.tsx', import.meta.url), 'utf8')
  const component = readFileSync(new URL('../../src/modules/ai-assistant/v2/AttentionRows.tsx', import.meta.url), 'utf8')
  for (const code of ['items_short', 'orders_overdue', 'payables_overdue', 'receivables_overdue']) {
    assert.match(component, new RegExp(`\\b${code}:`))
    for (const suffix of ['', '.one', '.ask']) assert.equal(i18n.split(`"ai.v2.attention.${code}${suffix}": "`).length - 1, 2, `${code}${suffix}`)
  }
})
