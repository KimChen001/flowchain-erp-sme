import assert from 'node:assert/strict'
import test from 'node:test'
import { importChunks } from '../../src/modules/master-data/importChunks.ts'
import { checkOpenOrderRow, checkOpenOrders, historyStart, importDay } from './open-purchase-order-import.mjs'

const lookups = (extra = {}) => ({
  suppliersByCode: new Map([['S1', { id: 's1', code: 'S1', name: 'Acme', status: 'active', metadata: { defaultCurrency: 'USD' } }], ['S2', { id: 's2', code: 'S2', name: 'Globex', status: 'active', metadata: {} }], ['OLD', { id: 's3', code: 'OLD', status: 'inactive', metadata: { defaultCurrency: 'USD' } }]]),
  itemsBySku: new Map([['A', { id: 'a', sku: 'A', name: 'Valve', unit: 'EA', status: 'active' }], ['B', { id: 'b', sku: 'B', name: 'Hose', unit: 'M', status: 'active' }]]),
  warehousesByCode: new Map([['MAIN', { id: 'w1', code: 'MAIN', status: 'active' }], ['EAST', { id: 'w2', code: 'EAST', status: 'active' }]]),
  ordersByImportedNumber: new Map(),
  today: '2026-12-22',
  ...extra,
})
const values = (more = {}) => ({ orderNumber: '4501', supplierCode: 'S1', orderDate: '2026-11-03', sku: 'A', quantity: '10', unitPrice: '2.5', promisedDate: '2026-12-30', ...more })
const check = (rows, options, found = lookups()) => {
  const entries = rows.map((more, index) => ({ row: { rowNumber: index + 2, values: values(more) }, ...checkOpenOrderRow(values(more), found, options) }))
  checkOpenOrders(entries, options)
  return entries
}
const codes = (entries) => entries.map((entry) => entry.issues.map((row) => `${row.field}:${row.code}`))

test('dates are read year first, or from an Excel date cell, and nothing else is guessed', () => {
  assert.deepEqual(['2026-11-03', '2026/11/3', '2026-11-03T00:00:00.000Z'].map(importDay), ['2026-11-03', '2026-11-03', '2026-11-03'])
  assert.deepEqual(['03/11/2026', '2026-02-30', '46329', ''].map(importDay), ['', '', '', ''])
})

test('a good line takes the supplier currency and says what is still to come', () => {
  const [entry] = check([{ receivedQuantity: '4', receivedDate: '2026-12-01', unit: 'ea', warehouseCode: 'MAIN' }])
  assert.deepEqual(entry.issues, [])
  assert.deepEqual([entry.details.currency, entry.details.currencySource, entry.details.remainingQuantity, entry.details.unit], ['USD', 'supplier', '6.0000', 'EA'])
})

test('each cell that cannot be used is named', () => {
  const one = (more) => codes(check([more]))[0]
  assert.deepEqual(one({ supplierCode: 'NONE' }), ['supplierCode:SUPPLIER_NOT_FOUND'])
  assert.deepEqual(one({ supplierCode: 'OLD' }), ['supplierCode:SUPPLIER_INACTIVE'])
  assert.deepEqual(one({ supplierCode: 'S2' }), ['currency:CURRENCY_REQUIRED'])
  assert.deepEqual(one({ unit: 'BOX' }), ['unit:UNIT_MISMATCH'])
  assert.deepEqual(one({ orderDate: '2026-12-23', promisedDate: '' }), ['orderDate:DATE_IN_FUTURE'])
  assert.deepEqual(one({ promisedDate: '2026-11-01' }), ['promisedDate:DATE_BEFORE_ORDER'])
  assert.deepEqual(one({ quantity: '1,000' }), ['quantity:NUMBER_FORMAT'])
  assert.deepEqual(one({ quantity: '0' }), ['quantity:NUMBER_POSITIVE'])
  assert.deepEqual(one({ unitPrice: '1.23456' }), ['unitPrice:NUMBER_TOO_LONG'])
  assert.deepEqual(one({ receivedQuantity: '4' }), ['receivedDate:DATE_REQUIRED'])
  assert.deepEqual(one({ receivedDate: '2026-12-01' }), ['receivedDate:RECEIVED_DATE_ALONE'])
  assert.deepEqual(one({ receivedQuantity: '10', receivedDate: '2026-12-01' }), ['receivedQuantity:ORDER_NOT_OPEN'])
})

