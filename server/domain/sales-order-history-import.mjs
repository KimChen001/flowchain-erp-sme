import { randomUUID } from 'node:crypto'
import { allocateDocumentNumber } from './document-numbering.mjs'
import { ORDER_HISTORY_SOURCE } from './imported-history.mjs'
import { OPEN_ORDER_MAX_LINES, ORDER_HISTORY_MONTHS, ORDER_NUMBER_MAX_LENGTH, dayCell, historyStart, importIssue as issue, unitsCell } from './open-purchase-order-import.mjs'
import { promiseDateValue } from './purchase-order-promise-dates.mjs'
import { receivingDecimalString } from './receiving-transaction-policy.mjs'

// Finished sales orders from the system used before (order changes and history
// import design, 3.2 to 3.5): up to 24 months of them, for sales reports and
// for the demand that reorder points and forecasts read (HI4). One row of the
// file is one line of an order; the rows of one order number become one order,
// created whole or not at all.
//
//   - The order gets a FlowChain number in the month it was placed and keeps
//     its number from the other system beside it, which is what stops it being
//     imported twice.
//   - It arrives closed: shipped in full, or closed for the rest on the day of
//     its last shipment when less left than was ordered.
//   - What left is kept on the line with its day. There is no shipment, stock
//     movement or invoice: opening stock already leaves these goods out, and
//     finance history stays in the accounting system (HI1, HI2).
//   - The file can be removed again as a whole (data-import-batches.mjs).

export const SALES_HISTORY_IMPORT_TYPE = 'sales-order-history'
const ZERO = 0n

const text = (value) => String(value ?? '').trim()
const customerName = (record) => text(record?.payload?.name)

// One row on its own. lookups: itemsBySku, customersByCode (Customers records),
// ordersByImportedNumber, today (the workspace day). The customer and the item
// may have been retired since.
export function checkSalesHistoryRow(values, lookups) {
  const issues = []
  const orderNumber = text(values.orderNumber)
  if (!orderNumber) issues.push(issue('orderNumber', 'SALES_ORDER_NUMBER_REQUIRED', 'Enter the sales order number.'))
  else if (orderNumber.length > ORDER_NUMBER_MAX_LENGTH) issues.push(issue('orderNumber', 'ORDER_NUMBER_TOO_LONG', `Use at most ${ORDER_NUMBER_MAX_LENGTH} characters.`, { max: ORDER_NUMBER_MAX_LENGTH }))
  const record = lookups.customersByCode.get(text(values.customerCode)) || null
  const customer = record && customerName(record) ? { id: text(record.payload?.id) || record.id, code: record.recordKey, name: customerName(record), currency: text(record.payload?.currency).toUpperCase() } : null
  if (!text(values.customerCode)) issues.push(issue('customerCode', 'CUSTOMER_CODE_REQUIRED', 'Enter a customer code.'))
  else if (!customer) issues.push(issue('customerCode', 'CUSTOMER_NOT_FOUND', 'No customer has this code. Import or create the customer first.'))
  const item = lookups.itemsBySku.get(text(values.sku)) || null
  if (!text(values.sku)) issues.push(issue('sku', 'SKU_REQUIRED', 'Enter a SKU.'))
  else if (!item) issues.push(issue('sku', 'ITEM_NOT_FOUND', 'No item has this SKU. Import or create the item first.'))
  // Demand is counted in the item's own unit.
  const unit = text(values.unit)
  if (item && unit && unit.toLowerCase() !== text(item.unit).toLowerCase()) issues.push(issue('unit', 'UNIT_MISMATCH', `This item is kept in ${text(item.unit) || 'no unit'}. Convert the quantity before importing.`, { unit: text(item.unit) }))
  const fileCurrency = text(values.currency).toUpperCase()
  const currency = fileCurrency || customer?.currency || ''
  if (customer && !currency) issues.push(issue('currency', 'CUSTOMER_CURRENCY_REQUIRED', 'Enter a currency; this customer has none to use.'))
  else if (currency && !/^[A-Z]{3}$/.test(currency)) issues.push(issue('currency', 'CURRENCY_INVALID', 'Use a three-letter currency code, for example USD.'))
  const orderDate = dayCell(values, 'orderDate', issues, { required: true, today: lookups.today })
  if (orderDate && orderDate < historyStart(lookups.today)) issues.push(issue('orderDate', 'DATE_TOO_OLD', `Order history goes back ${ORDER_HISTORY_MONTHS} months. Leave older orders out.`, { months: ORDER_HISTORY_MONTHS }))
  const promisedDate = dayCell(values, 'promisedDate', issues)
  if (orderDate && promisedDate && promisedDate < orderDate) issues.push(issue('promisedDate', 'DATE_BEFORE_ORDER', 'This date is before the order date.'))
  const ordered = unitsCell(values, 'quantity', issues, { required: true, positive: true })
  const unitPrice = unitsCell(values, 'unitPrice', issues, { required: true })
  const shipped = unitsCell(values, 'shippedQuantity', issues) ?? ZERO
  if (ordered !== null && shipped > ordered) issues.push(issue('shippedQuantity', 'SHIPPED_ABOVE_ORDERED', 'More was shipped than ordered.'))
  const shippedDate = dayCell(values, 'shippedDate', issues, { required: shipped > ZERO, today: lookups.today })
  if (shippedDate && shipped === ZERO) issues.push(issue('shippedDate', 'SHIPPED_DATE_ALONE', 'There is a shipped date but no shipped quantity.'))
  if (orderDate && shippedDate && shippedDate < orderDate) issues.push(issue('shippedDate', 'DATE_BEFORE_ORDER', 'This date is before the order date.'))
  const found = orderNumber ? lookups.ordersByImportedNumber.get(orderNumber) || null : null
  return {
    input: { orderNumber, customer, item, currency, orderDate, promisedDate, ordered, unitPrice, shipped, shippedDate },
    issues,
    details: {
      customerCode: customer?.code || text(values.customerCode) || null,
      currency: currency || null,
      currencySource: fileCurrency ? 'file' : 'customer',
      quantity: ordered === null ? null : receivingDecimalString(ordered),
      shippedQuantity: receivingDecimalString(shipped),
      unit: text(item?.unit) || null,
    },
    existing: found ? { document: { type: 'sales_order', id: found.id, number: found.number }, importedRows: found.importedRows, fileSha256: found.fileSha256 } : null,
  }
}

