import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createReceivingWorkbenchQueryService } from '../../server/domain/receiving-workbench-query-service.mjs'
import { handleOperationalFinanceRoute } from '../../server/routes/operational-finance.routes.mjs'

// Undoing an invoice before money is final (order changes and reverse flows
// design 4.5, decisions RV3 and RV4), through the finance routes against
// PostgreSQL:
// - an approved supplier invoice nothing has followed goes back to its match,
//   with a reason; its bill to pay is cancelled with nothing owed, and opens
//   again under its own number when the invoice is approved again;
// - a payment, a hold, an accounting export or an approved credit memo keeps
//   the approval, and the page no longer offers to reverse it;
// - an approved customer invoice that was never issued can be cancelled, which
//   lets its shipment be invoiced again; an issued one cannot.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/invoice-undo.test.mjs

const tenantId = 'tenant-invoice-undo'
const users = {
  admin: { id: 'iu-admin', role: 'admin' },
  finance: { id: 'iu-finance', role: 'finance-specialist' },
  specialist: { id: 'iu-specialist', role: 'business-specialist' },
}
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', FLOWCHAIN_ENABLE_DB_OPERATIONAL_FINANCE: 'true', NODE_ENV: 'test' }
const today = new Date().toISOString().slice(0, 10)
let prisma

async function call(key, method, path, body = {}) {
  let sent
  const ctx = {
    url: new URL(`http://local${path}`), req: { method, headers: {} }, res: {}, env,
    identity: { authenticated: true, tenantId, userId: users[key].id, role: users[key].role },
    operationalFinancePrisma: prisma,
    readBody: async () => body,
    send: (_res, status, payload) => { sent = { status, body: payload } },
  }
  assert.equal(await handleOperationalFinanceRoute(ctx), true)
  return sent
}
async function done(key, path, body) {
  const result = await call(key, 'POST', path, body)
  assert.ok([200, 201].includes(result.status), `${path}: ${JSON.stringify(result.body)}`)
  return result.body
}
const codeOf = (result) => result.body.code || result.body.error?.code || result.body.error
const bills = '/api/finance/supplier-invoices'
const sales = '/api/finance/customer-invoices'
const invoiceRow = (id) => prisma.supplierInvoice.findUnique({ where: { id } })
const payableOf = (id) => prisma.payableObligation.findUnique({ where: { supplierInvoiceId: id } })
const actionsOf = async (id, key = 'finance') => (await call(key, 'GET', `${bills}/${id}`)).body.availableActions
const versionOf = async (id) => (await invoiceRow(id)).version
const approve = async (id, key) => done('finance', `${bills}/${id}/approve`, { expectedVersion: await versionOf(id), idempotencyKey: key })
const reverse = async (id, key, extra = {}, user = 'finance') => call(user, 'POST', `${bills}/${id}/reverse-approval`, { expectedVersion: await versionOf(id), reason: 'Approved the wrong invoice', idempotencyKey: key, ...extra })

// 10 x 10 plus 5 tax, received in full: a bill to pay of 105. Each one is
// dated ten days after the last, so none looks like a duplicate.
let count = 0
async function approvedBill(suffix) {
  const day = (offset) => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10)
  count += 1
  await prisma.purchaseOrder.create({ data: { id: `IU-PO-${suffix}`, tenantId, status: 'approved', supplierId: 'IU-SUP', supplierName: 'Harbor Supply', currency: 'USD', amount: '100.0000', lines: { create: { id: `IU-POL-${suffix}`, itemId: 'IU-ITEM', sku: 'IU-SKU', itemName: 'Valve', orderedQuantity: '10', receivedQuantity: '10', unit: 'EA', unitPrice: '10' } } } })
  await prisma.receivingDocument.create({ data: { id: `IU-GRN-${suffix}`, tenantId, documentNumber: `IU-GRN-${suffix}`, poId: `IU-PO-${suffix}`, supplierId: 'IU-SUP', supplierName: 'Harbor Supply', status: 'received', workflowStatus: 'posted', postingStatus: 'posted', postedAt: new Date(), postedById: users.admin.id, warehouseId: 'IU-WH', currency: 'USD', lines: { create: { id: `IU-GRNL-${suffix}`, purchaseOrderLineId: `IU-POL-${suffix}`, itemId: 'IU-ITEM', sku: 'IU-SKU', itemName: 'Valve', acceptedQty: '10', rejectedQty: '0', unit: 'EA', warehouseId: 'IU-WH', location: 'A-01', locationKey: 'a-01' } } } })
  const id = (await done('admin', bills, { invoiceNumber: `IU-BILL-${suffix}`, supplierId: 'IU-SUP', currency: 'USD', invoiceDate: day(10 * count), dueDate: day(10 * count + 30), totalAmount: '105', idempotencyKey: `iu-create-${suffix}`, lines: [{ purchaseOrderLineId: `IU-POL-${suffix}`, receivingLineId: `IU-GRNL-${suffix}`, quantity: '10', unitPrice: '10', lineAmount: '100', enteredTaxAmount: '5' }] })).entityId
  await done('admin', `${bills}/${id}/submit`, { expectedVersion: 0, idempotencyKey: `iu-submit-${suffix}` })
  await done('admin', `${bills}/${id}/match`, { expectedVersion: 1, idempotencyKey: `iu-match-${suffix}` })
  await approve(id, `iu-approve-${suffix}`)
  return id
}

