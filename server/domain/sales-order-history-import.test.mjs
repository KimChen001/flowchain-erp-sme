import assert from 'node:assert/strict'
import test from 'node:test'
import { importedSalesOrderFields, isImportedSalesOrder } from './imported-history.mjs'
import { hasImportedLines, importedShippedLines } from './imported-shipped-lines.mjs'
import { reopenIssue } from './sales-order-close.mjs'
import { checkSalesHistoryOrders, checkSalesHistoryRow } from './sales-order-history-import.mjs'
import { salesOrderRevisionIssue } from './sales-order-revision.mjs'

const customer = (code, more = {}) => ({ id: `row-${code}`, recordKey: code, payload: { id: `cust-${code}`, code, name: `Customer ${code}`, currency: 'USD', status: 'active', ...more } })
const lookups = (extra = {}) => ({
  customersByCode: new Map([['C1', customer('C1')], ['C2', customer('C2', { currency: '' })], ['OLD', customer('OLD', { status: 'inactive' })]]),
  itemsBySku: new Map([['A', { id: 'a', sku: 'A', name: 'Valve', unit: 'EA', status: 'active' }], ['B', { id: 'b', sku: 'B', name: 'Hose', unit: 'M', status: 'inactive' }]]),
  ordersByImportedNumber: new Map(),
  today: '2026-12-22',
  ...extra,
})
const values = (more = {}) => ({ orderNumber: '7701', customerCode: 'C1', orderDate: '2026-11-03', sku: 'A', quantity: '10', unitPrice: '2.5', shippedQuantity: '10', shippedDate: '2026-11-10', ...more })
const check = (rows, options = {}, found = lookups()) => {
  const entries = rows.map((more, index) => ({ row: { rowNumber: index + 2, values: values(more) }, ...checkSalesHistoryRow(values(more), found) }))
  checkSalesHistoryOrders(entries, { today: '2026-12-22', ...options })
  return entries
}
const codes = (entries) => entries.map((entry) => entry.issues.map((row) => `${row.field}:${row.code}`))

test('a shipped line takes the customer currency; a customer or item retired since still counts', () => {
  const [entry] = check([{ unit: 'ea' }])
  assert.deepEqual(entry.issues, [])
  assert.deepEqual(entry.details, { customerCode: 'C1', currency: 'USD', currencySource: 'customer', quantity: '10.0000', shippedQuantity: '10.0000', unit: 'EA' })
  assert.deepEqual(codes(check([{ customerCode: 'OLD', sku: 'B' }])), [[]])
  assert.deepEqual(codes(check([{ customerCode: 'C2' }, { orderNumber: '7702', customerCode: 'C2', currency: 'eur' }])), [['currency:CUSTOMER_CURRENCY_REQUIRED'], []])
})

test('each cell that cannot be used is named', () => {
  const one = (more) => codes(check([more]))[0]
  assert.deepEqual(one({ orderNumber: '' }), ['orderNumber:SALES_ORDER_NUMBER_REQUIRED'])
  assert.deepEqual(one({ customerCode: 'NONE' }), ['customerCode:CUSTOMER_NOT_FOUND'])
  assert.deepEqual(one({ sku: 'NONE' }), ['sku:ITEM_NOT_FOUND'])
  assert.deepEqual(one({ unit: 'BOX' }), ['unit:UNIT_MISMATCH'])
  assert.deepEqual(one({ orderDate: '2024-12-21' }), ['orderDate:DATE_TOO_OLD'])
  assert.deepEqual(one({ orderDate: '2024-12-22' }), [])
  assert.deepEqual(one({ shippedQuantity: '11' }), ['shippedQuantity:SHIPPED_ABOVE_ORDERED'])
  assert.deepEqual(one({ shippedDate: '' }), ['shippedDate:DATE_REQUIRED'])
  assert.deepEqual(one({ shippedDate: '2026-12-23' }), ['shippedDate:DATE_IN_FUTURE'])
  assert.deepEqual(one({ shippedDate: '2026-11-02' }), ['shippedDate:DATE_BEFORE_ORDER'])
  assert.deepEqual(one({ promisedDate: '2026-11-01' }), ['promisedDate:DATE_BEFORE_ORDER'])
})

