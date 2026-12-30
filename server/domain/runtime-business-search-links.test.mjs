import test from 'node:test'
import assert from 'node:assert/strict'
import { searchRuntimeBusinessContext, searchRuntimeByKind } from './runtime-business-search.mjs'

// Global search results open their record's own page and name what a person
// knows the record by: a document's number, a master record's code.
const context = {
  items: [{ itemId: 'ITEM-7', sku: 'FOODS_1_110', itemName: 'Foods 1 item 110', status: 'active' }],
  inventoryItems: [{ sku: 'FOODS_1_110', itemName: 'Foods 1 item 110', status: 'active' }],
  suppliers: [{ id: 'SUP-1', supplierCode: 'SUP-FOODS-1', supplierName: 'Foods 1 vendor', status: 'active' }],
  purchaseOrders: [{ id: 'PO-INTERNAL-1', orderNumber: 'PO-202611-0001', supplierSnapshot: { supplierName: 'Foods 1 vendor' }, status: 'issued' }],
  salesOrders: [{ salesOrderId: 'SO-INTERNAL-1', number: 'SO-202611-0006', customerName: 'Corner Shop', status: 'confirmed' }],
}

test('a stock result opens the stock list filtered to its SKU, an item its own page', () => {
  const results = searchRuntimeBusinessContext(context, 'FOODS_1_110')
  const stock = results.find(result => result.type === 'inventory_item')
  const item = results.find(result => result.type === 'item')
  assert.equal(stock.deepLink, '/app/inventory/stock?sku=FOODS_1_110')
  assert.equal(item.deepLink, '/app/master-data/items/ITEM-7')
  assert.equal(item.code, 'FOODS_1_110')
})

test('documents carry their number and masters their code', () => {
  const [order] = searchRuntimeBusinessContext(context, 'PO-202611-0001')
  assert.equal(order.number, 'PO-202611-0001')
  assert.equal(order.deepLink, '/app/procurement/orders/PO-INTERNAL-1')
  const [sale] = searchRuntimeBusinessContext(context, 'SO-202611-0006')
  assert.equal(sale.number, 'SO-202611-0006')
  const [supplier] = searchRuntimeBusinessContext(context, 'SUP-FOODS-1')
  assert.equal(supplier.code, 'SUP-FOODS-1')
  assert.equal(supplier.label, 'Foods 1 vendor')
})

// An imported order keeps the number it had in the system used before; people
// still have that number on paper.
test('an imported order is found by its earlier number, and the result names it', () => {
  const orders = { purchaseOrders: [
    { id: 'PO-A', orderNumber: 'PO-202612-0007', importedNumber: '4500012345', supplierSnapshot: { supplierName: 'Foods 1 vendor' }, status: 'received' },
    { id: 'PO-B', orderNumber: 'PO-202612-0008', importedNumber: null, supplierSnapshot: { supplierName: 'Foods 1 vendor' }, status: 'issued' },
  ] }
  const [found, ...others] = searchRuntimeBusinessContext(orders, '4500012345')
  assert.deepEqual(others, [])
  assert.deepEqual([found.entityId, found.number, found.earlierNumber, found.score, found.matchedFields], ['PO-A', 'PO-202612-0007', '4500012345', 120, ['earlierNumber']])
  // Part of it, however it is typed.
  assert.equal(searchRuntimeBusinessContext(orders, '12345')[0].earlierNumber, '4500012345')
  // Found by anything else, the earlier number is not brought up.
  assert.equal(searchRuntimeBusinessContext(orders, 'PO-202612-0007')[0].earlierNumber, undefined)
  assert.equal(searchRuntimeBusinessContext(orders, 'Foods 1')[0].earlierNumber, undefined)
})

// 2026-11-11 on Flash: "Order 100 cakestands" was answered that no cake stand
// was found; the item is "Regency Cakestand 3 Tier".
test('a name is found however it is spaced or plural, below an exact match; a single letter finds nothing', () => {
  const items = { inventoryItems: [{ sku: '22423', itemName: 'Regency Cakestand 3 Tier', status: 'active' }, { sku: '85123A', itemName: 'White Hanging Heart T-Light Holder', status: 'active' }] }
  const found = (query) => searchRuntimeBusinessContext(items, query).map((row) => row.label)
  for (const query of ['cake stand', 'cakestands', 'Cake-Stand']) assert.deepEqual(found(query), ['Regency Cakestand 3 Tier'], query)
  assert.deepEqual(found('heart holders'), ['White Hanging Heart T-Light Holder'])
  assert.deepEqual(found('chair'), [])
  // A code is found whole: 85123 B is no 85123A.
  assert.deepEqual(found('85123 A'), ['White Hanging Heart T-Light Holder'])
  assert.deepEqual(found('85123-B'), [])
  assert.deepEqual(found('a'), found('a').filter(Boolean))
  const exact = searchRuntimeBusinessContext(items, 'Cakestand')[0]
  const loose = searchRuntimeBusinessContext(items, 'cake stand')[0]
  assert.ok(exact.score > loose.score)
})

// The search panel lists a few of every kind: "cake" matched so many stock
// rows that the supplier and the order with that word were never listed.
test('by kind, a kind with many matches does not hide the others', () => {
  const many = {
    items: [{ itemId: 'ITEM-1', sku: 'CAKE-1', itemName: 'Cake stand 1' }],
    inventoryItems: Array.from({ length: 40 }, (_, index) => ({ sku: `CAKE-${index + 1}`, itemName: `Cake stand ${index + 1}` })),
    suppliers: [{ id: 'SUP-1', supplierCode: 'SUP-CAKE', supplierName: 'Cake Tin Works' }],
    purchaseOrders: [{ id: 'PO-1', orderNumber: 'PO-202612-0001', supplierSnapshot: { supplierName: 'Cake Tin Works' } }],
  }
  const { results, more } = searchRuntimeByKind(many, 'cake', { perKind: 5 })
  const count = (type) => results.filter((result) => result.type === type).length
  assert.deepEqual([count('item'), count('supplier'), count('purchase_order'), count('inventory_item')], [1, 1, 1, 5])
  assert.deepEqual(more, ['inventory_item'])
  // A stock row whose item is listed says nothing new.
  assert.equal(results.some((result) => result.type === 'inventory_item' && result.code === 'CAKE-1'), false)
  assert.deepEqual(searchRuntimeByKind(many, '  '), { results: [], more: [] })
})

test('by kind, a record named by the words comes before one that only mentions them, and the newest document first', () => {
  const { results } = searchRuntimeByKind({
    items: [{ itemId: 'ITEM-1', sku: '21108', itemName: 'Fairy Cake Flannel' }, { itemId: 'ITEM-2', sku: '30001', itemName: 'Apron', category: 'cake shop' }],
    salesOrders: ['0362', '0425', '0384'].map((n) => ({ salesOrderId: `SO-${n}-X`, number: `SO-202611-${n}`, customerName: 'Corner Shop', itemName: 'Fairy Cake Flannel' })),
  }, 'cake')
  assert.deepEqual(results.filter((result) => result.type === 'item').map((result) => [result.label, result.score]), [['Fairy Cake Flannel', 82], ['Apron', 72]])
  assert.deepEqual(results.filter((result) => result.type === 'sales_order').map((result) => result.number), ['SO-202611-0425', 'SO-202611-0384', 'SO-202611-0362'])
})
