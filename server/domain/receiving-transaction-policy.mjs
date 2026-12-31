import {
  RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES,
  RECEIVABLE_PURCHASE_ORDER_INPUTS,
  RECEIVING_POSTABLE_WORKFLOW_INPUTS,
  isPurchaseOrderReceivable,
  isReceivingWorkflowPostable,
} from './procurement-status-authority.mjs'
import { isPurchaseOrderLineClosed } from './open-purchase-order.mjs'
import { itemStockUnit, unitOtherThanStock } from './item-stock-unit.mjs'
import { isQuarantineRecordMovement } from './inventory-operations-policy.mjs'
import { sourceDocumentReturnHolds } from './return-source-holds.mjs'

const SCALE = 10_000n
const ZERO = 0n

export const RECEIVABLE_WORKFLOW_STATUSES = new Set(RECEIVING_POSTABLE_WORKFLOW_INPUTS)
export const RECEIVABLE_PO_STATUSES = new Set(RECEIVABLE_PURCHASE_ORDER_INPUTS)

export const receivingText = (value = '') => String(value ?? '').trim()
export const receivingLocationKey = (value = '') => receivingText(value).toLowerCase()

export function receivingDecimalUnits(value) {
  const raw = receivingText(value ?? '0') || '0'
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) throw Object.assign(new Error(`Invalid decimal quantity: ${raw}`), { code: 'RECEIVING_VALIDATION_FAILED' })
  const negative = raw.startsWith('-')
  const unsigned = negative ? raw.slice(1) : raw
  const [whole, fraction = ''] = unsigned.split('.')
  if (fraction.length > 4 && /[1-9]/.test(fraction.slice(4))) throw Object.assign(new Error(`Quantity exceeds four decimal places: ${raw}`), { code: 'RECEIVING_VALIDATION_FAILED' })
  const units = BigInt(whole) * SCALE + BigInt((fraction.slice(0, 4) + '0000').slice(0, 4))
  return negative ? -units : units
}

export function receivingDecimalString(units) {
  const negative = units < ZERO
  const absolute = negative ? -units : units
  return `${negative ? '-' : ''}${absolute / SCALE}.${String(absolute % SCALE).padStart(4, '0')}`
}

// Net on-hand effect of one posted movement. This is the single ledger
// formula. calculateMovementBalance, which backs reconcileInventoryBalance,
// the receiving reconciliation and the posting balance changes are built on
// it, so the reversal replay and the reconciliation report cannot describe
// different on-hand quantities.
//
// Inventory adjustments, cycle-count adjustments and their reversals record
// the change in quantityIn or quantityOut and repeat it, signed, in
// adjustmentQty (see inventory-operations-policy.mjs), so adding all three
// counted the change twice. A movement's effect is in minus out; adjustmentQty
// counts only for a movement that records no in or out quantity at all.
export function receivingMovementNetUnits(movement) {
  const quantityIn = receivingDecimalUnits(movement?.quantityIn ?? 0)
  const quantityOut = receivingDecimalUnits(movement?.quantityOut ?? 0)
  if (quantityIn === 0n && quantityOut === 0n) return receivingDecimalUnits(movement?.adjustmentQty ?? 0)
  return quantityIn - quantityOut
}

// Replays a location ledger with one movement removed.
//
// `ledger` must hold every posted movement for a single tenant, SKU, warehouse
// and location, in business order. Returns the lowest running on-hand reached
// from the removed movement's position onward. A negative `lowest` means some
// later movement drew on units that only the removed movement supplied, so
// removing it would rewrite history into a state that never could have existed.
//
// This deliberately does not look at movement types. Pooled stock records no
// link from an outbound movement back to the receipt it consumed, so the ledger
// balance is the only sound signal, and it cannot be bypassed by a new outbound
// movement type the way a hand-maintained list of type names can.
export function replayLedgerWithoutMovement(ledger = [], excludedMovementId) {
  const position = ledger.findIndex((movement) => movement.id === excludedMovementId)
  if (position < 0) return { found: false }
  let running = ZERO
  for (let index = 0; index < position; index += 1) running += receivingMovementNetUnits(ledger[index])
  let lowest = running
  let lowestAtMovementId = null
  for (let index = position + 1; index < ledger.length; index += 1) {
    running += receivingMovementNetUnits(ledger[index])
    if (running < lowest) {
      lowest = running
      lowestAtMovementId = ledger[index].id
    }
  }
  return { found: true, lowest, lowestAtMovementId, finalAfterRemoval: running }
}

