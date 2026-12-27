import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { AI_ASSISTANT_V2_UI_TOOLS } from '../../server/domain/ai-assistant-v2-ui-tools.mjs'
import { resolveProvisionedActor } from '../../server/domain/pilot-identity.mjs'
import { createRfqAwardDecisionService } from '../../server/domain/rfq-award-decision-service.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { getDirectProcurementDocument, mapPurchaseRequest } from '../../server/repositories/db-procurement-read-repository.mjs'
import { createDbMasterDataRepository } from '../../server/repositories/db-master-data-repository.mjs'
import { createProcurementRequestCommandService } from '../../server/services/procurement-request-command-service.mjs'

// Sourcing step 1: an awarded RFQ becomes its purchase order. The buyer
// reads the preview (awarded supplier, the RFQ's lines at the awarded quote's
// prices, the status the order starts in), confirms, and the order is made
// from the award; the RFQ closes with the order linked and the request is
// converted. Nothing is created without the award.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/rfq-award-purchase-order.test.mjs

const tenantId = 'tenant-rfq-award-po'
const admin = { identity: { authenticated: true, tenantId, userId: 'ap-admin', role: 'admin', source: 'signed-session' } }
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database' }
const line = (overrides = {}) => ({
  lineId: `ap-line-${Math.random()}`, sourceType: 'catalog_item', lineBasis: 'quantity',
  itemId: 'AP-ITEM', sku: 'AP-SKU', itemNameSnapshot: 'Valve', unitSnapshot: 'EA',
  supplierId: 'AP-HARBOR', quantity: 10, estimatedUnitPrice: 12.5, estimatedAmount: 125,
  currency: 'USD', targetWarehouseId: 'AP-WH', needByDate: '2026-12-15', ...overrides,
})

let prisma
let commands
let awards
test.before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run through scripts/run-postgres-test-files.mjs against its disposable server.')
  prisma = await createPrismaClient(process.env)
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
  await prisma.user.create({ data: { id: 'ap-admin', tenantId, email: 'ap-admin@rfq-award-po.invalid', name: 'Pat Admin', role: 'admin' } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: 'ap-admin' })
  await prisma.warehouse.create({ data: { id: 'AP-WH', tenantId, code: 'AP-WH', name: 'Main', status: 'active' } })
  await prisma.userWarehouseScope.create({ data: { id: 'ap-scope', tenantId, userId: 'ap-admin', warehouseId: 'AP-WH', accessLevel: 'operate' } })
  await prisma.supplier.create({ data: { id: 'AP-HARBOR', tenantId, code: 'AP-HARBOR', name: 'Harbor Supply', status: 'active' } })
  await prisma.supplier.create({ data: { id: 'AP-NORTH', tenantId, code: 'AP-NORTH', name: 'North Supply', status: 'active' } })
  await prisma.item.create({ data: { id: 'AP-ITEM', tenantId, sku: 'AP-SKU', name: 'Valve', unit: 'EA', preferredSupplierId: 'AP-HARBOR', metadata: { defaultWarehouseId: 'AP-WH', purchasable: true } } })
  commands = createProcurementRequestCommandService({ prisma, masterData: createDbMasterDataRepository({ env, prisma }), env, now: () => new Date('2026-12-01T15:00:00Z') })
  awards = createRfqAwardDecisionService({ prisma, now: () => new Date('2026-12-02T15:00:00Z') })
})
test.after(async () => { await prisma?.$disconnect() })

