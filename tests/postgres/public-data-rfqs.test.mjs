import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { PUBLIC_DATA_RFQ_RULES, planRfqs } from '../../scripts/public-data/plan.mjs'
import { seedRfqs } from '../../scripts/public-data/seed-rfqs.mjs'
import { scenarioCalendar } from '../../scripts/seed-history.mjs'

// The public-data seed's RFQs [assumed] (scripts/public-data/seed-rfqs.mjs),
// recorded through the app's own commands into a small workspace shaped like
// a public-data one: one RFQ collecting quotes (the item's supplier quoted
// and revised lower, a second supplier quoted once, the third has not
// quoted), one awarded to the lowest quote and ordered, one cancelled.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/public-data-rfqs.test.mjs

const tenantId = 'tenant-public-data-rfqs'
const seedDay = '2026-12-10'
const days = 100
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database' }
const identity = (userId, role, name) => ({ authenticated: true, tenantId, userId, role, name, source: 'local_walkthrough_scenario' })
const buyer = identity('pdr-buyer', 'manager', 'Dana Buyer')
const approver = identity('pdr-approver', 'admin', 'Alex Approver')
const supplierIdOf = (key) => `PDR-SUP-${key}`
const itemIdOf = (key) => `PDR-ITEM-${key}`
const calendar = scenarioCalendar(seedDay, 'Europe/London')
const { at, isoDay } = calendar
const metadata = { publicData: true, publicDataset: 'uci', scenarioAsOf: seedDay }

// Four code families' suppliers and one product each; the three best sellers
// get the RFQs. 20001 was last ordered 10 days ago at 1.28 (1.20 before);
// 21001 has no order, so its supplier terms' price stands.
const suppliers = ['20', '21', '22', '23'].map((key) => ({ key, name: `Supplier of ${key}xxx codes (assumed)` }))
const items = [
  { key: '20001', supplierKey: '20', units: 900, minimumOrderQuantity: 40, price: 1.28 },
  { key: '21001', supplierKey: '21', units: 800, minimumOrderQuantity: 30, price: 0.85 },
  { key: '22001', supplierKey: '22', units: 700, minimumOrderQuantity: 20, price: 2.5 },
  { key: '23001', supplierKey: '23', units: 10, minimumOrderQuantity: 10, price: 3 },
].map((item) => ({ ...item, sku: item.key, name: `Product ${item.key}`, category: 'Giftware' }))
const orders = [{ created: days - 30, lines: [{ itemKey: '20001' }] }, { created: days - 10, lines: [{ itemKey: '20001' }] }]
const priceOf = (item, index) => (item.key === '20001' && index < days - 20 ? 1.2 : item.price)
const plan = { dataset: 'uci', profile: { currency: 'GBP' }, days, offsetOf: (index) => index - days, items, rfqs: planRfqs({ items, suppliers, orders, days, priceOf }) }
const specOf = (state) => plan.rfqs.find((row) => row.state === state)
const day = (offset, time) => at(offset, time).toISOString()
const money = (value) => Math.round(value * 100) / 100

