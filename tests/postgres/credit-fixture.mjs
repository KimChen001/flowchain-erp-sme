import assert from 'node:assert/strict'
import { after, before } from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { handleOperationalFinanceRoute } from '../../server/routes/operational-finance.routes.mjs'

// One workspace for the credit note tests, through the finance routes against
// PostgreSQL: a supplier whose orders of 10 x 10 are received in full, a
// customer whose shipments of 4 x 12.50 are invoiced, and posted returns of
// either. Each test file runs on its own database.

export const tenantId = 'tenant-credit-return'
export const users = {
  admin: { id: 'cr-admin', role: 'admin' },
  finance: { id: 'cr-finance', role: 'finance-specialist' },
  operations: { id: 'cr-operations', role: 'business-specialist' },
  buyer: { id: 'cr-buyer', role: 'buyer' },
}
export const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', FLOWCHAIN_ENABLE_DB_OPERATIONAL_FINANCE: 'true', NODE_ENV: 'test' }
// Set before the first test of the file that imports this.
export let prisma

export async function call(key, method, path, body = {}) {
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
export async function done(key, path, body) {
  const result = await call(key, 'POST', path, body)
  assert.ok([200, 201].includes(result.status), `${path}: ${JSON.stringify(result.body)}`)
  return result.body
}
export const codeOf = (result) => result.body.code || result.body.error?.code || result.body.error
export const entry = (postingId, key = 'admin') => call(key, 'GET', `/api/finance/credit-entry?return=${postingId}`)
export const bills = '/api/finance/supplier-invoices'
export const sales = '/api/finance/customer-invoices'
export const memos = '/api/finance/supplier-credit-memos'
export const notes = '/api/finance/customer-credit-notes'

export async function receipt(suffix) {
  await prisma.purchaseOrder.create({ data: { id: `CR-PO-${suffix}`, tenantId, status: 'approved', supplierId: 'CR-SUP', supplierName: 'Harbor Supply', currency: 'USD', amount: '100.0000', lines: { create: { id: `CR-POL-${suffix}`, itemId: 'CR-ITEM', sku: 'CR-SKU', itemName: 'Valve', orderedQuantity: '10', receivedQuantity: '10', unit: 'EA', unitPrice: '10' } } } })
  await prisma.receivingDocument.create({ data: { id: `CR-GRN-${suffix}`, tenantId, documentNumber: `CR-GRN-${suffix}`, poId: `CR-PO-${suffix}`, supplierId: 'CR-SUP', supplierName: 'Harbor Supply', status: 'received', workflowStatus: 'posted', postingStatus: 'posted', postedAt: new Date(), postedById: users.admin.id, warehouseId: 'CR-WH', currency: 'USD', lines: { create: { id: `CR-GRNL-${suffix}`, purchaseOrderLineId: `CR-POL-${suffix}`, itemId: 'CR-ITEM', sku: 'CR-SKU', itemName: 'Valve', acceptedQty: '10', rejectedQty: '0', unit: 'EA', warehouseId: 'CR-WH', location: 'A-01', locationKey: 'a-01' } } } })
}
// 10 x 10 plus 5 tax, received in full: a bill to pay of 105.
let count = 0
export async function submittedBill(suffix, quantity = 10) {
  const day = (offset) => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10)
  count += 1
  const id = (await done('admin', bills, { invoiceNumber: `CR-BILL-${suffix}`, supplierId: 'CR-SUP', currency: 'USD', invoiceDate: day(10 * count), dueDate: day(10 * count + 30), totalAmount: String(quantity * 10 + 5), idempotencyKey: `cr-create-${suffix}`, lines: [{ purchaseOrderLineId: `CR-POL-${suffix}`, receivingLineId: `CR-GRNL-${suffix}`, quantity: String(quantity), unitPrice: '10', lineAmount: String(quantity * 10), enteredTaxAmount: '5' }] })).entityId
  await done('admin', `${bills}/${id}/submit`, { expectedVersion: 0, idempotencyKey: `cr-submit-${suffix}` })
  await done('admin', `${bills}/${id}/match`, { expectedVersion: 1, idempotencyKey: `cr-match-${suffix}` })
  return id
}
export const approveBill = async (id, suffix) => done('finance', `${bills}/${id}/approve`, { expectedVersion: (await prisma.supplierInvoice.findUnique({ where: { id } })).version, idempotencyKey: `cr-approve-${suffix}` })
export async function approvedBill(suffix, quantity) {
  const id = await submittedBill(suffix, quantity)
  await approveBill(id, suffix)
  return id
}

