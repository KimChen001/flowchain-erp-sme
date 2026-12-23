import test from 'node:test'
import assert from 'node:assert/strict'
import { createDbInventoryReadRepository } from '../repositories/db-inventory-read-repository.mjs'
import { createDbProcurementReadRepository, mapPurchaseOrder, mapPurchaseRequest, mapRfq } from '../repositories/db-procurement-read-repository.mjs'
import { createDbProcurementRuntimeRepository } from '../repositories/db-procurement-runtime-repository.mjs'
import { loadAiSkillContext } from './ai-skill-context.mjs'
import { readAiSkillFacts, readAiSkillSupplierIssueFacts } from './ai-skill-readers.mjs'
import { aiSkillScenario } from './test-fixtures/ai-skill-scenario.mjs'
import { readClientTimezone } from './tenant-timezone.mjs'

// A document made at 8:11 PM on Dec 22 in New York is 01:11 UTC on Dec 23. It
// showed Dec 23 on the PO, request, RFQ, receipt and invoice pages, and the
// assistant left a delivery that arrived then out of the last days' receipts.
const env = { FLOWCHAIN_PERSISTENCE_MODE: 'database', DATABASE_URL: 'postgresql://user:pass@localhost:5432/flowchain' }
const tenantId = 'tenant-a'
const evening = new Date('2026-12-23T01:11:00.000Z')
// Date-only fields, as they are stored: never moved by the timezone.
const midnight = new Date('2026-12-30T00:00:00.000Z')
const noon = new Date('2026-12-30T12:00:00.000Z')
const stamps = { createdAt: evening, updatedAt: evening }

const rows = {
  purchaseRequest: [{ id: 'PR-1', tenantId, status: 'approved', requiredDate: midnight, ...stamps, lines: [] }],
  rfq: [{ id: 'RFQ-1', tenantId, status: 'draft', dueDate: noon, ...stamps, lines: [] }],
  purchaseOrder: [{ id: 'PO-1', tenantId, status: 'issued', expectedDate: noon, orderDate: midnight, ...stamps, lines: [{ id: 'L1', sku: 'A1', orderedQuantity: 5, receivedQuantity: 5 }] }],
  receivingDocument: [{ id: 'GRN-1', tenantId, poId: 'PO-1', status: 'received', postingStatus: 'posted', arrivedAt: evening, postedAt: evening, ...stamps, lines: [{ id: 'G1', sku: 'A1', acceptedQty: 5, rejectedQty: 0 }] }],
  supplierInvoice: [{ id: 'INV-1', tenantId, relatedPoId: 'PO-1', invoiceDate: midnight, dueDate: noon, status: 'pending', ...stamps, lines: [], matchExceptions: [] }],
  item: [{ id: 'ITEM-2', tenantId, sku: 'B1', name: 'Valve', ...stamps }],
  inventoryBalance: [{ id: 'B1', tenantId, sku: 'A1', warehouseId: 'WH-1', onHandQuantity: 5, availableQuantity: 5, ...stamps }],
  inventorySerial: [{ id: 'S1', tenantId, sku: 'A1', warehouseId: 'WH-1', ...stamps }],
  inventoryLot: [{ id: 'LOT-1', tenantId, sku: 'A1', warehouseId: 'WH-1', quantity: 5, expiryDate: midnight, ...stamps }],
  inventoryMovement: [{ id: 'M1', tenantId, sku: 'A1', warehouseId: 'WH-1', movementType: 'receipt', movementDate: evening, quantityIn: 5, ...stamps }],
}
const workspace = (timezone) => new Proxy({
  tenant: { findUnique: async ({ where }) => (where.id === tenantId ? { timezone } : null) },
}, {
  get: (target, model) => {
    if (model === 'then') return undefined
    const records = rows[model] || []
    return target[model] || { findMany: async () => records, findFirst: async () => records[0] || null }
  },
})

const DAYS = { 'America/New_York': '2026-12-22', 'Asia/Shanghai': '2026-12-23', 'Europe/London': '2026-12-23' }

