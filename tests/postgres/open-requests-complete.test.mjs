import test from 'node:test'
import assert from 'node:assert/strict'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbProcurementRuntimeRepository } from '../../server/repositories/db-procurement-runtime-repository.mjs'
import { buildTodayWork } from '../../server/domain/today-work.mjs'

// The read context holds the 500 purchase requests and RFQs changed last. A
// request nobody touched while 500 others moved on was not among them, so the
// one that waited longest for its approval was the one Today did not show.
const tenantId = 'tenant-open-requests'
const other = 'tenant-open-requests-other'
const old = new Date('2026-01-05T12:00:00Z')
const range = (count) => Array.from({ length: count }, (_, index) => String(index + 1).padStart(4, '0'))

test('an open request or RFQ is read however long ago it changed', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run with scripts/run-postgres-test-files.mjs')
  const prisma = await createPrismaClient(process.env)
  try {
    for (const id of [tenantId, other]) await prisma.tenant.create({ data: { id, name: id } })
    await prisma.purchaseRequest.createMany({ data: [
      ...range(500).map((n) => ({ id: `ORQ-PR-${n}`, tenantId, status: 'converted', currency: 'USD' })),
      { id: 'ORQ-PR-WAITING', tenantId, number: 'PR-202601-0001', status: 'submitted', currency: 'USD', updatedAt: old },
      { id: 'ORQ-PR-DONE', tenantId, status: 'rejected', currency: 'USD', updatedAt: old },
      { id: 'ORQ-PR-ELSEWHERE', tenantId: other, status: 'submitted', currency: 'USD', updatedAt: old },
    ] })
    await prisma.purchaseRequestLine.create({ data: { id: 'ORQ-PR-WAITING-L1', purchaseRequestId: 'ORQ-PR-WAITING', sku: 'SKU-1', itemName: 'Item 1', quantity: '3.0000', unit: 'EA' } })
    await prisma.rfq.createMany({ data: [
      ...range(500).map((n) => ({ id: `ORQ-RFQ-${n}`, tenantId, title: `RFQ ${n}`, status: 'closed', currency: 'USD' })),
      { id: 'ORQ-RFQ-OPEN', tenantId, title: 'Old and open', status: 'collecting_quotes', currency: 'USD', updatedAt: old },
      { id: 'ORQ-RFQ-DONE', tenantId, title: 'Old and cancelled', status: 'cancelled', currency: 'USD', updatedAt: old },
    ] })

    const cuts = []
    const read = await createDbProcurementRuntimeRepository({ prisma }).snapshot({ tenantId, onTruncated: (entry) => cuts.push(entry) })
    assert.equal(read.purchaseRequests.length, 501)
    assert.equal(read.rfqs.length, 501)
    const waiting = read.purchaseRequests.at(-1)
    assert.equal(waiting.id, 'ORQ-PR-WAITING')
    assert.equal(waiting.lines[0].sku, 'SKU-1')
    assert.equal(read.rfqs.at(-1).id, 'ORQ-RFQ-OPEN')
    // What is left out is finished, and the reader is told so.
    assert.deepEqual(cuts.sort((a, b) => a.subject.localeCompare(b.subject)), [
      { subject: 'purchase_requests', limit: 500, openComplete: true },
      { subject: 'rfqs', limit: 500, openComplete: true },
    ])
    const work = buildTodayWork(read)
    assert.ok(JSON.stringify(work).includes('PR-202601-0001'))
  } finally {
    await prisma.$disconnect()
  }
})
