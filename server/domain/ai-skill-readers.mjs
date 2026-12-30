import { readBusinessContext } from '../services/runtime-business-read-service.mjs'
import { reportReadAccessFor, scopeBusinessContext } from './report-read-access.mjs'
import { buildOpenPurchaseOrdersReport, purchaseOrderReportLine } from './open-purchase-orders-report.mjs'
import { isOpenPurchaseOrder } from './open-purchase-order.mjs'
import { buildRuntimeGovernedReport } from './runtime-report-read-model.mjs'
import { reportSupplierName } from './report-dashboard-visuals.mjs'
import { committedPurchases } from './committed-purchases.mjs'
import { createSupplierScorecardReadService } from './supplier-scorecard.mjs'
import { buildRuntimeInventoryAllocation, isInventoryRiskSku } from './runtime-inventory-allocation-read-model.mjs'
import { PURCHASE_ORDER_STATUS, RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES, normalizeProcurementAuthorityStatus } from './procurement-status-authority.mjs'
import { classifyBusinessRecord } from './ai-business-record-validity.mjs'
import { isImportedHistory, isImportedOrderHistory } from './imported-history.mjs'
import { aiSkillVisibility } from './ai-skill-registry.mjs'
import { AI_SKILL_RECENT_DAYS, aiSkillDaysBetween } from './ai-skill-signals.mjs'
import { itemStockUnit, preferredSupplierFor, requestMinimumOf } from './reorder-list.mjs'
import { listItemSupplierRecords } from './master-data-commands.mjs'
import { OPEN_PURCHASE_REQUEST_STATUSES } from '../../shared/purchase-suggestion.mjs'
import { can } from '../auth/authorization-service.mjs'
import { APPROVAL_KINDS, approverStanding, mayApprove } from './self-approval.mjs'
import { instantCalendarDay } from './tenant-calendar-day.mjs'
import { rfqNextStep } from './rfq-next-step.mjs'

// Open sales orders outside the business context's latest orders, read by id
// for the chat's list of orders still to ship.
const SALES_ORDERS_READ_MAX = 200

// The open sales orders still to ship: those listed in the business context
// that the demand names (openIds), and those it names outside the listed
// ones, read by id (up to SALES_ORDERS_READ_MAX) for a reader of every
// warehouse; a reader of some keeps the listed ones.
// notRead: the open orders past that bound, which the list says it left out.
// readsEvery: an async check that the reader's warehouses are all of them,
// run only when an order outside the list is to be read (#430 recheck).
export async function openSalesOrdersOf({ listed = [], openIds = new Set(), prisma = null, tenantId = '', someWarehouses = false, readsEvery = null } = {}) {
  const rows = array(listed)
  const listedIds = new Set(rows.map((row) => text(row.salesOrderId || row.id)))
  const candidates = [...openIds].map(text).filter((id) => id && !listedIds.has(id))
  const restricted = someWarehouses || (candidates.length > 0 && typeof readsEvery === 'function' && !(await readsEvery()))
  const outside = restricted ? [] : candidates
  const missing = outside.slice(0, SALES_ORDERS_READ_MAX)
  const read = missing.length && typeof prisma?.salesOrder?.findMany === 'function'
    ? await prisma.salesOrder.findMany({ where: { tenantId, id: { in: missing } }, include: { lines: true } }).catch(() => [])
    : []
  const orders = [...rows, ...array(read)].filter((row) => openIds.has(text(row.salesOrderId || row.id)))
  return Object.assign(orders, { notRead: Math.max(0, outside.length - missing.length) })
}

// Whether a reader's warehouses are all the workspace's: no list (every
// warehouse), or a list that holds each one. A reader scoped to the only
// warehouse there is reads all of them (2026-11-21 live run: the walkthrough
// users have one scope row each, so the open orders outside the listed ones
// were never read). As recordedDemand checks it.
export async function readsEveryWarehouse(prisma, tenantId, warehouseIds) {
  if (!Array.isArray(warehouseIds)) return true
  if (typeof prisma?.warehouse?.findMany !== 'function') return false
  const warehouses = await prisma.warehouse.findMany({ where: { tenantId }, select: { id: true } }).catch(() => null)
  return Array.isArray(warehouses) && warehouses.length > 0 && warehouses.every((row) => warehouseIds.includes(text(row.id)))
}

// The reason and day of each rejected or cancelled request's last step, from
// its record (metadata.lastReason, written by the reject and cancel commands,
// which need a reason), by id. Read here for the assistant only: the shared
// request mapper and its routes are unchanged (#430 review).
async function closedRequestReasons(prisma, tenantId, ids, timeZone) {
  if (!ids.length || typeof prisma?.purchaseRequest?.findMany !== 'function') return new Map()
  const rows = await prisma.purchaseRequest.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, metadata: true } }).catch(() => [])
  return new Map(array(rows).map((row) => {
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
    const last = array(meta.timeline).at(-1)
    return [text(row.id), { reason: text(meta.lastReason) || null, decidedOn: instantDay(last?.at, timeZone) }]
  }))
}

// The facts every workspace skill reads, through the same definitions the
// reports use, so an answer can never disagree with a report:
//   - open, overdue and incomplete purchase orders: the open purchase orders
//     report (buildOpenPurchaseOrdersReport over the same rows its route reads);
//   - committed PO spend and committed supplier invoices, per currency: the
//     governed report KPIs (isCommittedPurchaseOrder and
//     RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES, never added across currencies);
//   - inventory: the runtime allocation model (per-line demand, in-transit
//     remainder, stock status) and its at-risk definition.
// The result holds codes, ids and numbers only; the presenter writes the text.
// Every read carries the actor's tenant. A source the actor may not read is
// left out and reported as hidden_by_permission, never as zero. The business
// read context is scoped to the actor as the reports scope it: collections
// their role cannot open are empty, hidden amounts, invoice partners and
// supplier bank details are null or left out, and inventory comes from their
// warehouses.

