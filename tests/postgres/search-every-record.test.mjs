import test from 'node:test'
import assert from 'node:assert/strict'
import { createPrismaClient, disconnectPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDatabaseRepositoryRegistry } from '../../server/repositories/adapter-registry.mjs'
import { handleSearchRoute } from '../../server/routes/search.routes.mjs'
import { reportReadAccessFor } from '../../server/domain/report-read-access.mjs'
import { permissionCodes } from '../../server/auth/permission-catalog.mjs'

// The search read the first 200 items, suppliers and customers and the latest
// 500 documents, so in a larger workspace it did not find the others.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/search-every-record.test.mjs
const tenantId = 'tenant-search-every-record'
const range = (count) => Array.from({ length: count }, (_, index) => String(index + 1).padStart(4, '0'))

test('the search finds records past the lists the pages read', async () => {
  const prisma = await createPrismaClient(process.env)
  try {
    const old = new Date('2025-01-01T00:00:00Z')
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId } })
    await prisma.item.createMany({ data: range(201).map((n) => ({ id: `ITEM-${n}`, tenantId, sku: `SKU-${n}`, name: n === '0201' ? 'Zinc washer' : `Item ${n}`, unit: 'EA' })) })
    await prisma.supplier.createMany({ data: range(201).map((n) => ({ id: `SUP-${n}`, tenantId, code: `S-${n}`, name: n === '0201' ? 'Zurich Metals' : `Supplier ${n}` })) })
    await prisma.runtimeRecord.createMany({ data: range(201).map((n) => ({ id: `rr-${n}`, tenantId, namespace: 'master-data.customers', recordKey: `C-${n}`, payload: { id: `CUST-${n}`, code: `C-${n}`, name: n === '0201' ? 'Zephyr Stores' : `Customer ${n}`, status: 'active' } })) })
    await prisma.salesOrder.createMany({ data: range(501).map((n) => ({ id: `so-${n}`, tenantId, orderNumber: `SO-202612-${n}`, customerName: 'Harbor Foods', workflowStatus: 'confirmed', fulfillmentStatus: 'fully_fulfilled', currency: 'USD', ...(n === '0501' ? { orderNumber: 'SO-202501-0007', customerName: 'Old Mill', updatedAt: old } : {}) })) })
    await prisma.purchaseRequest.createMany({ data: range(501).map((n) => ({ id: `pr-${n}`, tenantId, number: `PR-202612-${n}`, status: 'submitted', currency: 'USD', ...(n === '0501' ? { number: 'PR-202501-0007', updatedAt: old } : {}) })) })
    await prisma.rfq.createMany({ data: range(501).map((n) => ({ id: `rfq-${n}`, tenantId, number: `RFQ-202612-${n}`, title: `RFQ ${n}`, currency: 'USD', ...(n === '0501' ? { number: 'RFQ-202501-0007', title: 'Yearly packaging', updatedAt: old } : {}) })) })

    const repositories = createDatabaseRepositoryRegistry({ env: process.env, prisma })
    const search = async (q, without = []) => {
      let answer = null
      const reportReadAccess = reportReadAccessFor({ authenticated: true, complete: true, tenantId, allWarehouses: true, permissionCodes: new Set(permissionCodes.filter((code) => !without.includes(code))) })
      await handleSearchRoute({ req: { method: 'GET' }, res: {}, url: new URL(`http://local/api/search?q=${encodeURIComponent(q)}`), identity: { tenantId }, repositories, reportReadAccess, env: process.env, send: (_res, status, payload) => { answer = { status, payload } } })
      assert.equal(answer.status, 200)
      return answer.payload.results.map((row) => `${row.entityType}:${row.number || row.code || row.label}`)
    }
    assert.deepEqual(await search('SO-202501-0007'), ['sales_order:SO-202501-0007'])
    assert.deepEqual(await search('so 202501 0007'), ['sales_order:SO-202501-0007'])
    assert.deepEqual(await search('old mill'), ['sales_order:SO-202501-0007'])
    assert.deepEqual(await search('PR-202501-0007'), ['purchase_request:PR-202501-0007'])
    assert.deepEqual(await search('yearly packaging'), ['rfq:RFQ-202501-0007'])
    // An item with its stock row, as the search lists any item.
    assert.deepEqual(await search('zinc washers'), ['item:SKU-0201', 'inventory_item:SKU-0201'])
    assert.deepEqual(await search('zurich'), ['supplier:S-0201'])
    assert.deepEqual(await search('zephyr'), ['customer:C-0201'])
    // A listed record is found once, and "%" is searched for as itself.
    assert.deepEqual(await search('SO-202612-0001'), ['sales_order:SO-202612-0001'])
    assert.deepEqual(await search('%'), [])
    // What the reader may not open is not found either.
    assert.deepEqual(await search('SO-202501-0007', ['sales_order.read']), [])
    assert.deepEqual(await search('PR-202501-0007', ['procurement.purchase_request.read']), [])
    await assert.rejects(() => repositories.procurementRuntime.searchRequestsAndRfqs({ q: 'PR' }), { code: 'TENANT_CONTEXT_REQUIRED' })
  } finally {
    await disconnectPrismaClient()
    await prisma.$disconnect()
  }
})
