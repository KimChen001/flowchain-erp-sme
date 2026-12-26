// A receipt that came in with an imported purchase order: goods received
// before the workspace started. It moved no stock (opening stock counts it),
// it cannot be reversed, and its supplier invoice may well be in the system
// used before, so nothing may say that it waits for one here. A supplier
// invoice that does come later can still be recorded against it.

const list = (value) => Array.isArray(value) ? value : []
const quantity = (value) => { const number = Number(value); return Number.isFinite(number) ? number : 0 }

// A finished order imported from the system used before.
export const ORDER_HISTORY_SOURCE = 'history_import'
export const isImportedOrderHistory = (order) => order?.metadata?.procurementPath === ORDER_HISTORY_SOURCE

// The same for a sales order, and what its reads say about it: the day it was
// placed there, a calendar day in no timezone, where any other order's day is
// the day it was entered.
export const isImportedSalesOrder = (order) => order?.source === ORDER_HISTORY_SOURCE
export const importedSalesOrderFields = (order) => isImportedSalesOrder(order)
  ? { importedHistory: true, importedNumber: order.importedNumber || null, orderDate: order.orderDate ? new Date(order.orderDate).toISOString().slice(0, 10) : null }
  : {}

export const isImportedHistory = (receipt) => receipt?.importedHistory === true || receipt?.metadata?.historical === true

// How much of one order line came in on imported receipts.
export function importedReceivedQuantity(receipts, purchaseOrderLineId) {
  return list(receipts).filter(isImportedHistory).flatMap((receipt) => list(receipt.lines))
    .filter((line) => String(line.poLineId || line.purchaseOrderLineId || '') === String(purchaseOrderLineId || ''))
    .reduce((sum, line) => sum + quantity(line.acceptedQty), 0)
}