// Two units of a bill's receipt sent back to the supplier.
async function postedReturn(suffix) {
  await prisma.returnRequest.create({ data: { id: `IU-RR-${suffix}`, tenantId, requestNumber: `IU-RR-${suffix}`, returnType: 'supplier_return', partnerId: 'IU-SUP', partnerNameSnapshot: 'Harbor Supply', sourceDocumentType: 'ReceivingDocument', sourceDocumentId: `IU-GRN-${suffix}`, reasonCode: 'damaged', workflowStatus: 'executed', requestedById: users.admin.id, lines: { create: { id: `IU-RRL-${suffix}`, sourceDocumentType: 'ReceivingDocument', sourceDocumentId: `IU-GRN-${suffix}`, sourceDocumentLineId: `IU-GRNL-${suffix}`, sourceQuantity: '10', itemId: 'IU-ITEM', sku: 'IU-SKU', itemName: 'Valve', requestedQuantity: '2', unit: 'EA', reasonCode: 'damaged' } } } })
  await prisma.returnAuthorization.create({ data: { id: `IU-RA-${suffix}`, tenantId, authorizationNumber: `IU-RA-${suffix}`, returnRequestId: `IU-RR-${suffix}`, workflowStatus: 'executed', lines: { create: { id: `IU-RAL-${suffix}`, returnRequestLineId: `IU-RRL-${suffix}`, authorizedQuantity: '2', dispositionRoute: 'return_from_available' } } } })
  await prisma.returnPostingDocument.create({ data: { id: `IU-RP-${suffix}`, tenantId, postingNumber: `IU-RP-${suffix}`, returnAuthorizationId: `IU-RA-${suffix}`, postingType: 'supplier_return_dispatch', workflowStatus: 'ready', postingStatus: 'posted', warehouseId: 'IU-WH', readyAt: new Date(), readyById: users.admin.id, postedAt: new Date(), postedById: users.admin.id, lines: { create: { id: `IU-RPL-${suffix}`, returnAuthorizationLineId: `IU-RAL-${suffix}`, itemId: 'IU-ITEM', sku: 'IU-SKU', itemName: 'Valve', quantity: '2', unit: 'EA', warehouseId: 'IU-WH', location: 'A-01', locationKey: 'a-01', inventoryBalanceId: 'IU-BAL' } } } })
}

