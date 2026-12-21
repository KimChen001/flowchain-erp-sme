import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createRfqAwardDecisionService } from '../../server/domain/rfq-award-decision-service.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbMasterDataRepository } from '../../server/repositories/db-master-data-repository.mjs'
import { createProcurementRequestCommandService } from '../../server/services/procurement-request-command-service.mjs'

// The savings record kept with an RFQ award: what the awarded quote saves
// (or costs) against the last price paid for each item, by the price-history
// rules (same item, unit and currency, issued POs only), stored when the award
// is recorded and read back with it unchanged by later orders.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/rfq-award-savings.test.mjs

const tenantId = 'tenant-rfq-award-savings'
const admin = { identity: { authenticated: true, tenantId, userId: 'as-admin', role: 'admin', source: 'signed-session' } }
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database' }
const valve = { id: 'AS-VALVE', sku: 'AS-VALVE', name: 'Valve' }
const gasket = { id: 'AS-GASKET', sku: 'AS-GASKET', name: 'Gasket' }
const line = (item) => ({
  lineId: `as-line-${Math.random()}`, sourceType: 'catalog_item', lineBasis: 'quantity',
  itemId: item.id, sku: item.sku, itemNameSnapshot: item.name, unitSnapshot: 'EA',
  supplierId: 'AS-HARBOR', quantity: 10, estimatedUnitPrice: 12.5, estimatedAmount: 125,
  currency: 'USD', targetWarehouseId: 'AS-WH', needByDate: '2026-12-15',
})

let prisma
let commands
let awards

// An issued purchase order of 10 of one item at one unit price: the history.
async function issuedOrder(id, item, unitPrice, issuedAt) {
  const amount = (10 * Number(unitPrice)).toFixed(4)
  await prisma.purchaseOrder.create({ data: {
    id, number: id, tenantId, status: 'issued', issuedAt: new Date(issuedAt), supplierId: 'AS-HARBOR', supplierName: 'Harbor Supply', amount, currency: 'USD', version: 0,
    lines: { create: [{ id: `${id}-L1`, itemId: item.id, sku: item.sku, itemName: item.name, orderedQuantity: '10', receivedQuantity: '0', unit: 'EA', unitPrice, amount }] },
  } })
}

// An approved request for the item, its RFQ collecting quotes, North
// Supply's quote of 10 at `price`, and the award to that quote.
async function awardedAt(key, item, price) {
  const pr = await commands.createPurchaseRequest({ idempotencyKey: `${key}-pr`, lines: [line(item)] }, admin)
  await commands.transitionPurchaseRequest(pr.id, 'submit', { expectedVersion: 1 }, admin)
  await commands.transitionPurchaseRequest(pr.id, 'approve', { expectedVersion: 2 }, admin)
  const { rfq } = await commands.createRfqFromPurchaseRequest(pr.id, { expectedVersion: 3, invitedSupplierIds: ['AS-HARBOR', 'AS-NORTH'] }, admin)
  await prisma.rfq.update({ where: { id: rfq.id }, data: { status: 'collecting_quotes' } })
  const [rfqLine] = await prisma.rfqLine.findMany({ where: { rfqId: rfq.id } })
  const amount = (Number(price) * 10).toFixed(4)
  await prisma.supplierQuotation.create({ data: { id: `${key}-quote`, tenantId, rfqId: rfq.id, supplierId: 'AS-NORTH', status: 'submitted', currency: 'USD', quotedAmount: amount } })
  await prisma.supplierQuotationRevision.create({ data: {
    id: `${key}-revision`, tenantId, quotationId: `${key}-quote`, revisionNumber: 1, status: 'submitted', currency: 'USD', quotedAmount: amount, source: 'test',
    lines: { create: [{ id: `${key}-revision-line`, rfqLineId: rfqLine.id, quantity: '10.0000', unitPrice: price, amount }] },
  } })
  const award = await awards.createAwardDecision(rfq.id, {
    supplierId: 'AS-NORTH', quotationId: `${key}-quote`, quotationRevisionId: `${key}-revision`, expectedQuotationRevisionNumber: 1,
    decisionReason: 'Lower price, same lead time.', idempotencyKey: `${key}-award`,
  }, admin)
  return { rfq, award, rfqLine }
}

