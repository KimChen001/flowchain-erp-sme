import { isCommittedPurchaseOrder, isPurchaseOrderLineClosed, purchaseOrderBusinessDate } from './open-purchase-order.mjs'
import { reportCurrencyCode } from './report-currency.mjs'
import { isClosedShortPurchaseOrder, purchaseOrderAgreedValue } from './report-dashboard-visuals.mjs'

// Every committed purchase order with its lines, as the reports count
// committed spend: dated by its business date in the workspace timezone, at
// its total, and one closed short at what was received of it
// (runtime-report-read-model.mjs). A line's quantity and amount follow the
// same rule, so an order's lines add up to its amount less what the order
// holds beyond them. An amount, a quantity or a day not recorded is null or
// '', never 0.

const text = (value) => String(value ?? '').trim()
const array = (value) => (Array.isArray(value) ? value : [])
const known = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))
const money = (value) => (value === null ? null : Math.round(value * 10_000) / 10_000)

function purchaseLine(line, closedShort) {
  const ordered = known(line.orderedQuantity ?? line.quantity)
  const received = known(line.receivedQuantity)
  const unitPrice = known(line.unitPrice)
  const lineAmount = known(line.amount) ?? (ordered !== null && unitPrice !== null ? ordered * unitPrice : null)
  const receivedAmount = received === 0 ? 0 : received === null ? null : unitPrice !== null ? received * unitPrice : lineAmount !== null && ordered ? (lineAmount * received) / ordered : null
  return {
    sku: text(line.sku) || null, itemId: text(line.itemId) || null, itemName: text(line.itemName || line.itemNameSnapshot) || null, unit: text(line.unit) || null,
    quantity: closedShort ? received : ordered, amount: money(closedShort ? receivedAmount : lineAmount),
  }
}

export function committedPurchases(purchaseOrders, { supplierOf = () => '', timeZone } = {}) {
  return array(purchaseOrders).filter(isCommittedPurchaseOrder).map((row) => {
    const closedShort = isClosedShortPurchaseOrder(row)
    return {
      id: text(row.id), orderNumber: text(row.orderNumber || row.number) || text(row.id),
      date: purchaseOrderBusinessDate(row, timeZone),
      supplierId: text(row.supplierId) || null, supplier: text(supplierOf(row)) || null,
      currency: reportCurrencyCode(row.currency || row.lines?.[0]?.currency) || null,
      amount: purchaseOrderAgreedValue(row),
      lines: array(row.lines).map((line) => purchaseLine(line, closedShort || isPurchaseOrderLineClosed(line))),
    }
  })
}
