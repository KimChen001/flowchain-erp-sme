import { isImportedHistory } from './imported-history.mjs'
import { ReceivingCommandError } from './receiving-posting-command-service.mjs'
import { procurementDocumentNumber } from '../../shared/document-numbering.mjs'
import {
  availableRecordLedger,
  buildReceivingPostingPlan,
  buildReceivingReversalPlan,
  receivingDecimalString,
  receivingDecimalUnits,
  receivingFulfillmentStatus,
  receivingLocationKey,
  receivingMovementNetUnits,
  receivingWorkflowStatus,
} from './receiving-transaction-policy.mjs'
import { assertWarehouseAccess, hasWarehouseAccess, resolveProvisionedActor } from './pilot-identity.mjs'
import { isPurchaseOrderLineClosed } from './open-purchase-order.mjs'
import { REJECTED_TAKEN_OFF_ACTION, REPLACEMENT_ASKED_ACTION, rejectedGoodsOf } from './rejected-goods.mjs'
import { currentPromisedDay } from './purchase-order-promise-dates.mjs'
import { assertAuthorized, can } from '../auth/authorization-service.mjs'
import { RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES } from './procurement-status-authority.mjs'
import { lessReleasedGoods } from './return-quantity-ledger.mjs'

const ZERO = 0n
const text = (value = '') => String(value ?? '').trim()
const decimal = (value) => receivingDecimalString(receivingDecimalUnits(value ?? '0'))
const iso = (value) => value ? new Date(value).toISOString() : null
// Timeline labels name statuses and movement types in words; the stored codes
// stay in each event's data.
const TIMELINE_STATUS_LABELS = {
  draft: 'Draft', approved: 'Approved', issued: 'Issued', cancelled: 'Cancelled', closed: 'Closed',
  not_received: 'Not received', partially_received: 'Partially received', fully_received: 'Fully received',
}
const TIMELINE_MOVEMENT_LABELS = { receipt_posting: 'Receipt posting', receipt_reversal: 'Receipt reversal' }
const statusText = (value) => TIMELINE_STATUS_LABELS[value] || text(value) || 'Unknown'
const movementText = (value) => TIMELINE_MOVEMENT_LABELS[value] || 'Inventory movement'

function fail(code, message, status = 400, details) {
  throw new ReceivingCommandError(code, message, status, details)
}

function tenantScope(context = {}) {
  const identity = context.identity || context
  if (!identity?.authenticated) fail('AUTHENTICATION_REQUIRED', 'Authentication is required.', 401)
  const tenantId = text(identity.tenantId)
  if (!tenantId) fail('TENANT_CONTEXT_REQUIRED', 'A server-resolved tenant context is required.', 403)
  return { tenantId, actorId: text(identity.userId), identity }
}

export const fulfillmentStatus = receivingFulfillmentStatus

export const workflowStatusOf = receivingWorkflowStatus

function lotSerialCapability(line) {
  return {
    state: line?.lotNumber || line?.serialData ? 'schema-ready' : 'not-requested',
    postingAvailable: false,
    message: 'Lot/Serial posting is not connected in this beta.',
  }
}

async function loadAggregate(prisma, tenantId, receivingDocumentId) {
  // A receipt opens by its id or by the number it shows (GRN-202611-0008), as
  // requests, RFQs and orders do (design audit L1-24); the id is tried first.
  const receivingDocument = await prisma.receivingDocument.findFirst({ where: { id: receivingDocumentId, tenantId }, include: { lines: true } })
    || (receivingDocumentId ? await prisma.receivingDocument.findFirst({ where: { tenantId, documentNumber: { equals: String(receivingDocumentId), mode: 'insensitive' } }, include: { lines: true } }) : null)
  if (!receivingDocument) fail('RECEIVING_NOT_FOUND', 'Receiving document was not found.', 404)
  const purchaseOrder = receivingDocument.poId
    ? await prisma.purchaseOrder.findFirst({ where: { id: receivingDocument.poId, tenantId }, include: { lines: true } })
    : null
  if (!purchaseOrder) fail('RECEIVING_NOT_FOUND', 'Related purchase order was not found.', 404)
  const warehouseIds = [...new Set([receivingDocument.warehouseId, ...receivingDocument.lines.map((line) => line.warehouseId)].filter(Boolean))]
  const warehouses = warehouseIds.length ? await prisma.warehouse.findMany({ where: { tenantId, id: { in: warehouseIds } } }) : []
  const supplier = receivingDocument.supplierId
    ? await prisma.supplier.findFirst({ where: { tenantId, id: receivingDocument.supplierId } })
    : null
  return { receivingDocument, purchaseOrder, warehouses: new Map(warehouses.map((row) => [row.id, row])), supplier }
}