test.before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run through scripts/run-postgres-test-files.mjs against its disposable server.')
  prisma = await createPrismaClient(process.env)
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
  await prisma.user.create({ data: { id: 'as-admin', tenantId, email: 'as-admin@rfq-award-savings.invalid', name: 'Pat Admin', role: 'admin' } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: 'as-admin' })
  await prisma.warehouse.create({ data: { id: 'AS-WH', tenantId, code: 'AS-WH', name: 'Main', status: 'active' } })
  await prisma.userWarehouseScope.create({ data: { id: 'as-scope', tenantId, userId: 'as-admin', warehouseId: 'AS-WH', accessLevel: 'operate' } })
  await prisma.supplier.create({ data: { id: 'AS-HARBOR', tenantId, code: 'AS-HARBOR', name: 'Harbor Supply', status: 'active' } })
  await prisma.supplier.create({ data: { id: 'AS-NORTH', tenantId, code: 'AS-NORTH', name: 'North Supply', status: 'active' } })
  for (const item of [valve, gasket]) {
    await prisma.item.create({ data: { ...item, tenantId, unit: 'EA', preferredSupplierId: 'AS-HARBOR', metadata: { defaultWarehouseId: 'AS-WH', purchasable: true } } })
  }
  commands = createProcurementRequestCommandService({ prisma, masterData: createDbMasterDataRepository({ env, prisma }), env, now: () => new Date('2026-12-01T15:00:00Z') })
  awards = createRfqAwardDecisionService({ prisma, now: () => new Date('2026-12-02T15:00:00Z') })
  // The valve was last bought at 12.00 (an older order at 15.00 does not count).
  await issuedOrder('PO-AS-OLD', valve, '15.0000', '2026-10-01T15:00:00Z')
  await issuedOrder('PO-AS-LAST', valve, '12.0000', '2026-11-01T15:00:00Z')
})
test.after(async () => { await prisma?.$disconnect() })

test('the award keeps what it saves against the last price paid, and reads it back unchanged by later orders', async () => {
  const { rfq, award, rfqLine } = await awardedAt('saves', valve, '11.0000')
  assert.deepEqual(
    [award.savings.basis, award.savings.currency, award.savings.amount, award.savings.comparedLineCount, award.savings.notComparedLineCount],
    ['last_price_paid', 'USD', '10.0000', 1, 0],
  )
  assert.deepEqual(award.savings.lines, [{
    rfqLineId: rfqLine.id, itemId: valve.id, quantity: '10.0000', quotedUnitPrice: '11.0000',
    lastPaidUnitPrice: '12.0000', lastPurchaseOrderId: 'PO-AS-LAST', lastOrderNumber: 'PO-AS-LAST', lastPaidDate: '2026-11-01', comparison: 'compared',
  }])
  const audit = await prisma.auditLog.findFirst({ where: { tenantId, entityId: award.entityId } })
  assert.equal(audit.metadata.savingsAgainstLastPaid, '10.0000')

  // A later, cheaper order does not rewrite the record.
  await issuedOrder('PO-AS-LATER', valve, '10.0000', '2026-12-05T15:00:00Z')
  const { awardDecision: read } = await awards.getAwardDecision(rfq.id, admin)
  assert.deepEqual(read.savings, award.savings)
})

test('a quote above the last price paid is recorded as costing more', async () => {
  // The last valve order is now 10.00 (PO-AS-LATER, from the test above).
  const { award } = await awardedAt('costs', valve, '10.5000')
  assert.deepEqual([award.savings.amount, award.savings.lines[0].lastPurchaseOrderId], ['-5.0000', 'PO-AS-LATER'])
})

test('an item never bought before has nothing to compare, and the record says so', async () => {
  const { award } = await awardedAt('new-item', gasket, '3.0000')
  assert.deepEqual([award.savings.amount, award.savings.comparedLineCount, award.savings.notComparedLineCount], [null, 0, 1])
  assert.deepEqual([award.savings.lines[0].lastPaidUnitPrice, award.savings.lines[0].comparison], [null, 'no_earlier_po'])
})
