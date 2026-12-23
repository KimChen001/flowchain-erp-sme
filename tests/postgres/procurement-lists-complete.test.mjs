import test from 'node:test'
import assert from 'node:assert/strict'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbProcurementReadRepository } from '../../server/repositories/db-procurement-read-repository.mjs'

// The purchase request, RFQ and purchase order pages got the 500 documents
// created last and did not say so. Importing a year of past orders creates
// them all today, which pushed the orders still open off the page.
const tenantId = 'tenant-procurement-lists'
const other = 'tenant-procurement-lists-other'
const before = new Date('2026-11-02T12:00:00Z')
const range = (count) => Array.from({ length: count }, (_, index) => String(index + 1).padStart(4, '0'))

test('the purchasing lists hold every document, and read only the ones asked for', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run with scripts/run-postgres-test-files.mjs')
  const prisma = await createPrismaClient(process.env)
  try {
    for (const id of [tenantId, other]) await prisma.tenant.create({ data: { id, name: id } })
    await prisma.purchaseOrder.createMany({ data: [
      ...range(501).map((n) => ({ id: `PL-PO-${n}`, tenantId, status: 'closed', currency: 'USD', amount: '10.0000' })),
      { id: 'PL-PO-OPEN', tenantId, number: 'PO-202611-0002', status: 'issued', currency: 'USD', amount: '10.0000', sourceRequestId: 'PL-PR-OPEN', sourceRfqId: 'PL-RFQ-OPEN', createdAt: before },
      { id: 'PL-PO-ELSEWHERE', tenantId: other, number: 'PO-202611-0009', status: 'issued', currency: 'USD', amount: '10.0000', createdAt: before },
    ] })
    await prisma.purchaseRequest.createMany({ data: [
      ...range(501).map((n) => ({ id: `PL-PR-${n}`, tenantId, status: 'rejected', currency: 'USD' })),
      { id: 'PL-PR-OPEN', tenantId, number: 'PR-202611-0003', status: 'submitted', currency: 'USD', linkedRfqId: 'PL-RFQ-OPEN', linkedPoId: 'PL-PO-OPEN', createdAt: before },
    ] })
    await prisma.rfq.createMany({ data: [
      ...range(501).map((n) => ({ id: `PL-RFQ-${n}`, tenantId, title: `RFQ ${n}`, status: 'closed', currency: 'USD' })),
      { id: 'PL-RFQ-OPEN', tenantId, number: 'RFQ-202611-0004', title: 'Old and open', status: 'open', currency: 'USD', sourceRequestId: 'PL-PR-OPEN', linkedPoId: 'PL-PO-ELSEWHERE', createdAt: before },
    ] })
    await prisma.receivingDocument.create({ data: { id: 'PL-GRN-1', tenantId, documentNumber: 'GRN-202611-0001', poId: 'PL-PO-OPEN', currency: 'USD' } })

    const repository = createDbProcurementReadRepository({ prisma, env: process.env })
    const list = async (collection) => {
      const snapshot = await repository.snapshot({ tenantId, only: [collection] })
      for (const [key, rows] of Object.entries(snapshot)) if (key !== collection) assert.deepEqual(rows, [], `${collection} leaves ${key} unread`)
      return snapshot[collection]
    }
    const orders = await list('purchaseOrders')
    assert.equal(orders.length, 502)
    const order = orders.at(-1)
    assert.equal(order.number, 'PO-202611-0002')
    // References keep their numbers though those documents were not read.
    assert.deepEqual([order.prNumber, order.rfqNumber], ['PR-202611-0003', 'RFQ-202611-0004'])
    const requests = await list('purchaseRequests')
    assert.equal(requests.length, 502)
    assert.deepEqual([requests.at(-1).number, requests.at(-1).rfqNumber, requests.at(-1).poNumber], ['PR-202611-0003', 'RFQ-202611-0004', 'PO-202611-0002'])
    const rfqs = await list('rfqs')
    assert.equal(rfqs.length, 502)
    assert.equal(rfqs.at(-1).prNumber, 'PR-202611-0003')
    // A number is only looked up in the reader's own workspace.
    assert.equal(rfqs.at(-1).poNumber, undefined)
    assert.equal((await list('receivingDocs'))[0].poNumber, 'PO-202611-0002')

    // Without only, every collection is read, as the document search needs.
    const all = await repository.snapshot({ tenantId })
    assert.deepEqual([all.purchaseOrders.length, all.purchaseRequests.length, all.rfqs.length, all.receivingDocs.length], [502, 502, 502, 1])
  } finally {
    await prisma.$disconnect()
  }
})
