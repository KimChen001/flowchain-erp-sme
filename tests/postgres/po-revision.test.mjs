import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { previewOrderChange } from '../../server/domain/order-change-preview.mjs'
import { buildSupplierMatchPlan } from '../../server/domain/operational-finance-policy.mjs'
import { createDbProcurementCommandService } from '../../server/domain/procurement-db-command-service.mjs'
import { createReceivingDraftCommandService } from '../../server/domain/receiving-draft-command-service.mjs'
import { createReceivingPostingCommandService } from '../../server/domain/receiving-posting-command-service.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'

// Changing an issued order: what lowers it applies at once, what raises it
// waits while the warehouse goes on receiving against the order as it is,
// and goods keep the price they were received at.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/po-revision.test.mjs

const tenantId = 'tenant-po-revision'
const expectError = async (promise, code) => {
  await assert.rejects(promise, (error) => { assert.equal(error.code, code, error.message); return true })
}

test('an issued order changes through numbered revisions', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(process.env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    for (const id of ['RV-WH', 'RV-EAST']) await prisma.warehouse.create({ data: { id, tenantId, code: id, name: id, status: 'active' } })
    for (const [id, role] of [['rv-admin', 'admin'], ['rv-manager', 'manager'], ['rv-buyer', 'buyer']]) await prisma.user.create({ data: { id, tenantId, email: `${id}@po-revision.invalid`, name: id, role } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: 'rv-admin' })
    for (const id of ['RV-A', 'RV-B', 'RV-C']) await prisma.item.create({ data: { id, tenantId, sku: id, name: id, unit: 'EA' } })
    await prisma.supplier.create({ data: { id: 'RV-SUP', tenantId, code: 'RV-SUP', name: 'Harbor Supply', status: 'active' } })
    const poLine = (id, itemId) => ({ id, itemId, sku: itemId, itemName: itemId, orderedQuantity: '10', receivedQuantity: '0', unit: 'EA', unitPrice: '5', amount: '50', metadata: { promisedDate: '2027-01-10', targetWarehouseId: 'RV-WH' } })
    await prisma.purchaseOrder.create({ data: { id: 'RV-PO', tenantId, status: 'approved', receivingBaseStatus: 'approved', supplierId: 'RV-SUP', supplierName: 'Harbor Supply', currency: 'USD', amount: '100', expectedDate: new Date('2027-01-10T12:00:00Z'), metadata: { targetWarehouseId: 'RV-WH' }, lines: { create: [poLine('RV-L1', 'RV-A'), poLine('RV-L2', 'RV-B')] } } })
    const signedIn = (userId, role) => ({ identity: { authenticated: true, tenantId, userId, role, source: 'signed-session' } })
    const [admin, manager, buyer] = [signedIn('rv-admin', 'admin'), signedIn('rv-manager', 'manager'), signedIn('rv-buyer', 'buyer')]
    const orders = createDbProcurementCommandService({ prisma, env: process.env })
    const drafts = createReceivingDraftCommandService({ prisma })
    const posting = createReceivingPostingCommandService({ prisma })
    const read = () => prisma.purchaseOrder.findUnique({ where: { id: 'RV-PO' }, include: { lines: { orderBy: { id: 'asc' } }, revisions: { orderBy: { requestedAt: 'asc' } } } })
    let key = 0
    const command = async (extra = {}) => ({ expectedVersion: (await read()).version, idempotencyKey: `rv-${++key}`, reason: 'Demand changed', ...extra })
    const revise = async (input, who = buyer) => orders.revisePurchaseOrder('RV-PO', await command(input), who)
    const receive = async (id, lineId, quantity) => {
      const draft = await drafts.createDraft({ poId: 'RV-PO', warehouseId: 'RV-EAST', idempotencyKey: id, lines: [{ purchaseOrderLineId: lineId, acceptedQuantity: quantity, location: 'A-01' }] }, admin)
      await drafts.submitDraft(draft.entityId, { expectedVersion: draft.receivingDocument.version, idempotencyKey: `${id}-submit` }, admin)
      await posting.postReceiving({ receivingDocumentId: draft.entityId, idempotencyKey: `${id}-post` }, admin)
      return draft.entityId
    }

    // Before it is issued: the warehouse and a lower price apply at once.
    await expectError(revise({ warehouseId: 'RV-EAST', reason: '' }), 'PO_ACTION_REASON_REQUIRED')
    const first = await revise({ warehouseId: 'RV-EAST', lines: [{ purchaseOrderLineId: 'RV-L2', unitPrice: '4' }] })
    assert.deepEqual([first.revisionStatus, first.revisionNumber, first.status], ['applied', 1, 'approved'])
    let row = await read()
    assert.deepEqual([row.amount.toString(), row.metadata.targetWarehouseId, row.metadata.revisionNumber, row.metadata.revisionSent, row.lines[0].metadata.targetWarehouseId], ['90', 'RV-EAST', 1, false, 'RV-EAST'])
    await expectError(orders.markPurchaseOrderRevisionSent('RV-PO', await command(), buyer), 'PURCHASE_ORDER_NOT_ISSUED')
    // Issuing sends the order as it is, the change with it.
    await orders.issuePurchaseOrder('RV-PO', await command(), buyer)
    row = await read()
    assert.deepEqual([row.status, row.metadata.revisionSent, Boolean(row.revisions[0].sentAt)], ['issued', true, true])

    // What the assistant offers for the same words is what the save asks for, and nothing is written yet.
    const offered = await previewOrderChange(prisma, { tenantId, order: 'RV-PO', lines: [{ sku: 'rv-a', quantity: 12 }, { sku: 'RV-C', quantity: 3, unitPrice: 2 }] })
    assert.deepEqual([offered.approval, offered.lines.map((line) => [line.lineId, line.itemId, line.quantity])], [true, [['RV-L1', null, { from: '10.0000', to: '12.0000' }], [null, 'RV-C', { from: null, to: '3.0000' }]]])
    assert.deepEqual([(await read()).version, (await read()).revisions.length], [row.version, 1])
    // A higher quantity and a new line wait; the order stays as it was.
    const asked = await revise({ lines: [{ purchaseOrderLineId: 'RV-L1', quantity: '12' }], addedLines: [{ itemId: 'RV-C', quantity: '3', unitPrice: '2', promisedDate: '2027-01-05' }] })
    assert.deepEqual([asked.revisionStatus, asked.revisionNumber], ['pending', null])
    row = await read()
    assert.deepEqual([row.amount.toString(), row.lines.length, row.lines[0].orderedQuantity.toString(), row.metadata.pendingRevision.lineIds], ['90', 2, '10', ['RV-L1']])
    await expectError(revise({ lines: [{ purchaseOrderLineId: 'RV-L2', quantity: '9' }] }), 'PURCHASE_ORDER_REVISION_PENDING')
    await expectError(orders.closePurchaseOrder('RV-PO', await command(), admin), 'PURCHASE_ORDER_REVISION_PENDING')
    await expectError(orders.closePurchaseOrderLine('RV-PO', await command({ purchaseOrderLineId: 'RV-L1' }), admin), 'PURCHASE_ORDER_REVISION_PENDING')
    // The database itself holds one waiting change per order.
    await assert.rejects(prisma.purchaseOrderRevision.create({ data: { id: 'second-pending', tenantId, purchaseOrderId: 'RV-PO', status: 'pending', reason: 'x', changes: {}, approvalRequired: true } }))
    // The warehouse goes on receiving, up to the order in force only.
    await expectError(drafts.createDraft({ poId: 'RV-PO', warehouseId: 'RV-EAST', idempotencyKey: 'rv-over', lines: [{ purchaseOrderLineId: 'RV-L1', acceptedQuantity: '11', location: 'A-01' }] }, admin), 'RECEIVING_OVER_RECEIPT')
    const receiptId = await receive('rv-grn-1', 'RV-L1', '4')

    // The buyer cannot approve; who asked cannot approve their own.
    await expectError(orders.approvePurchaseOrderRevision('RV-PO', asked.revisionId, await command(), buyer), 'AUTHORIZATION_PERMISSION_DENIED')
    await expectError(orders.withdrawPurchaseOrderRevision('RV-PO', asked.revisionId, await command(), manager), 'PURCHASE_ORDER_REVISION_NOT_YOURS')
    const approval = await command()
    const approved = await orders.approvePurchaseOrderRevision('RV-PO', asked.revisionId, approval, manager)
    assert.deepEqual([approved.revisionStatus, approved.revisionNumber, approved.status], ['applied', 2, 'partially_received'])
    assert.equal((await orders.approvePurchaseOrderRevision('RV-PO', asked.revisionId, approval, manager)).idempotentReplay, true)
    await expectError(orders.rejectPurchaseOrderRevision('RV-PO', asked.revisionId, await command(), manager), 'PURCHASE_ORDER_REVISION_DECIDED')
    row = await read()
    const added = row.lines.find((line) => line.itemId === 'RV-C')
    assert.deepEqual([row.amount.toString(), row.lines.find((line) => line.id === 'RV-L1').orderedQuantity.toString(), row.expectedDate.toISOString().slice(0, 10), added.originalPromisedDate.toISOString().slice(0, 10), row.metadata.pendingRevision], ['106', '12', '2027-01-05', '2027-01-05', undefined])
    assert.deepEqual([row.revisions[1].requestedById, row.revisions[1].decidedById, row.revisions[1].sentAt], ['rv-buyer', 'rv-manager', null])
    await orders.markPurchaseOrderRevisionSent('RV-PO', await command(), buyer)
    await expectError(orders.markPurchaseOrderRevisionSent('RV-PO', await command(), buyer), 'PURCHASE_ORDER_REVISION_ALREADY_SENT')

    // Someone who may approve still cannot approve what they asked for.
    const own = await revise({ lines: [{ purchaseOrderLineId: 'RV-L1', unitPrice: '6' }] }, manager)
    assert.equal(own.revisionStatus, 'pending')
    await expectError(orders.approvePurchaseOrderRevision('RV-PO', own.revisionId, await command(), manager), 'SELF_APPROVAL_BLOCKED')
    await expectError(orders.rejectPurchaseOrderRevision('RV-PO', own.revisionId, await command({ reason: '' }), admin), 'PO_ACTION_REASON_REQUIRED')
    await orders.rejectPurchaseOrderRevision('RV-PO', own.revisionId, await command({ reason: 'Ask the supplier again' }), admin)
    const withdrawn = await revise({ lines: [{ purchaseOrderLineId: 'RV-L1', unitPrice: '6' }] })
    await orders.withdrawPurchaseOrderRevision('RV-PO', withdrawn.revisionId, await command({ reason: '' }), buyer)
    row = await read()
    assert.deepEqual(row.revisions.map((revision) => [revision.status, revision.number]), [['applied', 1], ['applied', 2], ['rejected', null], ['withdrawn', null]])
    assert.equal(row.amount.toString(), '106')

    // A lower price now: the 4 already received were bought at 5.
    const cheaper = await revise({ lines: [{ purchaseOrderLineId: 'RV-L1', unitPrice: '4.5' }] })
    assert.equal(cheaper.revisionNumber, 3)
    const receivingLine = await prisma.receivingLine.findFirst({ where: { receivingDocumentId: receiptId } })
    await prisma.supplierInvoice.create({ data: { id: 'RV-INV', tenantId, invoiceNumber: 'RV-INV', supplierId: 'RV-SUP', supplierName: 'Harbor Supply', relatedPoId: 'RV-PO', relatedGrnId: receiptId, status: 'submitted', currency: 'USD', amount: '20', totalAmount: '20', lines: { create: [{ id: 'RV-INV-1', lineNumber: 1, purchaseOrderLineId: 'RV-L1', receivingLineId: receivingLine.id, itemId: 'RV-A', sku: 'RV-A', itemName: 'RV-A', quantity: '4', unit: 'EA', unitPrice: '5', lineAmount: '20', amount: '20' }] } } })
    const match = await buildSupplierMatchPlan({ prisma, tenantId, invoiceId: 'RV-INV' })
    assert.deepEqual([match.lines[0].poUnitPrice, match.lines[0].priceVariance, match.exceptions.length], ['5.0000', '0.0000', 0], JSON.stringify(match.blockingIssues))
    // Invoiced now: its price stays, and its quantity stays at 4 or more.
    await expectError(revise({ lines: [{ purchaseOrderLineId: 'RV-L1', unitPrice: '4' }] }), 'PURCHASE_ORDER_PRICE_INVOICED')

    // A line taken off leaves the order's reads, not its history; its promise
    // was revised before, which the database would not let a delete lose.
    await orders.revisePromisedDates('RV-PO', await command({ lines: [{ purchaseOrderLineId: 'RV-L2', promisedDate: '2027-01-20' }] }), buyer)
    await revise({ lines: [{ purchaseOrderLineId: 'RV-L2', remove: true }] })
    const detail = await orders.readPurchaseOrder('RV-PO', buyer)
    assert.deepEqual(detail.lines.map((line) => line.sku), ['RV-A', 'RV-C'], 'a line added later comes after the ones the order started with')
    assert.deepEqual([detail.promiseRevisions.length, detail.revisions.at(-1).changes.removed[0].sku, detail.revisions.at(-1).requestedByName, detail.totalAmount], [0, 'RV-B', 'rv-buyer', '60.0000'])
    assert.equal((await orders.readPurchaseOrder('RV-PO', buyer, { includePrices: false })).revisions.at(-1).changes.removed[0].unitPrice, null)
    // Down to what arrived, and nothing else to come: the order is received.
    const last = await revise({ lines: [{ purchaseOrderLineId: 'RV-L1', quantity: '4' }, { purchaseOrderLineId: added.id, remove: true }] })
    assert.equal(last.status, 'fully_received')
    await expectError(revise({ lines: [{ purchaseOrderLineId: 'RV-L1', quantity: '5' }] }), 'PURCHASE_ORDER_WORKFLOW_CONFLICT')

    // History stays as it was written.
    const [revision] = (await read()).revisions
    for (const data of [{ reason: 'rewritten' }, { number: 9 }, { sentAt: new Date() }]) await assert.rejects(prisma.purchaseOrderRevision.update({ where: { id: revision.id }, data }))
    await assert.rejects(prisma.purchaseOrderRevision.delete({ where: { id: revision.id } }))
    const audits = await prisma.auditLog.findMany({ where: { tenantId, entityId: 'RV-PO', action: { startsWith: 'purchase_order_change' } }, orderBy: { createdAt: 'asc' } })
    assert.deepEqual(audits.map((audit) => audit.action.replace('purchase_order_change_', '')), ['requested', 'approved', 'requested', 'rejected', 'requested', 'withdrawn'])
  } finally {
    await prisma.$disconnect()
  }
})