// The other receipts of the same order that are posted, with their lines, for
// what was received before this one. Read only for a posted receipt.
async function loadOtherPostedReceipts(prisma, tenantId, grn) {
  if (grn.postingStatus !== 'posted' || !grn.poId) return []
  return prisma.receivingDocument.findMany({
    where: { tenantId, poId: grn.poId, postingStatus: 'posted', id: { not: grn.id } },
    select: { id: true, poId: true, postingStatus: true, postedAt: true, createdAt: true, lines: { select: { purchaseOrderLineId: true, acceptedQty: true } } },
  })
}

// Whether goods of this posted receipt still wait for a supplier invoice: a
// line of its order received more, over every posted receipt, than its invoices
// claim (the bill form's own count, operational-finance-read-service.mjs).
async function waitsForInvoice(prisma, tenantId, grn, otherReceipts) {
  const lineIds = [...new Set(grn.lines.map((line) => line.purchaseOrderLineId).filter(Boolean))]
  if (!lineIds.length) return true
  const add = (totals, rows, quantity) => rows.reduce((sum, row) => sum.set(row.purchaseOrderLineId, (sum.get(row.purchaseOrderLineId) || ZERO) + receivingDecimalUnits(quantity(row) ?? '0')), totals)
  const received = add(new Map(), [grn, ...otherReceipts].flatMap((doc) => doc.lines), (line) => line.acceptedQty)
  const billed = add(new Map(), await lessReleasedGoods({ prisma, tenantId, sourceDocumentType: 'ReceivingDocument', lines: await prisma.supplierInvoiceLine.findMany({
    where: { purchaseOrderLineId: { in: lineIds }, supplierInvoice: { tenantId, status: { in: [...RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES] } } },
    select: { id: true, purchaseOrderLineId: true, quantity: true },
  }) }), (line) => line.quantity)
  return lineIds.some((id) => (received.get(id) || ZERO) > (billed.get(id) || ZERO))
}

// Which receipts were posted before this one: by posting time, then creation
// time, then id, so two receipts never both count as before the other.
const instant = (value) => { const time = value ? new Date(value).getTime() : NaN; return Number.isFinite(time) ? time : null }
const postedOrder = (doc) => [instant(doc.postedAt), instant(doc.createdAt), text(doc.id)]
function postedBefore(other, grn) {
  const [a, b] = [postedOrder(other), postedOrder(grn)]
  for (let index = 0; index < 2; index += 1) {
    if (a[index] !== null && b[index] !== null && a[index] !== b[index]) return a[index] < b[index]
  }
  return a[2] < b[2]
}

// The accepted quantity on each PO line, in units, of the order's other
// posted (not reversed) receipts: those posted before this one (before) and
// those posted after it (after). A receipt posted later had not arrived when
// this one was posted, so it is not "received before" (UI review 7b,
// finding 5); after lets a received quantity no receipt accounts for (an
// older record) be told apart.
export function acceptedAroundByPoLine(grn = {}, receipts = []) {
  const before = new Map()
  const after = new Map()
  for (const other of receipts) {
    if (!other || other.id === grn.id || other.postingStatus !== 'posted' || other.poId !== grn.poId) continue
    const target = postedBefore(other, grn) ? before : after
    for (const line of other.lines || []) {
      if (!line.purchaseOrderLineId) continue
      target.set(line.purchaseOrderLineId, (target.get(line.purchaseOrderLineId) || ZERO) + receivingDecimalUnits(line.acceptedQty ?? '0'))
    }
  }
  return { before, after }
}