const array = (value) => Array.isArray(value) ? value : []
const text = (value) => String(value ?? '').trim()
const amount = (value) => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value)
// A stored date as its YYYY-MM-DD day, or null. Only for a date-only field: an
// arrival, decision or creation time is an instant, read with instantDay.
const dayOf = (value) => {
  const raw = value instanceof Date ? (Number.isNaN(value.getTime()) ? '' : value.toISOString()) : text(value)
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null
}
// The workspace's day of an instant, or null: a delivery at 8 PM in New York
// arrived today, not tomorrow (which isRecent would leave out).
const instantDay = (value, timeZone) => instantCalendarDay(value, timeZone) || null
// Within the last AI_SKILL_RECENT_DAYS days of the report day, today included.
const isRecent = (day, asOf) => {
  if (!day || !asOf) return false
  const age = aiSkillDaysBetween(day, asOf)
  return age >= 0 && age < AI_SKILL_RECENT_DAYS
}
const UNCOMMITTED_INVOICE_STATUSES = new Set(['draft', 'cancelled', 'canceled', 'void', 'voided'])
const RAW_LIMIT = 500
// How many of an item's latest receipts the facts keep.
const LATEST_RECEIPTS = 3
const committedInvoiceStatuses = new Set(RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES)
const SUBJECT_SOURCE = { purchase_orders: 'purchase_orders', purchase_requests: 'purchase_requests', rfqs: 'rfqs', receipts: 'receipts', supplier_invoices: 'supplier_invoices', inventory_balances: 'inventory', items: 'inventory', suppliers: 'suppliers' }

// Money as the report KPI states it: per currency, with its aggregation status
// and money limitations. The report's display labels are not carried over.
function kpiMoney(kpi) {
  if (!kpi) return null
  return {
    status: kpi.currencyAggregationStatus,
    total: kpi.currentValue ?? null,
    amounts: array(kpi.currencyAmounts).map((row) => ({ currency: row.currencyCode || null, amount: row.amount ?? null, recordCount: row.recordCount })),
    limitations: array(kpi.limitations),
  }
}

async function boundedRaw(delegate, args, subject, limitations) {
  if (typeof delegate?.findMany !== 'function') return null
  const rows = await delegate.findMany({ ...args, take: RAW_LIMIT + 1 })
  if (rows.length > RAW_LIMIT) limitations.push({ code: 'truncated', source: subject, limit: RAW_LIMIT })
  return rows.slice(0, RAW_LIMIT)
}

// Raw Item and InventoryBalance columns for the data completeness check: the
// read repositories default missing units and thresholds, which would hide
// exactly what the check looks for.
// Balances only in the reader's warehouses (warehouseIds null: every one).
async function rawRecordColumns(prisma, tenantId, visible, limitations, warehouseIds = null) {
  if (!prisma || !visible.inventory) return { items: null, balances: null }
  const balanceWhere = warehouseIds ? { tenantId, warehouseId: { in: warehouseIds } } : { tenantId }
  const [items, balances] = await Promise.all([
    boundedRaw(prisma.item, { where: { tenantId }, select: { id: true, sku: true, name: true, unit: true, preferredSupplierId: true, safetyStock: true, reorderPoint: true, metadata: true }, orderBy: [{ id: 'asc' }] }, 'items', limitations),
    boundedRaw(prisma.inventoryBalance, { where: balanceWhere, select: { id: true, sku: true, itemId: true, availableQuantity: true, safetyStock: true, reorderPoint: true }, orderBy: [{ id: 'asc' }] }, 'inventory', limitations),
  ])
  return { items, balances }
}

// The preferred supplier's minimum order of each item, by SKU: the reorder
// list's own rule (requestMinimumOf, preferredSupplierFor in reorder-list.mjs)
// over the same reads (reorder-list-read-service.mjs). A purchase request the
// assistant suggests asks for at least it. The supplier is named only for
// readers who may see suppliers. Empty when it cannot be read.
async function orderMinimums(prisma, tenantId, items, { names = false } = {}) {
  if (!prisma || !array(items).length) return new Map()
  try {
    const [links, suppliers] = await Promise.all([
      listItemSupplierRecords(prisma, tenantId),
      prisma.supplier.findMany({ where: { tenantId }, select: { id: true, code: true, name: true, status: true } }),
    ])
    const suppliersById = new Map(array(suppliers).map((row) => [text(row.id), row]))
    const minimums = new Map()
    for (const item of array(items)) {
      const supplier = preferredSupplierFor(item, links, suppliersById)
      const quantity = requestMinimumOf(item, supplier, itemStockUnit(item))
      if (quantity > 0) minimums.set(text(item.sku), { quantity, supplier: names ? text(supplier.name) || null : null })
    }
    return minimums
  } catch {
    return new Map()
  }
}

// RFQ responses and awards from their own tables: the RFQ row's response
// counters are not kept in step with participations.
async function rfqEvidence(prisma, tenantId, rfqs) {
  const ids = rfqs.map((rfq) => text(rfq.id)).filter(Boolean)
  if (!prisma || !ids.length || typeof prisma.rfqSupplierParticipation?.findMany !== 'function') return null
  const [participations, awards] = await Promise.all([
    prisma.rfqSupplierParticipation.findMany({ where: { tenantId, rfqId: { in: ids } }, select: { rfqId: true, status: true } }),
    prisma.rfqAwardDecision.findMany({ where: { tenantId, rfqId: { in: ids } }, select: { rfqId: true } }),
  ])
  return {
    responses: new Map(ids.map((id) => [id, participations.filter((row) => row.rfqId === id && row.status === 'response_recorded').length])),
    awarded: new Set(awards.map((row) => row.rfqId)),
  }
}

// A purchase order status after alias normalisation; the stored value when it
// is not a known status.
function purchaseOrderStatus(value) {
  try { return normalizeProcurementAuthorityStatus('purchaseOrder', value) } catch { return text(value) }
}

// The three-way match result on a submitted invoice: the match engine records
// matched or exception; older records call an exception a variance. Anything
// else has no result yet.
export function aiSkillInvoiceMatch(row) {
  const match = text(row?.matchStatus).toLowerCase()
  const status = text(row?.status).toLowerCase()
  if (match === 'matched' || (!match && ['matched', 'approved'].includes(status))) return 'matched'
  if (['exception', 'variance'].includes(match) || (!match && status === 'exception')) return 'exception'
  return 'pending'
}