// An approved customer invoice for 4 x 12.50 plus 2 tax, not issued.
const invoiceBody = (suffix, key) => ({ shipmentId: `IU-SHIP-${suffix}`, currency: 'USD', invoiceDate: '2026-09-01T00:00:00.000Z', dueDate: '2026-10-01T00:00:00.000Z', totalAmount: '52', idempotencyKey: key, lines: [{ shipmentLineId: `IU-SHIPL-${suffix}`, quantity: '4', enteredTaxAmount: '2' }] })
async function approvedSale(suffix) {
  await prisma.salesOrder.create({ data: { id: `IU-SO-${suffix}`, tenantId, orderNumber: `IU-SO-${suffix}`, customerId: `IU-CUS-${suffix}`, customerName: 'Bay Retail', workflowStatus: 'confirmed', reservationStatus: 'fully_reserved', fulfillmentStatus: 'fully_fulfilled', currency: 'USD', lines: { create: { id: `IU-SOL-${suffix}`, itemId: 'IU-ITEM', sku: 'IU-SKU', itemName: 'Valve', orderedQuantity: '4', fulfilledQuantity: '4', unit: 'EA', unitPrice: '12.5', amount: '50' } } } })
  await prisma.shipmentDocument.create({ data: { id: `IU-SHIP-${suffix}`, tenantId, shipmentNumber: `IU-SHIP-${suffix}`, salesOrderId: `IU-SO-${suffix}`, workflowStatus: 'ready', postingStatus: 'posted', postedAt: new Date('2026-09-01T12:00:00.000Z'), postedById: users.admin.id, lines: { create: { id: `IU-SHIPL-${suffix}`, salesOrderLineId: `IU-SOL-${suffix}`, itemId: 'IU-ITEM', sku: 'IU-SKU', requestedQuantity: '4', postedQuantity: '4', unit: 'EA' } } } })
  const id = (await done('admin', sales, invoiceBody(suffix, `iu-sale-${suffix}`))).invoice.id
  await done('admin', `${sales}/${id}/submit`, { expectedVersion: 0, idempotencyKey: `iu-sale-submit-${suffix}` })
  await done('finance', `${sales}/${id}/approve`, { expectedVersion: 1, idempotencyKey: `iu-sale-approve-${suffix}` })
  return id
}

before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  prisma = await createPrismaClient(env)
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
  for (const user of Object.values(users)) await prisma.user.create({ data: { ...user, tenantId, email: `${user.id}@invoice-undo.invalid`, name: user.id } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: users.admin.id })
  await prisma.supplier.create({ data: { id: 'IU-SUP', tenantId, code: 'IU-SUP', name: 'Harbor Supply' } })
  await prisma.item.create({ data: { id: 'IU-ITEM', tenantId, sku: 'IU-SKU', name: 'Valve', unit: 'EA' } })
  await prisma.warehouse.create({ data: { id: 'IU-WH', tenantId, code: 'IU-WH', name: 'Main' } })
  await prisma.inventoryBalance.create({ data: { id: 'IU-BAL', tenantId, itemId: 'IU-ITEM', sku: 'IU-SKU', itemName: 'Valve', warehouseId: 'IU-WH', warehouseKey: 'IU-WH', location: 'A-01', locationKey: 'a-01', onHandQuantity: '100', availableQuantity: '100', unit: 'EA' } })
})

after(async () => {
  await prisma?.$disconnect()
})

test('an approval nothing has followed goes back to the match, and its bill to pay opens again under its number', async () => {
  const id = await approvedBill('A')
  const first = await payableOf(id)
  assert.equal(first.status, 'approved')
  assert.ok((await actionsOf(id)).includes('reverse_approval'))

  // Nothing is written without a reason, with a stale version, or by a role
  // that may not approve.
  const noReason = await reverse(id, 'iu-a-no-reason', { reason: ' ' })
  assert.equal(noReason.status, 422)
  assert.equal(codeOf(noReason), 'SUPPLIER_INVOICE_REVERSAL_REASON_REQUIRED')
  assert.equal(codeOf(await reverse(id, 'iu-a-stale', { expectedVersion: 0 })), 'FINANCE_VERSION_CONFLICT')
  assert.equal((await reverse(id, 'iu-a-denied', {}, 'specialist')).status, 403)
  assert.equal((await payableOf(id)).status, 'approved')

  const plan = await done('finance', `${bills}/${id}/reverse-approval-preview`, { expectedVersion: await versionOf(id), reason: 'Approved the wrong invoice' })
  assert.equal(plan.allowed, true)
  assert.equal(plan.nextStatus, 'matched')
  assert.equal(plan.cancelsPayable, first.obligationNumber)

  const version = await versionOf(id)
  const reversed = await reverse(id, 'iu-a-reverse')
  assert.equal(reversed.status, 200, JSON.stringify(reversed.body))
  const row = await invoiceRow(id)
  assert.deepEqual([row.status, row.matchStatus, row.approvedAt, row.approvedById], ['matched', 'matched', null, null])
  const cancelled = await payableOf(id)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(Number(cancelled.outstandingAmount), 0)
  assert.equal(cancelled.cancellationReason, 'Approved the wrong invoice')
  assert.equal(cancelled.cancelledById, users.finance.id)
  // The same request sent again is the same reversal, not a second one.
  const replay = await call('finance', 'POST', `${bills}/${id}/reverse-approval`, { expectedVersion: version, reason: 'Approved the wrong invoice', idempotencyKey: 'iu-a-reverse' })
  assert.equal(replay.status, 200)
  assert.equal((await payableOf(id)).version, cancelled.version)
  const audits = await prisma.auditLog.findMany({ where: { tenantId, entityId: id, action: 'supplier_invoice_approval_reversed' } })
  assert.equal(audits.length, 1)

  // It is no longer owed, and can be approved or cancelled.
  const list = await call('finance', 'GET', '/api/finance/payables')
  assert.equal(list.body.counts.outstanding, 0)
  const detail = (await call('finance', 'GET', `${bills}/${id}`)).body
  assert.ok(detail.availableActions.includes('approve'))
  assert.ok(detail.availableActions.includes('cancel'))
  assert.ok(!detail.availableActions.includes('reverse_approval'))
  assert.equal(detail.payable.cancellationReason, 'Approved the wrong invoice')
  assert.equal(codeOf(await reverse(id, 'iu-a-again')), 'SUPPLIER_INVOICE_NOT_APPROVED')

  const before = await done('finance', `${bills}/${id}/approve-preview`, { expectedVersion: await versionOf(id) })
  assert.equal(before.allowed, true, JSON.stringify(before.blockingIssues))
  assert.equal(before.payable?.obligationNumber ?? before.after?.obligationNumber, first.obligationNumber)
  await approve(id, 'iu-a-approve-again')
  const again = await payableOf(id)
  assert.equal(again.id, first.id)
  assert.equal(again.obligationNumber, first.obligationNumber)
  assert.deepEqual([again.status, Number(again.outstandingAmount), again.cancelledAt, again.cancellationReason], ['approved', 105, null, null])
  assert.equal((await call('finance', 'GET', '/api/finance/payables')).body.counts.outstanding, 1)
})