let prisma
let result
test.before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run through scripts/run-postgres-test-files.mjs against its disposable server.')
  prisma = await createPrismaClient(process.env)
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'GB', locale: 'en-GB', currency: 'GBP', timezone: 'Europe/London' } })
  await prisma.user.create({ data: { id: buyer.userId, tenantId, email: 'buyer@public-data-rfqs.invalid', name: buyer.name, role: 'manager' } })
  await prisma.user.create({ data: { id: approver.userId, tenantId, email: 'approver@public-data-rfqs.invalid', name: approver.name, role: 'admin' } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: approver.userId })
  await prisma.warehouse.create({ data: { id: 'PDR-WH', tenantId, code: 'PDR-WH', name: 'Main warehouse', status: 'active' } })
  for (const user of [buyer, approver]) await prisma.userWarehouseScope.create({ data: { id: `${user.userId}-scope`, tenantId, userId: user.userId, warehouseId: 'PDR-WH', accessLevel: 'operate' } })
  await prisma.supplier.createMany({ data: suppliers.map((supplier) => ({ id: supplierIdOf(supplier.key), tenantId, code: `SUP-${supplier.key}`, name: supplier.name, status: 'active', metadata: { ...metadata, assumed: true } })) })
  await prisma.item.createMany({ data: items.map((item) => ({ id: itemIdOf(item.key), tenantId, sku: item.sku, name: item.name, category: item.category, unit: 'pcs', preferredSupplierId: supplierIdOf(item.supplierKey), metadata: { ...metadata, defaultWarehouseId: 'PDR-WH' } })) })
  result = await seedRfqs(prisma, { plan, env, buyer, approver, tenantId, calendar, warehouseId: 'PDR-WH', itemIdOf, supplierIdOf, metadata, retrying: (work) => work() })
})
test.after(async () => { await prisma?.$disconnect() })

const rfqFor = (state) => prisma.rfq.findFirstOrThrow({
  where: { tenantId, id: result.records.find((row) => row.state === state).rfqId },
  include: { lines: true, supplierParticipations: true, quotations: { include: { revisions: { include: { lines: true }, orderBy: { revisionNumber: 'asc' } } } }, awardDecisions: true },
})

test('the plan picks the three best sellers, each inviting its own supplier and two others', () => {
  assert.deepEqual(plan.rfqs.map((row) => [row.state, row.itemKey, row.invited[0]]), [['collecting', '20001', '20'], ['awarded', '21001', '21'], ['cancelled', '22001', '22']])
  assert.deepEqual([specOf('collecting').priceFrom, specOf('collecting').unitPrice], ['last_purchase_order', 1.28])
  assert.deepEqual([specOf('awarded').priceFrom, specOf('awarded').unitPrice], ['supplier_terms', 0.85])
  const { records, ...summary } = result
  assert.deepEqual(summary, { rfqs: 3, byState: { collecting: 1, awarded: 1, cancelled: 1 }, purchaseRequests: 3, purchaseOrders: 1 })
  assert.deepEqual(records.map((row) => [row.state, Boolean(row.purchaseOrderId)]), [['collecting', false], ['awarded', true], ['cancelled', false]])
  assert.equal(new Set(records.map((row) => row.requestId)).size, 3)
})

test('each RFQ comes from its own approved request, raised by the buyer and approved by a second person', async () => {
  for (const [state, status] of [['collecting', 'approved'], ['awarded', 'converted'], ['cancelled', 'approved']]) {
    const spec = specOf(state)
    const rfq = await rfqFor(state)
    const request = await prisma.purchaseRequest.findUniqueOrThrow({ where: { id: rfq.sourceRequestId }, include: { lines: true } })
    assert.equal(request.status, status, state)
    assert.equal(request.linkedRfqId, rfq.id)
    assert.deepEqual([request.lines.length, request.lines[0].itemId, Number(request.lines[0].quantity), Number(request.lines[0].unitPrice)], [1, itemIdOf(spec.itemKey), spec.quantity, spec.unitPrice])
    const approval = request.metadata.timeline.find((entry) => entry.action === 'approve')
    assert.equal(approval.actorId, approver.userId)
    assert.equal(request.metadata.timeline.find((entry) => entry.action === 'create').actorId, buyer.userId)
    assert.deepEqual([request.metadata.assumed, request.metadata.rfqStateAssumed, request.metadata.publicDataset], [true, state, 'uci'])
    // Dated by the plan, the commands' audit rows too.
    assert.equal(request.createdAt.toISOString(), day(spec.raised - days, '09:00'))
    const approved = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, entityId: request.id, action: 'purchase_request_approve' } })
    assert.equal(approved.createdAt.toISOString(), day(spec.raised - days, '14:00'))
    // Three suppliers invited: the item's own and two others, opened on the plan's day.
    assert.deepEqual(rfq.supplierParticipations.map((row) => row.supplierId).sort(), spec.invited.map(supplierIdOf).sort())
    assert.equal(rfq.createdAt.toISOString(), day(spec.opened - days, '09:30'))
    const opened = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, entityId: rfq.id, action: 'rfq_open' } })
    assert.equal(opened.createdAt.toISOString(), day(spec.opened - days, '09:40'))
    assert.equal(rfq.dueDate.toISOString().slice(0, 10), isoDay(spec.due - days))
    assert.deepEqual([rfq.currency, rfq.metadata.assumed, rfq.metadata.rfqStateAssumed, rfq.metadata.quotePriceBasisAssumed.unitPrice], ['GBP', true, state, spec.unitPrice])
    assert.equal(rfq.lines.length, 1)
    assert.equal(Number(rfq.lines[0].quantity), spec.quantity)
  }
})

