import { isImportedSalesOrder } from './imported-history.mjs'
import { outboundDecimalString, outboundDecimalUnits } from './outbound-transaction-policy.mjs'

// Closing a sales order (docs/order-changes-history-reverse-design.md §2.3).
// An order is closed in one of two ways:
//   shipped    everything ordered has shipped; written when the last shipment
//              posts and taken back if that shipment is reversed;
//   remainder  part of it shipped and the rest will not. A person says why;
//              each line keeps its ordered and shipped quantities and records
//              what was still open. It can be reopened.
// A closed order has no open demand: nothing is reserved for it, short on it
// or waiting on it. Pure: the commands in outbound-posting-command-service.mjs
// write what is planned here.

export const SALES_ORDER_CLOSE_REASONS = Object.freeze({
  customer_cancelled: 'Customer cancelled the rest',
  cannot_supply: 'Cannot supply the rest',
  substituted: 'Substituted with another item',
  other: 'Other',
})
export const CLOSABLE_ORDER_STATUSES = Object.freeze(['confirmed', 'on_hold'])
// Orders that no longer need stock or a shipment, or never did.
export const NO_OPEN_DEMAND_ORDER_STATUSES = Object.freeze(['draft', 'cancelled', 'canceled', 'closed'])

const ORDER_CLOSE_KEYS = ['closedAt', 'closedById', 'closeKind', 'closeReason', 'closeNote', 'statusBeforeClose']
const LINE_CLOSE_KEYS = ['closedAt', 'closedQuantity']
const without = (value, keys) => Object.fromEntries(Object.entries(value || {}).filter(([key]) => !keys.includes(key)))

export const salesOrderCloseKind = (order) => order?.workflowStatus === 'closed' ? (order.metadata?.closeKind === 'remainder' ? 'remainder' : 'shipped') : null

export function openOrderLineUnits(line) {
  const open = outboundDecimalUnits(line?.orderedQuantity ?? 0) - outboundDecimalUnits(line?.fulfilledQuantity ?? 0)
  return open > 0n ? open : 0n
}

// What each line still had open, as kept on the line when the rest is closed.
export const closedLineQuantity = (line) => {
  const closed = line?.metadata?.closedQuantity
  return closed === undefined || closed === null ? null : outboundDecimalString(outboundDecimalUnits(closed))
}

export const closeReasonText = ({ reasonCode, note }) => [SALES_ORDER_CLOSE_REASONS[reasonCode], note].filter(Boolean).join(': ')

export function remainderCloseIssues(order) {
  if (order.workflowStatus === 'closed') return [{ code: 'SALES_ORDER_ALREADY_CLOSED', message: 'This sales order is already closed.', status: 409 }]
  if (!CLOSABLE_ORDER_STATUSES.includes(order.workflowStatus)) return [{ code: 'SALES_ORDER_INVALID_STATE', message: `A ${order.workflowStatus} sales order has nothing to close.`, status: 409 }]
  if (!order.lines.some((line) => outboundDecimalUnits(line.fulfilledQuantity) > 0n)) return [{ code: 'SALES_ORDER_NOTHING_SHIPPED', message: 'Nothing has shipped on this order. Cancel the order instead.', status: 409 }]
  if (!order.lines.some((line) => openOrderLineUnits(line) > 0n)) return [{ code: 'SALES_ORDER_NOTHING_OPEN', message: 'Everything on this order has shipped, so nothing is left to close.', status: 409 }]
  return []
}

export const closedLines = (order) => order.lines.filter((line) => openOrderLineUnits(line) > 0n).map((line) => ({ salesOrderLineId: line.id, sku: line.sku, unit: line.unit, closedQuantity: outboundDecimalString(openOrderLineUnits(line)) }))

export const remainderClosedLineMetadata = (line, closedQuantity, at) => ({ ...(line.metadata || {}), closedQuantity, closedAt: at.toISOString() })

export const remainderClosedOrderData = (order, { reasonCode, note, actorId, at }) => ({
  workflowStatus: 'closed',
  reservationStatus: 'not_reserved',
  metadata: { ...without(order.metadata, ORDER_CLOSE_KEYS), closedAt: at.toISOString(), closedById: actorId, closeKind: 'remainder', closeReason: reasonCode, ...(note ? { closeNote: note } : {}), statusBeforeClose: order.workflowStatus },
})

// The last shipment closes the order; an order shipped in part stays open.
export const closedByShipping = (order, fulfillmentStatus, { actorId, at }) => fulfillmentStatus === 'fully_fulfilled' && order.workflowStatus === 'confirmed'
  ? { workflowStatus: 'closed', metadata: { ...(order.metadata || {}), closedAt: at.toISOString(), closedById: actorId, closeKind: 'shipped' } }
  : {}

// Taking a shipment back leaves work on the order again.
export const reopenedByReversal = (order) => salesOrderCloseKind(order) === 'shipped'
  ? { workflowStatus: 'confirmed', metadata: without(order.metadata, ORDER_CLOSE_KEYS) }
  : {}

export function reopenIssue(order) {
  const kind = salesOrderCloseKind(order)
  if (!kind) return { code: 'SALES_ORDER_INVALID_STATE', message: 'Only a closed sales order can be reopened.', status: 409 }
  if (isImportedSalesOrder(order)) return { code: 'SALES_ORDER_IMPORTED_HISTORY', message: 'This order was finished in the system used before, so it is not opened again here. Enter a new order instead.', status: 409 }
  if (kind === 'shipped') return { code: 'SALES_ORDER_NOTHING_OPEN', message: 'Everything on this order has shipped, so there is nothing to reopen.', status: 409 }
  return null
}

export const reopenedOrderData = (order) => ({
  workflowStatus: order.metadata?.statusBeforeClose === 'on_hold' ? 'on_hold' : 'confirmed',
  metadata: without(order.metadata, ORDER_CLOSE_KEYS),
})
export const reopenedLineMetadata = (line) => without(line.metadata, LINE_CLOSE_KEYS)