// An approved request, its RFQ collecting quotes, North Supply's quote at
// `price` for 10 on each line (one per warehouse), and (unless award is
// false) the award to that quote.
async function rfqWithQuote(key, { award = true, price = '11.0000', delivery = '2026-12-10', warehouses = ['AP-WH'] } = {}) {
  const pr = await commands.createPurchaseRequest({ idempotencyKey: `${key}-pr`, lines: warehouses.map((targetWarehouseId) => line({ targetWarehouseId })) }, admin)
  await commands.transitionPurchaseRequest(pr.id, 'submit', { expectedVersion: 1 }, admin)
  await commands.transitionPurchaseRequest(pr.id, 'approve', { expectedVersion: 2 }, admin)
  const { rfq } = await commands.createRfqFromPurchaseRequest(pr.id, { expectedVersion: 3, invitedSupplierIds: ['AP-HARBOR', 'AP-NORTH'] }, admin)
  await prisma.rfq.update({ where: { id: rfq.id }, data: { status: 'collecting_quotes' } })
  const rfqLines = await prisma.rfqLine.findMany({ where: { rfqId: rfq.id } })
  const lineAmount = (Number(price) * 10).toFixed(4)
  const amount = (Number(price) * 10 * rfqLines.length).toFixed(4)
  const quotationId = `${key}-quote`
  const revisionId = `${key}-revision`
  await prisma.supplierQuotation.create({ data: { id: quotationId, tenantId, rfqId: rfq.id, supplierId: 'AP-NORTH', status: 'submitted', currency: 'USD', quotedAmount: amount } })
  await prisma.supplierQuotationRevision.create({ data: {
    id: revisionId, tenantId, quotationId, revisionNumber: 1, status: 'submitted', currency: 'USD', quotedAmount: amount, source: 'test',
    deliveryDate: new Date(`${delivery}T00:00:00Z`),
    lines: { create: rfqLines.map((rfqLine, index) => ({ id: `${key}-revision-line${index || ''}`, rfqLineId: rfqLine.id, quantity: '10.0000', unitPrice: price, amount: lineAmount })) },
  } })
  if (award) {
    await awards.createAwardDecision(rfq.id, {
      supplierId: 'AP-NORTH', quotationId, quotationRevisionId: revisionId, expectedQuotationRevisionNumber: 1,
      decisionReason: 'Lower price, same lead time.', idempotencyKey: `${key}-award`,
    }, admin)
  }
  return { pr, rfq }
}

test('the preview shows the awarded supplier, lines and prices, and creates nothing', async () => {
  const { pr, rfq } = await rfqWithQuote('preview')
  const before = await prisma.purchaseOrder.count({ where: { tenantId } })
  const preview = await commands.previewPurchaseOrderFromAward(rfq.id, admin)
  assert.deepEqual(preview.issues, [])
  assert.equal(preview.rfqNumber, rfq.number)
  assert.equal(preview.purchaseRequestNumber, pr.number)
  assert.deepEqual([preview.supplierId, preview.supplierName, preview.currency, preview.amount, preview.status], ['AP-NORTH', 'North Supply', 'USD', '110.0000', 'approved'])
  assert.equal(preview.decisionReason, 'Lower price, same lead time.')
  assert.equal(preview.orders.length, 1)
  const [orderLine] = preview.orders[0].lines
  // The awarded quote's price, not the request's estimate; dated by the
  // quote's delivery date, with the need-by date kept beside it.
  assert.deepEqual([orderLine.sku, orderLine.quantity, orderLine.unitPrice, orderLine.amount, orderLine.promisedDate, orderLine.needByDate], ['AP-SKU', '10.0000', '11.0000', '110.0000', '2026-12-10', '2026-12-15'])
  assert.equal(preview.orders[0].warehouseId, 'AP-WH')
  // By number too.
  assert.equal((await commands.previewPurchaseOrderFromAward(rfq.number, admin)).rfqId, rfq.id)
  assert.equal(await prisma.purchaseOrder.count({ where: { tenantId } }), before)
})