function recordsNeedingData({ reportRows, openReport, business, raw, visible, visibility, tenantId }) {
  const records = []
  const checked = {}
  const add = (entityType, entityId, label, source, missing) => { if (missing.length) records.push({ entityType, entityId, label: label || entityId, source, missing: [...new Set(missing)] }) }
  if (visible.inventory) {
    const items = raw.items ?? array(business.items).map((row) => ({ id: row.id, sku: row.sku, name: row.name, unit: row.unit ?? null, preferredSupplierId: row.preferredSupplierId || null, safetyStock: row.safetyStock ?? null, reorderPoint: row.reorderPoint ?? null }))
    const balances = raw.balances ?? array(business.inventoryItems).map((row) => ({ id: row.id, sku: row.sku, itemId: row.itemId, availableQuantity: row.availableQuantity ?? null, safetyStock: row.safetyStock ?? null, reorderPoint: row.reorderPoint ?? null }))
    const positive = (value) => amount(value) !== null && amount(value) > 0
    checked.items = items.length
    for (const item of items) {
      const skuBalances = balances.filter((row) => text(row.sku) === text(item.sku) || text(row.itemId) === text(item.id))
      // As the runtime stock status reads it: the item threshold, else a balance's.
      const hasThreshold = positive(item.safetyStock) || positive(item.reorderPoint) || skuBalances.some((row) => positive(row.safetyStock) || positive(row.reorderPoint))
      add('item', text(item.id), text(item.sku), 'items', [
        ...(!text(item.unit) ? ['unit'] : []),
        ...(!text(item.preferredSupplierId) ? ['preferred_supplier'] : []),
        ...(!hasThreshold ? ['stock_threshold'] : []),
      ])
    }
    checked.inventory = balances.length
    for (const balance of balances) if (amount(balance.availableQuantity) === null) add('item', text(balance.itemId || balance.sku), text(balance.sku), 'inventory', ['available_quantity'])
  }
  if (visible.purchase_orders) {
    // The open purchase orders report's dataIncomplete rule.
    const sourceById = new Map(reportRows.map((po) => [text(po.id), po]))
    checked.purchase_orders = openReport.summary.open
    for (const row of array(openReport.exportRows).filter((entry) => entry.dataIncomplete)) {
      const lines = array(sourceById.get(row.id)?.lines)
      add('purchase_order', row.id, row.orderNumber, 'purchase_orders', [
        ...(!lines.length ? ['lines'] : []),
        ...(row.ordered === null || row.received === null ? ['line_quantity'] : []),
        ...(row.isOpen && (!row.dueDate || lines.some((line) => !text(line.promisedDate))) ? ['promised_date'] : []),
        ...(!text(row.currency) ? ['currency'] : []),
      ])
    }
    const requests = array(business.purchaseRequests).filter((row) => ['draft', 'submitted', 'approved'].includes(text(row.status)))
    checked.purchase_requests = requests.length
    for (const request of requests) add('purchase_request', text(request.id), text(request.number || request.id), 'purchase_requests', [...(!text(request.requiredDate) ? ['required_date'] : []), ...(!array(request.lines).length ? ['lines'] : [])])
  }
  // A field hidden from the reader is null in their rows: it is not reported
  // as missing, since the reader cannot tell.
  const classified = (entityType, rows, source, type, label, hiddenFields = []) => {
    checked[source] = rows.length
    for (const row of rows) {
      const result = classifyBusinessRecord(type, { tenantId, ...row })
      const missing = result.state === 'incomplete' ? result.missingFields.map((field) => ({ supplierId: 'supplier', amount: 'amount', invoiceNumber: 'name', poId: 'purchase_order', status: 'status' })[field] || 'name').filter((field) => !hiddenFields.includes(field)) : []
      if (type === 'supplier_invoice' && !text(row.currency)) missing.push('currency')
      add(entityType, text(row.id), label(row), source, missing)
    }
  }
  if (visible.supplier_invoices) classified('supplier_invoice', array(business.supplierInvoices), 'supplier_invoices', 'supplier_invoice', (row) => text(row.invoiceNumber || row.id), [...(!visibility.amounts.invoice_amounts ? ['amount'] : []), ...(!visibility.partner ? ['supplier'] : [])])
  if (visible.receipts) classified('receiving_doc', array(business.receipts), 'receipts', 'receiving_document', (row) => text(row.documentNumber || row.id))
  return { records, checked }
}

// The open purchase orders report's source rows, without prices for a reader
// who may not read them, as its route serves them.
const reportRowsFor = (source, access) => access.prices ? source : scopeBusinessContext({ purchaseOrders: source }, { ...access, collections: {} }).purchaseOrders

// Per purchase order of the report rows: its first line, its SKUs, and the
// lines still to receive, by the report's line rules, each with its own
// remaining quantity, unit and promised day. The order's sku is its first
// line, which may be fully received, and its remaining quantity is the order
// total, which the report gives only for one SKU in one unit: a follow-up, and
// an answer about an order of several SKUs, names these lines instead. The
// unit price only for a reader who may see prices, so an answer reads it
// instead of dividing the order's amount (2026-11-07).
// The lines received in full or closed come apart (closedById), so a question
// about a finished order reads its lines too (design audit 2026-11-15, L5-04).
function purchaseOrderLines(reportRows, visibility) {
  const lineOf = (line, read) => ({
    lineId: text(line.id) || null, sku: text(line.sku) || null, itemId: text(line.itemId) || null, itemName: text(line.itemName || line.itemNameSnapshot) || null,
    ordered: read.ordered, received: read.received, remaining: read.remaining, unit: read.unit || null, promisedDate: read.due || null, originalPromisedDate: dayOf(line.originalPromisedDate),
    unitPrice: visibility.amounts.purchase_order_amounts && line.unitPrice !== null && line.unitPrice !== undefined && line.unitPrice !== '' && Number.isFinite(Number(line.unitPrice)) ? Number(line.unitPrice) : null,
  })
  const linesOf = (po, open) => array(po.lines).flatMap((line) => {
    const read = purchaseOrderReportLine(line, po)
    return Boolean(read.open) === open ? [lineOf(line, read)] : []
  })
  return {
    firstById: new Map(reportRows.map((po) => [text(po.id), array(po.lines)[0] || null])),
    skusById: new Map(reportRows.map((po) => [text(po.id), [...new Set(array(po.lines).map((line) => text(line.sku)).filter(Boolean))]])),
    openById: new Map(reportRows.map((po) => [text(po.id), linesOf(po, true)])),
    closedById: new Map(reportRows.map((po) => [text(po.id), linesOf(po, false)])),
  }
}