// One receipt line's PO quantities, in units. A posted receipt shows what was
// received on the line before it (acceptedBefore, from earlier receipts only,
// plus any received quantity no receipt accounts for) and what was still open
// just after it. A receipt not posted, or reversed, counts nothing itself, so
// it shows everything posted so far and what is open now: nothing on a line
// whose remainder was closed.
export function receiptLineProgress({ posted, closed = false, ordered, currentReceived, acceptedBefore = ZERO, acceptedAfter = ZERO, documentAccepted = ZERO }) {
  if (!posted) return { previous: currentReceived, remaining: closed ? ZERO : ordered - currentReceived }
  const unaccounted = currentReceived - acceptedBefore - acceptedAfter - documentAccepted
  const previous = acceptedBefore + (unaccounted > ZERO ? unaccounted : ZERO)
  return { previous, remaining: ordered - previous - documentAccepted }
}

// The day these goods were promised for: the earliest expected day among the
// order lines on the receipt, so the page can say when they came late.
export function receiptPromisedDay(grn, po) {
  const onReceipt = new Set(grn.lines.map((line) => line.purchaseOrderLineId).filter(Boolean))
  return po.lines.filter((line) => onReceipt.has(line.id)).map((line) => currentPromisedDay(line, po)).filter(Boolean).sort()[0] || null
}

function detailModel(aggregate, capabilities = {}, availableActions = {}) {
  const { receivingDocument: grn, purchaseOrder: po, warehouses, supplier, otherReceipts = [] } = aggregate
  const accepted = acceptedAroundByPoLine(grn, otherReceipts)
  const poLines = new Map(po.lines.map((line) => [line.id, line]))
  const posted = grn.postingStatus === 'posted'
  const documentAcceptedByPoLine = grn.lines.reduce((result, line) => {
    if (line.purchaseOrderLineId) result.set(line.purchaseOrderLineId, (result.get(line.purchaseOrderLineId) || ZERO) + receivingDecimalUnits(line.acceptedQty))
    return result
  }, new Map())
  const lines = grn.lines.map((line) => {
    const poLine = poLines.get(line.purchaseOrderLineId) || {}
    const currentlyApplied = posted ? receivingDecimalUnits(line.acceptedQty) : ZERO
    const { previous, remaining } = receiptLineProgress({
      posted,
      closed: isPurchaseOrderLineClosed(poLine),
      ordered: receivingDecimalUnits(poLine.orderedQuantity),
      currentReceived: receivingDecimalUnits(poLine.receivedQuantity),
      acceptedBefore: accepted.before.get(line.purchaseOrderLineId) || ZERO,
      acceptedAfter: accepted.after.get(line.purchaseOrderLineId) || ZERO,
      documentAccepted: documentAcceptedByPoLine.get(line.purchaseOrderLineId) || ZERO,
    })
    const warehouse = warehouses.get(line.warehouseId || grn.warehouseId)
    return {
      id: line.id,
      poLineId: line.purchaseOrderLineId,
      itemId: line.itemId,
      sku: line.sku,
      itemName: line.itemName,
      orderedQuantity: decimal(poLine.orderedQuantity),
      previouslyReceivedQuantity: receivingDecimalString(previous < ZERO ? ZERO : previous),
      documentAcceptedQuantity: decimal(line.acceptedQty),
      currentlyAppliedQuantity: receivingDecimalString(currentlyApplied),
      acceptedQuantity: decimal(line.acceptedQty),
      rejectedQuantity: decimal(line.rejectedQty),
      rejectionReason: text(line.metadata?.rejectionReason) || null,
      remainingReceivableQuantity: receivingDecimalString(remaining < ZERO ? ZERO : remaining),
      unit: line.unit || poLine.unit,
      warehouse: warehouse ? { id: warehouse.id, code: warehouse.code, name: warehouse.name } : null,
      location: line.location || '',
      lotSerialCapability: lotSerialCapability(line),
    }
  })
  return {
    receivingDocument: {
      id: grn.id, documentNumber: grn.documentNumber || grn.id, workflowStatus: grn.workflowStatus,
      postingStatus: grn.postingStatus, qualityStatus: grn.status, version: grn.version,
      arrivedAt: iso(grn.arrivedAt), promisedDay: receiptPromisedDay(grn, po), postedAt: iso(grn.postedAt), postedById: grn.postedById,
      reversedAt: iso(grn.reversedAt), reversedById: grn.reversedById, reversalReason: grn.reversalReason,
      receiver: grn.receiver, supplier: supplier ? { id: supplier.id, code: supplier.code, name: supplier.name } : { id: grn.supplierId, name: grn.supplierName || po.supplierName || 'Unknown' },
      warehouse: warehouses.get(grn.warehouseId) || null, currency: grn.currency,
      ...(isImportedHistory(grn) ? { importedHistory: true } : {}),
    },
    purchaseOrder: {
      id: po.id, number: procurementDocumentNumber(po), workflowStatus: workflowStatusOf(po), fulfillmentStatus: fulfillmentStatus(po.lines), version: po.version,
      supplier: { id: po.supplierId, name: po.supplierName || grn.supplierName || 'Unknown' }, expectedDate: iso(po.expectedDate),
    },
    lines,
    postingSummary: { lineCount: lines.length, acceptedQuantity: receivingDecimalString(lines.reduce((sum, line) => sum + receivingDecimalUnits(line.acceptedQuantity), ZERO)), rejectedQuantity: receivingDecimalString(lines.reduce((sum, line) => sum + receivingDecimalUnits(line.rejectedQuantity), ZERO)) },
    capabilities,
    availableActions,
    limitations: ['Lot/Serial posting is not connected in this beta.'],
  }
}