test('an order is taken whole, shipped, with nothing still promised', () => {
  assert.deepEqual(codes(check([{}, { customerCode: 'OLD', sku: 'B' }])), [['customerCode:SALES_ORDER_FIELD_DIFFERS'], ['customerCode:SALES_ORDER_FIELD_DIFFERS']])
  assert.deepEqual(codes(check([{}, { sku: 'NONE' }, { orderNumber: '7702' }])), [['orderNumber:SALES_ORDER_HAS_ERRORS'], ['sku:ITEM_NOT_FOUND'], []])
  // One item on two days is two shipments; twice on one day is a slip.
  assert.deepEqual(codes(check([{}, { shippedDate: '2026-11-12' }])), [[], []])
  assert.deepEqual(codes(check([{}, {}])), [[':DUPLICATE_ROW'], [':DUPLICATE_ROW']])
  // Less left and the day has passed, or no day was given: finished.
  assert.deepEqual(codes(check([{ shippedQuantity: '4' }, { sku: 'B', shippedQuantity: '', shippedDate: '' }])), [[], []])
  assert.deepEqual(codes(check([{ shippedQuantity: '4', promisedDate: '2026-12-22' }])), [['promisedDate:SALES_ORDER_STILL_OPEN']])
  assert.deepEqual(codes(check([{ shippedQuantity: '', shippedDate: '' }])), [['shippedQuantity:SALES_ORDER_NOT_SHIPPED']])
})

test('a line cut off from an order this file already made is an error, not a skip', () => {
  const found = lookups({ ordersByImportedNumber: new Map([['7701', { id: 'so', number: 'SO-202611-0001', fileSha256: 'same', importedRows: [2] }]]) })
  const rows = [{}, { sku: 'B' }]
  assert.deepEqual(codes(check(rows, { fileSha256: 'same' }, found)), [[], ['orderNumber:SALES_ORDER_SPLIT']])
  assert.deepEqual(codes(check(rows, { fileSha256: 'other' }, found)), [[], []])
  assert.deepEqual(check(rows, {}, found)[0].existing.document, { type: 'sales_order', id: 'so', number: 'SO-202611-0001' })
})

test('an imported order says where it came from, and cannot be reopened or changed', () => {
  const order = { id: 'so', workflowStatus: 'closed', source: 'history_import', importedNumber: '7701', orderDate: new Date('2026-11-03T12:00:00.000Z'), lines: [] }
  assert.equal(isImportedSalesOrder(order), true)
  assert.deepEqual(importedSalesOrderFields(order), { importedHistory: true, importedNumber: '7701', orderDate: '2026-11-03' })
  assert.deepEqual(importedSalesOrderFields({ ...order, source: 'manual' }), {})
  assert.equal(reopenIssue(order).code, 'SALES_ORDER_IMPORTED_HISTORY')
  assert.equal(salesOrderRevisionIssue(order).code, 'SALES_ORDER_IMPORTED_HISTORY')
})

test('imported lines come back as shipped days, and a client without the table reads as none', async () => {
  const seen = []
  const prisma = { salesOrderLine: { findMany: async (args) => { seen.push(args.where); return [
    { id: 'l1', itemId: 'a', unit: 'EA', fulfilledQuantity: '4.5000', unitPrice: '2.5', importedShippedOn: new Date('2026-11-10T12:00:00.000Z'), salesOrder: { currency: 'USD' } },
  ] } } }
  const from = new Date('2026-10-01'), to = new Date('2026-12-22')
  const lines = await importedShippedLines(prisma, { tenantId: 't', itemIds: ['a'], from, to })
  assert.deepEqual(lines, [{ itemId: 'a', unit: 'EA', quantity: 4.5, postedAt: '2026-11-10', unitPrice: '2.5', currency: 'USD', imported: true }])
  assert.deepEqual(seen, [{ importedShippedOn: { gte: from, lt: to }, itemId: { in: ['a'] }, salesOrder: { tenantId: 't' } }])
  assert.deepEqual([hasImportedLines(lines), hasImportedLines(lines, '2026-11-11'), hasImportedLines([{ quantity: 4, postedAt: '2026-11-10' }])], [true, false, false])
  assert.deepEqual(await importedShippedLines({}, { tenantId: 't', from, to }), [])
})