const ORDER_FIELDS = [
  ['customerCode', (input) => input.customer?.id || ''],
  ['orderDate', (input) => input.orderDate],
  ['currency', (input) => input.currency],
]

// The rows of one order number as one order: one customer, date and currency,
// something shipped, nothing still promised, and no row with a problem. Adds
// issues to the entries of checkSalesHistoryRow in place. fileSha256 (at
// commit) tells a row this file still has to import from one already in.
export function checkSalesHistoryOrders(entries, { fileSha256 = '', today = '' } = {}) {
  const orders = new Map()
  for (const entry of entries) {
    const number = entry.input?.orderNumber
    if (!number) continue
    if (!orders.has(number)) orders.set(number, [])
    orders.get(number).push(entry)
  }
  const all = (rows, ...parts) => { for (const row of rows) row.issues.push(issue(...parts)) }
  for (const rows of orders.values()) {
    // An order is imported whole, so a row of this same file that its order
    // does not carry was cut off from it: never pass it off as "exists".
    for (const row of rows) {
      if (row.existing && fileSha256 && row.existing.fileSha256 === fileSha256 && !row.existing.importedRows.includes(row.row.rowNumber)) row.issues.push(issue('orderNumber', 'SALES_ORDER_SPLIT', 'This order is already here without this line. Keep the lines of one order together in the file.'))
    }
    if (rows.every((row) => row.existing)) continue
    if (rows.length > OPEN_ORDER_MAX_LINES) all(rows, 'orderNumber', 'SALES_ORDER_TOO_LONG', `One order can have at most ${OPEN_ORDER_MAX_LINES} lines.`, { max: OPEN_ORDER_MAX_LINES })
    for (const [field, valueOf] of ORDER_FIELDS) {
      if (new Set(rows.map((row) => valueOf(row.input))).size > 1) all(rows, field, 'SALES_ORDER_FIELD_DIFFERS', 'The lines of one order need the same value here.')
    }
    // The same item may leave on two days, as two rows.
    const lines = new Map()
    for (const row of rows) {
      const key = `${row.input.item?.id || ''}|${row.input.promisedDate}|${row.input.shippedDate}`
      if (row.input.item) lines.set(key, [...(lines.get(key) || []), row])
    }
    for (const same of lines.values()) if (same.length > 1) all(same, '', 'DUPLICATE_ROW', 'Another row in this file has the same key. Keep one of them.')
    if (rows.every((row) => row.input.shipped === ZERO)) all(rows, 'shippedQuantity', 'SALES_ORDER_NOT_SHIPPED', 'Nothing on this order was shipped. If it is still open, enter it under Sales orders.')
    else for (const row of rows) {
      if (row.input.ordered !== null && row.input.shipped < row.input.ordered && today && row.input.promisedDate >= today) row.issues.push(issue('promisedDate', 'SALES_ORDER_STILL_OPEN', 'Part of this order is still to ship. Enter that part under Sales orders, and import only what was shipped.'))
    }
    if (rows.some((row) => row.issues.length)) for (const row of rows) if (!row.issues.length) row.issues.push(issue('orderNumber', 'SALES_ORDER_HAS_ERRORS', 'Another line of this order has a problem. An order is imported whole.'))
  }
}

