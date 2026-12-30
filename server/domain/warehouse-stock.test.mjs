import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { lowestFirst, stockedItems } from '../../src/components/business/stockedItems.ts'

const read = (path) => readFileSync(path, 'utf8')

test('a warehouse\'s stock is one line per item, its locations added up', () => {
  const items = stockedItems([
    { sku: 'A', itemName: 'Lamp', location: 'A-01', onHandQuantity: '4.0000', reservedQuantity: '1.0000', availableQuantity: '3.0000', reorderPoint: '10.0000', unit: 'pcs' },
    { sku: 'A', itemName: 'Lamp', location: 'A-02', onHandQuantity: '2.5000', reservedQuantity: '0', availableQuantity: '2.5000', reorderPoint: '10.0000', unit: 'pcs' },
    { sku: 'B', itemName: 'Fan', onHandQuantity: '1', reservedQuantity: null, availableQuantity: '1', reorderPoint: null, unit: 'pcs' },
  ])
  assert.deepEqual(items.map((item) => [item.sku, item.onHand, item.reserved, item.available, item.reorderPoint]), [['A', 6.5, 1, 5.5, 10], ['B', 1, 0, 1, null]])
})

test('the items that run out first come first; one without a reorder point comes last', () => {
  const item = (sku, available, reorderPoint) => ({ sku, itemName: '', onHand: available, reserved: 0, available, reorderPoint, unit: '' })
  const order = lowestFirst([item('none', 0, null), item('half', 50, 100), item('over', 90, 30), item('empty', 0, 5), item('few', 2, null)]).map((row) => row.sku)
  assert.deepEqual(order, ['empty', 'half', 'over', 'none', 'few'])
})

test('the item and warehouse pages draw no card for nothing, and stock going out is not a warning', () => {
  const orders = read('src/modules/master-data/ItemStockAndOrders.tsx')
  assert.match(orders, /\{\(orders\.state === "error" \|\| orders\.rows\.length > 0\) && \(/)
  const moves = read('src/components/business/RecentMovements.tsx')
  assert.match(moves, /if \(list\.state === "ready" && !list\.rows\.length\) return null;/)
  assert.doesNotMatch(moves, /A\.red|A\.danger/)
  assert.match(read('src/components/business/BusinessEntityDetailPage.tsx'), /entityType === "warehouse" && <WarehouseStock /)
  // A blank refinement and a purchase unit that is the base unit are not facts.
  const item = read('src/modules/master-data/ItemMasterWorkbench.tsx')
  assert.match(item, /"orderUpToLevel", "lotSize"\]\)/)
  assert.match(item, /key === "purchaseUnit" && item\.purchaseUnit === item\.baseUnit/)
})
