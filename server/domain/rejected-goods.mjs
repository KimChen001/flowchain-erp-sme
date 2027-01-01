import { isImportedHistory } from './imported-history.mjs'
import { openLineUnits } from './purchase-order-line-close.mjs'
import { REVISABLE_PURCHASE_ORDER_STATUSES } from './purchase-order-revision.mjs'
import { receivingDecimalString, receivingDecimalUnits } from './receiving-transaction-policy.mjs'

// What a posted receipt turned away. Rejected goods are not in stock and are
// still open on the order, so the order waits for them until the supplier
// sends replacements, or until someone takes them off the order. What was done
// about them is recorded on the receipt, in its audit rows, and read from
// there. Pure: services/rejected-goods-service.mjs reads and writes.

export const REPLACEMENT_ASKED_ACTION = 'rejected_goods_replacement_asked'
export const REJECTED_TAKEN_OFF_ACTION = 'rejected_goods_taken_off_order'

const units = (value) => receivingDecimalUnits(value ?? 0)
const shown = receivingDecimalString
const text = (value) => String(value ?? '').trim()
const smaller = (a, b) => (a < b ? a : b)

// The rejected lines of a receipt, each with what the order still waits for
// because of it (never more than is open on the order's line: replacements
// that arrived are no longer waited for) and what was taken off the order.
// audits: the receipt's own rows, oldest first.
export function rejectedGoodsOf({ receivingDocument, purchaseOrder, audits = [] }) {
  const takenOff = new Map()
  for (const row of audits.filter((entry) => entry.action === REJECTED_TAKEN_OFF_ACTION)) {
    for (const line of row.metadata?.lines || []) takenOff.set(line.receivingLineId, (takenOff.get(line.receivingLineId) || 0n) + units(line.quantity))
  }
  const waits = receivingDocument.postingStatus === 'posted' && !isImportedHistory(receivingDocument)
    && REVISABLE_PURCHASE_ORDER_STATUSES.includes(purchaseOrder.status)
  const orderLines = new Map((purchaseOrder.lines || []).map((line) => [line.id, line]))
  const open = new Map([...orderLines].map(([id, line]) => [id, openLineUnits(line)]))
  return (receivingDocument.lines || []).filter((line) => units(line.rejectedQty) > 0n).map((line) => {
    const rejected = units(line.rejectedQty)
    const off = takenOff.get(line.id) || 0n
    const left = waits && rejected > off ? smaller(rejected - off, open.get(line.purchaseOrderLineId) || 0n) : 0n
    if (left > 0n) open.set(line.purchaseOrderLineId, open.get(line.purchaseOrderLineId) - left)
    return {
      receivingLineId: line.id,
      purchaseOrderLineId: line.purchaseOrderLineId,
      sku: line.sku || null,
      itemName: line.itemName || null,
      unit: line.unit || orderLines.get(line.purchaseOrderLineId)?.unit || null,
      reason: text(line.metadata?.rejectionReason) || null,
      rejectedQuantity: shown(rejected),
      waitingQuantity: shown(left),
      takenOffQuantity: shown(off),
      orderedQuantity: shown(units(orderLines.get(line.purchaseOrderLineId)?.orderedQuantity)),
    }
  })
}

export const isWaitedFor = (line) => units(line.waitingQuantity) > 0n

// Whether the order holds anything besides what it waits for here: goods that
// were received, or others still to come. Without them, taking these off would
// leave an empty order; it is closed instead.
export function orderHasMore(purchaseOrder, lines) {
  const here = new Map()
  for (const line of lines) here.set(line.purchaseOrderLineId, (here.get(line.purchaseOrderLineId) || 0n) + units(line.waitingQuantity))
  return (purchaseOrder.lines || []).some((line) => units(line.receivedQuantity) > 0n || openLineUnits(line) > (here.get(line.id) || 0n))
}

// The change to the order that takes these lines off it: each order line goes
// down by what it waits for, and one that nothing arrived on is removed.
export function takeOffOrderChange(purchaseOrder, lines) {
  const less = new Map()
  for (const line of lines) less.set(line.purchaseOrderLineId, (less.get(line.purchaseOrderLineId) || 0n) + units(line.waitingQuantity))
  return [...less].map(([purchaseOrderLineId, quantity]) => {
    const after = units(purchaseOrder.lines.find((line) => line.id === purchaseOrderLineId)?.orderedQuantity) - quantity
    return after > 0n ? { purchaseOrderLineId, quantity: shown(after) } : { purchaseOrderLineId, remove: true }
  })
}