// The ledger of the available stock record at a stock key: every posted
// movement there except those of the quarantine record that shares the key.
export function availableRecordLedger(movements = []) {
  return movements.filter((movement) => !isQuarantineRecordMovement(movement))
}

export function receivingFulfillmentStatus(lines = []) {
  if (!lines.length || lines.every((line) => receivingDecimalUnits(line.receivedQuantity) <= ZERO)) return 'not_received'
  if (lines.every((line) => isPurchaseOrderLineClosed(line) || receivingDecimalUnits(line.receivedQuantity) >= receivingDecimalUnits(line.orderedQuantity))) return 'fully_received'
  return 'partially_received'
}

// A purchase order's status from its lines' received quantities, as a
// receipt (and a supplier return for a replacement, L3-23) leaves them. A line
// whose remainder was closed has nothing left to receive.
export function purchaseOrderReceiptStatus(lines, currentStatus, baseStatus) {
  const quantities = lines.map((line) => ({
    ordered: receivingDecimalUnits(line.orderedQuantity),
    received: receivingDecimalUnits(line.receivedQuantity),
    closed: isPurchaseOrderLineClosed(line),
  }))
  if (quantities.length && quantities.every((line) => line.closed || line.received >= line.ordered)) return 'fully_received'
  if (quantities.some((line) => line.received > ZERO)) return 'partially_received'
  return receivingText(baseStatus) || (['partially_received', 'fully_received'].includes(currentStatus) ? 'approved' : currentStatus)
}

export function receivingWorkflowStatus(po = {}) {
  const status = receivingText(po.status)
  return receivingText(po.receivingBaseStatus) || (!['partially_received', 'fully_received'].includes(status) ? status : 'approved')
}

const issue = (code, message, status = code === 'RECEIVING_OVER_RECEIPT' || code === 'RECEIVING_REVERSAL_NOT_SAFE' || code.startsWith('RECEIVING_ALREADY_') ? 409 : 400, details) => ({ code, message, status, ...(details ? { details } : {}) })
const balanceWhere = ({ tenantId, sku, warehouseId, locationKey }) => ({ tenantId_sku_warehouseKey_locationKey: { tenantId, sku, warehouseKey: receivingText(warehouseId), locationKey } })
const balanceKey = ({ sku, warehouseId, locationKey }) => `${sku}|${warehouseId || ''}|${locationKey || ''}`
const safeUnits = (value, blockingIssues, label) => {
  try { return receivingDecimalUnits(value) } catch (error) { blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `${label}: ${error.message}`)); return null }
}

// ---- Unit of measure (design audit L1-02 / L3-01) ----
// A receipt adds its accepted quantity to the stock balance as it is, and no
// conversion between units is recorded (item-stock-unit.mjs). So a receiving
// line posts only when its unit and its purchase order line's unit are the
// item's stock unit, and the receipt is booked in the stock unit. A unit that
// is not recorded is not judged.
function receivingUnitPlan({ item, line, poLine }) {
  const stockUnit = itemStockUnit(item)
  const other = unitOtherThanStock(stockUnit, [line.unit, poLine.unit])
  const issueFound = other
    ? issue('RECEIVING_UNIT_MISMATCH', `Receiving line ${line.id} is in ${other}, but ${receivingText(line.sku)} is stocked in ${stockUnit} and no conversion between the two is recorded. Only a purchase order line in ${stockUnit} can be received.`, 409, { receivingLineId: line.id, purchaseOrderLineId: poLine.id, sku: receivingText(line.sku), unit: other, stockUnit })
    : null
  return { unit: stockUnit || receivingText(line.unit || poLine.unit) || null, issue: issueFound }
}