export function createReceivingWorkbenchQueryService({ prisma, capabilities = {} } = {}) {
  if (!prisma) throw new Error('Prisma client is required for receiving workbench queries.')

  async function authorizedAggregate(scope, receivingDocumentId) {
    const aggregate = await loadAggregate(prisma, scope.tenantId, receivingDocumentId)
    const actor = await resolveProvisionedActor(prisma, scope.identity, { allowMissingTestActor: true })
    assertAuthorized({ actor, permission: 'receiving.read', tenantId: actor.tenantId })
    const warehouseIds = [...new Set([aggregate.receivingDocument.warehouseId, ...aggregate.receivingDocument.lines.map(line => line.warehouseId)].filter(Boolean))]
    assertWarehouseAccess(actor, warehouseIds, 'read', { maskExistence: true })
    return { aggregate, actor, warehouseIds }
  }

  async function getReceivingDetail({ receivingDocumentId }, context) {
    const scope = tenantScope(context)
    const { aggregate, actor, warehouseIds } = await authorizedAggregate(scope, receivingDocumentId)
    const { receivingDocument: grn, purchaseOrder: po } = aggregate
    const requiredPermission = grn.postingStatus === 'posted' ? 'receiving.reverse' : 'receiving.post'
    const roleAllowed = can({ actor, permission: requiredPermission, tenantId: actor.tenantId })
    const warehouseAllowed = hasWarehouseAccess(actor, warehouseIds, 'operate')
    const operation = grn.postingStatus === 'posted' ? 'reverse' : 'post'
    const capability = operation === 'reverse' ? capabilities.reversal : capabilities.posting
    const policy = operation === 'reverse'
      ? await buildReceivingReversalPlan({ prisma, tenantId: scope.tenantId, receivingDocument: grn, purchaseOrder: po })
      : await buildReceivingPostingPlan({ prisma, tenantId: scope.tenantId, receivingDocument: grn, purchaseOrder: po })
    const blockingReasonCodes = [
      ...(!capability?.enabled ? ['CAPABILITY_NOT_AVAILABLE'] : []),
      ...(!roleAllowed ? ['PERMISSION_DENIED'] : []),
      ...(!warehouseAllowed ? ['WAREHOUSE_SCOPE_DENIED'] : []),
      ...policy.blockingIssues.map((issue) => issue.code),
    ]
    const allowed = blockingReasonCodes.length === 0
    // A posted receipt something else holds (an invoice, a return, stock
    // already used) keeps its Reverse button for someone who may reverse it:
    // the review says why it cannot be done, and nothing can be confirmed. One
    // imported with its order never had anything to reverse.
    const reversalExplained = operation === 'reverse' && Boolean(capability?.enabled) && roleAllowed && warehouseAllowed
      && !policy.blockingIssues.some((issue) => ['RECEIVING_IMPORTED_HISTORY', 'RECEIVING_ALREADY_REVERSED'].includes(issue.code))
    // A draft is edited and submitted before it can be posted.
    const draftOpen = grn.workflowStatus === 'draft' && grn.postingStatus === 'unposted'
      && Boolean(capabilities.posting?.enabled) && can({ actor, permission: 'receiving.prepare', tenantId: actor.tenantId }) && warehouseAllowed
    // A receipt that was never posted can be cancelled, as a draft or ready.
    const canCancel = grn.postingStatus === 'unposted' && ['draft', 'ready_for_receiving'].includes(grn.workflowStatus)
      && Boolean(capabilities.posting?.enabled) && can({ actor, permission: 'receiving.prepare', tenantId: actor.tenantId }) && warehouseAllowed
    const otherReceipts = await loadOtherPostedReceipts(prisma, scope.tenantId, grn)
    return detailModel({ ...aggregate, otherReceipts }, capabilities, {
      canEditDraft: draftOpen,
      canSubmit: draftOpen,
      canCancel,
      canPost: operation === 'post' && allowed,
      canReverse: operation === 'reverse' && allowed,
      canViewReversal: grn.postingStatus === 'reversed',
      canRecordInvoice: grn.postingStatus === 'posted' && can({ actor, permission: 'finance.supplier_invoice.create', tenantId: actor.tenantId })
        && await waitsForInvoice(prisma, scope.tenantId, grn, otherReceipts),
      primaryAction: grn.postingStatus === 'reversed' ? 'view_reversal' : allowed || reversalExplained ? operation : null,
      blockingReasonCodes: [...new Set(blockingReasonCodes)],
    })
  }

  async function getReceivingImpactPreview({ receivingDocumentId, operation }, context) {
    const scope = tenantScope(context)
    const { aggregate } = await authorizedAggregate(scope, receivingDocumentId)
    const { receivingDocument: grn, purchaseOrder: po } = aggregate
    if (!['post', 'reverse'].includes(operation)) fail('RECEIVING_VALIDATION_FAILED', 'operation must be post or reverse.')
    const policy = operation === 'post'
      ? await buildReceivingPostingPlan({ prisma, tenantId: scope.tenantId, receivingDocument: grn, purchaseOrder: po })
      : await buildReceivingReversalPlan({ prisma, tenantId: scope.tenantId, receivingDocument: grn, purchaseOrder: po })
    const { quantityPlans: _quantityPlans, originalMovements: _originalMovements, ...preview } = policy
    return preview
  }

  // The receipt with its order and what was done about the goods it turned
  // away (rejected-goods.mjs), for someone who may see the receipt.
  async function getRejectedGoods({ receivingDocumentId }, context) {
    const scope = tenantScope(context)
    const { aggregate, actor } = await authorizedAggregate(scope, receivingDocumentId)
    const { receivingDocument, purchaseOrder } = aggregate
    const audits = await prisma.auditLog.findMany({
      where: { tenantId: scope.tenantId, entityType: 'ReceivingDocument', entityId: receivingDocument.id, action: { in: [REPLACEMENT_ASKED_ACTION, REJECTED_TAKEN_OFF_ACTION] } },
      orderBy: { createdAt: 'asc' }, include: { actor: { select: { name: true } } },
    })
    return { actor, receivingDocument, purchaseOrder, audits, lines: rejectedGoodsOf({ receivingDocument, purchaseOrder, audits }) }
  }

  async function getReceivingEvidenceTimeline({ receivingDocumentId }, context) {
    const scope = tenantScope(context)
    const { aggregate } = await authorizedAggregate(scope, receivingDocumentId)
    const [movements, audits, executions] = await Promise.all([
      prisma.inventoryMovement.findMany({ where: { tenantId: scope.tenantId, relatedGrnId: receivingDocumentId }, orderBy: { occurredAt: 'asc' } }),
      prisma.auditLog.findMany({ where: { tenantId: scope.tenantId, entityType: 'ReceivingDocument', entityId: receivingDocumentId }, orderBy: { createdAt: 'asc' } }),
      prisma.businessCommandExecution.findMany({ where: { tenantId: scope.tenantId, entityType: 'ReceivingDocument', entityId: receivingDocumentId }, orderBy: { createdAt: 'asc' } }),
    ])
    // Audit rows name the person by user id; the timeline shows their name.
    const actorIds = [...new Set(audits.map((audit) => audit.actorId).filter(Boolean))]
    const people = actorIds.length ? await prisma.user.findMany({ where: { tenantId: scope.tenantId, id: { in: actorIds } }, select: { id: true, name: true, email: true } }) : []
    const actorNames = new Map(people.map((person) => [person.id, text(person.name) || text(person.email)]))
    const events = [{ id: `created-${receivingDocumentId}`, type: 'business_fact', event: 'receiving_created', occurredAt: iso(aggregate.receivingDocument.createdAt), label: `Receiving ${aggregate.receivingDocument.documentNumber || receivingDocumentId} created`, postedFact: true }]
    for (const movement of movements) events.push({ id: movement.id, type: 'business_fact', event: 'inventory_movement_created', occurredAt: iso(movement.occurredAt), label: `${movementText(movement.movementType)} · ${movement.sku} · ${receivingDecimalString(receivingDecimalUnits(movement.quantityIn) - receivingDecimalUnits(movement.quantityOut))}`, actorId: movement.actorId, postedFact: true, data: { movementId: movement.id, postingBatchId: movement.postingBatchId, quantityIn: decimal(movement.quantityIn), quantityOut: decimal(movement.quantityOut), reversalOfMovementId: movement.reversalOfMovementId } })
    for (const audit of audits) {
      const metadata = audit.metadata && typeof audit.metadata === 'object' ? audit.metadata : {}
      events.push({ id: audit.id, type: 'audit', event: audit.action, occurredAt: iso(audit.createdAt), label: audit.summary, actorId: audit.actorId, actorName: actorNames.get(audit.actorId) || null, postedFact: false, data: metadata })
      for (const [index, change] of (metadata.balanceChanges || []).entries()) {
        events.push({ id: `${audit.id}-balance-${index}`, type: 'business_fact', event: 'inventory_balance_changed', occurredAt: iso(audit.createdAt), label: `Inventory ${change.sku} balance ${change.before.onHandQuantity} → ${change.after.onHandQuantity}`, actorId: audit.actorId, postedFact: true, data: change })
      }
      for (const [index, change] of (metadata.purchaseOrderLineChanges || []).entries()) {
        events.push({ id: `${audit.id}-po-line-${index}`, type: 'business_fact', event: 'purchase_order_line_received_changed', occurredAt: iso(audit.createdAt), label: `PO received ${change.receivedBefore} → ${change.receivedAfter}`, actorId: audit.actorId, postedFact: true, data: change })
      }
      if (metadata.poWorkflowBefore != null && metadata.poWorkflowAfter != null && metadata.poWorkflowBefore !== metadata.poWorkflowAfter) {
        events.push({ id: `${audit.id}-po-workflow`, type: 'business_fact', event: 'purchase_order_workflow_changed', occurredAt: iso(audit.createdAt), label: `PO workflow ${statusText(metadata.poWorkflowBefore)} → ${statusText(metadata.poWorkflowAfter)}`, actorId: audit.actorId, postedFact: true, data: { before: metadata.poWorkflowBefore, after: metadata.poWorkflowAfter } })
      }
      if (metadata.poFulfillmentBefore != null && metadata.poFulfillmentAfter != null && metadata.poFulfillmentBefore !== metadata.poFulfillmentAfter) {
        events.push({ id: `${audit.id}-po-fulfillment`, type: 'business_fact', event: 'purchase_order_fulfillment_changed', occurredAt: iso(audit.createdAt), label: `PO fulfillment ${statusText(metadata.poFulfillmentBefore)} → ${statusText(metadata.poFulfillmentAfter)}`, actorId: audit.actorId, postedFact: true, data: { before: metadata.poFulfillmentBefore, after: metadata.poFulfillmentAfter } })
      } else if (metadata.poFulfillmentBefore == null && metadata.poFulfillmentAfter == null && metadata.before?.poStatus !== metadata.after?.poStatus) {
        events.push({ id: `${audit.id}-po-legacy-status`, type: 'limitation', event: 'legacy_purchase_order_status_interpretation', occurredAt: iso(audit.createdAt), label: `Legacy mixed PO status ${statusText(metadata.before?.poStatus)} → ${statusText(metadata.after?.poStatus)}; workflow and fulfillment cannot be separated.`, actorId: audit.actorId, postedFact: false })
      }
    }
    for (const execution of executions) events.push({ id: execution.id, type: 'human_activity', event: execution.commandType, occurredAt: iso(execution.completedAt || execution.createdAt), label: `${execution.commandType} command ${execution.status}`, postedFact: false, data: { idempotencyKey: execution.idempotencyKey, idempotentReplay: false } })
    events.push({ id: `lot-serial-${receivingDocumentId}`, type: 'limitation', event: 'lot_serial_unavailable', occurredAt: iso(aggregate.receivingDocument.updatedAt), label: 'Lot/Serial posting is not connected in this beta.', postedFact: false })
    return { receivingDocumentId, events: events.sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt))) }
  }

  async function getReceivingSmartLinks({ receivingDocumentId }, context) {
    const scope = tenantScope(context)
    const { aggregate } = await authorizedAggregate(scope, receivingDocumentId)
    const movements = await prisma.inventoryMovement.findMany({ where: { tenantId: scope.tenantId, relatedGrnId: receivingDocumentId } })
    const balanceKeys = [...new Map(movements.map((movement) => {
      const locationKey = receivingLocationKey(movement.locationKey || movement.location)
      const value = { sku: movement.sku, warehouseId: movement.warehouseId || null, warehouseKey: movement.warehouseId || '', locationKey }
      return [`${value.sku}\u0000${value.warehouseKey}\u0000${value.locationKey}`, value]
    })).values()]
    const [balanceCount, auditCount] = await Promise.all([
      balanceKeys.length ? prisma.inventoryBalance.count({ where: { tenantId: scope.tenantId, OR: balanceKeys.map((key) => ({ sku: key.sku, warehouseKey: key.warehouseKey, locationKey: key.locationKey })) } }) : 0,
      prisma.auditLog.count({ where: { tenantId: scope.tenantId, entityType: 'ReceivingDocument', entityId: receivingDocumentId } }),
    ])
    const reversals = movements.filter((movement) => movement.movementType === 'receipt_reversal')
    // A link with nothing behind it says why: the English sentence, and a code
    // the page shows in the interface language.
    const link = (value) => ({ unavailableReason: value.enabled ? null : 'No authoritative records are available.', unavailableReasonCode: value.enabled ? null : 'NO_RECORDS', ...value })
    return { links: [
      link({ label: 'Purchase Order', count: 1, targetRouteId: 'procurement:order-detail', targetType: 'purchase_order', targetId: aggregate.purchaseOrder.id, targetNumber: procurementDocumentNumber(aggregate.purchaseOrder), filter: {}, enabled: true }),
      link({ label: 'Movements', count: movements.length, targetRouteId: 'inventory:movements', targetType: 'inventory_movement', targetId: receivingDocumentId, filter: { relatedGrnId: receivingDocumentId }, enabled: movements.length > 0 }),
      link({ label: 'Balances', count: balanceCount, targetRouteId: 'inventory:stock', targetType: 'inventory_balance', targetId: receivingDocumentId, filter: { balanceKeys }, enabled: balanceCount > 0 }),
      link({ label: 'Audit', count: auditCount, targetRouteId: 'settings:audit', targetType: 'audit', targetId: receivingDocumentId, filter: { entityType: 'ReceivingDocument', entityId: receivingDocumentId }, enabled: auditCount > 0 }),
      link({ label: 'Reversal', count: reversals.length, targetRouteId: 'inventory:movements', targetType: 'receipt_reversal', targetId: reversals[0]?.id || receivingDocumentId, filter: { relatedGrnId: receivingDocumentId, movementType: 'receipt_reversal' }, enabled: reversals.length > 0 }),
    ] }
  }

  async function getReceivingReconciliation({ receivingDocumentId }, context) {
    const scope = tenantScope(context)
    await authorizedAggregate(scope, receivingDocumentId)
    const grnMovements = await prisma.inventoryMovement.findMany({ where: { tenantId: scope.tenantId, relatedGrnId: receivingDocumentId }, orderBy: { occurredAt: 'asc' } })
    const keys = [...new Map(grnMovements.map((movement) => {
      const locationKey = receivingLocationKey(movement.locationKey || movement.location)
      const value = { sku: movement.sku, warehouseId: movement.warehouseId || null, warehouseKey: movement.warehouseId || '', locationKey }
      return [`${value.sku}\u0000${value.warehouseKey}\u0000${value.locationKey}`, value]
    })).values()]
    if (!keys.length) return { receivingDocumentId, status: 'unavailable', entries: [], reason: 'No inventory movements exist for this receiving document.' }
    const entries = await Promise.all(keys.map(async (key) => {
      const [movements, balance] = await Promise.all([
        prisma.inventoryMovement.findMany({ where: { tenantId: scope.tenantId, sku: key.sku, warehouseId: key.warehouseId, locationKey: key.locationKey, status: 'posted' }, select: { id: true, quantityIn: true, quantityOut: true, adjustmentQty: true, movementType: true, metadata: true } }).then(availableRecordLedger),
        prisma.inventoryBalance.findUnique({ where: { tenantId_sku_warehouseKey_locationKey: { tenantId: scope.tenantId, sku: key.sku, warehouseKey: key.warehouseKey, locationKey: key.locationKey } } }),
      ])
      const calculated = movements.reduce((sum, movement) => sum + receivingMovementNetUnits(movement), ZERO)
      if (!balance) return { ...key, status: 'unavailable', calculatedQuantity: receivingDecimalString(calculated), recordedQuantity: null, differenceQuantity: null, movementIds: movements.map((movement) => movement.id), reason: 'Inventory balance is missing.' }
      const recorded = receivingDecimalUnits(balance.onHandQuantity)
      const difference = recorded - calculated
      return { ...key, balanceId: balance.id, status: difference === ZERO ? 'matched' : 'mismatch', calculatedQuantity: receivingDecimalString(calculated), recordedQuantity: receivingDecimalString(recorded), differenceQuantity: receivingDecimalString(difference), movementIds: movements.map((movement) => movement.id), reason: difference === ZERO ? null : 'Recorded on-hand does not equal cumulative registered movements.' }
    }))
    const status = entries.some((entry) => entry.status === 'mismatch') ? 'mismatch' : entries.some((entry) => entry.status === 'unavailable') ? 'unavailable' : 'matched'
    return { receivingDocumentId, status, entries }
  }

  async function getPurchaseOrderReceivingSummary({ purchaseOrderId }, context) {
    const scope = tenantScope(context)
    const po = await prisma.purchaseOrder.findFirst({ where: { id: purchaseOrderId, tenantId: scope.tenantId }, include: { lines: true } })
    if (!po) fail('RECEIVING_NOT_FOUND', 'Purchase order was not found.', 404)
    const receipts = await prisma.receivingDocument.findMany({ where: { tenantId: scope.tenantId, poId: purchaseOrderId }, select: { id: true, postingStatus: true } })
    const movementCount = await prisma.inventoryMovement.count({ where: { tenantId: scope.tenantId, relatedPoId: purchaseOrderId } })
    return { purchaseOrder: { id: po.id, number: procurementDocumentNumber(po), workflowStatus: workflowStatusOf(po), fulfillmentStatus: fulfillmentStatus(po.lines) }, receiptsCount: receipts.length, postedReceiptsCount: receipts.filter((row) => row.postingStatus === 'posted').length, reversedReceiptsCount: receipts.filter((row) => row.postingStatus === 'reversed').length, movementCount, receivedQuantitySummary: receivingDecimalString(po.lines.reduce((sum, line) => sum + receivingDecimalUnits(line.receivedQuantity), ZERO)) }
  }

  return { getReceivingDetail, getRejectedGoods, getReceivingImpactPreview, getReceivingEvidenceTimeline, getReceivingSmartLinks, getReceivingReconciliation, getPurchaseOrderReceivingSummary }
}
