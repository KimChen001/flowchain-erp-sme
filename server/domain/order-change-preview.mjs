import { linesTheDateIsFor } from './asked-record-steps.mjs'
import { CUSTOMER_NAMESPACE, customerCreditStatus } from './master-data-commands.mjs'
import { isPurchaseOrderLineClosed, isPurchaseOrderLineRemoved } from './open-purchase-order.mjs'
import { currentPromisedDay } from './purchase-order-promise-dates.mjs'
import { REVISABLE_PURCHASE_ORDER_STATUSES, planPurchaseOrderRevision, PurchaseOrderRevisionError } from './purchase-order-revision.mjs'
import { receivingDecimalUnits } from './receiving-transaction-policy.mjs'
import { currentSalesOrderLines, planSalesOrderRevision, SalesOrderRevisionError } from './sales-order-revision.mjs'

// What a change to a purchase or sales order depends on besides the order
// itself, read the same way by the commands that write the change
// (procurement-db-command-service.mjs, outbound-posting-command-service.mjs)
// and by the assistant, which only works out what a change would be
// (previewOrderChange) and never writes one.

const text = (value) => String(value ?? '').trim()
const fold = (value) => text(value).toLowerCase()
const array = (value) => (Array.isArray(value) ? value : [])

// Invoices and open receipts on the order's lines, and the items and
// warehouses the change names.
export async function purchaseOrderChangeFacts(client, tenantId, order, input = {}) {
  const lineIds = order.lines.map((line) => line.id)
  const itemIds = [...new Set(array(input.addedLines).map((line) => text(line?.itemId)).filter(Boolean))]
  const warehouseIds = [...new Set([text(input.warehouseId), text(order.metadata?.targetWarehouseId)].filter(Boolean))]
  const [invoiceLines, receiptLines, items, warehouses] = await Promise.all([
    client.supplierInvoiceLine.findMany({ where: { purchaseOrderLineId: { in: lineIds }, supplierInvoice: { tenantId, status: { not: 'cancelled' } } }, select: { purchaseOrderLineId: true, quantity: true } }),
    client.receivingLine.findMany({ where: { purchaseOrderLineId: { in: lineIds }, receivingDocument: { tenantId, postingStatus: 'unposted', workflowStatus: { not: 'cancelled' } } }, select: { purchaseOrderLineId: true, receivingDocument: { select: { id: true, documentNumber: true } } } }),
    itemIds.length ? client.item.findMany({ where: { tenantId, id: { in: itemIds }, status: 'active' }, select: { id: true, sku: true, name: true, unit: true } }) : [],
    warehouseIds.length ? client.warehouse.findMany({ where: { tenantId, id: { in: warehouseIds } }, select: { id: true, code: true, name: true, status: true } }) : [],
  ])
  const invoiced = new Map()
  for (const line of invoiceLines) invoiced.set(line.purchaseOrderLineId, (invoiced.get(line.purchaseOrderLineId) || 0n) + receivingDecimalUnits(line.quantity || 0))
  return {
    invoiced,
    openReceipts: new Map(receiptLines.map((line) => [line.purchaseOrderLineId, line.receivingDocument.documentNumber || line.receivingDocument.id])),
    items: new Map(items.map((item) => [item.id, item])),
    // The warehouse it leaves keeps its name even when it is no longer active.
    warehouses: new Map(warehouses.filter((warehouse) => warehouse.status === 'active' || warehouse.id !== text(input.warehouseId)).map((warehouse) => [warehouse.id, warehouse])),
  }
}

// The invoices that bill the lines a change names, and the items it adds.
export async function salesOrderChangeFacts(client, tenantId, input = {}) {
  const billed = await client.customerInvoiceLine.findMany({
    where: { salesOrderLineId: { in: array(input.lines).map((line) => line.salesOrderLineId) }, customerInvoice: { tenantId, status: { not: 'cancelled' } } },
    select: { salesOrderLineId: true, customerInvoice: { select: { invoiceNumber: true } } },
    orderBy: { id: 'asc' },
  })
  const added = array(input.addedLines).map((line) => line.itemId)
  const items = added.length ? await client.item.findMany({ where: { tenantId, status: 'active', id: { in: added } } }) : []
  return {
    invoices: new Map(billed.map((row) => [row.salesOrderLineId, row.customerInvoice.invoiceNumber])),
    items: new Map(items.map((item) => [item.id, item])),
  }
}

// Whether the order's customer is restricted in Customers: nothing can then
// be added to its orders.
export async function salesOrderCustomerRestricted(client, tenantId, order) {
  if (!order.customerId) return false
  const record = await client.runtimeRecord.findFirst({ where: { tenantId, namespace: CUSTOMER_NAMESPACE, OR: [{ payload: { path: ['id'], equals: order.customerId } }, { recordKey: order.customerId }] } })
  return customerCreditStatus(record?.payload?.creditStatus) === 'restricted'
}

export const SALES_ORDER_CHANGE_INCLUDE = Object.freeze({ lines: { orderBy: { id: 'asc' } }, reservations: true, shipments: { include: { lines: { include: { allocations: true } } }, orderBy: { createdAt: 'asc' } } })