// Writes one order from its checked rows, inside tx, with the file it came in.
export async function createImportedSalesOrder(tx, rows, { tenantId, actor, fileSha256, batchId, idFactory = randomUUID }) {
  const { orderNumber: originalNumber, customer, currency, orderDate } = rows[0].input
  const actorId = actor.user.id
  const id = idFactory()
  const placedAt = promiseDateValue(orderDate)
  const lastShipped = promiseDateValue(rows.map((row) => row.input.shippedDate).filter(Boolean).sort().at(-1))
  const closedAt = lastShipped.toISOString()
  const short = rows.some((row) => row.input.shipped < row.input.ordered)
  const orderNumber = await allocateDocumentNumber(tx, {
    tenantId, documentType: 'sales_order', at: placedAt,
    isTaken: async (candidate) => Boolean(await tx.salesOrder.findFirst({ where: { tenantId, orderNumber: candidate }, select: { id: true } })),
  })
  const promised = rows.map((row) => row.input.promisedDate).filter(Boolean).sort()[0]
  const lines = rows.map((row) => {
    const { item, ordered, shipped, unitPrice, promisedDate, shippedDate } = row.input
    // Quantity x price is in 10^-8; the amount keeps 4 decimals, half up.
    const amount = (ordered * unitPrice + 5000n) / 10000n
    return {
      id: idFactory(), itemId: item.id, sku: item.sku, itemName: item.name, unit: item.unit,
      orderedQuantity: receivingDecimalString(ordered), fulfilledQuantity: receivingDecimalString(shipped), unitPrice: receivingDecimalString(unitPrice), amount: receivingDecimalString(amount),
      importedShippedOn: shippedDate ? promiseDateValue(shippedDate) : null,
      metadata: { ...(promisedDate ? { promisedDate } : {}), ...(shipped < ordered ? { closedQuantity: receivingDecimalString(ordered - shipped), closedAt } : {}), importRow: row.row.rowNumber },
    }
  })
  await tx.salesOrder.create({ data: {
    id, tenantId, orderNumber, customerId: customer.id, customerName: customer.name, currency,
    workflowStatus: 'closed', reservationStatus: 'not_reserved', fulfillmentStatus: short ? 'partially_fulfilled' : 'fully_fulfilled',
    promisedDate: promised ? promiseDateValue(promised) : null,
    orderDate: placedAt, source: ORDER_HISTORY_SOURCE, importedNumber: originalNumber, importBatchId: batchId,
    // Its last change is its last shipment, so it never shows as work done today.
    updatedAt: lastShipped,
    metadata: { closedAt, closedById: actorId, closeKind: short ? 'remainder' : 'shipped', import: { fileSha256, rows: rows.map((row) => row.row.rowNumber), originalNumber } },
    lines: { create: lines },
  } })
  await tx.auditLog.create({ data: {
    id: idFactory(), tenantId, actorId, source: 'data-import', module: 'sales_outbound', action: 'sales_order_imported', entityType: 'SalesOrder', entityId: id,
    summary: `Sales order ${orderNumber} imported as order history (${originalNumber} in the previous system).`,
    metadata: { batchId, fileSha256, originalNumber, lines: lines.length },
  } })
  return { document: { type: 'sales_order', id, number: orderNumber }, lines: lines.length, receipts: 0 }
}