// `fromDraft` answers what posting would do for whoever may submit and post in
// one go. Only a preview asks so: the posting itself still needs a submitted one.
export async function buildReceivingPostingPlan({ prisma, tenantId, receivingDocument, purchaseOrder, fromDraft = false }) {
  const blockingIssues = []
  const warnings = []
  const quantityPlans = []
  const acceptedByPoLine = new Map()
  const poLines = new Map(purchaseOrder.lines.map((line) => [line.id, line]))

  if (receivingDocument.postingStatus !== 'unposted') blockingIssues.push(issue('RECEIVING_ALREADY_POSTED', 'Receiving document is not unposted.'))
  if (!receivingDocument.lines.length) blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', 'Receiving document has no lines.'))
  if (!isReceivingWorkflowPostable(receivingDocument.workflowStatus) && !(fromDraft && receivingDocument.workflowStatus === 'draft')) blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Workflow status ${receivingDocument.workflowStatus} does not allow posting.`))
  if (!isPurchaseOrderReceivable(purchaseOrder.status)) blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Purchase order status ${purchaseOrder.status} does not allow receiving.`))

  for (const line of receivingDocument.lines) {
    const accepted = safeUnits(line.acceptedQty, blockingIssues, `Receiving line ${line.id} acceptedQty`)
    const rejected = safeUnits(line.rejectedQty, blockingIssues, `Receiving line ${line.id} rejectedQty`)
    if (accepted === null || rejected === null) continue
    // Nothing accepted is a delivery rejected in full (design audit L1-14):
    // the line posts no stock and leaves the PO line open.
    if (accepted < ZERO || rejected < ZERO) blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Receiving line ${line.id} acceptedQty and rejectedQty cannot be negative.`))
    else if (accepted === ZERO && rejected === ZERO) blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Receiving line ${line.id} has neither an accepted nor a rejected quantity.`))
    const poLine = poLines.get(line.purchaseOrderLineId)
    if (!poLine) { blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Receiving line ${line.id} does not reference a line on the related purchase order.`)); continue }
    const sku = receivingText(line.sku)
    const itemId = receivingText(line.itemId)
    if (!sku || !itemId || sku !== receivingText(poLine.sku) || itemId !== receivingText(poLine.itemId)) {
      blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Receiving line ${line.id} does not match its purchase order item and SKU.`))
    }
    const item = sku && itemId ? await prisma.item.findFirst({ where: { id: itemId, tenantId, sku }, select: { id: true, unit: true, metadata: true } }) : null
    if (!item) blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Item ${itemId} / ${sku} is not valid for this tenant.`))
    const unitPlan = receivingUnitPlan({ item, line, poLine })
    if (unitPlan.issue) blockingIssues.push(unitPlan.issue)
    const warehouseId = receivingText(line.warehouseId || receivingDocument.warehouseId)
    const warehouse = warehouseId ? await prisma.warehouse.findFirst({ where: { id: warehouseId, tenantId, status: 'active' }, select: { id: true } }) : null
    if (!warehouse) blockingIssues.push(issue('RECEIVING_VALIDATION_FAILED', `Warehouse ${warehouseId || '(missing)'} is not active for this tenant.`))
    const ordered = safeUnits(poLine.orderedQuantity, blockingIssues, `PO line ${poLine.id} orderedQuantity`)
    const previouslyReceived = safeUnits(poLine.receivedQuantity, blockingIssues, `PO line ${poLine.id} receivedQuantity`)
    if (ordered === null || previouslyReceived === null) continue
    const acceptedInDocument = (acceptedByPoLine.get(poLine.id) || ZERO) + accepted
    acceptedByPoLine.set(poLine.id, acceptedInDocument)
    if (previouslyReceived + acceptedInDocument > ordered) blockingIssues.push(issue('RECEIVING_OVER_RECEIPT', `Receiving line ${line.id} exceeds the purchase order quantity.`))
    const location = receivingText(line.location)
    quantityPlans.push({ line, poLine, sku, itemId, warehouseId, location, locationKey: receivingLocationKey(location), accepted, rejected, unit: unitPlan.unit })
  }

  // Only what was accepted moves stock and the PO line: a line rejected in
  // full has no impact on either.
  const stockPlans = quantityPlans.filter((plan) => plan.accepted > ZERO)
  const inventoryImpacts = []
  for (const plan of stockPlans) {
    const balance = await prisma.inventoryBalance.findUnique({ where: balanceWhere({ tenantId, ...plan }) })
    const onHandBefore = receivingDecimalUnits(balance?.onHandQuantity || 0)
    const availableBefore = receivingDecimalUnits(balance?.availableQuantity || 0)
    inventoryImpacts.push({ sku: plan.sku, warehouseId: plan.warehouseId, location: plan.location, locationKey: plan.locationKey, onHandBefore: receivingDecimalString(onHandBefore), onHandDelta: receivingDecimalString(plan.accepted), onHandAfter: receivingDecimalString(onHandBefore + plan.accepted), availableBefore: receivingDecimalString(availableBefore), availableDelta: receivingDecimalString(plan.accepted), availableAfter: receivingDecimalString(availableBefore + plan.accepted) })
  }
  const purchaseOrderImpacts = [...acceptedByPoLine.entries()].filter(([, delta]) => delta > ZERO).map(([poLineId, delta]) => {
    const poLine = poLines.get(poLineId)
    const before = receivingDecimalUnits(poLine.receivedQuantity)
    const ordered = receivingDecimalUnits(poLine.orderedQuantity)
    return { poLineId, receivedBefore: receivingDecimalString(before), receivedDelta: receivingDecimalString(delta), receivedAfter: receivingDecimalString(before + delta), remainingAfter: receivingDecimalString(ordered - before - delta) }
  })
  const projectedLines = purchaseOrder.lines.map((line) => ({ ...line, receivedQuantity: purchaseOrderImpacts.find((impact) => impact.poLineId === line.id)?.receivedAfter ?? line.receivedQuantity }))
  return {
    operation: 'post', allowed: blockingIssues.length === 0, blockingIssues, warnings,
    normalizedLines: quantityPlans.map((plan) => ({ id: plan.line.id, poLineId: plan.poLine.id, sku: plan.sku, itemId: plan.itemId, warehouseId: plan.warehouseId, locationKey: plan.locationKey, acceptedQuantity: receivingDecimalString(plan.accepted), rejectedQuantity: receivingDecimalString(plan.rejected) })),
    quantityPlans, inventoryImpacts, purchaseOrderImpacts,
    statusImpact: { poWorkflowStatus: receivingWorkflowStatus(purchaseOrder), poFulfillmentBefore: receivingFulfillmentStatus(purchaseOrder.lines), poFulfillmentAfter: receivingFulfillmentStatus(projectedLines), receivingPostingBefore: receivingDocument.postingStatus, receivingPostingAfter: 'posted' },
    factsToCreate: { inventoryMovementCount: stockPlans.length, auditEventCount: 1, commandExecutionCount: 1 },
    limitations: ['Lot/Serial posting is not connected in this beta.'],
  }
}

export async function buildReceivingReversalPlan({ prisma, tenantId, receivingDocument, purchaseOrder }) {
  const blockingIssues = []
  const warnings = [{ code: 'REVERSAL_REASON_REQUIRED_ON_CONFIRM', message: 'A reversal reason is required when confirming.' }]
  // What was received before an order was imported moved no stock here, so
  // there is nothing to take back (HI2).
  if (receivingDocument.metadata?.historical === true) blockingIssues.push(issue('RECEIVING_IMPORTED_HISTORY', 'This receipt was imported with its purchase order and moved no stock, so it cannot be reversed.'))
  else if (receivingDocument.postingStatus === 'reversed') blockingIssues.push(issue('RECEIVING_ALREADY_REVERSED', 'Receiving document is already reversed.'))
  else if (receivingDocument.postingStatus !== 'posted') blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', 'Only a posted receiving document can be reversed.'))
  const originalMovements = await prisma.inventoryMovement.findMany({ where: { tenantId, relatedGrnId: receivingDocument.id, movementType: 'receipt_posting' }, orderBy: { createdAt: 'asc' } })
  // A receipt that accepted nothing (rejected in full, L1-14) posted no
  // movement, so none is missing: reversing it moves no stock.
  const acceptedAny = receivingDocument.lines.some((line) => { try { return receivingDecimalUnits(line.acceptedQty) > ZERO } catch { return true } })
  if ((acceptedAny && !originalMovements.length) || originalMovements.some((movement) => movement.reversedByMovementId)) blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', 'Original receipt movements are missing or already reversed.'))
  // A submitted, matched or approved supplier invoice is a claim against this
  // receipt, and an approved one has already produced a payable. Undoing the
  // receipt underneath it would leave money owed for goods the system then
  // records as never received. Checked before the inventory guards because the
  // invoice position decides the outcome regardless of stock. Invoice lines
  // carry no tenantId, so the tenant is enforced through the owning invoice.
  //
  // A supplier credit memo is sourced from a supplier return, not from the
  // invoice, so it does not release the hold.
  // Receipt reversal corrects a mistaken posting before anything is committed
  // against it; once an invoice claims the goods, the correction is a supplier
  // return. The message says so rather than pointing at an action that does
  // not exist.
  const receivingLineIds = receivingDocument.lines.map((line) => line.id)
  const holdingInvoiceLine = receivingLineIds.length
    ? await prisma.supplierInvoiceLine.findFirst({
        where: {
          receivingLineId: { in: receivingLineIds },
          supplierInvoice: { tenantId, status: { in: [...RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES] } },
        },
        select: { receivingLineId: true, supplierInvoiceId: true, supplierInvoice: { select: { invoiceNumber: true, status: true } } },
        orderBy: [{ supplierInvoiceId: 'asc' }, { id: 'asc' }],
      })
    : null
  if (holdingInvoiceLine) {
    blockingIssues.push(issue('RECEIVING_REVERSAL_BLOCKED_BY_INVOICE', 'A supplier invoice already claims this receipt, so it can no longer be reversed. To correct what was received, resolve it on that supplier invoice first.', 409, {
      supplierInvoiceId: holdingInvoiceLine.supplierInvoiceId,
      invoiceNumber: holdingInvoiceLine.supplierInvoice?.invoiceNumber || null,
      invoiceStatus: holdingInvoiceLine.supplierInvoice?.status || null,
      receivingLineId: holdingInvoiceLine.receivingLineId,
    }))
  }
  // A supplier return that names this receipt (a draft, one in progress, or
  // one whose goods already went back) holds it: reversing the receipt would
  // take goods out of stock that the return also takes out, or leave the
  // return pointing at a receipt that no longer exists. The return can always
  // be cancelled, or its dispatch reversed first (L8-07).
  const returnHolds = await sourceDocumentReturnHolds({ prisma, tenantId, sourceDocumentType: 'ReceivingDocument', sourceLineIds: receivingLineIds })
  if (returnHolds.length) {
    const numbers = returnHolds.map((row) => row.requestNumber).join(', ')
    blockingIssues.push(issue('RECEIVING_REVERSAL_BLOCKED_BY_RETURN', `Supplier return ${numbers} is based on this receipt, so the receipt cannot be reversed. Cancel the return first, reversing its dispatch if it was posted.`, 409, { returnRequests: returnHolds }))
  }
  const receivingLines = new Map(receivingDocument.lines.map((line) => [line.id, line]))
  const poLines = new Map(purchaseOrder.lines.map((line) => [line.id, line]))
  const poDeltas = new Map()
  const inventoryImpacts = []

  for (const movement of originalMovements) {
    const locationKey = movement.locationKey || receivingLocationKey(movement.location)
    // Same scope and filter as reconcileInventoryBalance, so the replay agrees
    // with the system's own ledger reconciliation. Movements of the quarantine
    // record at the same key are left out: quarantine stock cannot cover an
    // outbound movement that depended on this receipt (L8-18).
    const ledger = availableRecordLedger(await prisma.inventoryMovement.findMany({
      where: { tenantId, sku: movement.sku, warehouseId: movement.warehouseId, locationKey, status: 'posted' },
      select: { id: true, quantityIn: true, quantityOut: true, adjustmentQty: true, movementType: true, metadata: true },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }))
    const replay = replayLedgerWithoutMovement(ledger, movement.id)
    const downstreamSources = [movement.id, receivingDocument.id]
    const [consumedSerial, consumedLot] = await Promise.all([
      prisma.inventorySerial.findFirst({ where: { tenantId, sku: movement.sku, warehouseId: movement.warehouseId, sourceDocument: { in: downstreamSources }, status: { not: 'in_stock' } }, select: { id: true } }),
      prisma.inventoryLot.findFirst({ where: { tenantId, sku: movement.sku, warehouseId: movement.warehouseId, sourceDocument: { in: downstreamSources }, status: { not: 'available' } }, select: { id: true } }),
    ])
    if (!replay.found) {
      // The receipt movement is absent from its own location ledger, so the
      // history cannot be checked. Refuse rather than guess.
      blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', 'The receipt movement could not be located in its inventory ledger.', 409, { movementId: movement.id, reason: 'receipt_missing_from_location_ledger' }))
    } else if (replay.lowest < ZERO) {
      blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', 'Some of these goods have already left stock, so the receipt cannot be reversed.', 409, { movementId: movement.id, reason: 'later_consumption_depends_on_receipt', firstShortfallMovementId: replay.lowestAtMovementId, lowestOnHandWithoutReceipt: receivingDecimalString(replay.lowest) }))
    }
    if (consumedSerial || consumedLot) blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', 'Downstream inventory consumption makes this receiving reversal unsafe.', 409, { movementId: movement.id, consumedSerialId: consumedSerial?.id, consumedLotId: consumedLot?.id }))
    const quantity = safeUnits(movement.quantityIn, blockingIssues, `Movement ${movement.id} quantityIn`)
    if (quantity === null) continue
    const balance = await prisma.inventoryBalance.findUnique({ where: balanceWhere({ tenantId, sku: movement.sku, warehouseId: movement.warehouseId, locationKey }) })
    const onHandBefore = receivingDecimalUnits(balance?.onHandQuantity || 0)
    const availableBefore = receivingDecimalUnits(balance?.availableQuantity || 0)
    if (!balance || onHandBefore < quantity || availableBefore < quantity) blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', `Not enough of ${movement.sku} is left in stock.`))
    inventoryImpacts.push({ sku: movement.sku, warehouseId: movement.warehouseId, location: movement.location || '', locationKey, originalMovementId: movement.id, postingBatchId: movement.postingBatchId, onHandBefore: receivingDecimalString(onHandBefore), onHandDelta: receivingDecimalString(-quantity), onHandAfter: receivingDecimalString(onHandBefore - quantity), availableBefore: receivingDecimalString(availableBefore), availableDelta: receivingDecimalString(-quantity), availableAfter: receivingDecimalString(availableBefore - quantity) })
    const receivingLine = receivingLines.get(movement.sourceDocumentLineId)
    const poLine = poLines.get(receivingLine?.purchaseOrderLineId)
    if (!poLine) blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', `Movement ${movement.id} is not linked to a purchase order line.`))
    else poDeltas.set(poLine.id, (poDeltas.get(poLine.id) || ZERO) + quantity)
  }
  const purchaseOrderImpacts = [...poDeltas.entries()].map(([poLineId, quantity]) => {
    const poLine = poLines.get(poLineId)
    const before = receivingDecimalUnits(poLine.receivedQuantity)
    if (before < quantity) blockingIssues.push(issue('RECEIVING_REVERSAL_NOT_SAFE', `PO line ${poLine.id} received quantity is insufficient.`))
    return { poLineId, receivedBefore: receivingDecimalString(before), receivedDelta: receivingDecimalString(-quantity), receivedAfter: receivingDecimalString(before - quantity), remainingAfter: receivingDecimalString(receivingDecimalUnits(poLine.orderedQuantity) - before + quantity) }
  })
  const projectedLines = purchaseOrder.lines.map((line) => ({ ...line, receivedQuantity: purchaseOrderImpacts.find((impact) => impact.poLineId === line.id)?.receivedAfter ?? line.receivedQuantity }))
  return {
    operation: 'reverse', allowed: blockingIssues.length === 0, blockingIssues, warnings,
    normalizedLines: [], quantityPlans: [], originalMovements, inventoryImpacts, purchaseOrderImpacts,
    statusImpact: { poWorkflowStatus: receivingWorkflowStatus(purchaseOrder), poFulfillmentBefore: receivingFulfillmentStatus(purchaseOrder.lines), poFulfillmentAfter: receivingFulfillmentStatus(projectedLines), receivingPostingBefore: receivingDocument.postingStatus, receivingPostingAfter: 'reversed' },
    factsToCreate: { inventoryMovementCount: originalMovements.length, auditEventCount: 1, commandExecutionCount: 1 },
    limitations: ['Lot/Serial posting is not connected in this beta.'],
  }
}
