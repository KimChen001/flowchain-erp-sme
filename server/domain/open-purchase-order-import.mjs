import { createHash, randomUUID } from 'node:crypto'
import { allocateDocumentNumber } from './document-numbering.mjs'
import { ORDER_HISTORY_SOURCE } from './imported-history.mjs'
import { PURCHASE_ORDER_STATUS } from './procurement-status-authority.mjs'
import { promiseDateValue } from './purchase-order-promise-dates.mjs'
import { receivingDecimalString, receivingDecimalUnits } from './receiving-transaction-policy.mjs'

// Purchase orders from the system used before (order changes and history import
// design, 3.2): the ones still out with suppliers when a workspace starts
// (HI5), and the finished ones of up to 24 months back (HI1), which prices,
// spend and on-time figures count. One row of the file is one line of an
// order; the rows of one PO number become one order, created whole or not at
// all.
//
//   - The order gets a FlowChain number in the month it was placed (owner
//     2026-11-04) and keeps its number from the other system beside it, which
//     is what stops it being imported twice.
//   - An open order arrives issued; a finished one fully received, or closed
//     on the day of its last receipt when less came than was ordered. The
//     file's promised date is the original promise.
//   - What was received before is kept as one posted receipt per date, marked
//     historical: it moves no stock, because that stock is in the opening
//     stock. The rest of an open order is received in the usual way.
//   - A finished order carries the file it came in with, which can be removed
//     again as a whole (data-import-batches.mjs), and the day of its last
//     receipt as its last change, so it never shows as work done today.

export const OPEN_ORDER_IMPORT_TYPE = 'open-purchase-orders'
export const OPEN_ORDER_SOURCE = 'open_po_import'
export const ORDER_HISTORY_IMPORT_TYPE = 'purchase-order-history'
export const ORDER_HISTORY_MONTHS = 24
export const isOrderImport = (type) => type === OPEN_ORDER_IMPORT_TYPE || type === ORDER_HISTORY_IMPORT_TYPE
export const OPEN_ORDER_MAX_LINES = 200
export const ORDER_NUMBER_MAX_LENGTH = 60
const NUMBER_MAX_LENGTH = ORDER_NUMBER_MAX_LENGTH
const ZERO = 0n

const text = (value) => String(value ?? '').trim()
export const importIssue = (field, code, message, params) => ({ field, code, message, ...(params ? { params } : {}) })
const issue = importIssue