test('an invoice whose approval was reversed can be cancelled', async () => {
  const id = await approvedBill('B')
  await prisma.userWarehouseScope.create({ data: { id: 'iu-admin-scope', tenantId, userId: users.admin.id, warehouseId: 'IU-WH', accessLevel: 'operate' } })
  const receiving = createReceivingWorkbenchQueryService({ prisma })
  const offered = async (key = 'admin') => (await receiving.getReceivingDetail({ receivingDocumentId: 'IU-GRN-B' }, { identity: { authenticated: true, tenantId, userId: users[key].id, role: users[key].role } })).availableActions.canRecordInvoice
  assert.equal(await offered(), false)
  assert.equal((await reverse(id, 'iu-b-reverse')).status, 200)
  await done('admin', `${bills}/${id}/cancel`, { expectedVersion: await versionOf(id), reason: 'Sent twice', idempotencyKey: 'iu-b-cancel' })
  assert.equal((await invoiceRow(id)).status, 'cancelled')
  assert.equal((await payableOf(id)).status, 'cancelled')
  // The receipt's page offers recording its invoice again only now.
  assert.equal(await offered(), true)
})

test('a payment, a hold or an accounting export keeps the approval', async () => {
  const id = await approvedBill('C')
  const payable = await payableOf(id)
  const payments = `/api/finance/payables/${payable.id}/payments`
  const refused = async (key, code) => {
    assert.ok(!(await actionsOf(id)).includes('reverse_approval'), code)
    const result = await reverse(id, key)
    assert.equal(result.status, 409)
    assert.equal(codeOf(result), code)
  }
  await done('finance', payments, { expectedVersion: payable.version, paymentDate: today, amount: '40', currency: 'USD', method: 'ach', reference: 'ACH-1', idempotencyKey: 'iu-c-pay' })
  await refused('iu-c-paid', 'SUPPLIER_INVOICE_REVERSAL_PAID')
  // A payment entered by mistake is voided first; then the approval can go.
  const record = await prisma.paymentRecord.findFirst({ where: { payableObligationId: payable.id } })
  await done('finance', `${payments}/${record.id}/void`, { expectedVersion: record.version, reason: 'Wrong invoice', idempotencyKey: 'iu-c-void' })
  assert.ok((await actionsOf(id)).includes('reverse_approval'))

  const act = async (action, key, extra = {}) => done('admin', `/api/finance/payables/${payable.id}/${action}`, { expectedVersion: (await payableOf(id)).version, idempotencyKey: key, ...extra })
  await act('hold', 'iu-c-hold', { reason: 'Checking the goods' })
  await refused('iu-c-held', 'SUPPLIER_INVOICE_REVERSAL_ON_HOLD')
  await act('release', 'iu-c-release')
  await act('mark-export-ready', 'iu-c-export')
  await refused('iu-c-exported', 'SUPPLIER_INVOICE_REVERSAL_EXPORTED')
  assert.equal((await payableOf(id)).status, 'export_ready')
})