// Why a change cannot be prepared, worded for who asked.
export class OrderChangePreviewError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'OrderChangePreviewError'
    this.code = code
  }
}
const refuse = (code, message) => { throw new OrderChangePreviewError(code, message) }
const as = (value) => (value === undefined || value === null ? undefined : String(value))

// The order a number names: a purchase order or a sales order of the workspace.
async function findOrder(client, tenantId, number) {
  const named = { equals: text(number), mode: 'insensitive' }
  const [purchase, sales] = await Promise.all([
    client.purchaseOrder.findFirst({ where: { tenantId, OR: [{ number: named }, { id: text(number) }] }, include: { lines: { orderBy: { id: 'asc' } } } }),
    client.salesOrder.findFirst({ where: { tenantId, OR: [{ orderNumber: named }, { id: text(number) }] }, include: SALES_ORDER_CHANGE_INCLUDE }),
  ])
  if (purchase) return { type: 'purchase_order', order: purchase, number: text(purchase.number) || purchase.id, lines: purchase.lines.filter((line) => !isPurchaseOrderLineRemoved(line)) }
  if (sales) return { type: 'sales_order', order: sales, number: sales.orderNumber, lines: currentSalesOrderLines(sales.lines) }
  return null
}

// Which lines a new promised date moves: those the user named, never those they
// say keep their date ("the cakestand is on time, the rest..."), else on a later
// date the lines promised before it, else all of them. A line promised for
// later than a delay is not pulled forward (review of 2026-12-31: a line due
// in March took January 8 with the late one); the card shows it unticked.
function promisedLines({ due, order, promisedDate, wanted, words }) {
  const said = wanted.length ? { only: new Set(wanted.map((row) => fold(row.sku))) } : linesTheDateIsFor(words, due.map((line) => ({ sku: line.sku, name: line.itemName })), order.supplierName)
  const named = (line) => Boolean(said?.only?.has(fold(line.sku)))
  const stays = (line) => Boolean(said?.stay?.has(fold(line.sku)))
  const rows = due.map((line) => ({ lineId: line.id, sku: text(line.sku), name: text(line.itemName), from: currentPromisedDay(line, order), named: named(line), stays: stays(line) }))
  const open = rows.filter((row) => row.from !== promisedDate)
  const before = (row) => !row.from || row.from < promisedDate
  const free = open.filter((row) => !row.stays)
  const moves = rows.some((row) => row.named) ? (row) => row.named : free.some(before) ? before : () => true
  return open.map((row) => ({ lineId: row.lineId, sku: row.sku, name: row.name, from: row.from, moves: !row.stays && moves(row) }))
}