// A calendar day written year first, or an Excel date cell (read as an ISO
// instant). Other orders are refused: 03/11/2026 is two different days.
export function importDay(value) {
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:T00:00:00(?:\.000)?Z)?$/.exec(text(value))
  if (!match) return ''
  const day = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
  const parsed = new Date(`${day}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : ''
}

export function dayCell(values, key, issues, { required, today } = {}) {
  const raw = text(values[key])
  if (!raw) {
    if (required) issues.push(issue(key, 'DATE_REQUIRED', 'Enter a date.'))
    return ''
  }
  const day = importDay(raw)
  if (!day) issues.push(issue(key, 'DATE_FORMAT', 'Write the date as year-month-day, for example 2026-11-03.'))
  else if (today && day > today) issues.push(issue(key, 'DATE_IN_FUTURE', 'This date is in the future.'))
  return day
}

// A number with up to 4 decimals, as the quantity and price columns keep it,
// in ten-thousandths; null when it is missing or cannot be read.
export function unitsCell(values, key, issues, { required = false, positive = false } = {}) {
  const raw = text(values[key])
  if (!raw) {
    if (required) issues.push(issue(key, 'NUMBER_REQUIRED', 'Enter a number.'))
    return null
  }
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    issues.push(issue(key, 'NUMBER_FORMAT', 'Write the number with digits and a decimal point only, without thousands separators or currency signs.'))
    return null
  }
  if (!/^-?\d{1,14}(\.\d{1,4}0*)?$/.test(raw)) {
    issues.push(issue(key, 'NUMBER_TOO_LONG', 'Use at most 14 digits and 4 decimals.'))
    return null
  }
  const units = receivingDecimalUnits(raw)
  if (positive ? units <= ZERO : units < ZERO) {
    issues.push(issue(key, positive ? 'NUMBER_POSITIVE' : 'NUMBER_NOT_NEGATIVE', positive ? 'Enter a number above 0.' : 'Enter 0 or more.'))
    return null
  }
  return units
}

// The first day order history may start: 24 months before the workspace day.
export const historyStart = (today) => `${String(Number(today.slice(0, 4)) - ORDER_HISTORY_MONTHS / 12).padStart(4, '0')}${today.slice(4)}`

// One row on its own. lookups: itemsBySku, suppliersByCode, warehousesByCode,
// ordersByImportedNumber, today (the workspace day). The supplier, item and
// warehouse of a finished order may have been retired since.
export function checkOpenOrderRow(values, lookups, { history = false } = {}) {
  const issues = []
  const orderNumber = text(values.orderNumber)
  if (!orderNumber) issues.push(issue('orderNumber', 'ORDER_NUMBER_REQUIRED', 'Enter the PO number.'))
  else if (orderNumber.length > NUMBER_MAX_LENGTH) issues.push(issue('orderNumber', 'ORDER_NUMBER_TOO_LONG', `Use at most ${NUMBER_MAX_LENGTH} characters.`, { max: NUMBER_MAX_LENGTH }))
  const supplier = lookups.suppliersByCode.get(text(values.supplierCode)) || null
  if (!text(values.supplierCode)) issues.push(issue('supplierCode', 'CODE_REQUIRED', 'Enter a supplier code.'))
  else if (!supplier) issues.push(issue('supplierCode', 'SUPPLIER_NOT_FOUND', 'No supplier has this code. Import or create the supplier first.'))
  else if (!history && text(supplier.status || 'active') !== 'active') issues.push(issue('supplierCode', 'SUPPLIER_INACTIVE', 'This supplier is not active.'))
  const item = lookups.itemsBySku.get(text(values.sku)) || null
  if (!text(values.sku)) issues.push(issue('sku', 'SKU_REQUIRED', 'Enter a SKU.'))
  else if (!item) issues.push(issue('sku', 'ITEM_NOT_FOUND', 'No item has this SKU. Import or create the item first.'))
  else if (!history && text(item.status || 'active') !== 'active') issues.push(issue('sku', 'ITEM_INACTIVE', 'This item is not active.'))
  // Stock is kept in the item's own unit, so a line in another one would be
  // received as the wrong quantity.
  const unit = text(values.unit)
  if (item && unit && unit.toLowerCase() !== text(item.unit).toLowerCase()) issues.push(issue('unit', 'UNIT_MISMATCH', `This item is kept in ${text(item.unit) || 'no unit'}. Convert the quantity before importing.`, { unit: text(item.unit) }))
  const fileCurrency = text(values.currency).toUpperCase()
  const currency = fileCurrency || text(supplier?.metadata?.defaultCurrency).toUpperCase()
  if (supplier && !currency) issues.push(issue('currency', 'CURRENCY_REQUIRED', 'Enter a currency; this supplier has none to use.'))
  else if (currency && !/^[A-Z]{3}$/.test(currency)) issues.push(issue('currency', 'CURRENCY_INVALID', 'Use a three-letter currency code, for example USD.'))
  const warehouseCode = text(values.warehouseCode)
  const warehouse = warehouseCode ? lookups.warehousesByCode.get(warehouseCode) || null : null
  if (warehouseCode && !warehouse) issues.push(issue('warehouseCode', 'WAREHOUSE_NOT_FOUND', 'No warehouse has this code.'))
  else if (!history && warehouse && text(warehouse.status || 'active') !== 'active') issues.push(issue('warehouseCode', 'WAREHOUSE_INACTIVE', 'This warehouse is not active.'))
  const orderDate = dayCell(values, 'orderDate', issues, { required: true, today: lookups.today })
  if (history && orderDate && orderDate < historyStart(lookups.today)) issues.push(issue('orderDate', 'DATE_TOO_OLD', `Order history goes back ${ORDER_HISTORY_MONTHS} months. Leave older orders out.`, { months: ORDER_HISTORY_MONTHS }))
  const promisedDate = dayCell(values, 'promisedDate', issues)
  if (orderDate && promisedDate && promisedDate < orderDate) issues.push(issue('promisedDate', 'DATE_BEFORE_ORDER', 'This date is before the order date.'))
  const ordered = unitsCell(values, 'quantity', issues, { required: true, positive: true })
  const unitPrice = unitsCell(values, 'unitPrice', issues, { required: true, positive: true })
  const received = unitsCell(values, 'receivedQuantity', issues) ?? ZERO
  if (ordered !== null && received > ordered) issues.push(issue('receivedQuantity', 'RECEIVED_ABOVE_ORDERED', 'More was received than ordered.'))
  const receivedDate = dayCell(values, 'receivedDate', issues, { required: received > ZERO, today: lookups.today })
  if (receivedDate && received === ZERO) issues.push(issue('receivedDate', 'RECEIVED_DATE_ALONE', 'There is a received date but no received quantity.'))
  if (orderDate && receivedDate && receivedDate < orderDate) issues.push(issue('receivedDate', 'DATE_BEFORE_ORDER', 'This date is before the order date.'))
  const found = orderNumber ? lookups.ordersByImportedNumber.get(orderNumber) || null : null
  return {
    input: { orderNumber, supplier, item, warehouse, currency, orderDate, promisedDate, ordered, unitPrice, received, receivedDate },
    issues,
    details: {
      supplierCode: supplier?.code || text(values.supplierCode) || null,
      currency: currency || null,
      currencySource: fileCurrency ? 'file' : 'supplier',
      quantity: ordered === null ? null : receivingDecimalString(ordered),
      receivedQuantity: receivingDecimalString(received),
      remainingQuantity: ordered === null ? null : receivingDecimalString(ordered > received ? ordered - received : ZERO),
      unit: text(item?.unit) || null,
    },
    existing: found ? { document: { type: 'purchase_order', id: found.id, number: found.number }, importedRows: found.importedRows, fileSha256: found.fileSha256 } : null,
  }
}

const ORDER_FIELDS = [
  ['supplierCode', (input) => input.supplier?.id || ''],
  ['orderDate', (input) => input.orderDate],
  ['currency', (input) => input.currency],
  ['warehouseCode', (input) => input.warehouse?.id || ''],
]

// The rows of one PO number as one order: one supplier, date, currency and
// warehouse, and no row with a problem. An open order has something still to
// come; a finished one had something received and waits for nothing. Adds
// issues to the entries of checkOpenOrderRow in place. fileSha256 (at commit)
// tells a row this file still has to import from one that is already in.
export function checkOpenOrders(entries, { fileSha256 = '', history = false, today = '' } = {}) {
  const orders = new Map()
  for (const entry of entries) {
    const number = entry.input?.orderNumber
    if (!number) continue
    if (!orders.has(number)) orders.set(number, [])
    orders.get(number).push(entry)
  }
  for (const rows of orders.values()) {
    // An order is imported whole, so a row of this same file that its order
    // does not carry was cut off from it: never pass it off as "exists".
    for (const row of rows) {
      if (row.existing && fileSha256 && row.existing.fileSha256 === fileSha256 && !row.existing.importedRows.includes(row.row.rowNumber)) row.issues.push(issue('orderNumber', 'ORDER_SPLIT', 'This PO is already here without this line. Import the line under another PO number.'))
    }
    if (rows.every((row) => row.existing)) continue
    if (rows.length > OPEN_ORDER_MAX_LINES) for (const row of rows) row.issues.push(issue('orderNumber', 'ORDER_TOO_LONG', `One PO can have at most ${OPEN_ORDER_MAX_LINES} lines.`, { max: OPEN_ORDER_MAX_LINES }))
    for (const [field, valueOf] of ORDER_FIELDS) {
      if (new Set(rows.map((row) => valueOf(row.input))).size > 1) for (const row of rows) row.issues.push(issue(field, 'ORDER_FIELD_DIFFERS', 'The lines of one PO need the same value here.'))
    }
    const lines = new Map()
    for (const row of rows) {
      const key = `${row.input.item?.id || ''}|${row.input.promisedDate}`
      if (row.input.item) lines.set(key, [...(lines.get(key) || []), row])
    }
    for (const same of lines.values()) if (same.length > 1) for (const row of same) row.issues.push(issue('', 'DUPLICATE_ROW', 'Another row in this file has the same key. Keep one of them.'))
    if (history) {
      if (rows.every((row) => row.input.received === ZERO)) for (const row of rows) row.issues.push(issue('receivedQuantity', 'ORDER_NOT_RECEIVED', 'Nothing on this PO was received. If it is still open, import it under Open purchase orders.'))
      else for (const row of rows) if (row.input.ordered !== null && row.input.received < row.input.ordered && row.input.promisedDate >= today && row.input.promisedDate) row.issues.push(issue('promisedDate', 'ORDER_STILL_OPEN', 'Part of this PO is still to come. Import it under Open purchase orders.'))
    } else if (rows.every((row) => row.input.ordered !== null && row.input.received >= row.input.ordered)) for (const row of rows) row.issues.push(issue('receivedQuantity', 'ORDER_NOT_OPEN', 'Everything on this PO was received, so it is not open.'))
    if (rows.some((row) => row.issues.length)) for (const row of rows) if (!row.issues.length) row.issues.push(issue('orderNumber', 'ORDER_HAS_ERRORS', 'Another line of this PO has a problem. A PO is imported whole.'))
  }
}

// Writes one order from its checked rows, inside tx. batchId, the file it came
// in with, makes it a finished order.
export async function createImportedOpenOrder(tx, rows, { tenantId, actor, fileSha256, batchId = null, idFactory = randomUUID }) {
  const history = Boolean(batchId)
  const source = history ? ORDER_HISTORY_SOURCE : OPEN_ORDER_SOURCE
  const lastDay = rows.map((row) => row.input.receivedDate).filter(Boolean).sort().at(-1) || ''
  const closedAt = history ? promiseDateValue(lastDay).toISOString() : null
  const { orderNumber, supplier, warehouse, currency, orderDate } = rows[0].input
  const actorId = actor.user.id
  const id = idFactory()
  const placedAt = promiseDateValue(orderDate)
  const number = await allocateDocumentNumber(tx, {
    tenantId, documentType: 'purchase_order', at: placedAt,
    isTaken: async (candidate) => Boolean(await tx.purchaseOrder.findFirst({ where: { tenantId, OR: [{ number: candidate }, { id: candidate }] }, select: { id: true } })),
  })
  const imported = { fileSha256, rows: rows.map((row) => row.row.rowNumber), originalNumber: orderNumber }
  const targetWarehouseId = warehouse?.id || null
  let total = ZERO
  const lines = rows.map((row) => {
    const { item, ordered, received, unitPrice, promisedDate } = row.input
    // Quantity x price is in 10^-8; the amount keeps 4 decimals, half up.
    const amount = (ordered * unitPrice + 5000n) / 10000n
    total += amount
    return {
      id: idFactory(), itemId: item.id, sku: item.sku, itemName: item.name, unit: item.unit,
      orderedQuantity: receivingDecimalString(ordered), receivedQuantity: receivingDecimalString(received), unitPrice: receivingDecimalString(unitPrice), amount: receivingDecimalString(amount),
      ...(promisedDate ? { originalPromisedDate: promiseDateValue(promisedDate) } : {}),
      metadata: { targetWarehouseId, ...(promisedDate ? { promisedDate } : {}), ...(history && received < ordered ? { closedAt } : {}), importRow: row.row.rowNumber },
    }
  })
  const stillOpen = rows.filter((row) => row.input.received < row.input.ordered)
  const due = (history ? rows : stillOpen).map((row) => row.input.promisedDate).filter(Boolean).sort()[0]
  const status = history ? (stillOpen.length ? PURCHASE_ORDER_STATUS.CLOSED : PURCHASE_ORDER_STATUS.FULLY_RECEIVED)
    : rows.some((row) => row.input.received > ZERO) ? PURCHASE_ORDER_STATUS.PARTIALLY_RECEIVED : PURCHASE_ORDER_STATUS.ISSUED
  const closed = history && stillOpen.length ? {
    closedAt,
    closedOpenQuantities: rows.flatMap((row, index) => row.input.received < row.input.ordered ? [{ purchaseOrderLineId: lines[index].id, sku: lines[index].sku, openQuantity: receivingDecimalString(row.input.ordered - row.input.received) }] : []),
  } : {}
  await tx.purchaseOrder.create({ data: {
    id, number, tenantId, status, receivingBaseStatus: PURCHASE_ORDER_STATUS.ISSUED, supplierId: supplier.id, supplierName: supplier.name,
    ...(history ? { importBatchId: batchId, updatedAt: promiseDateValue(lastDay) } : {}),
    orderDate: placedAt, source, importedNumber: orderNumber, expectedDate: due ? promiseDateValue(due) : null,
    amount: receivingDecimalString(total), currency, owner: actor.user.name || actorId, version: 0,
    metadata: { orderNumber: number, targetWarehouseId, procurementPath: source, transmissionStatus: 'issued_outside_flowchain', createdBy: actorId, ...closed, import: imported },
    lines: { create: lines },
  } })
  const receipts = new Map()
  rows.forEach((row, index) => {
    if (row.input.received <= ZERO) return
    if (!receipts.has(row.input.receivedDate)) receipts.set(row.input.receivedDate, [])
    receipts.get(row.input.receivedDate).push({ row, line: lines[index] })
  })
  const receiptNumbers = []
  for (const [day, received] of [...receipts].sort(([left], [right]) => left.localeCompare(right))) {
    const arrivedAt = promiseDateValue(day)
    const documentNumber = await allocateDocumentNumber(tx, {
      tenantId, documentType: 'receiving_document', at: arrivedAt,
      isTaken: async (candidate) => Boolean(await tx.receivingDocument.findFirst({ where: { tenantId, documentNumber: candidate }, select: { id: true } })),
    })
    receiptNumbers.push(documentNumber)
    await tx.receivingDocument.create({ data: {
      id: idFactory(), tenantId, documentNumber, poId: id, supplierId: supplier.id, supplierName: supplier.name, currency,
      status: 'receiving', workflowStatus: 'approved', postingStatus: 'posted', postedAt: arrivedAt, postedById: actorId, arrivedAt, warehouseId: targetWarehouseId,
      ...(history ? { updatedAt: arrivedAt } : {}),
      metadata: { historical: true, source, import: { fileSha256, originalOrderNumber: orderNumber } },
      lines: { create: received.map(({ row, line }) => ({ id: idFactory(), purchaseOrderLineId: line.id, itemId: line.itemId, sku: line.sku, itemName: line.itemName, unit: line.unit, acceptedQty: receivingDecimalString(row.input.received), rejectedQty: '0.0000', warehouseId: targetWarehouseId, metadata: { historical: true } })) },
    } })
  }
  await tx.auditLog.create({ data: { id: idFactory(), tenantId, actorId, source: 'data-import', module: 'procurement', action: 'purchase_order_imported', entityType: 'PurchaseOrder', entityId: id, summary: `Purchase order ${number} imported as ${history ? 'order history' : 'an open order'}; its earlier number is ${orderNumber}.`, metadata: { ...imported, purchaseOrderNumber: number, status, receiptNumbers } } })
  await tx.domainChangeFeed.create({ data: { tenantId, entityType: 'PurchaseOrder', entityId: id, operation: 'upsert', entityVersion: 0, actorId, source: 'data-import', requestId: fileSha256, payloadHash: createHash('sha256').update(JSON.stringify({ id, version: 0, status })).digest('hex'), sensitivityGroups: ['procurement_prices', 'finance_partner_snapshot'], moduleKey: 'procurement', authorizationClass: 'procurement.purchase_order.read', resourceTenantId: tenantId } })
  return { document: { type: 'purchase_order', id, number }, lines: lines.length, receipts: receiptNumbers.length }
}