test('confirming makes the order from the award, closes the RFQ and converts the request; a repeat is a replay', async () => {
  const { pr, rfq } = await rfqWithQuote('order', { price: '9.5000' })
  const result = await commands.createPurchaseOrderFromAward(rfq.id, {}, admin)
  assert.equal(result.idempotentReplay, false)
  assert.equal(result.createdPurchaseOrders.length, 1)
  const [order] = result.createdPurchaseOrders
  assert.match(order.number, /^PO-\d{6}-\d{4}$/)
  const row = await prisma.purchaseOrder.findUnique({ where: { id: order.id }, include: { lines: true } })
  assert.deepEqual([row.supplierId, row.supplierName, row.status, row.currency, String(row.amount)], ['AP-NORTH', 'North Supply', 'approved', 'USD', '95'])
  assert.deepEqual([row.sourceRfqId, row.sourceRequestId, row.metadata.procurementPath, row.metadata.sourceRfqNumber], [rfq.id, pr.id, 'rfq', rfq.number])
  assert.equal(row.lines.length, 1)
  assert.deepEqual([String(row.lines[0].orderedQuantity), String(row.lines[0].unitPrice)], ['10', '9.5'])
  assert.equal(row.expectedDate.toISOString().slice(0, 10), '2026-12-10')
  // Approved with its request, as a request conversion is.
  assert.equal(row.metadata.approvalTimeline[0].via, 'approved_purchase_request')
  assert.equal(row.metadata.approvalTimeline[0].rfqId, rfq.id)

  const closed = await prisma.rfq.findUnique({ where: { id: rfq.id } })
  assert.deepEqual([closed.status, closed.linkedPoId, closed.awardedSupplier], ['closed', order.id, 'North Supply'])
  assert.equal(result.rfq.status, 'closed')
  const request = await prisma.purchaseRequest.findUnique({ where: { id: pr.id } })
  assert.deepEqual([request.status, request.linkedPoId, request.metadata.procurementPath], ['converted', order.id, 'rfq'])
  // The request names its orders, and its own history has both steps.
  assert.deepEqual(request.metadata.linkedPurchaseOrderIds, [order.id])
  const history = await prisma.auditLog.findMany({ where: { tenantId, entityType: 'PurchaseRequest', entityId: pr.id, action: { in: ['rfq_created_from_purchase_request', 'purchase_request_converted_to_purchase_orders'] } }, orderBy: { createdAt: 'asc' } })
  assert.deepEqual(history.map((entry) => entry.action), ['rfq_created_from_purchase_request', 'purchase_request_converted_to_purchase_orders'])
  assert.ok(history[0].summary.includes(rfq.number) && history[1].summary.includes(order.number))

  const audits = await prisma.auditLog.findMany({ where: { tenantId, action: { in: ['purchase_order_created_from_rfq_award', 'rfq_award_converted_to_purchase_order'] }, OR: [{ entityId: order.id }, { entityId: rfq.id }] } })
  assert.deepEqual(audits.map((entry) => entry.action).sort(), ['purchase_order_created_from_rfq_award', 'rfq_award_converted_to_purchase_order'])
  assert.match(audits.find((entry) => entry.action === 'rfq_award_converted_to_purchase_order').summary, new RegExp(`from the award of RFQ ${rfq.number}: ${order.number}\\.$`))

  const again = await commands.createPurchaseOrderFromAward(rfq.id, {}, admin)
  assert.equal(again.idempotentReplay, true)
  assert.equal(await prisma.purchaseOrder.count({ where: { tenantId, sourceRfqId: rfq.id } }), 1)
  // Once ordered, the preview names the order instead of offering another.
  const after = await commands.previewPurchaseOrderFromAward(rfq.id, admin)
  assert.equal(after.issues[0].code, 'DOWNSTREAM_OBJECT_ALREADY_EXISTS')
  assert.match(after.issues[0].message, new RegExp(order.number))
})

test('an award for two warehouses makes two orders, and the RFQ and its request name both', async () => {
  await prisma.warehouse.create({ data: { id: 'AP-WH-2', tenantId, code: 'AP-WH-2', name: 'Second', status: 'active' } })
  await prisma.userWarehouseScope.create({ data: { id: 'ap-scope-2', tenantId, userId: 'ap-admin', warehouseId: 'AP-WH-2', accessLevel: 'operate' } })
  const { pr, rfq } = await rfqWithQuote('two', { warehouses: ['AP-WH', 'AP-WH-2'] })
  const { createdPurchaseOrders } = await commands.createPurchaseOrderFromAward(rfq.id, {}, admin)
  const ids = createdPurchaseOrders.map((order) => order.id).sort()
  assert.equal(ids.length, 2)
  const page = await getDirectProcurementDocument(prisma, 'rfq', rfq.id, tenantId)
  assert.deepEqual([...page.linkedPurchaseOrderIds].sort(), ids)
  const request = await prisma.purchaseRequest.findUnique({ where: { id: pr.id }, include: { lines: true } })
  assert.deepEqual([...mapPurchaseRequest(request).linkedPurchaseOrderIds].sort(), ids)
  // A request ordered through an RFQ before its orders were listed: the first.
  const { linkedPurchaseOrderIds, ...metadata } = request.metadata
  assert.equal(linkedPurchaseOrderIds.length, 2)
  assert.deepEqual(mapPurchaseRequest({ ...request, metadata }).linkedPurchaseOrderIds, [request.linkedPoId])
  assert.deepEqual(mapPurchaseRequest({ ...request, linkedPoId: null, metadata }).linkedPurchaseOrderIds, [])
})

