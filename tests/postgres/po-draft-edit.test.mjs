import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createDbProcurementCommandService } from '../../server/domain/procurement-db-command-service.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'

// A draft purchase order can be corrected instead of cancelled and raised
// again: quantity, unit price, expected date, or a line taken off. An order
// waiting for approval is returned for changes first, and whoever edited it
// cannot be the one who approves it.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/po-draft-edit.test.mjs

const tenantId = 'tenant-po-draft'
const expectError = async (promise, code) => {
  await assert.rejects(promise, (error) => { assert.equal(error.code, code, error.message); return true })
}

test('a draft purchase order is edited, returned, edited again and approved by someone else', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(process.env)
  try {
    for (const id of [tenantId, 'tenant-po-draft-b']) await prisma.tenant.create({ data: { id, name: id, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    for (const [id, tenant, role] of [['pd-admin', tenantId, 'admin'], ['pd-second', tenantId, 'admin'], ['pd-viewer', tenantId, 'viewer'], ['pd-other', 'tenant-po-draft-b', 'admin']]) await prisma.user.create({ data: { id, tenantId: tenant, email: `${id}@po-draft.invalid`, name: id, role } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: 'pd-admin' })
    await backfillTenantAuthorization(prisma, 'tenant-po-draft-b', { actorId: 'pd-other' })
    const signedIn = (userId, role = 'admin', tenant = tenantId) => ({ identity: { authenticated: true, tenantId: tenant, userId, role, source: 'signed-session' } })
    const [admin, second, viewer, other] = [signedIn('pd-admin'), signedIn('pd-second'), signedIn('pd-viewer', 'viewer'), signedIn('pd-other', 'admin', 'tenant-po-draft-b')]
    await prisma.purchaseOrder.create({ data: { id: 'PD-PO', tenantId, status: 'draft', supplierId: 'PD-SUP', supplierName: 'Harbor Supply', currency: 'USD', amount: '150.0000', expectedDate: new Date('2027-01-20T12:00:00Z'), metadata: { orderNumber: 'PO-202612-0001', createdById: 'pd-viewer' }, lines: { create: [
      { id: 'PD-L1', sku: 'PD-VALVE', itemName: 'Valve', orderedQuantity: '10.0000', receivedQuantity: '0.0000', unit: 'EA', unitPrice: '10.0000', amount: '100.0000' },
      { id: 'PD-L2', sku: 'PD-PIPE', itemName: 'Pipe', orderedQuantity: '5.0000', receivedQuantity: '0.0000', unit: 'EA', unitPrice: '10.0000', amount: '50.0000' },
    ] } } })
    const orders = createDbProcurementCommandService({ prisma, env: process.env })
    const read = () => prisma.purchaseOrder.findUnique({ where: { id: 'PD-PO' }, include: { lines: { orderBy: { id: 'asc' } } } })
    let key = 0
    const edit = async (lines, who = admin, more = {}) => orders.editPurchaseOrderDraft('PD-PO', { expectedVersion: (await read()).version, idempotencyKey: `pd-edit-${++key}`, lines, ...more }, who)
    const act = async (command, who, more = {}) => orders[command]('PD-PO', { expectedVersion: (await read()).version, idempotencyKey: `pd-act-${++key}`, ...more }, who)

    // Quantity, price and date change together; the total follows.
    const first = { expectedVersion: 0, idempotencyKey: 'pd-first', lines: [{ purchaseOrderLineId: 'PD-L1', quantity: '12', unitPrice: '9.5', promisedDate: '2027-01-15' }] }
    const edited = await orders.editPurchaseOrderDraft('PD-PO', first, admin)
    assert.deepEqual([edited.status, edited.entityVersion], ['draft', 1])
    let row = await read()
    assert.deepEqual([row.amount.toFixed(4), row.expectedDate.toISOString().slice(0, 10), row.version], ['164.0000', '2027-01-15', 1])
    assert.deepEqual(row.lines.map((line) => [line.orderedQuantity.toFixed(4), line.unitPrice.toFixed(4), line.amount.toFixed(4), line.metadata.promisedDate, line.version]), [['12.0000', '9.5000', '114.0000', '2027-01-15', 1], ['5.0000', '10.0000', '50.0000', '2027-01-20', 1]])
    assert.equal(row.metadata.orderNumber, 'PO-202612-0001')
    // Sending the same request again changes nothing more.
    await orders.editPurchaseOrderDraft('PD-PO', first, admin)
    assert.equal((await read()).version, 1)
    const audits = await prisma.auditLog.findMany({ where: { tenantId, action: 'purchase_order_draft_edited' } })
    assert.equal(audits.length, 1)
    assert.deepEqual(audits[0].metadata.changed, [{ purchaseOrderLineId: 'PD-L1', sku: 'PD-VALVE', quantity: { from: '10.0000', to: '12.0000' }, unitPrice: { from: '10.0000', to: '9.5000' }, promisedDate: { from: '2027-01-20', to: '2027-01-15' } }])
    assert.deepEqual(audits[0].metadata.amount, { from: '150.0000', to: '164.0000' })

    // Refusals leave the order as it was.
    await expectError(orders.editPurchaseOrderDraft('PD-PO', { ...first, expectedVersion: 0, idempotencyKey: 'pd-stale' }, admin), 'SYNC_VERSION_CONFLICT')
    await expectError(edit([{ purchaseOrderLineId: 'PD-L1', quantity: '0' }]), 'PURCHASE_ORDER_QUANTITY_INVALID')
    await expectError(edit([{ purchaseOrderLineId: 'PD-L1', quantity: '12' }]), 'PURCHASE_ORDER_DRAFT_UNCHANGED')
    await expectError(edit([{ purchaseOrderLineId: 'PD-L1', remove: true }, { purchaseOrderLineId: 'PD-L2', remove: true }]), 'PURCHASE_ORDER_LINE_REQUIRED')
    await expectError(edit([{ purchaseOrderLineId: 'PD-L1', quantity: '3' }], viewer), 'AUTHORIZATION_PERMISSION_DENIED')
    await expectError(edit([{ purchaseOrderLineId: 'PD-L1', quantity: '3' }], other), 'PURCHASE_ORDER_NOT_FOUND')
    row = await read()
    assert.deepEqual([row.version, row.amount.toFixed(4), row.lines.length], [1, '164.0000', 2])

    // Someone who may revise orders but not see prices changes the quantity
    // and not the price.
    await prisma.tenantRole.create({ data: { id: 'pd-role', tenantId, roleKey: 'pd-no-prices', name: 'No prices' } })
    for (const permissionCode of ['procurement.purchase_order.read', 'procurement.purchase_order.revise']) await prisma.tenantRolePermission.create({ data: { id: `pd-role-${permissionCode}`, tenantId, roleId: 'pd-role', permissionCode } })
    await prisma.user.create({ data: { id: 'pd-clerk', tenantId, email: 'pd-clerk@po-draft.invalid', name: 'pd-clerk', role: 'viewer' } })
    await prisma.userRoleAssignment.create({ data: { id: 'pd-clerk-role', tenantId, userId: 'pd-clerk', roleId: 'pd-role' } })
    const clerk = signedIn('pd-clerk', 'viewer')
    await expectError(edit([{ purchaseOrderLineId: 'PD-L2', unitPrice: '1' }], clerk), 'AUTHORIZATION_PERMISSION_DENIED')
    await edit([{ purchaseOrderLineId: 'PD-L2', quantity: '6' }], clerk)
    assert.equal((await read()).amount.toFixed(4), '174.0000')

    // Waiting for approval, it is returned for changes before it is edited.
    await act('submitPurchaseOrder', admin)
    await expectError(edit([{ purchaseOrderLineId: 'PD-L1', quantity: '3' }]), 'PURCHASE_ORDER_NOT_DRAFT')
    await act('returnPurchaseOrderForRevision', second, { reason: 'Pipe is not needed' })
    assert.equal((await read()).status, 'draft')
    await edit([{ purchaseOrderLineId: 'PD-L2', remove: true }], second)
    row = await read()
    assert.deepEqual([row.lines.map((line) => line.id), row.amount.toFixed(4)], [['PD-L1'], '114.0000'])
    assert.deepEqual(row.metadata.approvalTimeline.map((entry) => [entry.action, entry.actorId]), [['edit_draft', 'pd-admin'], ['edit_draft', 'pd-clerk'], ['submit', 'pd-admin'], ['return_for_revision', 'pd-second'], ['edit_draft', 'pd-second']])
    assert.equal(await prisma.domainChangeFeed.count({ where: { tenantId, entityId: 'PD-PO' } }) > 0, true)

    // Both people who may approve have edited or submitted it: a third does.
    await act('submitPurchaseOrder', admin)
    await prisma.user.create({ data: { id: 'pd-third', tenantId, email: 'pd-third@po-draft.invalid', name: 'pd-third', role: 'admin' } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: 'pd-admin' })
    await expectError(act('approvePurchaseOrder', second), 'SELF_APPROVAL_BLOCKED')
    await act('approvePurchaseOrder', signedIn('pd-third'))
    await expectError(edit([{ purchaseOrderLineId: 'PD-L1', quantity: '3' }]), 'PURCHASE_ORDER_NOT_DRAFT')
    assert.equal((await read()).status, 'approved')
  } finally {
    await prisma.$disconnect()
  }
})