// A posted return of `quantity` units; its posting id is CR-RP-<suffix>.
export async function postedReturn(suffix, { customer = false, quantity = '2', resolution, source: from = suffix } = {}) {
  const source = customer ? { type: 'ShipmentDocument', id: `CR-SHIP-${from}`, line: `CR-SHIPL-${from}`, of: '4' } : { type: 'ReceivingDocument', id: `CR-GRN-${from}`, line: `CR-GRNL-${from}`, of: '10' }
  const item = { itemId: 'CR-ITEM', sku: 'CR-SKU', itemName: 'Valve', unit: 'EA' }
  await prisma.returnRequest.create({ data: { id: `CR-RR-${suffix}`, tenantId, requestNumber: `CR-RR-${suffix}`, returnType: customer ? 'customer_return' : 'supplier_return', partnerId: customer ? 'CR-CUS' : 'CR-SUP', partnerNameSnapshot: customer ? 'Bay Retail' : 'Harbor Supply', sourceDocumentType: source.type, sourceDocumentId: source.id, reasonCode: 'damaged', workflowStatus: 'executed', requestedById: users.admin.id, ...(resolution ? { resolution } : {}), lines: { create: { id: `CR-RRL-${suffix}`, sourceDocumentType: source.type, sourceDocumentId: source.id, sourceDocumentLineId: source.line, sourceQuantity: source.of, ...item, requestedQuantity: quantity, reasonCode: 'damaged' } } } })
  await prisma.returnAuthorization.create({ data: { id: `CR-RA-${suffix}`, tenantId, authorizationNumber: `CR-RA-${suffix}`, returnRequestId: `CR-RR-${suffix}`, workflowStatus: 'executed', lines: { create: { id: `CR-RAL-${suffix}`, returnRequestLineId: `CR-RRL-${suffix}`, authorizedQuantity: quantity, dispositionRoute: customer ? 'receive_to_quarantine' : 'return_from_available' } } } })
  await prisma.returnPostingDocument.create({ data: { id: `CR-RP-${suffix}`, tenantId, postingNumber: `CR-RP-${suffix}`, returnAuthorizationId: `CR-RA-${suffix}`, postingType: customer ? 'customer_return_receipt' : 'supplier_return_dispatch', workflowStatus: 'ready', postingStatus: 'posted', warehouseId: 'CR-WH', readyAt: new Date(), readyById: users.admin.id, postedAt: new Date(), postedById: users.admin.id, lines: { create: { id: `CR-RPL-${suffix}`, returnAuthorizationLineId: `CR-RAL-${suffix}`, ...item, quantity, warehouseId: 'CR-WH', location: 'A-01', locationKey: 'a-01', inventoryBalanceId: 'CR-BAL' } } } })
}

// An issued customer invoice for 4 x 12.50 plus 2 tax.
export async function submittedSale(suffix) {
  await prisma.salesOrder.create({ data: { id: `CR-SO-${suffix}`, tenantId, orderNumber: `CR-SO-${suffix}`, customerId: 'CR-CUS', customerName: 'Bay Retail', workflowStatus: 'confirmed', reservationStatus: 'fully_reserved', fulfillmentStatus: 'fully_fulfilled', currency: 'USD', lines: { create: { id: `CR-SOL-${suffix}`, itemId: 'CR-ITEM', sku: 'CR-SKU', itemName: 'Valve', orderedQuantity: '4', fulfilledQuantity: '4', unit: 'EA', unitPrice: '12.5', amount: '50' } } } })
  await prisma.shipmentDocument.create({ data: { id: `CR-SHIP-${suffix}`, tenantId, shipmentNumber: `CR-SHIP-${suffix}`, salesOrderId: `CR-SO-${suffix}`, workflowStatus: 'ready', postingStatus: 'posted', postedAt: new Date('2026-09-01T12:00:00.000Z'), postedById: users.admin.id, lines: { create: { id: `CR-SHIPL-${suffix}`, salesOrderLineId: `CR-SOL-${suffix}`, itemId: 'CR-ITEM', sku: 'CR-SKU', requestedQuantity: '4', postedQuantity: '4', unit: 'EA' } } } })
  const id = (await done('admin', sales, { shipmentId: `CR-SHIP-${suffix}`, currency: 'USD', invoiceDate: '2026-09-01T00:00:00.000Z', dueDate: '2026-10-01T00:00:00.000Z', totalAmount: '52', idempotencyKey: `cr-sale-${suffix}`, lines: [{ shipmentLineId: `CR-SHIPL-${suffix}`, quantity: '4', enteredTaxAmount: '2' }] })).invoice.id
  await done('admin', `${sales}/${id}/submit`, { expectedVersion: 0, idempotencyKey: `cr-sale-submit-${suffix}` })
  return id
}

export async function issuedSale(suffix) {
  const id = await submittedSale(suffix)
  await done('finance', `${sales}/${id}/approve`, { expectedVersion: 1, idempotencyKey: `cr-sale-approve-${suffix}` })
  await done('admin', `${sales}/${id}/issue`, { expectedVersion: 2, idempotencyKey: `cr-sale-issue-${suffix}` })
  return id
}

before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  prisma = await createPrismaClient(env)
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
  for (const user of Object.values(users)) await prisma.user.create({ data: { ...user, tenantId, email: `${user.id}@credit-return.invalid`, name: user.id } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: users.admin.id })
  await prisma.supplier.create({ data: { id: 'CR-SUP', tenantId, code: 'CR-SUP', name: 'Harbor Supply' } })
  await prisma.item.create({ data: { id: 'CR-ITEM', tenantId, sku: 'CR-SKU', name: 'Valve', unit: 'EA' } })
  await prisma.warehouse.create({ data: { id: 'CR-WH', tenantId, code: 'CR-WH', name: 'Main' } })
  await prisma.inventoryBalance.create({ data: { id: 'CR-BAL', tenantId, itemId: 'CR-ITEM', sku: 'CR-SKU', itemName: 'Valve', warehouseId: 'CR-WH', warehouseKey: 'CR-WH', location: 'A-01', locationKey: 'a-01', onHandQuantity: '100', availableQuantity: '100', unit: 'EA' } })
})

after(async () => {
  await prisma?.$disconnect()
})