// The price just agreed is the one the next request should start from. The
// buyer ticks it on the same dialog; unticked, the price list stays as it was.
const priceLink = async (supplierId = 'AP-NORTH') => (await prisma.runtimeRecord.findFirst({ where: { tenantId, recordKey: `AP-ITEM::${supplierId}` } }))?.payload ?? null
test('with savePrices the awarded price becomes the supplier\'s price list, in the same step', async () => {
  const first = await rfqWithQuote('prices-new', { price: '10.2500' })
  const change = { itemId: 'AP-ITEM', sku: 'AP-SKU', itemName: 'Valve', to: { price: '10.25', currency: 'USD' } }
  assert.deepEqual((await commands.previewPurchaseOrderFromAward(first.rfq.id, admin)).priceChanges, [{ ...change, from: null }])
  assert.equal(await priceLink(), null)
  await commands.createPurchaseOrderFromAward(first.rfq.id, { savePrices: true }, admin)
  const added = await priceLink()
  assert.deepEqual([added.referencePrice, added.currency, added.approved, added.active, added.preferred], [10.25, 'USD', true, true, false])
  // The item keeps its own preferred supplier.
  assert.equal((await prisma.item.findUnique({ where: { id: 'AP-ITEM' } })).preferredSupplierId, 'AP-HARBOR')
  const audit = await prisma.auditLog.findFirst({ where: { tenantId, entityType: 'item_supplier' }, orderBy: { createdAt: 'desc' } })
  assert.equal(audit.summary, `Added supplier AP-NORTH for item AP-SKU (price awarded in ${first.rfq.number})`)

  // The same price again: nothing to save.
  const same = await rfqWithQuote('prices-same', { price: '10.2500' })
  assert.deepEqual((await commands.previewPurchaseOrderFromAward(same.rfq.id, admin)).priceChanges, [])

  // Another price replaces only the price; the lead time and minimum stay.
  await prisma.runtimeRecord.updateMany({ where: { tenantId, recordKey: 'AP-ITEM::AP-NORTH' }, data: { payload: { ...added, leadTimeDays: 14, minimumOrderQuantity: 5 } } })
  const next = await rfqWithQuote('prices-next', { price: '9.0000' })
  assert.deepEqual((await commands.previewPurchaseOrderFromAward(next.rfq.id, admin)).priceChanges, [{ ...change, from: { price: '10.25', currency: 'USD' }, to: { price: '9', currency: 'USD' } }])
  await commands.createPurchaseOrderFromAward(next.rfq.id, { savePrices: true }, admin)
  const updated = await priceLink()
  assert.deepEqual([updated.referencePrice, updated.leadTimeDays, updated.minimumOrderQuantity, updated.version], [9, 14, 5, 2])

  // Not ticked: ordered, and the price list is left alone.
  const left = await rfqWithQuote('prices-left', { price: '8.0000' })
  await commands.createPurchaseOrderFromAward(left.rfq.id, {}, admin)
  assert.equal((await priceLink()).referencePrice, 9)
})

test('a preferred supplier without a price yet stays preferred when its price is saved', async () => {
  await prisma.runtimeRecord.deleteMany({ where: { tenantId, recordKey: 'AP-ITEM::AP-NORTH' } })
  const { rfq } = await rfqWithQuote('prices-preferred')
  await prisma.item.update({ where: { id: 'AP-ITEM' }, data: { preferredSupplierId: 'AP-NORTH' } })
  await commands.createPurchaseOrderFromAward(rfq.id, { savePrices: true }, admin)
  assert.equal((await priceLink()).preferred, true)
  assert.equal((await prisma.item.findUnique({ where: { id: 'AP-ITEM' } })).preferredSupplierId, 'AP-NORTH')
  await prisma.item.update({ where: { id: 'AP-ITEM' }, data: { preferredSupplierId: 'AP-HARBOR' } })
})

test('the price list an item keeps on itself is compared, and an item bought in another unit is left out', async () => {
  await prisma.runtimeRecord.deleteMany({ where: { tenantId, recordKey: 'AP-ITEM::AP-NORTH' } })
  const item = await prisma.item.findUnique({ where: { id: 'AP-ITEM' } })
  const withMeta = (metadata) => prisma.item.update({ where: { id: 'AP-ITEM' }, data: { preferredSupplierId: 'AP-NORTH', metadata: { ...item.metadata, ...metadata } } })
  const { rfq } = await rfqWithQuote('prices-legacy', { price: '6.0000' })
  const changes = async () => (await commands.previewPurchaseOrderFromAward(rfq.id, admin)).priceChanges
  await withMeta({ referencePrice: 6.5, purchaseCurrency: 'USD' })
  assert.deepEqual((await changes()).map((row) => [row.from, row.to]), [[{ price: '6.5', currency: 'USD' }, { price: '6', currency: 'USD' }]])
  await withMeta({ referencePrice: 6, purchaseCurrency: 'USD' })
  assert.deepEqual(await changes(), [])
  await withMeta({ referencePrice: 60, purchaseCurrency: 'USD', purchaseUnit: 'BOX' })
  assert.deepEqual(await changes(), [])
  await prisma.item.update({ where: { id: 'AP-ITEM' }, data: { preferredSupplierId: item.preferredSupplierId, metadata: item.metadata } })
})

