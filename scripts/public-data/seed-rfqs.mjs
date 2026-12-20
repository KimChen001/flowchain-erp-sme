// Records the plan's RFQs [assumed] (planRfqs and PUBLIC_DATA_RFQ_RULES in
// plan.mjs; the public data has no sourcing) through FlowChain's own request,
// RFQ, supplier response, award and purchase order commands, each step on its
// own day:
//   collecting  the buyer raises a purchase request and a second person
//               approves it; the buyer turns it into an RFQ inviting three
//               suppliers and opens it; the item's supplier's quote is
//               recorded and then revised lower, the second supplier's once,
//               and the third has not quoted
//   awarded     the same with all three quotes; the buyer awards the lowest
//               price with a reason, makes the purchase order from the award
//               (the RFQ closes, the request is converted) and issues it
//   cancelled   raised, approved, turned into an RFQ and opened; then the
//               buyer cancels it with a reason, before any quote
// Nothing in FlowChain moves an RFQ from open to collecting quotes yet
// (design audit L1-32), and the award needs that status: the seed sets it
// itself when the first quote is recorded, and labels it.
// The commands stamp the seed's own clock; each record is then dated by the
// plan and labelled assumed, as the purchase requests are (seed-requests.mjs).
// Quotation revisions and award decisions are append-only, so their own
// createdAt stays the time the seed ran; their submitted and decided times are
// the plan's.
import { createRfqAwardDecisionService } from '../../server/domain/rfq-award-decision-service.mjs'
import { createRfqSupplierResponseCommandService } from '../../server/domain/rfq-supplier-response-command-service.mjs'
import { createDbProcurementCommandService } from '../../server/domain/procurement-db-command-service.mjs'
import { createDbMasterDataRepository } from '../../server/repositories/db-master-data-repository.mjs'
import { createProcurementRequestCommandService } from '../../server/services/procurement-request-command-service.mjs'
import { PUBLIC_DATA_STOCK_UNIT } from './plan.mjs'
import { REQUEST_PERMISSIONS } from './seed-requests.mjs'

// What the buyer needs beyond raising requests (turning them into RFQs,
// issuing orders): recording quotes and awarding. The second person needs
// REQUEST_REVIEW_PERMISSIONS (seed-requests.mjs) to approve the requests.
export const RFQ_PERMISSIONS = [...REQUEST_PERMISSIONS, 'procurement.rfq_response.create', 'procurement.rfq_response.revise', 'procurement.rfq_award.create']

const TIMES = Object.freeze({ create: '09:00', submit: '09:10', decide: '14:00', rfq: '09:30', open: '09:40', revise: '11:00', cancel: '11:00', award: '14:00', convert: '15:00', issue: '15:30' })
// A supplier's first quote, by its place among the invited suppliers.
const QUOTE_TIMES = Object.freeze(['10:00', '15:00', '16:00'])
const REASONS = Object.freeze({
  awarded: (quotes) => `Lowest price of the ${quotes} quotes, delivered by the need-by date [assumed].`,
  cancelled: 'Sourcing not needed: the current supplier\'s terms stand [assumed].',
})
const RFQ_STATUS_OF = Object.freeze({ collecting: 'collecting_quotes', awarded: 'closed', cancelled: 'cancelled' })
const REQUEST_STATUS_OF = Object.freeze({ collecting: 'approved', awarded: 'converted', cancelled: 'approved' })
const round2 = (value) => Math.round(value * 100) / 100

// The step FlowChain has no command for (design audit L1-32): an open RFQ
// whose first quote is in starts collecting quotes. Versioned and recorded in
// the RFQ's timeline the way transitionRfq records its moves.
async function startCollectingQuotes(prisma, { tenantId, rfqId, at, actorId }) {
  const row = await prisma.rfq.findFirstOrThrow({ where: { tenantId, id: rfqId } })
  if (row.status !== 'open') throw new Error(`RFQ ${row.number || row.id} is ${row.status}, not open.`)
  const meta = row.metadata || {}
  const version = Number(meta.version ?? 0)
  await prisma.rfq.update({
    where: { id: row.id },
    data: {
      status: 'collecting_quotes',
      metadata: {
        ...meta, version: version + 1, lastAction: 'collect_quotes', lastActorId: actorId, lastReason: null, collectingQuotesSetBySeed: true,
        timeline: [...(Array.isArray(meta.timeline) ? meta.timeline : []), { action: 'collect_quotes', actorId, at: at.toISOString(), reason: null }],
      },
    },
  })
  return version + 1
}