test('an order is taken whole: its lines agree, and one bad line holds the others', () => {
  assert.deepEqual(codes(check([{}, { sku: 'B', warehouseCode: 'EAST' }])), [['warehouseCode:ORDER_FIELD_DIFFERS'], ['warehouseCode:ORDER_FIELD_DIFFERS']])
  assert.deepEqual(codes(check([{}, { sku: 'NONE' }, { orderNumber: '4502' }])), [['orderNumber:ORDER_HAS_ERRORS'], ['sku:ITEM_NOT_FOUND'], []])
  // The same item twice is two deliveries when the dates differ, a slip when they do not.
  assert.deepEqual(codes(check([{}, { promisedDate: '2027-01-10' }])), [[], []])
  assert.deepEqual(codes(check([{}, {}])), [[':DUPLICATE_ROW'], [':DUPLICATE_ROW']])
  // A finished line is fine while another one is still to come.
  assert.deepEqual(codes(check([{ receivedQuantity: '10', receivedDate: '2026-12-01' }, { sku: 'B' }])), [[], []])
})

test('history takes finished orders of the last 24 months, and leaves open ones to the open order import', () => {
  const history = (rows) => codes(check(rows, { history: true, today: '2026-12-22' }))
  const done = { orderDate: '2025-03-04', promisedDate: '2025-03-20', receivedQuantity: '10', receivedDate: '2025-03-18' }
  assert.deepEqual(history([done]), [[]])
  assert.equal(historyStart('2026-12-22'), '2024-12-22')
  assert.deepEqual(history([{ ...done, orderDate: '2024-12-22' }, { ...done, orderNumber: '4502', orderDate: '2024-12-21' }]), [[], ['orderDate:DATE_TOO_OLD']])
  // A supplier, item or warehouse retired since is still what was ordered.
  assert.deepEqual(history([{ ...done, supplierCode: 'OLD' }]), [[]])
  // Less came and the day has passed, or no day was ever given: finished.
  assert.deepEqual(history([{ ...done, receivedQuantity: '4' }, { ...done, sku: 'B', receivedQuantity: '', receivedDate: '' }]), [[], []])
  assert.deepEqual(history([{ ...done, receivedQuantity: '4', promisedDate: '' }]), [[]])
  assert.deepEqual(history([{ ...done, receivedQuantity: '4', promisedDate: '2026-12-22' }]), [['promisedDate:ORDER_STILL_OPEN']])
  assert.deepEqual(history([{ ...done, receivedQuantity: '', receivedDate: '' }]), [['receivedQuantity:ORDER_NOT_RECEIVED']])
})

test('a line cut off from an order this file already made is an error, not a skip', () => {
  const found = lookups({ ordersByImportedNumber: new Map([['4501', { id: 'po', number: 'PO-202611-0001', fileSha256: 'same', importedRows: [2] }]]) })
  assert.deepEqual(codes(check([{}, { sku: 'B' }], { fileSha256: 'same' }, found)), [[], ['orderNumber:ORDER_SPLIT']])
  assert.deepEqual(codes(check([{}, { sku: 'B' }], { fileSha256: 'other' }, found)), [[], []])
})

test('the lines of one order are sent in one request, wherever they are in the file', () => {
  const rows = ['x', 'y', 'x', 'z', 'z', 'x'].map((order, index) => ({ order, index }))
  assert.deepEqual(importChunks(rows, 3, (row) => row.order).map((chunk) => chunk.map((row) => row.index)), [[0, 2, 5], [1, 3, 4]])
  assert.deepEqual(importChunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
})