test('collecting quotes: the item\'s supplier revised lower, the second quoted once, the third has not quoted', async () => {
  const spec = specOf('collecting')
  const rfq = await rfqFor('collecting')
  assert.equal(rfq.status, 'collecting_quotes')
  // The first quote moved it, through the supplier response command.
  assert.equal(rfq.metadata.collectingQuotesSetBySeed, undefined)
  assert.deepEqual(rfq.metadata.timeline.map((entry) => entry.action).filter((action) => action === 'collect_quotes'), ['collect_quotes'])
  assert.equal(rfq.dueDate.toISOString().slice(0, 10), isoDay(PUBLIC_DATA_RFQ_RULES.days.collecting.due))
  assert.equal(rfq.awardDecisions.length, 0)
  assert.equal(rfq.linkedPoId, null)
  const [own, second, third] = spec.invited.map(supplierIdOf)
  const quoteOf = (supplierId) => rfq.quotations.find((row) => row.supplierId === supplierId)
  // 1.28 at +5%, then -4%, in whole pence; two revisions, the latest is the quote.
  const revised = quoteOf(own)
  assert.deepEqual(revised.revisions.map((row) => [row.revisionNumber, row.status, Number(row.lines[0].unitPrice)]), [[1, 'submitted', 1.34], [2, 'submitted', 1.23]])
  assert.equal(Number(revised.quotedAmount), money(1.23 * spec.quantity))
  assert.equal(revised.revisions[1].submittedAt.toISOString(), day(PUBLIC_DATA_RFQ_RULES.days.collecting.revised, '11:00'))
  assert.equal(revised.revisions[0].lines[0].deliveryDate.toISOString().slice(0, 10), isoDay(PUBLIC_DATA_RFQ_RULES.terms[0].deliveryDays))
  assert.equal(revised.createdAt.toISOString(), day(PUBLIC_DATA_RFQ_RULES.days.collecting.quoted[0], '10:00'))
  assert.deepEqual(revised.metadata.percentOfLastPurchasePriceAssumed, [5, -4])
  const revision = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, entityId: revised.id, action: 'supplier_quotation_revision_appended' } })
  assert.equal(revision.createdAt.toISOString(), day(PUBLIC_DATA_RFQ_RULES.days.collecting.revised, '11:00'))
  // The second supplier: once, at +3%.
  assert.deepEqual(quoteOf(second).revisions.map((row) => Number(row.lines[0].unitPrice)), [1.32])
  // The third: invited, no quote, labelled.
  assert.equal(quoteOf(third), undefined)
  const silent = rfq.supplierParticipations.find((row) => row.supplierId === third)
  assert.deepEqual([silent.status, silent.respondedAt, silent.metadata.noQuoteYetAssumed], ['invited_internal', null, true])
  assert.equal(silent.invitedAt.toISOString(), day(PUBLIC_DATA_RFQ_RULES.days.collecting.opened, '09:40'))
  for (const supplierId of [own, second]) assert.equal(rfq.supplierParticipations.find((row) => row.supplierId === supplierId).status, 'response_recorded')
})