test('a role that may order but not change supplier prices is not offered it, and is refused', async () => {
  const { rfq } = await rfqWithQuote('prices-role', { price: '7.0000' })
  const before = await prisma.purchaseOrder.count({ where: { tenantId } })
  const grants = { where: { tenantId, permissionCode: 'master_data.item.manage' } }
  const lost = await prisma.tenantRolePermission.findMany(grants)
  await prisma.tenantRolePermission.deleteMany(grants)
  try {
    assert.deepEqual((await commands.previewPurchaseOrderFromAward(rfq.id, admin)).priceChanges, [])
    await assert.rejects(commands.createPurchaseOrderFromAward(rfq.id, { savePrices: true }, admin), (error) => error.code === 'PRICE_LIST_NOT_PERMITTED' && error.status === 403)
    assert.equal(await prisma.purchaseOrder.count({ where: { tenantId } }), before)
    // Ordering itself still works for them.
    assert.equal((await commands.createPurchaseOrderFromAward(rfq.id, {}, admin)).createdPurchaseOrders.length, 1)
  } finally {
    await prisma.tenantRolePermission.createMany({ data: lost })
  }
})

test('without an award nothing is ordered', async () => {
  const { rfq } = await rfqWithQuote('unawarded', { award: false })
  const preview = await commands.previewPurchaseOrderFromAward(rfq.id, admin)
  assert.deepEqual(preview.issues.map((entry) => entry.code), ['RFQ_NOT_AWARDED'])
  assert.deepEqual(preview.orders, [])
  await assert.rejects(commands.createPurchaseOrderFromAward(rfq.id, {}, admin), (error) => {
    assert.deepEqual([error.code, error.status], ['RFQ_NOT_AWARDED', 409])
    return true
  })
  assert.equal(await prisma.purchaseOrder.count({ where: { tenantId, sourceRfqId: rfq.id } }), 0)
  assert.equal((await prisma.rfq.findUnique({ where: { id: rfq.id } })).status, 'collecting_quotes')
})

test('an unknown RFQ is not found', async () => {
  await assert.rejects(commands.previewPurchaseOrderFromAward('RFQ-NOPE', admin), (error) => error.code === 'ENTITY_NOT_FOUND' && error.status === 404)
})

// The assistant's RFQ card (offer_record_actions) reads the same records: a
// complete quote to choose, then the order, then nothing.
test('the assistant offers the award, then the order, and nothing once the order is made', async () => {
  const actor = await resolveProvisionedActor(prisma, admin.identity)
  const offer = AI_ASSISTANT_V2_UI_TOOLS.find((entry) => entry.name === 'offer_record_actions')
  const card = async (rfq) => {
    const ref = { type: 'rfq', id: rfq.id, label: rfq.number }
    const results = new Map([['tu_1', { tool: 'list_rfqs', output: { rows: [{ rfq: rfq.number, ref }] } }]])
    return offer.build({ source: 'list_rfqs#1', ref: { type: 'rfq', id: rfq.id } }, { actor, prisma, tenantId, results, env })
  }
  const { rfq } = await rfqWithQuote('card', { award: false })
  const choose = await card(rfq)
  assert.deepEqual([choose.component, choose.props?.steps, choose.props?.invitation?.suppliers], ['rfq_actions', ['award', 'quote'], [{ id: 'AP-HARBOR', name: 'Harbor Supply' }]], JSON.stringify(choose))
  await awards.createAwardDecision(rfq.id, { supplierId: 'AP-NORTH', quotationId: 'card-quote', quotationRevisionId: 'card-revision', expectedQuotationRevisionNumber: 1, decisionReason: 'Only quote.', idempotencyKey: 'card-award' }, admin)
  assert.deepEqual((await card(rfq)).props, { ref: { type: 'rfq', id: rfq.id, label: rfq.number }, steps: ['order'], later: [], invitation: null })
  await commands.createPurchaseOrderFromAward(rfq.id, {}, admin)
  assert.equal((await card(rfq)).error?.code, 'nothing_to_offer')
})