test('procurement lists show the workspace day a document was made, arrived or was posted', async () => {
  for (const [timezone, day] of Object.entries(DAYS)) {
    const repository = createDbProcurementReadRepository({ env, prisma: workspace(timezone) })
    const { purchaseRequests, rfqs, purchaseOrders, receivingDocs, supplierInvoices } = await repository.snapshot({ tenantId })
    for (const row of [purchaseRequests[0], rfqs[0], purchaseOrders[0], receivingDocs[0], supplierInvoices[0]]) {
      assert.deepEqual([row.createdAt, row.updatedAt], [day, day], `${timezone} ${row.id}`)
    }
    assert.equal(purchaseOrders[0].created, day)
    assert.equal(receivingDocs[0].arrived, day)
    assert.equal(receivingDocs[0].postedAt, day)
    assert.equal(supplierInvoices[0].receivedDate, day)
    // The dates people wrote stay the dates they wrote.
    assert.equal(purchaseRequests[0].requiredDate, '2026-12-30')
    assert.equal(rfqs[0].due, '2026-12-30')
    assert.equal(purchaseOrders[0].eta, '2026-12-30')
    assert.equal(purchaseOrders[0].orderDate, '2026-12-30')
    assert.equal(supplierInvoices[0].invoiceDate, '2026-12-30')
    assert.equal(supplierInvoices[0].dueDate, '2026-12-30')
  }
})

test('one document and one order page show the same day as the lists', async () => {
  const repository = createDbProcurementReadRepository({ env, prisma: workspace('America/New_York') })
  for (const [type, id] of [['pr', 'PR-1'], ['rfq', 'RFQ-1'], ['po', 'PO-1'], ['grn', 'GRN-1'], ['invoice', 'INV-1']]) {
    const document = await repository.getDocument(type, id, { tenantId })
    assert.equal(JSON.stringify(document).includes('2026-12-23"'), false, type)
  }
  const page = await repository.purchaseOrderWorkbench({ tenantId, id: 'PO-1' })
  assert.equal(page.purchaseOrders[0].created, '2026-12-22')
  assert.equal(page.receivingDocs[0].arrived, '2026-12-22')
  assert.equal(page.supplierInvoices[0].receivedDate, '2026-12-22')
})

test('the shared read keeps the instant and dates requests and RFQs by the workspace day', async () => {
  const { purchaseRequests, rfqs, purchaseOrders } = await createDbProcurementRuntimeRepository({ env, prisma: workspace('America/New_York') }).snapshot({ tenantId })
  assert.equal(purchaseRequests[0].createdAt, '2026-12-22')
  assert.equal(purchaseRequests[0].updatedAtInstant, evening.toISOString())
  assert.equal(rfqs[0].createdAt, '2026-12-22')
  assert.equal(purchaseOrders[0].createdAt, evening.toISOString())
})

test('stock records show the workspace day they moved or changed; a lot keeps its expiry date', async () => {
  const repository = createDbInventoryReadRepository({ env, prisma: workspace('America/New_York') })
  const items = await repository.listItems({ tenantId })
  assert.deepEqual(items.map((item) => item.updatedAt), items.map(() => '2026-12-22'))
  assert.equal((await repository.listMovements({ tenantId }))[0].date, '2026-12-22')
  assert.equal((await repository.listSerials({ tenantId }))[0].updatedAt, '2026-12-22')
  assert.equal((await repository.listLots({ tenantId }))[0].expiryDate, '2026-12-30')
})

test('the assistant counts a delivery of this evening as arrived today', async () => {
  // 9:30 PM on Sep 29 in New York; GRN-002 arrived an hour earlier.
  const scenario = aiSkillScenario()
  scenario.ctx.aiSkillNow = new Date('2026-09-30T01:30:00Z')
  scenario.data.receipts.find((row) => row.id === 'GRN-002').arrivedAt = '2026-09-30T00:30:00.000Z'
  const context = await loadAiSkillContext(scenario.ctx)
  assert.equal((await readAiSkillSupplierIssueFacts(context)).receipts.recent.find((row) => row.id === 'GRN-002')?.arrivedDay, '2026-09-29')
  const facts = await readAiSkillFacts(context)
  assert.equal(facts.receipts.recent.find((row) => row.id === 'GRN-002')?.arrivedDay, '2026-09-29')
  assert.equal(facts.receipts.byPo['PO-002'].find((row) => row.id === 'GRN-002')?.arrivedDay, '2026-09-29')
})

test('without a workspace timezone the default is used, also when a mapper is called with an index', async () => {
  assert.equal(await readClientTimezone({}, tenantId), 'America/New_York')
  assert.equal(await readClientTimezone(workspace(''), tenantId), 'America/New_York')
  assert.equal(await readClientTimezone(workspace('Asia/Shanghai'), tenantId), 'Asia/Shanghai')
  assert.equal([rows.purchaseOrder[0]].map(mapPurchaseOrder)[0].created, '2026-12-22')
  assert.equal(mapPurchaseRequest(rows.purchaseRequest[0]).createdAt, '2026-12-22')
  assert.equal(mapRfq(rows.rfq[0]).createdAt, '2026-12-22')
})