test('awarded: the lowest of three quotes wins, and its purchase order is made from the award and issued', async () => {
  const spec = specOf('awarded')
  const rfq = await rfqFor('awarded')
  assert.equal(rfq.status, 'closed')
  // 0.85 at -4%, +3%, +7%, in whole pence.
  const prices = Object.fromEntries(rfq.quotations.map((row) => [row.supplierId, row.revisions.map((revision) => Number(revision.lines[0].unitPrice))]))
  assert.deepEqual(spec.invited.map((key) => prices[supplierIdOf(key)]), [[0.82], [0.88], [0.91]])
  const [award] = rfq.awardDecisions
  const won = rfq.quotations.find((row) => row.supplierId === supplierIdOf('21'))
  assert.deepEqual([award.supplierId, award.quotationId, award.quotationRevisionNumber, Number(award.quotedAmount), award.currency], [supplierIdOf('21'), won.id, 1, money(0.82 * spec.quantity), 'GBP'])
  assert.equal(award.decisionReason, 'Lowest price of the 3 quotes, delivered by the need-by date [assumed].')
  assert.deepEqual([award.decidedByActorId, award.decidedAt.toISOString()], [buyer.userId, day(PUBLIC_DATA_RFQ_RULES.days.awarded.awarded, '14:00')])
  // The order: from the award, to the awarded supplier at its price, issued; the RFQ links it.
  const order = await prisma.purchaseOrder.findFirstOrThrow({ where: { tenantId, sourceRfqId: rfq.id }, include: { lines: true } })
  assert.equal(rfq.linkedPoId, order.id)
  assert.equal(order.id, result.records.find((row) => row.state === 'awarded').purchaseOrderId)
  assert.deepEqual([order.supplierId, order.status, order.currency, order.sourceRequestId, order.metadata.procurementPath], [supplierIdOf('21'), 'issued', 'GBP', rfq.sourceRequestId, 'rfq'])
  assert.deepEqual(order.lines.map((line) => [line.itemId, Number(line.orderedQuantity), Number(line.unitPrice)]), [[itemIdOf('21001'), spec.quantity, 0.82]])
  assert.equal(order.expectedDate.toISOString().slice(0, 10), isoDay(PUBLIC_DATA_RFQ_RULES.terms[0].deliveryDays))
  assert.deepEqual([order.metadata.assumed, order.metadata.purchasingRule], [true, 'rfq_award'])
  assert.deepEqual([order.createdAt.toISOString(), order.issuedAt.toISOString()], [day(PUBLIC_DATA_RFQ_RULES.days.awarded.awarded, '15:00'), day(PUBLIC_DATA_RFQ_RULES.days.awarded.awarded, '15:30')])
  const issued = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, entityId: order.id, action: 'purchase_order_issue' } })
  assert.equal(issued.createdAt.toISOString(), day(PUBLIC_DATA_RFQ_RULES.days.awarded.awarded, '15:30'))
  assert.equal(await prisma.purchaseOrder.count({ where: { tenantId } }), 1)
})

test('cancelled: opened, then cancelled by the buyer with a reason before any quote', async () => {
  const rfq = await rfqFor('cancelled')
  assert.equal(rfq.status, 'cancelled')
  assert.equal(rfq.metadata.lastReason, 'Sourcing not needed: the current supplier\'s terms stand [assumed].')
  assert.equal(rfq.metadata.lastActorId, buyer.userId)
  assert.deepEqual([rfq.quotations.length, rfq.awardDecisions.length, rfq.linkedPoId], [0, 0, null])
  assert.ok(rfq.supplierParticipations.every((row) => row.status === 'invited_internal' && !row.metadata.noQuoteYetAssumed))
  const cancelled = await prisma.auditLog.findFirstOrThrow({ where: { tenantId, entityId: rfq.id, action: 'rfq_cancel' } })
  assert.equal(cancelled.createdAt.toISOString(), day(PUBLIC_DATA_RFQ_RULES.days.cancelled.cancelled, '11:00'))
})