test('a credit memo approved while the approval is reversed comes off when the invoice is approved again, and then holds it', async () => {
  const id = await approvedBill('D')
  await postedReturn('D')
  assert.equal((await reverse(id, 'iu-d-reverse')).status, 200)
  const line = await prisma.supplierInvoiceLine.findFirst({ where: { supplierInvoiceId: id } })
  const memo = await done('admin', '/api/finance/supplier-credit-memos', { creditMemoNumber: 'IU-SCM-D', supplierInvoiceId: id, returnPostingId: 'IU-RP-D', currency: 'USD', lines: [{ supplierInvoiceLineId: line.id, returnPostingLineId: 'IU-RPL-D', quantity: '2', pricingSource: 'original_invoice', enteredTaxAmount: '0' }], idempotencyKey: 'iu-d-memo' })
  const plan = await done('finance', `/api/finance/supplier-credit-memos/${memo.entityId}/approve-preview`, { expectedVersion: 0 })
  assert.equal(plan.allowed, true, JSON.stringify(plan.blockingIssues))
  assert.equal(plan.deductedAtBillApproval, true)
  await done('finance', `/api/finance/supplier-credit-memos/${memo.entityId}/approve`, { expectedVersion: 0, idempotencyKey: 'iu-d-memo-approve' })
  // The cancelled bill to pay still owes nothing.
  assert.deepEqual([(await payableOf(id)).status, Number((await payableOf(id)).outstandingAmount)], ['cancelled', 0])

  await approve(id, 'iu-d-approve-again')
  const payable = await payableOf(id)
  assert.deepEqual([Number(payable.originalAmount), Number(payable.approvedCreditAmount), Number(payable.outstandingAmount)], [105, 20, 85])
  const refused = await reverse(id, 'iu-d-credited')
  assert.equal(refused.status, 409)
  assert.equal(codeOf(refused), 'SUPPLIER_INVOICE_REVERSAL_CREDITED')
})

test('an approved customer invoice that was never issued is cancelled and its shipment can be invoiced again', async () => {
  const id = await approvedSale('E')
  // A second draft does not hold the shipment; submitting it checks what is
  // left to invoice, and the approved one has taken it all.
  const second = (await done('admin', sales, invoiceBody('E', 'iu-e-second'))).invoice.id
  const submitSecond = (key) => call('admin', 'POST', `${sales}/${second}/submit`, { expectedVersion: 0, idempotencyKey: key })
  assert.equal(codeOf(await submitSecond('iu-e-too-soon')), 'CUSTOMER_INVOICE_QUANTITY_EXCEEDS_SHIPPED')
  const cancel = (user, key, extra = {}) => call(user, 'POST', `${sales}/${id}/cancel`, { expectedVersion: 2, reason: 'Wrong price', idempotencyKey: key, ...extra })
  assert.equal(codeOf(await cancel('admin', 'iu-e-no-reason', { reason: '' })), 'CUSTOMER_INVOICE_CANCEL_REASON_REQUIRED')
  assert.equal((await call('admin', 'GET', `${sales}/${id}`)).body.availableActions.includes('cancel'), true)
  const result = await cancel('admin', 'iu-e-cancel')
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.equal(result.body.invoice.status, 'cancelled')
  assert.equal(await prisma.receivableObligation.count({ where: { tenantId, customerInvoiceId: id } }), 0)
  const submitted = await submitSecond('iu-e-now')
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body))
})

test('an issued customer invoice is not cancelled', async () => {
  const id = await approvedSale('F')
  await done('admin', `${sales}/${id}/issue`, { expectedVersion: 2, obligationNumber: 'AR-IU-F', idempotencyKey: 'iu-f-issue' })
  assert.equal((await call('admin', 'GET', `${sales}/${id}`)).body.availableActions.includes('cancel'), false)
  const refused = await call('admin', 'POST', `${sales}/${id}/cancel`, { expectedVersion: 3, reason: 'Wrong price', idempotencyKey: 'iu-f-cancel' })
  assert.equal(refused.status, 409)
  assert.equal(codeOf(refused), 'CUSTOMER_INVOICE_STATUS_INVALID')
})