// buyer and approver: identities of the buyer (RFQ_PERMISSIONS) and of a
// second person who may approve requests. itemIdOf(key) and
// supplierIdOf(key): the seed's ids. retrying(work) runs a command again
// after a serializable conflict. Returns { rfqs, byState, purchaseRequests,
// purchaseOrders, records: [{ state, requestId, rfqId, purchaseOrderId }] }.
export async function seedRfqs(prisma, { plan, env, buyer, approver, tenantId, calendar, warehouseId, itemIdOf, supplierIdOf, metadata, retrying }) {
  const { at, isoDay } = calendar
  const offset = plan.offsetOf
  const currency = plan.profile.currency
  let clock = new Date()
  const now = () => clock
  const commands = createProcurementRequestCommandService({ prisma, masterData: createDbMasterDataRepository({ env, prisma }), env, now })
  const responses = createRfqSupplierResponseCommandService({ prisma, env, now })
  const awards = createRfqAwardDecisionService({ prisma, env, now })
  const orders = createDbProcurementCommandService({ prisma, env, now })
  const asBuyer = { identity: buyer }
  const asApprover = { identity: approver }
  const itemOf = new Map(plan.items.map((item) => [item.key, item]))
  const recorded = []
  for (const spec of plan.rfqs || []) {
    const item = itemOf.get(spec.itemKey)
    const key = (step) => `public-data:${plan.dataset}:rfq:${step}:${spec.key}`
    const times = {}
    const step = (name, day, time = TIMES[name]) => {
      clock = at(offset(day), time)
      times[name] = clock
    }
    const dayOf = (index) => isoDay(offset(index))
    const needBy = dayOf(spec.needBy)

    // The purchase request, approved by a second person.
    step('create', spec.raised)
    let request = await retrying(() => commands.createPurchaseRequest({
      idempotencyKey: key('create'), defaultNeedByDate: needBy, defaultCurrency: currency,
      reason: `Sourcing: quotes for ${item.sku} from ${spec.invited.length} suppliers [assumed].`,
      lines: [{
        lineId: `${plan.dataset}-rfq-${spec.key}-1`, sourceType: 'catalog_item', lineBasis: 'quantity',
        itemId: itemIdOf(item.key), sku: item.sku, itemNameSnapshot: item.name, unitSnapshot: PUBLIC_DATA_STOCK_UNIT,
        supplierId: supplierIdOf(spec.supplierKey), quantity: spec.quantity, estimatedUnitPrice: spec.unitPrice, estimatedAmount: round2(spec.quantity * spec.unitPrice),
        currency, targetWarehouseId: warehouseId, needByDate: needBy,
      }],
    }, asBuyer))
    const move = async (name, action, context) => {
      step(name, spec.raised)
      const version = request.version
      request = await retrying(() => commands.transitionPurchaseRequest(request.id, action, { idempotencyKey: key(action), expectedVersion: version }, context))
    }
    await move('submit', 'submit', asBuyer)
    await move('decide', 'approve', asApprover)

    // The RFQ, inviting the item's supplier and two others, opened.
    step('rfq', spec.opened)
    const requestVersion = request.version
    let rfq = (await retrying(() => commands.createRfqFromPurchaseRequest(request.id, {
      idempotencyKey: key('rfq'), expectedVersion: requestVersion, invitedSupplierIds: spec.invited.map(supplierIdOf), dueDate: dayOf(spec.due), title: `${item.sku} ${item.name}`,
    }, asBuyer))).rfq
    step('open', spec.opened)
    const openVersion = rfq.version
    rfq = await retrying(() => commands.transitionRfq(rfq.id, 'open', { idempotencyKey: key('open'), expectedVersion: openVersion }, asBuyer))
    let rfqVersion = rfq.version

    // The quotes and revisions, in time order. The first one starts the RFQ
    // collecting quotes.
    const rfqLines = await prisma.rfqLine.findMany({ where: { tenantId, rfqId: rfq.id }, orderBy: { id: 'asc' } })
    const events = spec.quotes.flatMap((quote) => quote.revisions.map((revision, index) => ({ quote, revision, index, at: at(offset(revision.day), index === 0 ? QUOTE_TIMES[quote.position] : TIMES.revise) })))
      .sort((a, b) => a.at - b.at || a.quote.position - b.quote.position)
    const quotations = new Map()
    for (const { quote, revision, index, at: quotedAt } of events) {
      clock = quotedAt
      const supplierId = supplierIdOf(quote.supplierKey)
      const delivery = dayOf(revision.delivery)
      const input = {
        idempotencyKey: key(`quote-${quote.position + 1}-${index + 1}`), expectedVersion: index, submissionMode: 'submitted', currency, submittedAt: quotedAt.toISOString(), deliveryDate: delivery,
        lines: rfqLines.map((line) => ({ rfqLineId: line.id, quantity: String(spec.quantity), unitPrice: revision.unitPrice.toFixed(2), deliveryDate: delivery })),
      }
      const result = index === 0
        ? await retrying(() => responses.recordInitialResponse(rfq.id, { ...input, supplierId }, asBuyer))
        : await retrying(() => responses.appendRevision(rfq.id, supplierId, input, asBuyer))
      const entry = quotations.get(quote.supplierKey) || { id: result.quotationId, times: [] }
      entry.times.push(quotedAt)
      Object.assign(entry, { revisionId: result.revisionId, revisionNumber: result.revisionNumber })
      quotations.set(quote.supplierKey, entry)
      if (!times.collecting) {
        times.collecting = quotedAt
        rfqVersion = await startCollectingQuotes(prisma, { tenantId, rfqId: rfq.id, at: quotedAt, actorId: buyer.userId })
      }
    }

    // Awarded: the award to the lowest price, its purchase order, issued.
    let purchaseOrder = null
    if (spec.award) {
      const won = quotations.get(spec.award.supplierKey)
      step('award', spec.award.day)
      await retrying(() => awards.createAwardDecision(rfq.id, {
        supplierId: supplierIdOf(spec.award.supplierKey), quotationId: won.id, quotationRevisionId: won.revisionId, expectedQuotationRevisionNumber: won.revisionNumber,
        decisionReason: REASONS.awarded(spec.quotes.length), idempotencyKey: key('award'),
      }, asBuyer))
      step('convert', spec.award.day)
      const preview = await commands.previewPurchaseOrderFromAward(rfq.id, asBuyer)
      if (preview.issues.length) throw new Error(`RFQ ${spec.key} cannot be ordered: ${preview.issues.map((issue) => issue.message).join(' ')}`)
      purchaseOrder = (await retrying(() => commands.createPurchaseOrderFromAward(rfq.id, { idempotencyKey: key('convert') }, asBuyer))).createdPurchaseOrders[0]
      step('issue', spec.award.day)
      const { version: orderVersion } = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrder.id }, select: { version: true } })
      await retrying(() => orders.issuePurchaseOrder(purchaseOrder.id, { idempotencyKey: key('issue'), expectedVersion: orderVersion }, asBuyer))
    }

    // Cancelled: by the buyer, with a reason, before any quote.
    if (spec.cancelled !== null) {
      step('cancel', spec.cancelled)
      const version = rfqVersion
      await retrying(() => commands.transitionRfq(rfq.id, 'cancel', { idempotencyKey: key('cancel'), expectedVersion: version, reason: REASONS.cancelled }, asBuyer))
    }

    const [rfqRow, requestRow] = await Promise.all([
      prisma.rfq.findUniqueOrThrow({ where: { id: rfq.id }, select: { status: true } }),
      prisma.purchaseRequest.findUniqueOrThrow({ where: { id: request.id }, select: { status: true } }),
    ])
    if (rfqRow.status !== RFQ_STATUS_OF[spec.state]) throw new Error(`RFQ ${spec.key} is ${rfqRow.status}, not ${RFQ_STATUS_OF[spec.state]}.`)
    if (requestRow.status !== REQUEST_STATUS_OF[spec.state]) throw new Error(`The purchase request of RFQ ${spec.key} is ${requestRow.status}, not ${REQUEST_STATUS_OF[spec.state]}.`)
    recorded.push({ spec, requestId: request.id, rfqId: rfq.id, purchaseOrderId: purchaseOrder?.id || null, quotations, times })
  }

  // Labels and business times.
  const label = { ...metadata, assumed: true }
  const retime = async (entityId, action, createdAt) => {
    if (createdAt) await prisma.auditLog.updateMany({ where: { tenantId, entityId, ...(action ? { action } : {}) }, data: { createdAt } })
  }
  for (const { spec, requestId, rfqId, purchaseOrderId, quotations, times } of recorded) {
    const request = await prisma.purchaseRequest.findUniqueOrThrow({ where: { id: requestId }, select: { metadata: true } })
    await prisma.purchaseRequest.update({ where: { id: requestId }, data: { createdAt: times.create, metadata: { ...(request.metadata || {}), ...label, requestStateAssumed: REQUEST_STATUS_OF[spec.state], rfqStateAssumed: spec.state } } })
    await retime(requestId, 'purchase_request_created', times.create)
    await retime(requestId, 'purchase_request_submit', times.submit)
    await retime(requestId, 'purchase_request_approve', times.decide)

    const rfq = await prisma.rfq.findUniqueOrThrow({ where: { id: rfqId }, select: { metadata: true } })
    await prisma.rfq.update({
      where: { id: rfqId },
      data: {
        createdAt: times.rfq,
        metadata: {
          ...(rfq.metadata || {}), ...label, rfqStateAssumed: spec.state,
          // Each quote: the last purchase price moved by its supplier's percent.
          quotePriceBasisAssumed: { rule: spec.priceFrom, unitPrice: spec.unitPrice, priceDate: isoDay(offset(spec.priceDay)) },
        },
      },
    })
    await retime(rfqId, 'rfq_created_from_purchase_request', times.rfq)
    await retime(rfqId, 'rfq_open', times.open)
    await retime(rfqId, 'rfq_cancel', times.cancel)
    await retime(rfqId, 'rfq_award_converted_to_purchase_order', times.convert)

    const participations = await prisma.rfqSupplierParticipation.findMany({ where: { tenantId, rfqId }, select: { id: true, supplierId: true, metadata: true } })
    const quoted = new Set([...quotations.keys()].map(supplierIdOf))
    for (const participation of participations) {
      // An invited supplier without a quote has not quoted yet [assumed].
      const noQuote = spec.state !== 'cancelled' && !quoted.has(participation.supplierId)
      await prisma.rfqSupplierParticipation.update({ where: { id: participation.id }, data: { createdAt: times.rfq, metadata: { ...(participation.metadata || {}), ...label, ...(noQuote ? { noQuoteYetAssumed: true } : {}) } } })
    }
    for (const quote of spec.quotes) {
      const quotation = quotations.get(quote.supplierKey)
      const row = await prisma.supplierQuotation.findUniqueOrThrow({ where: { id: quotation.id }, select: { metadata: true } })
      await prisma.supplierQuotation.update({ where: { id: quotation.id }, data: { createdAt: quotation.times[0], metadata: { ...(row.metadata || {}), ...label, percentOfLastPurchasePriceAssumed: quote.revisions.map((revision) => revision.percent) } } })
      await retime(quotation.id, 'supplier_response_recorded', quotation.times[0])
      await retime(quotation.id, 'supplier_quotation_revision_appended', quotation.times[1])
    }
    if (times.award) {
      const award = await prisma.rfqAwardDecision.findFirstOrThrow({ where: { tenantId, rfqId }, select: { id: true } })
      await retime(award.id, 'rfq_award_decision_recorded', times.award)
    }
    if (purchaseOrderId) {
      const order = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrderId }, select: { metadata: true, lines: { select: { id: true } } } })
      await prisma.purchaseOrder.update({ where: { id: purchaseOrderId }, data: { createdAt: times.convert, metadata: { ...(order.metadata || {}), ...label, purchasingRule: 'rfq_award' } } })
      await retime(purchaseOrderId, null, times.convert)
      await retime(purchaseOrderId, 'purchase_order_issue', times.issue)
      for (const line of order.lines) await retime(line.id, null, times.convert)
    }
  }
  const byState = Object.fromEntries([...new Set(recorded.map((row) => row.spec.state))].map((state) => [state, recorded.filter((row) => row.spec.state === state).length]))
  return {
    rfqs: recorded.length,
    byState,
    purchaseRequests: recorded.length,
    purchaseOrders: recorded.filter((row) => row.purchaseOrderId).length,
    records: recorded.map((row) => ({ state: row.spec.state, requestId: row.requestId, rfqId: row.rfqId, purchaseOrderId: row.purchaseOrderId })),
  }
}