// A change asked for in words, worked out against the order as it is now:
// { order: number, lines: [{ sku, quantity?, unitPrice? }], promisedDate? }.
// A quantity of 0 removes the line; a SKU the order does not have is a new
// line, whose price may still be missing. mayChange(type) says whether this
// user may change such an order. Returns { type, order, number, lines,
// promisedDate, approval }, each line { lineId, itemId, sku, name, unit,
// quantity: { from, to }, unitPrice: { from, to } | null }: no "from" on a new
// line, no "to" on a removed one. Throws OrderChangePreviewError.
//
// A purchase order's promised date is a revision of its own, with its reason
// (revisePromisedDates), so it is asked for alone. promisedDate.lines are the
// lines still to come that do not have that date yet, each with whether it
// moves (promisedLines below); version is the order's, for the save. words is
// what the user asked, where a line may be named.
export async function previewOrderChange(client, { tenantId, order: asked, lines: wanted = [], promisedDate, words = '', mayChange = () => true, today = new Date().toISOString().slice(0, 10) }) {
  const found = await findOrder(client, tenantId, asked)
  if (!found) refuse('ORDER_NOT_FOUND', `No purchase order or sales order has the number ${text(asked)}.`)
  const { type, order, number } = found
  if (!mayChange(type)) refuse('NOT_ALLOWED', `This user may not change ${type === 'purchase_order' ? 'purchase' : 'sales'} orders.`)
  const purchase = type === 'purchase_order'
  if (purchase) {
    if (['draft', 'pending_approval'].includes(order.status)) refuse('ORDER_IS_DRAFT', `${number} is not approved yet: a draft is edited on its page.`)
    if (!REVISABLE_PURCHASE_ORDER_STATUSES.includes(order.status)) refuse('ORDER_CLOSED', `${number} can no longer change; its status is ${order.status.replace(/_/g, ' ')}.`)
    if (order.metadata?.pendingRevision) refuse('CHANGE_WAITING', `A change to ${number} already waits for approval. It is approved, rejected or withdrawn on the order's page first.`)
    if (promisedDate) {
      if (wanted.some((line) => line.quantity !== undefined || line.unitPrice !== undefined)) refuse('DATE_ALONE', `A purchase order's promised date is saved apart from its quantities: show one card with promisedDate only for ${number}, and another for its lines.`)
      const due = found.lines.filter((line) => !isPurchaseOrderLineClosed(line) && receivingDecimalUnits(line.receivedQuantity || 0) < receivingDecimalUnits(line.orderedQuantity || 0))
      if (!due.length) refuse('NOTHING_TO_COME', `Nothing is still to come on ${number}, so it has no promised date to change.`)
      const strange = wanted.filter((line) => !due.some((row) => fold(row.sku) === fold(line.sku)))
      if (strange.length) refuse('SKU_NOT_TO_COME', `${strange.map((line) => line.sku).join(', ')} is not still to come on ${number}. Its lines still to come: ${due.slice(0, 10).map((line) => line.sku).join(', ')}.`)
      const rows = promisedLines({ due, order, promisedDate, wanted, words })
      const moving = rows.filter((row) => row.moves)
      if (!moving.length) refuse('DATE_UNCHANGED', `${number} is already promised for ${promisedDate}.`)
      return { type, order, number, lines: [], promisedDate: { from: moving.map((row) => row.from).filter(Boolean).sort()[0] || null, to: promisedDate, version: Number(order.version ?? 0), lines: rows }, approval: false }
    }
  }

  // A sales order has one promised date: a line named beside it changes nothing.
  if (promisedDate) wanted = wanted.filter((line) => line.quantity !== undefined || line.unitPrice !== undefined)
  const bySku = new Map()
  for (const line of found.lines) bySku.set(fold(line.sku), [...(bySku.get(fold(line.sku)) || []), line])
  const twice = wanted.find((line) => (bySku.get(fold(line.sku)) || []).length > 1)
  if (twice) refuse('SKU_ON_TWO_LINES', `${number} has more than one line for ${twice.sku}, so the line is chosen on the order's page with "Change order" in its ⋯ menu.`)
  const fresh = wanted.filter((line) => !bySku.has(fold(line.sku)))
  const items = fresh.length ? await client.item.findMany({ where: { tenantId, status: 'active', sku: { in: fresh.map((line) => text(line.sku)), mode: 'insensitive' } }, select: { id: true, sku: true, name: true, unit: true } }) : []
  const itemOf = new Map(items.map((item) => [fold(item.sku), item]))
  const unknown = fresh.filter((line) => !itemOf.has(fold(line.sku)) || !line.quantity)
  if (unknown.length) refuse('SKU_NOT_ON_ORDER', `${unknown.map((line) => line.sku).join(', ')} is not on ${number}. Its lines: ${found.lines.slice(0, 10).map((line) => line.sku).join(', ')}.`)

  const lineKey = purchase ? 'purchaseOrderLineId' : 'salesOrderLineId'
  const input = {
    lines: wanted.filter((line) => bySku.has(fold(line.sku))).map((line) => ({ [lineKey]: bySku.get(fold(line.sku))[0].id, ...(line.quantity === 0 ? { remove: true } : { quantity: as(line.quantity), unitPrice: as(line.unitPrice) }) })),
    // A new line's price, and on a purchase order its date, may still be
    // missing: the change is checked with any, and the user enters them.
    addedLines: fresh.map((line) => ({ itemId: itemOf.get(fold(line.sku)).id, quantity: as(line.quantity), unitPrice: as(line.unitPrice) ?? '1', promisedDate: today })),
    ...(promisedDate ? { promisedDate } : {}),
  }
  let plan
  try {
    plan = purchase
      ? planPurchaseOrderRevision(order, input, await purchaseOrderChangeFacts(client, tenantId, order, input))
      : planSalesOrderRevision(order, input, await salesOrderChangeFacts(client, tenantId, input))
  } catch (error) {
    if (error instanceof PurchaseOrderRevisionError || error instanceof SalesOrderRevisionError) refuse(error.code, error.message)
    throw error
  }
  if (!purchase && plan.bigger && await salesOrderCustomerRestricted(client, tenantId, order)) refuse('SALES_ORDER_CUSTOMER_RESTRICTED', `${order.customerName} is restricted in Customers, so nothing can be added to its orders.`)
  const row = (entry) => ({ lineId: entry[lineKey], itemId: null, sku: entry.sku, name: entry.itemName, unit: entry.unit })
  return {
    type,
    order,
    number,
    lines: [
      ...plan.changes.lines.map((entry) => ({ ...row(entry), quantity: entry.quantity, unitPrice: entry.unitPrice.from === entry.unitPrice.to ? null : entry.unitPrice })),
      ...plan.changes.added.map((entry, index) => ({ ...row(entry), lineId: null, itemId: input.addedLines[index].itemId, quantity: { from: null, to: entry.quantity }, unitPrice: fresh[index].unitPrice === undefined ? null : { from: null, to: entry.unitPrice } })),
      ...plan.changes.removed.map((entry) => ({ ...row(entry), quantity: { from: entry.quantity, to: null }, unitPrice: null })),
    ],
    promisedDate: (!purchase && plan.promisedDate) || null,
    approval: Boolean(purchase && plan.approvalRequired),
  }
}
