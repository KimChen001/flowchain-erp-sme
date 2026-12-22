import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createDbProcurementCommandService } from '../../server/domain/procurement-db-command-service.mjs'
import { createReceivingDraftCommandService } from '../../server/domain/receiving-draft-command-service.mjs'
import { createReceivingPostingCommandService } from '../../server/domain/receiving-posting-command-service.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'

// One line of an issued order will not be finished while the others still
// come: its remainder is closed with a reason, nothing more can be received
// on it, and the order is fully received when the other lines are.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/po-line-close.test.mjs

const tenantId = 'tenant-line-close'
const expectError = async (promise, code) => {
  await assert.rejects(promise, (error) => { assert.equal(error.code, code, error.message); return true })
}

test('what is left of one order line is closed and the rest of the order still arrives', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(process.env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    await prisma.warehouse.create({ data: { id: 'LC-WH', tenantId, code: 'LC-WH', name: 'Main', status: 'active' } })
    for (const [id, role] of [['lc-admin', 'admin'], ['lc-buyer', 'buyer']]) await prisma.user.create({ data: { id, tenantId, email: `${id}@line-close.invalid`, name: id, role } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: 'lc-admin' })
    for (const id of ['LC-A', 'LC-B']) await prisma.item.create({ data: { id, tenantId, sku: id, name: id, unit: 'EA' } })
    const poLine = (id, itemId, quantity, promisedDate) => ({ id, itemId, sku: itemId, itemName: itemId, orderedQuantity: quantity, receivedQuantity: '0', unit: 'EA', unitPrice: '10', amount: String(Number(quantity) * 10), metadata: { promisedDate } })
    await prisma.purchaseOrder.create({ data: { id: 'LC-PO', tenantId, status: 'issued', receivingBaseStatus: 'issued', supplierId: 'LC-SUP', supplierName: 'Harbor Supply', currency: 'USD', amount: '150', expectedDate: new Date('2027-01-10T12:00:00Z'), lines: { create: [poLine('LC-L1', 'LC-A', '10', '2027-01-10'), poLine('LC-L2', 'LC-B', '5', '2027-01-20')] } } })
    const signedIn = (userId, role) => ({ identity: { authenticated: true, tenantId, userId, role, source: 'signed-session' } })
    const [admin, buyer] = [signedIn('lc-admin', 'admin'), signedIn('lc-buyer', 'buyer')]
    const orders = createDbProcurementCommandService({ prisma, env: process.env })
    const drafts = createReceivingDraftCommandService({ prisma })
    const posting = createReceivingPostingCommandService({ prisma })
    const read = () => prisma.purchaseOrder.findUnique({ where: { id: 'LC-PO' }, include: { lines: { orderBy: { id: 'asc' } } } })
    let key = 0
    const closeLine = async (purchaseOrderLineId, who = admin, reason = 'Discontinued') => orders.closePurchaseOrderLine('LC-PO', { purchaseOrderLineId, expectedVersion: (await read()).version, idempotencyKey: `lc-${++key}`, reason }, who)
    const receipt = (id, lineId, quantity) => drafts.createDraft({ poId: 'LC-PO', warehouseId: 'LC-WH', idempotencyKey: id, lines: [{ purchaseOrderLineId: lineId, acceptedQuantity: quantity, location: 'A-01' }] }, admin)
    const post = async (draft, id) => { await drafts.submitDraft(draft.entityId, { expectedVersion: draft.receivingDocument.version, idempotencyKey: `${id}-submit` }, admin); await posting.postReceiving({ receivingDocumentId: draft.entityId, idempotencyKey: `${id}-post` }, admin) }

    await post(await receipt('lc-grn-1', 'LC-L1', '6'), 'lc-grn-1')
    // It needs a reason and Close PO's permission, which the buyer lacks.
    await expectError(closeLine('LC-L1', admin, ''), 'PO_ACTION_REASON_REQUIRED')
    await expectError(closeLine('LC-L1', buyer), 'AUTHORIZATION_PERMISSION_DENIED')
    // A receipt being prepared for this line holds it; one for another line does not.
    const stray = await receipt('lc-grn-2', 'LC-L1', '1')
    await expectError(closeLine('LC-L1'), 'PURCHASE_ORDER_HAS_OPEN_RECEIPTS')
    await drafts.cancelDraft(stray.entityId, { expectedVersion: stray.receivingDocument.version, idempotencyKey: 'lc-grn-2-cancel', reason: 'Started by mistake' }, admin)
    const other = await receipt('lc-grn-3', 'LC-L2', '5')

    const result = await closeLine('LC-L1')
    assert.equal(result.status, 'partially_received')
    const row = await read()
    assert.deepEqual([row.lines[0].orderedQuantity.toString(), row.lines[0].receivedQuantity.toString(), row.lines[0].metadata.closedOpenQuantity, row.lines[0].metadata.closeReason], ['10', '6', '4.0000', 'Discontinued'])
    assert.equal(row.expectedDate.toISOString().slice(0, 10), '2027-01-20')
    const detail = await orders.readPurchaseOrder('LC-PO', admin)
    assert.deepEqual(detail.lines.map((line) => [line.remainingQuantity, Boolean(line.closedAt)]), [['0.0000', true], ['5.0000', false]])
    const [audit] = await prisma.auditLog.findMany({ where: { tenantId, action: 'purchase_order_line_closed' } })
    assert.deepEqual([audit.metadata.sku, audit.metadata.closedOpenQuantity, audit.metadata.reason], ['LC-A', '4.0000', 'Discontinued'])

    // Nothing more is received or promised on it, and it cannot close twice.
    await expectError(receipt('lc-grn-4', 'LC-L1', '1'), 'RECEIVING_OVER_RECEIPT')
    await expectError(orders.revisePromisedDates('LC-PO', { expectedVersion: row.version, idempotencyKey: 'lc-dates', reason: 'x', lines: [{ purchaseOrderLineId: 'LC-L1', promisedDate: '2027-02-01' }] }, admin), 'PURCHASE_ORDER_LINE_ALREADY_CLOSED')
    await expectError(closeLine('LC-L1'), 'PURCHASE_ORDER_LINE_ALREADY_CLOSED')
    await expectError(closeLine('LC-L2'), 'PURCHASE_ORDER_LAST_OPEN_LINE')

    // The other line arrives in full, so the order is fully received; a
    // reversal opens that line again and not the closed one.
    await post(other, 'lc-grn-3')
    assert.equal((await read()).status, 'fully_received')
    await expectError(closeLine('LC-L2'), 'PURCHASE_ORDER_WORKFLOW_CONFLICT')
    await posting.reverseReceiving({ receivingDocumentId: other.entityId, idempotencyKey: 'lc-grn-3-reverse', reason: 'Wrong delivery' }, admin)
    assert.equal((await read()).status, 'partially_received')
    const list = await drafts.listOrdersToReceive(admin)
    assert.deepEqual(list.orders.map((entry) => entry.lines.map((line) => Boolean(line.closedAt)).sort()), [[false, true]])
    // Closing the order now lists only the line that was still open.
    await orders.closePurchaseOrder('LC-PO', { expectedVersion: (await read()).version, idempotencyKey: 'lc-close', reason: 'Supplier stopped' }, admin)
    assert.deepEqual((await read()).metadata.closedOpenQuantities.map((line) => [line.purchaseOrderLineId, line.openQuantity]), [['LC-L2', '5.0000']])
  } finally {
    await prisma.$disconnect()
  }
})