// The open purchase orders report's rows as facts (facts.purchaseOrders.rows).
function openPurchaseOrderRows(openReport, lines, visibility) {
  return array(openReport.exportRows).map((row) => ({
    id: row.id, orderNumber: row.orderNumber, supplierId: row.supplierId, supplier: row.supplier, status: row.status,
    dueDate: row.dueDate, overdueDays: row.overdueDays, ordered: row.ordered, received: row.received, remaining: row.remaining, unit: row.unit,
    amount: visibility.amounts.purchase_order_amounts ? row.amount : null, currency: row.currency, dataIncomplete: row.dataIncomplete,
    sku: text(lines.firstById.get(row.id)?.sku) || null, itemId: text(lines.firstById.get(row.id)?.itemId) || null, skus: lines.skusById.get(row.id) || [],
    openLines: lines.openById.get(row.id) || [],
  }))
}

const committedInvoicesOf = (invoices) => array(invoices).filter((row) => committedInvoiceStatuses.has(text(row.status).toLowerCase()))

// Invoice statuses at or past approval among the committed ones: approving an
// invoice accepted its differences (each exception is approved first).
const DIFFERENCE_ACCEPTED_INVOICE_STATUSES = new Set(['approved', 'held'])

// A difference from the order or receipt still to decide: the match held the
// invoice (an exception or variance result, or a variance amount with no
// result that says it matched), and neither every exception was approved
// (matchStatus variance_approved) nor the invoice approved. An accepted
// difference keeps its amount on record but is no longer open, so it is no
// open issue of the supplier's (design audit L9-01).
function openInvoiceDifference(row) {
  if (text(row.matchStatus).toLowerCase() === 'variance_approved') return false
  if (DIFFERENCE_ACCEPTED_INVOICE_STATUSES.has(text(row.status).toLowerCase())) return false
  const match = aiSkillInvoiceMatch(row)
  return match === 'exception' || (match === 'pending' && (amount(row.varianceAmount) ?? 0) !== 0)
}

// Committed supplier invoices with an open difference from the order or
// receipt (facts.invoices.variances); the supplier only with the partner
// snapshot.
function invoiceVariances(committed, visibility, timeZone) {
  return committed
    .filter(openInvoiceDifference)
    .map((row) => ({ id: text(row.id), invoiceNumber: text(row.invoiceNumber || row.id), supplierId: visibility.partner ? text(row.supplierId) : '', supplier: visibility.partner ? text(row.supplierName || row.supplierId) : null, poId: text(row.poId || row.relatedPo) || null, status: text(row.status), matchStatus: text(row.matchStatus) || null, variance: visibility.amounts.invoice_amounts ? amount(row.varianceAmount) : null, currency: text(row.currency) || null, invoiceDate: (dayOf(row.invoiceDate) || instantDay(row.createdAt, timeZone)) }))
}

// Receipts with rejected quantities on an open purchase order, receipts not
// yet posted, and receipts of the last AI_SKILL_RECENT_DAYS days (facts.receipts).
function receiptFacts(receiptRows, reportRows, asOf, timeZone) {
  const openPoIds = new Set(reportRows.filter(isOpenPurchaseOrder).map((po) => text(po.id)))
  const receipts = array(receiptRows).map((row) => ({
    id: text(row.id), documentNumber: text(row.documentNumber || row.id), poId: text(row.poId) || null, supplierId: text(row.supplierId) || null, supplier: text(row.supplierName || row.supplierId),
    postingStatus: text(row.postingStatus) || null, arrivedDay: instantDay(row.arrivedAt, timeZone),
    rejected: array(row.lines).reduce((sum, line) => sum + (amount(line.rejectedQty) ?? 0), 0),
    unit: [...new Set(array(row.lines).map((line) => text(line.unit)).filter(Boolean))].join('/') || null,
    poOpen: openPoIds.has(text(row.poId)),
  }))
  return {
    // A rejection is still actionable while its purchase order is open.
    rejected: receipts.filter((row) => row.rejected > 0 && row.poOpen),
    unposted: receipts.filter((row) => row.postingStatus === 'unposted'),
    // Arrived in the last AI_SKILL_RECENT_DAYS days, for recent supplier activity.
    recent: receipts.filter((row) => isRecent(row.arrivedDay, asOf)).map(({ id, documentNumber, supplierId, supplier, arrivedDay }) => ({ id, documentNumber, supplierId, supplier, arrivedDay })),
  }
}

// Each item's latest receipts, newest first: what it last received and when,
// from the receipts read (2026-11-09 on Flash: "When did we last receive
// 85123A?" had no receipt lines to read). Reversed ones are left out. read is
// how many receipts that is.
function latestReceiptFacts(receiptRows, timeZone) {
  const bySku = {}
  for (const row of array(receiptRows)) {
    if (row.reversedAt || text(row.postingStatus) === 'reversed') continue
    for (const line of array(row.lines)) {
      const sku = text(line.sku)
      const accepted = amount(line.acceptedQty) ?? 0
      if (!sku || accepted <= 0) continue
      ;(bySku[sku] ||= []).push({ id: text(row.id), documentNumber: text(row.documentNumber || row.id), poId: text(row.poId) || null, supplier: text(row.supplierName || row.supplierId) || null, arrivedDay: instantDay(row.arrivedAt, timeZone), accepted, rejected: amount(line.rejectedQty) ?? 0, unit: text(line.unit) || null, postingStatus: text(row.postingStatus) || null })
    }
  }
  for (const sku of Object.keys(bySku)) bySku[sku] = bySku[sku].sort((a, b) => text(b.arrivedDay).localeCompare(text(a.arrivedDay)) || b.documentNumber.localeCompare(a.documentNumber)).slice(0, LATEST_RECEIPTS)
  return { latestBySku: bySku, read: array(receiptRows).length, byPo: receiptsByOrder(receiptRows, timeZone) }
}

