import test from 'node:test'
import assert from 'node:assert/strict'
import { RECENT_LIMIT, longEnough, pageMatches, readRecents, withRecent } from '../../src/components/search/searchEntries.ts'

// What the search panel lists besides the server's records.
const page = (id, label, words, section = 'Purchasing') => ({ id, path: `/app/${id}`, label, section, words })
const pages = [
  page('orders', 'Purchase orders', 'Purchase orders 采购订单'),
  page('order-changes', 'Order changes', 'Order changes 订单变更'),
  page('open-orders', 'Open purchase orders', 'Open purchase orders 未完成采购订单'),
  page('items', 'Items', 'Items 物料', 'Master data'),
]
const ids = (query) => pageMatches(pages, query).map((match) => match.id)

test('a page is found by any of its words in either language, the closest name first', () => {
  assert.deepEqual(ids('purchase orders'), ['orders', 'open-orders'])
  assert.deepEqual(ids('orders open'), ['open-orders'])
  assert.deepEqual(ids('采购订单'), ['orders', 'open-orders'])
  assert.deepEqual(ids('items'), ['items'])
  assert.deepEqual(ids('invoice'), [])
})

test('one Chinese character is enough to search for, one letter is not', () => {
  assert.equal(longEnough('p'), false)
  assert.equal(longEnough(' po '), true)
  assert.equal(longEnough('料'), true)
  assert.deepEqual(ids('o'), [])
  assert.deepEqual(ids('料'), ['items'])
})

test('the record opened last goes first, once, and the list stays short', () => {
  const record = (n) => ({ path: `/app/procurement/orders/PO-${n}`, label: `PO-${n}`, routeId: 'procurement:order-detail' })
  let list = []
  for (let n = 1; n <= RECENT_LIMIT + 3; n += 1) list = withRecent(list, record(n))
  assert.equal(list.length, RECENT_LIMIT)
  assert.equal(list[0].label, `PO-${RECENT_LIMIT + 3}`)
  list = withRecent(list, record(RECENT_LIMIT))
  assert.equal(list.length, RECENT_LIMIT)
  assert.equal(list.filter((entry) => entry.label === `PO-${RECENT_LIMIT}`).length, 1)
})

test('a damaged or foreign list of recent records is read as far as it makes sense', () => {
  assert.deepEqual(readRecents(null), [])
  assert.deepEqual(readRecents('{'), [])
  assert.deepEqual(readRecents('{"path":"/app/x"}'), [])
  assert.deepEqual(readRecents(JSON.stringify([
    { path: 'https://elsewhere.example', label: 'x', routeId: 'a' },
    { path: '/app/procurement/orders/1', label: '', routeId: 'a' },
    { path: '/app/procurement/orders/1', label: 'PO-1', routeId: 'a', more: 1 },
    null,
  ])), [{ path: '/app/procurement/orders/1', label: 'PO-1', routeId: 'a' }])
})
