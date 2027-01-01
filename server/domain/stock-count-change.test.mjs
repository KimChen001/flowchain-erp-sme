import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { COUNT_REASONS, countChange } from '../../src/modules/inventory/stockCountEntry.ts'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

test('a typed count says how many fewer or more, to the last decimal', () => {
  assert.deepEqual(countChange('120.0000', '115', '0.0000'), { state: 'fewer', difference: '5.0000' })
  assert.deepEqual(countChange('120.0000', ' 121.5 ', '0'), { state: 'more', difference: '1.5000' })
  assert.deepEqual(countChange('0.3000', '0.1', '0'), { state: 'fewer', difference: '0.2000' })
  // Larger than a JavaScript number holds exactly.
  assert.deepEqual(countChange('99999999999999.0001', '99999999999999.0002', '0'), { state: 'more', difference: '0.0001' })
  // Nothing left is a count; stock below zero counts up from there.
  assert.deepEqual(countChange('7.0000', '0', '0.0000'), { state: 'fewer', difference: '7.0000' })
  assert.deepEqual(countChange('-3.0000', '2', '0'), { state: 'more', difference: '5.0000' })
})

test('what cannot be a changed count is told apart from nothing typed yet', () => {
  assert.equal(countChange('10.0000', '', '0').state, 'empty')
  for (const typed of ['-1', '1,5', '1.23456', 'ten', '1e3', '.5', '５']) assert.equal(countChange('10.0000', typed, '0').state, 'invalid', typed)
  assert.equal(countChange('10.0000', '10.0', '0').state, 'same')
  assert.equal(countChange('10.0000', '1.9999', '2.0000').state, 'below_reserved')
  assert.equal(countChange('10.0000', '2', '2.0000').state, 'fewer')
})

test('only reasons that fit the difference are offered, and the server knows each', () => {
  const server = /const reasonCodes = new Set\(\[([\s\S]*?)\]\)/.exec(read('server/domain/inventory-operations-command-service.mjs'))[1]
  for (const reason of [...COUNT_REASONS.fewer, ...COUNT_REASONS.more]) assert.ok(server.includes(`"${reason}"`), reason)
  assert.equal(COUNT_REASONS.more.includes('damage'), false)
  assert.equal(COUNT_REASONS.fewer.includes('found_stock'), false)
})

test('the item page offers the change beside each warehouse, and it goes through the adjustment commands', () => {
  assert.match(read('src/modules/master-data/ItemStockAndOrders.tsx'), /<StockCountChange sku=\{sku\}[^>]*warehouseId=\{warehouseId\}/)
  const dialog = read('src/modules/inventory/StockCountChange.tsx')
  assert.match(dialog, /permissions\?\.has\("inventory\.adjustment\.create"\)/)
  assert.match(dialog, /expectedOnHand: record\.onHandQuantity/)
  const service = read('server/domain/inventory-operations-command-service.mjs')
  const command = service.slice(service.indexOf('async function changeStockCount('), service.indexOf('return {\n    changeStockCount,'))
  for (const step of ['createAdjustment(', 'readyAdjustment(', 'postAdjustment(']) assert.ok(command.includes(step), step)
  // The stock itself is written by the adjustment's own posting only.
  assert.doesNotMatch(command, /inventoryBalance\.update|inventoryMovement\.create/)
})