// Every receipt read, by its purchase order, oldest first: what each delivery
// accepted and rejected (design audit 2026-11-15, L5-04: one order's receipts
// were only the rejected and the unposted ones).
function receiptsByOrder(receiptRows, timeZone) {
  const byPo = {}
  for (const row of array(receiptRows)) {
    const poId = text(row.poId)
    if (!poId) continue
    const lines = array(row.lines)
    ;(byPo[poId] ||= []).push({
      id: text(row.id), documentNumber: text(row.documentNumber || row.id), arrivedDay: instantDay(row.arrivedAt, timeZone), postingStatus: text(row.postingStatus) || null,
      reversed: Boolean(row.reversedAt) || text(row.postingStatus) === 'reversed',
      accepted: lines.reduce((sum, line) => sum + (amount(line.acceptedQty) ?? 0), 0), rejected: lines.reduce((sum, line) => sum + (amount(line.rejectedQty) ?? 0), 0),
      unit: [...new Set(lines.map((line) => text(line.unit)).filter(Boolean))].join('/') || null,
      ...(isImportedHistory(row) ? { importedHistory: true } : {}),
    })
  }
  for (const poId of Object.keys(byPo)) byPo[poId].sort((a, b) => text(a.arrivedDay).localeCompare(text(b.arrivedDay)) || a.documentNumber.localeCompare(b.documentNumber))
  return byPo
}

// Only the facts the supplier issue signals read (supplier-insights.mjs), built
// by the same helpers, from the same sources and with the same access as
// readAiSkillFacts, so buildAiSkillSignals gives the same po_overdue,
// grn_rejected_qty, grn_received_unposted and invoice_variance signals: the
// open purchase orders, the receipts and the supplier invoices. It reads no
// sales orders, stock or items, where the full read spends most of its time
// (the M5 public data walkthrough has 54,927 sales order lines). Signals of
// other types may be missing. purchaseOrders: the report's source rows when
// the caller has already read them with listForReport. The receipts and
// invoices are the business read context's, read alone; a context without
// that read (route tests) reads the business read context itself.
export async function readAiSkillSupplierIssueFacts(skillContext, { purchaseOrders } = {}) {
  const { actor, tenantId, tenant, now, today, routeContext = {} } = skillContext
  const visibility = aiSkillVisibility(actor)
  const visible = visibility.sources
  const access = routeContext.reportReadAccess || reportReadAccessFor(actor)
  const procurementRuntime = routeContext.repositories?.procurementRuntime
  const ordersVisible = Boolean(visible.purchase_orders && access.collections.purchaseOrders)
  const narrow = !routeContext.aiSkillBusinessContext && typeof procurementRuntime?.listForReport === 'function' && typeof procurementRuntime?.listReceiptsAndInvoices === 'function'
  const readCtx = { ...routeContext, identity: { ...routeContext.identity, tenantId } }
  const [source, listed] = await Promise.all([
    narrow
      ? (visible.receipts || visible.supplier_invoices ? procurementRuntime.listReceiptsAndInvoices({ tenantId }) : {})
      : routeContext.aiSkillBusinessContext || readBusinessContext(readCtx, { warehouseIds: access.warehouseIds }),
    ordersVisible && purchaseOrders === undefined && typeof procurementRuntime?.listForReport === 'function' ? procurementRuntime.listForReport({ tenantId }) : null,
  ])
  const business = scopeBusinessContext({ receipts: array(source.receipts), supplierInvoices: array(source.supplierInvoices) }, access)
  const reportRows = reportRowsFor(ordersVisible ? purchaseOrders ?? listed ?? array(source.purchaseOrders) : [], access)
  const openReport = buildOpenPurchaseOrdersReport(reportRows, { export: 'true' }, now, { timeZone: tenant.timezone })
  const facts = { tenantId, timezone: tenant.timezone, today, asOf: openReport.asOf, visibility, purchaseOrders: null, invoices: null, receipts: null }
  if (visible.purchase_orders) facts.purchaseOrders = { rows: openPurchaseOrderRows(openReport, purchaseOrderLines(reportRows, visibility), visibility) }
  if (visible.supplier_invoices) facts.invoices = { variances: invoiceVariances(committedInvoicesOf(business.supplierInvoices), visibility, tenant.timezone) }
  if (visible.receipts) facts.receipts = receiptFacts(business.receipts, reportRows, facts.asOf, tenant.timezone)
  return facts
}

