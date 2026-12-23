import test from 'node:test'
import assert from 'node:assert/strict'
import { MASTER_DATA_LIST_LIMIT } from '../repositories/db-master-data-repository.mjs'
import { searchRuntimeBusinessContext } from '../domain/runtime-business-search.mjs'
import { SEARCH_DOCUMENTS_MAX, withSearchMatches } from './business-search-matches.mjs'

const listed = { id: 'SO-NEW', salesOrderId: 'SO-NEW', orderNumber: 'SO-202612-0001', customerName: 'Harbor Foods' }
const old = { id: 'SO-OLD', salesOrderId: 'SO-OLD', orderNumber: 'SO-202603-0226', customerName: 'Redwood Retail' }

function repositories(asked) {
  const say = (name, rows) => async (filters) => { asked.push([name, filters]); return rows }
  return {
    masterData: { listManagedItems: say('items', [{ id: 'ITEM-1', sku: 'A-1', name: 'Pump' }]), listSuppliers: say('suppliers', []), listCustomers: say('customers', [{ id: 'CUST-9', code: 'ZED', name: 'Zed Stores' }]) },
    salesOrders: { listOrders: say('sales_orders', [listed, old]) },
    procurementRuntime: { searchRequestsAndRfqs: say('requests', { purchaseRequests: [{ id: 'PR-OLD', number: 'PR-202603-0001' }], rfqs: [] }) },
  }
}

test('a search reads the records outside the lists that were cut, and only those', async () => {
  const asked = []
  const context = { salesOrders: [listed], customers: [], items: [], suppliers: [], purchaseRequests: [], rfqs: [], truncatedSubjects: [{ subject: 'sales_orders', limit: 500 }, { subject: 'customers', limit: 200 }] }
  const found = await withSearchMatches(context, ' SO 202603 0226 ', { repositories: repositories(asked), tenantId: 'tenant-a' })
  assert.deepEqual(found.salesOrders.map((row) => row.id), ['SO-NEW', 'SO-OLD'])
  assert.deepEqual(asked, [
    ['customers', { tenantId: 'tenant-a', limit: MASTER_DATA_LIST_LIMIT }],
    ['sales_orders', { tenantId: 'tenant-a', q: 'SO 202603 0226', limit: SEARCH_DOCUMENTS_MAX }],
    ['sales_orders', { tenantId: 'tenant-a', q: 'SO-202603-0226', limit: SEARCH_DOCUMENTS_MAX }],
  ])
  assert.deepEqual(searchRuntimeBusinessContext(found, 'SO 202603 0226').map((row) => row.number), ['SO-202603-0226'])
  assert.deepEqual(searchRuntimeBusinessContext(found, 'zed').map((row) => row.entityId), ['CUST-9'])
  // The context itself is left as it was.
  assert.equal(context.salesOrders.length, 1)
})

test('nothing more is read when every record is listed, or there is nothing to search for', async () => {
  const asked = []
  const whole = { salesOrders: [listed], truncatedSubjects: [] }
  assert.equal(await withSearchMatches(whole, 'SO', { repositories: repositories(asked), tenantId: 'tenant-a' }), whole)
  const cut = { salesOrders: [listed], truncatedSubjects: [{ subject: 'sales_orders', limit: 1 }] }
  assert.equal(await withSearchMatches(cut, '  ', { repositories: repositories(asked), tenantId: 'tenant-a' }), cut)
  assert.equal(await withSearchMatches(cut, 'SO', { repositories: repositories(asked) }), cut)
  assert.deepEqual(asked, [])
})