// openPurchaseRequests (assistant v2 only): also every open purchase request,
// draft, submitted or approved, with all its lines, as facts.purchaseRequests
// .open. A request the assistant created as a draft then counts as cover, so
// it is not suggested twice. The skills and the model-first loop read without
// it, so their answers stay as they are.
export async function readAiSkillFacts(skillContext, { openPurchaseRequests = false } = {}) {
  const { actor, tenantId, tenant, now, today, prisma, routeContext = {} } = skillContext
  const visibility = aiSkillVisibility(actor)
  const visible = visibility.sources
  const limitations = []
  const hidden = Object.entries(visible).filter(([, allowed]) => !allowed).map(([source]) => source)
  if (hidden.length) limitations.push({ code: 'hidden_by_permission', sources: hidden })
  if (visible.purchase_orders && !visibility.amounts.purchase_order_amounts) limitations.push({ code: 'amounts_hidden', what: 'purchase_orders' })
  if (visible.supplier_invoices && !visibility.amounts.invoice_amounts) limitations.push({ code: 'amounts_hidden', what: 'supplier_invoices' })

  // The same reads the report routes make, scoped to the actor's tenant and
  // to what the actor may read. The unscoped context (still in the actor's
  // warehouses) only feeds inventory availability, which counts every
  // order's demand, as the reports count it.
  const access = routeContext.reportReadAccess || reportReadAccessFor(actor)
  const readCtx = { ...routeContext, identity: { ...routeContext.identity, tenantId } }
  const allocationContext = routeContext.aiSkillBusinessContext || await readBusinessContext(readCtx, { warehouseIds: access.warehouseIds })
  const business = scopeBusinessContext(allocationContext, access)
  for (const entry of array(business.truncatedSubjects)) {
    const source = SUBJECT_SOURCE[entry.subject]
    if (source && (visible[source] || (source === 'suppliers' && (visible.purchase_orders || visible.supplier_invoices)))) limitations.push({ code: 'truncated', source, limit: entry.limit })
  }
  const procurementRuntime = routeContext.repositories?.procurementRuntime
  // The open purchase orders report's rows (reportRowsFor).
  const reportSource = visible.purchase_orders && access.collections.purchaseOrders
    ? (typeof procurementRuntime?.listForReport === 'function' ? await procurementRuntime.listForReport({ tenantId }) : array(business.purchaseOrders))
    : []
  const reportRows = reportRowsFor(reportSource, access)
  const raw = await rawRecordColumns(prisma, tenantId, visible, limitations, access.warehouseIds)

  const facts = {
    tenantId, locale: tenant.locale, currency: tenant.currency, timezone: tenant.timezone,
    generatedAt: now.toISOString(), today, visibility, limitations, hidden,
    checked: Object.entries(visible).filter(([, allowed]) => allowed).map(([source]) => source),
    purchaseOrders: null, inventory: null, invoices: null, purchaseRequests: null, rfqs: null, receipts: null, suppliers: null,
  }

  const overview = buildRuntimeGovernedReport(business, { subject: 'overview' }, { allocationContext, now, timeZone: tenant.timezone })
  const kpi = (report, id) => array(report.kpis).find((row) => row.id === id)
  // The procurement dashboard's own report, built from the same scoped read
  // as the dashboard's route, with the question's period and currency as its
  // filters: the spend analysis (ai-skill-spend-analysis.mjs) reads its
  // charts, so its figures are the dashboard's. A function, so only a spend
  // question builds it, and not enumerable, so it is never read as a fact.
  // The supplier scorecard (supplier-scorecard.mjs), the one the supplier page
  // and Reports › Supplier analytics show, for the supplier comparison
  // (ai-skill-supplier-comparison.mjs): delivery performance against the
  // original promise, for a period. It reads the database itself, under the
  // same permission checks as its route, so the runtime reads it before the
  // skill answers (aiSkillPrepareRoute). A reader who may not see purchase
  // orders and receipts has none.
  if (visible.purchase_orders && visible.receipts && prisma) {
    Object.defineProperty(facts, 'supplierScorecard', {
      enumerable: false,
      value: (query = {}) => createSupplierScorecardReadService({ prisma, now: () => now }).read(query, { actor }),
    })
  }
  if (visible.purchase_orders) {
    Object.defineProperty(facts, 'procurementReport', {
      enumerable: false,
      value: (filters = {}) => buildRuntimeGovernedReport(business, { subject: 'procurement', filters }, { allocationContext, now, timeZone: tenant.timezone, warehouseIds: access.warehouseIds }),
    })
  }
  // Every committed order with its lines, for what a change in spend is made
  // of (explain_change), for a reader who may see the amounts. A function, for
  // the same reasons as the report above.
  if (visible.purchase_orders && visibility.amounts.purchase_order_amounts) {
    Object.defineProperty(facts, 'committedPurchases', {
      enumerable: false,
      value: () => committedPurchases(reportRows, { supplierOf: reportSupplierName(business), timeZone: tenant.timezone }),
    })
  }
  // Overdue days count to the tenant's calendar day, as in the report itself.
  const openReport = buildOpenPurchaseOrdersReport(reportRows, { export: 'true' }, now, { timeZone: tenant.timezone })
  facts.asOf = openReport.asOf
  // The report and the assistant share one day; say so if they ever differ.
  if (visible.purchase_orders && openReport.asOf !== today) limitations.push({ code: 'report_day', date: openReport.asOf })

  // Suppliers by id, code and name, to resolve a supplier named in a question,
  // with their tier (1 to 3, null when not tiered) to label and filter by:
  // for readers of purchase orders, or of invoices with the partner snapshot.
  if (visible.purchase_orders || (visible.supplier_invoices && visibility.partner)) {
    // The contact a draft is addressed to, from master data, only for readers
    // who may prepare drafts.
    const tierOf = (value) => ([1, 2, 3].includes(Number(value)) ? Number(value) : null)
    // A tier keeps the reason the person who set it wrote, and when and by
    // whom, as the supplier page shows them (2026-11-09 on Flash: "Acme 是几级
    // 供应商？为什么？" was answered "the records do not say why").
    const tierBasis = (row) => (tierOf(row.tier) && text(row.tierReason)
      ? { tierReason: text(row.tierReason), tierSetOn: instantDay(row.tierSetAt, tenant.timezone), tierSetBy: text(row.tierSetBy?.name) || null }
      : {})
    facts.suppliers = array(business.suppliers).map((row) => ({
      id: text(row.id || row.supplierId), code: text(row.supplierCode || row.code) || null, name: text(row.name || row.supplierName), tier: tierOf(row.tier), ...tierBasis(row),
      ...(visibility.canDraft ? { email: text(row.email) || null, contactName: text(row.contactName) || null } : {}),
    })).filter((row) => row.id && row.name)
  }

  if (visible.purchase_orders) {
    const lines = purchaseOrderLines(reportRows, visibility)
    const { skusById, openById: openLinesById, closedById: closedLinesById } = lines
    const rawStatusById = new Map(reportRows.map((po) => [text(po.id), text(po.status)]))
    // An imported order: the number it had in the system used before, and
    // whether it was already finished there (imported history).
    const importedById = new Map(reportRows.filter((po) => text(po.importedNumber)).map((po) => [text(po.id), { earlierNumber: text(po.importedNumber), ...(isImportedOrderHistory(po) ? { importedHistory: true } : {}) }]))
    facts.purchaseOrders = {
      open: openReport.summary.open,
      overdue: openReport.summary.overdue,
      incomplete: openReport.summary.incomplete,
      committedSpend: visibility.amounts.purchase_order_amounts ? kpiMoney(kpi(overview, 'purchase_order_amount')) : null,
      rows: openPurchaseOrderRows(openReport, lines, visibility),
    }
    // Every purchase order, whatever its status, by the open purchase orders
    // report's line rules (scope all), for questions about one order. Open
    // orders carry the same figures as the rows above.
    const allOrders = buildOpenPurchaseOrdersReport(reportRows, { export: 'true', scope: 'all' }, now, { timeZone: tenant.timezone })
    facts.purchaseOrders.index = array(allOrders.exportRows).map((row) => ({
      id: row.id, orderNumber: row.orderNumber, supplierId: row.supplierId, supplier: row.supplier, status: purchaseOrderStatus(row.status),
      createdDate: row.createdDate || null, dueDate: row.dueDate || null, overdueDays: row.overdueDays, ordered: row.ordered, received: row.received,
      remaining: row.remaining, unit: row.unit, amount: visibility.amounts.purchase_order_amounts ? row.amount : null, currency: row.currency,
      isOpen: row.isOpen, dataIncomplete: row.dataIncomplete, skus: skusById.get(row.id) || [], openLines: openLinesById.get(row.id) || [],
      closedLines: closedLinesById.get(row.id) || [],
      ...importedById.get(text(row.id)),
    }))
    // The stored status after alias normalisation ("待审批" is
    // pending_approval), the way the purchase orders list filters it.
    facts.purchaseOrders.pendingApproval = facts.purchaseOrders.index.filter((row) => purchaseOrderStatus(rawStatusById.get(row.id)) === PURCHASE_ORDER_STATUS.PENDING_APPROVAL)
  }

  if (visible.inventory) {
    const allocation = buildRuntimeInventoryAllocation(access.collections.inventoryItems ? allocationContext : business)
    // The unit the item is stocked in: the item master read gives it as
    // recordedUnit (never its 'pcs' placeholder), a plain item row as unit.
    const unitBySku = new Map(array(business.items).map((row) => [text(row.sku), text(row.unit || row.recordedUnit) || null]))
    const minimums = await orderMinimums(prisma, tenantId, raw.items ?? array(business.items), { names: visible.purchase_orders })
    const rows = allocation.availability.map((row) => ({
      // The preferred supplier's minimum order ({ quantity, supplier }), or null.
      orderMinimum: minimums.get(text(row.sku)) || null,
      sku: row.sku, itemId: row.itemId, itemName: row.itemName, unit: unitBySku.get(text(row.sku)) || null, onHand: row.onHand, reserved: row.reserved, available: row.available,
      openSalesDemand: row.openSalesDemand, incomingApprovedPo: row.incomingApprovedPo, shortage: row.shortage,
      // The inventory position's other parts (shared/purchase-suggestion.mjs).
      unreservedSalesDemand: row.unreservedSalesDemand ?? null, pendingPurchaseQty: row.pendingPurchaseQty ?? null,
      availableToPromise: row.availableToPromise, safetyStock: row.safetyStock, reorderPoint: row.reorderPoint,
      // Purchase order ids only for readers of purchase orders; the incoming
      // quantity is part of available to promise, which inventory shows.
      // Sales order ids only for readers of sales orders.
      stockStatus: row.stockStatus, riskLevel: row.riskLevel, purchaseOrderIds: visible.purchase_orders ? row.purchaseOrderIds : [], salesOrderIds: access.collections.salesOrders ? row.salesOrderIds : [],
      // Open purchase order lines in another unit than the item's stock unit:
      // not counted as incoming, but still on order, so the answers name them.
      // The order number only for readers of purchase orders.
      incomingOtherUnit: array(row.incomingExcluded).map((line) => ({ purchaseOrderId: visible.purchase_orders ? text(line.purchaseOrderId) || null : null, orderNumber: visible.purchase_orders ? text(line.orderNumber) || null : null, unit: text(line.unit) || null, remaining: line.remaining ?? null })),
    }))
    // Master items with no stock, sales or purchase line: known items the
    // allocation has no row for, so a question about one is not "not found".
    const allocated = new Set(rows.map((row) => text(row.sku)))
    const masterOnly = array(business.items).filter((row) => text(row.sku) && !allocated.has(text(row.sku))).map((row) => ({ sku: text(row.sku), itemId: text(row.id || row.itemId) || null, itemName: text(row.name || row.itemName) || null, unit: text(row.unit || row.recordedUnit) || null, noStock: true }))
    facts.inventory = {
      rows,
      masterOnly,
      atRisk: rows.filter(isInventoryRiskSku).map((row) => row.sku).sort(),
      atRiskCount: kpi(overview, 'inventory_risk_sku')?.currentValue ?? rows.filter(isInventoryRiskSku).length,
    }
    // The open sales orders the stock is set against, for readers of sales
    // orders: each with its customer, the day promised to the customer and, per
    // SKU, the quantity not yet shipped or reserved (the allocation's unreserved
    // demand). The late order impact (ai-skill-late-order-impact.mjs) names them.
    if (access.collections.salesOrders) {
      const open = new Set(rows.flatMap((row) => row.salesOrderIds))
      const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
      // The orders still to ship come from the demand over every order; the
      // business context lists only the latest 500 sales orders. An open
      // order nobody touched since it was entered (not reserved yet) fell
      // outside them, and the chat said it did not exist (2026-11-20 question
      // set: two of six orders still to ship were missing). Those are read by
      // id, up to SALES_ORDERS_READ_MAX, for a reader of every warehouse (a
      // reader of some keeps the scoped list as it was).
      const orders = await openSalesOrdersOf({ listed: business.salesOrders, openIds: open, prisma, tenantId, readsEvery: () => readsEveryWarehouse(prisma, tenantId, access.warehouseIds) })
      if (orders.notRead) facts.salesOrdersNotRead = orders.notRead
      facts.salesOrders = orders.map((row) => ({
        id: text(row.salesOrderId || row.id), number: text(row.orderNumber || row.salesOrderId || row.id), customer: text(row.customerName) || null, promisedDate: dayOf(row.promisedDate),
        // How far the order is: on hold, partly shipped, or not shipped yet.
        status: text(row.workflowStatus || row.status) === 'on_hold' ? 'on_hold' : /partial/.test(text(row.fulfillmentStatus)) ? 'partially_shipped' : 'not_shipped',
        // Per SKU: toShip (ordered less shipped), reserved, and open (still to
        // reserve: toShip less reserved). A reserved line still waits to ship:
        // with open alone, the chat read a reserved order as nothing to ship.
        lines: array(row.lines).map((line) => {
          const toShip = Math.max(0, count(line.orderedQuantity ?? line.orderedQty ?? line.quantity) - count(line.fulfilledQuantity ?? line.fulfilledQty ?? line.shippedQty))
          const reserved = Math.min(toShip, count(line.reservedQuantity ?? line.reservedQty))
          return { sku: text(line.sku || line.itemId), toShip, reserved, open: toShip - reserved }
        }).filter((line) => line.sku),
      }))
    }
  }

  if (visible.supplier_invoices) {
    const finance = buildRuntimeGovernedReport(business, { subject: 'finance' }, { now, timeZone: tenant.timezone })
    const committed = committedInvoicesOf(business.supplierInvoices)
    facts.invoices = {
      committed: visibility.amounts.invoice_amounts ? kpiMoney(kpi(finance, 'invoice_amount')) : null,
      committedCount: committed.length,
      matchCounts: committed.reduce((counts, row) => { counts[aiSkillInvoiceMatch(row)] += 1; return counts }, { matched: 0, exception: 0, pending: 0 }),
      variances: invoiceVariances(committed, visibility, tenant.timezone),
      // Invoices dated in the last AI_SKILL_RECENT_DAYS days, for recent
      // supplier activity. Without the partner snapshot they name no supplier.
      recent: array(business.supplierInvoices)
        .filter((row) => !UNCOMMITTED_INVOICE_STATUSES.has(text(row.status).toLowerCase()) && isRecent((dayOf(row.invoiceDate) || instantDay(row.createdAt, tenant.timezone)), facts.asOf))
        .map((row) => ({ id: text(row.id), invoiceNumber: text(row.invoiceNumber || row.id), supplierId: visibility.partner ? text(row.supplierId) : '', invoiceDate: (dayOf(row.invoiceDate) || instantDay(row.createdAt, tenant.timezone)) })),
    }
  }

  if (visible.purchase_requests) {
    facts.purchaseRequests = {
      awaitingApproval: array(business.purchaseRequests).filter((row) => text(row.status) === 'submitted').map((row) => {
        const line = array(row.lines)[0] || {}
        // number: what the request shows (PR-202611-0001); older ones show their id.
        return { id: text(row.id), number: text(row.number || row.id), priority: text(row.priority) || null, requiredDate: text(row.requiredDate).slice(0, 10) || null, sku: text(line.sku) || null, skus: [...new Set(array(row.lines).map((entry) => text(entry.sku)).filter(Boolean))], itemIds: [...new Set(array(row.lines).map((entry) => text(entry.itemId)).filter(Boolean))], quantity: amount(line.quantity), unit: text(line.unit) || null }
      }),
    }
    // The requests this reader may approve, as Today shows them (design
    // audit L11-12): with the approve permission, and not one they raised
    // unless no one else may approve it. "Needs attention" lists only these;
    // a question about the requests waiting reads awaitingApproval, every one
    // (product review 2026-11-20, item 8).
    const holds = (permission) => can({ actor, permission, tenantId })
    const standing = holds(APPROVAL_KINDS.purchase_request.permission) ? await approverStanding(prisma, actor, holds, ['purchase_request']) : null
    const approvable = new Set(array(business.purchaseRequests).filter((row) => text(row.status) === 'submitted'
      && mayApprove(standing, 'purchase_request', Array.isArray(row.approvalAuthorIds) ? row.approvalAuthorIds : [row.requesterId, row.requester])).map((row) => text(row.id)))
    facts.purchaseRequests.toApprove = facts.purchaseRequests.awaitingApproval.filter((row) => approvable.has(row.id))
    if (openPurchaseRequests) {
      facts.purchaseRequests.open = array(business.purchaseRequests).filter((row) => OPEN_PURCHASE_REQUEST_STATUSES.includes(text(row.status))).map((row) => ({
        id: text(row.id), number: text(row.number || row.id), status: text(row.status), priority: text(row.priority) || null, requiredDate: text(row.requiredDate).slice(0, 10) || null,
        lines: array(row.lines).map((line) => ({ sku: text(line.sku) || null, itemId: text(line.itemId) || null, quantity: amount(line.quantity), unit: text(line.unit) || null })),
      }))
      // The rejected and cancelled requests, newest decision first, with the
      // reason the person gave (a reason is required for both). The open list
      // has none, so "were any rejected, and why?" was answered "none"
      // (2026-11-20 question set).
      const closedRows = array(business.purchaseRequests).filter((row) => ['rejected', 'cancelled'].includes(text(row.status)))
      const reasons = await closedRequestReasons(prisma, tenantId, closedRows.map((row) => text(row.id)).filter(Boolean), tenant.timezone)
      facts.purchaseRequests.closed = closedRows.map((row) => ({
        id: text(row.id), number: text(row.number || row.id), status: text(row.status), reason: reasons.get(text(row.id))?.reason ?? null, decidedOn: reasons.get(text(row.id))?.decidedOn ?? null,
        skus: [...new Set(array(row.lines).map((line) => text(line.sku)).filter(Boolean))],
      })).sort((a, b) => text(b.decidedOn).localeCompare(text(a.decidedOn)) || a.number.localeCompare(b.number))
    }
  }

  if (visible.rfqs) {
    const open = array(business.rfqs).filter((row) => ['open', 'collecting_quotes'].includes(text(row.status)))
    const evidence = await rfqEvidence(prisma, tenantId, open)
    // Without the participation tables the row counters are the only source.
    const rows = open.map((row) => ({ id: text(row.id), number: text(row.number || row.id), title: text(row.title) || text(row.number || row.id), status: text(row.status), responses: evidence ? evidence.responses.get(text(row.id)) || 0 : amount(row.quoted) ?? 0, awarded: evidence ? evidence.awarded.has(text(row.id)) : Boolean(text(row.bestSupplier)), invited: amount(row.suppliers), due: text(row.due).slice(0, 10) || null }))
    facts.rfqs = {
      // Every open RFQ without an award, with or without quotes.
      open: rows.filter((row) => !row.awarded),
      // As Today: every supplier asked has answered, or the reply date passed.
      readyToAward: rows.filter((row) => row.responses > 0 && rfqNextStep({ status: row.status, waiting: (row.invited ?? 0) - row.responses, due: row.due, today: facts.today, awarded: row.awarded }) === 'award').map(({ id, number, title, responses, awarded, due }) => ({ id, number, title, responses, awarded, due })),
    }
  }

  if (visible.receipts) facts.receipts = { ...receiptFacts(business.receipts, reportRows, facts.asOf, tenant.timezone), ...latestReceiptFacts(business.receipts, tenant.timezone) }

  const { records, checked } = recordsNeedingData({ reportRows, openReport, business, raw, visible, visibility, tenantId })
  facts.records = records
  facts.recordsChecked = checked
  // The business context this read used, for the rest of the same request
  // (design audit 2026-11-15, L5-15: an answer read it two or three times).
  // Not enumerable, so it is never sent or serialised with the facts.
  Object.defineProperty(facts, 'businessContext', { value: allocationContext, enumerable: false })
  return facts
}
