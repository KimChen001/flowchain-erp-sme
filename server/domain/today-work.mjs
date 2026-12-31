import { aiSkillDaysBetween, buildAiSkillSignals } from './ai-skill-signals.mjs'
import { buildOpenPurchaseOrdersReport, purchaseOrderDueDay, purchaseOrderReportLine } from './open-purchase-orders-report.mjs'
import { reportCalendarDay } from './open-purchase-order.mjs'
import { awaitingReceipt } from './operational-finance-policy.mjs'
import { PURCHASE_ORDER_STATUS, normalizeProcurementAuthorityStatus } from './procurement-status-authority.mjs'
import { rfqNextStep } from './rfq-next-step.mjs'
import { DEFAULT_TENANT_TIMEZONE, instantCalendarDay, tenantCalendarDay } from './tenant-calendar-day.mjs'
import { requestDaysLate, requestNeedBy } from '../../shared/request-late.mjs'

// The work Today lists, from the rules the rest of the app already uses. No
// rule is invented here:
//
//   purchase orders   overdue, or due within 7 days, with quantity still to
//                     receive: the open purchase orders report
//                     (buildOpenPurchaseOrdersReport) read through the
//                     assistant's today signals (buildAiSkillSignals,
//                     po_overdue and po_due_7d).
//   reorder           the reorder list's "order now" rows (buildReorderList).
//                     The assistant's stock signal for the same item (below
//                     safety stock, at the reorder point) labels the row.
//   bills             the bills page's next step: submitted and waiting for
//                     the receipt or the match, matched and waiting for
//                     approval, or a match exception to review. A bill held
//                     by a match exception past its due date counts as
//                     overdue (design audit L2-01): it is owed and no payable
//                     reminds anyone of it.
//   invoices          customer invoices submitted and waiting for approval,
//                     and those approved and not yet issued (the finance
//                     landing's "awaiting issue").
//   receivables       money still owed after the due date (the finance
//                     landing's overdue rule, by calendar day).
//   payables          money we still owe after the due date, held or not (the
//                     payables list's overdue rule, overduePayableWhere;
//                     design audit L7-12 / L7-18).
//   sales orders      confirmed orders with quantity still to reserve or ship.
//   purchasing        purchase requests to approve or convert, purchase orders
//                     to approve and draft purchase orders to review.
//   returns           customer and supplier returns submitted and waiting
//                     for approval.
//   contracts         the shown state of each contract
//                     (shared/contract-status.mjs): notice due by its last day
//                     to give notice, ending by its end date, and past its end
//                     (renews automatically, or ended with no renewal or
//                     termination recorded) since its end date.
//
// Every row carries the date that orders it and nothing else orders the list
// (owner decision 2026-10-03: by date, not by a score): the earliest date
// first, rows without a date last; a tie keeps a fixed order of kinds, then
// the record label. Due and promised dates are calendar days stored at 00:00
// or 12:00 UTC and are read as calendar days (reportCalendarDay), never in the
// workspace timezone, where they would fall a day early in the US. Today is
// the workspace day (tenantCalendarDay).
//
// Rows hold codes, ids, dates and numbers; the page writes the words. A
// collection the reader may not read is empty before it gets here, and a
// hidden amount or partner is null.

export const TODAY_WORK_KINDS = Object.freeze([
  'purchase_order_overdue',
  'receivable_overdue',
  'payable_overdue',
  'sales_order_to_ship',
  'sales_order_to_reserve',
  'purchase_order_due',
  'reorder_now',
  'bill_exception',
  'bill_to_approve',
  'bill_to_match',
  'bill_awaiting_receipt',
  'customer_invoice_to_approve',
  'customer_invoice_to_issue',
  'return_to_approve',
  'purchase_order_to_approve',
  'purchase_order_change_to_approve',
  'purchase_request_to_approve',
  'purchase_request_to_convert',
  'draft_purchase_order',
  'rfq_to_order',
  'rfq_to_award',
  'rfq_without_quotes',
  'rfq_to_open',
  'contract_notice_due',
  'contract_ending',
  'contract_past_end',
])
const KIND_RANK = new Map(TODAY_WORK_KINDS.map((kind, index) => [kind, index]))
// How many rows the response carries; the total is always reported.
export const TODAY_WORK_LIMIT = 100
// The earliest rows of every kind the response keeps past that limit, so a
// long run of one kind (sixty overdue receivables) never pushes another kind
// (the items to reorder) out of the response.
export const TODAY_WORK_PER_KIND = 10

const array = (value) => (Array.isArray(value) ? value : [])
const text = (value) => String(value ?? '').trim()
const quantity = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))
const round = (value) => Math.round(value * 10000) / 10000
const encode = (value) => encodeURIComponent(text(value))

function purchaseOrderStatus(value) {
  try { return normalizeProcurementAuthorityStatus('purchaseOrder', value) } catch { return text(value) }
}

// A stored calendar day (due, promised, invoice, required) as YYYY-MM-DD.
// An ISO instant keeps its UTC date, which is the day it was stored for.
function calendarDay(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : ''
  return reportCalendarDay(value)
}

function row(kind, entityType, recordId, fields) {
  return {
    id: `${kind}:${recordId}`,
    kind,
    entityType,
    recordId,
    label: fields.label || recordId,
    name: fields.name ?? null,
    href: fields.href,
    actionHref: fields.actionHref ?? null,
    date: fields.date || null,
    dateKind: fields.dateKind,
    overdueDays: fields.overdueDays ?? 0,
    detail: fields.detail || {},
  }
}

// Days past a calendar day, 0 when it is today or later.
const daysLate = (day, today) => (day && today ? Math.max(0, aiSkillDaysBetween(day, today)) : 0)

// The open purchase orders report's rows in the shape the assistant reads
// them (readAiSkillFacts): each order with its lines still to receive.
export function purchaseOrderSignalRows(purchaseOrders, now, timeZone) {
  const report = buildOpenPurchaseOrdersReport(array(purchaseOrders), { export: 'true' }, now, { timeZone })
  const byId = new Map(array(purchaseOrders).map((po) => [text(po.id), po]))
  const rows = array(report.exportRows).map((entry) => {
    const po = byId.get(entry.id) || {}
    const lines = array(po.lines)
    const openLines = lines.flatMap((line) => {
      const read = purchaseOrderReportLine(line, po)
      return read.open ? [{ sku: text(line.sku) || null, itemId: text(line.itemId) || null, itemName: text(line.itemName) || null, remaining: read.remaining, unit: read.unit || null, promisedDate: read.due || null }] : []
    })
    return {
      id: entry.id, orderNumber: entry.orderNumber, supplierId: entry.supplierId, supplier: entry.supplier, status: entry.status,
      dueDate: entry.dueDate, overdueDays: entry.overdueDays, ordered: entry.ordered, received: entry.received, remaining: entry.remaining, unit: entry.unit,
      sku: text(lines[0]?.sku) || null, itemId: text(lines[0]?.itemId) || null, openLines,
    }
  })
  return { asOf: report.asOf, rows }
}

function purchaseOrderWork(signals, rowsById) {
  return signals
    .filter((signal) => signal.type === 'po_overdue' || signal.type === 'po_due_7d')
    .map((signal) => {
      const po = rowsById.get(signal.entityId) || {}
      const data = signal.data || {}
      const late = signal.type === 'po_overdue'
      // The order's own remaining quantity only when it is one SKU in one
      // unit; otherwise the number of lines still to receive.
      const single = quantity(data.remaining) !== null && data.unit && !['mixed', 'multiple_skus'].includes(data.unit)
      return row(late ? 'purchase_order_overdue' : 'purchase_order_due', 'purchase_order', signal.entityId, {
        label: signal.label,
        name: text(signal.supplier) || null,
        href: `/app/procurement/orders/${encode(signal.entityId)}`,
        date: data.dueDate || signal.when?.date || null,
        dateKind: 'due',
        overdueDays: late ? Number(data.days) || 0 : 0,
        detail: {
          remaining: single ? quantity(data.remaining) : null,
          unit: single ? data.unit : null,
          openLines: array(data.openLines).length,
          received: single ? quantity(po.received) : null,
          ordered: single ? quantity(po.ordered) : null,
          notIssued: Boolean(data.notSent),
          dueInDays: late ? null : Number(data.days) || 0,
        },
      })
    })
}

// The assistant's stock signal for each item it flags, the most urgent one:
// stock_shortage, then stock_below_safety, then stock_below_reorder.
function stockSignalBySku(signals) {
  const order = ['stock_shortage', 'stock_below_safety', 'stock_below_reorder']
  const bySku = new Map()
  for (const signal of signals) {
    if (!order.includes(signal.type)) continue
    const sku = text(signal.data?.sku || signal.label)
    const current = bySku.get(sku)
    if (!current || order.indexOf(signal.type) < order.indexOf(current)) bySku.set(sku, signal.type)
  }
  return bySku
}

// Each row also carries what the reorder list's "Create purchase request"
// opens the form with for that item (reorder-list.mjs purchaseRequest: the
// item, its supplier and the shortfall in the request's unit), so the page
// links to the same prefilled request rather than to the whole list.
function reorderWork(reorder, stockSignals) {
  return array(reorder?.rows)
    .filter((entry) => entry.orderNow)
    .map((entry) => row('reorder_now', 'item', text(entry.itemId), {
      label: text(entry.sku),
      name: text(entry.itemName) || null,
      href: `/app/master-data/items/${encode(entry.itemId)}`,
      actionHref: '/app/inventory/reorder',
      date: entry.orderByDate,
      dateKind: 'order_by',
      detail: {
        position: quantity(entry.position),
        reorderPoint: quantity(entry.reorderPoint),
        shortfall: quantity(entry.shortfall),
        unit: text(entry.unit) || null,
        stockSignal: stockSignals.get(text(entry.sku)) || null,
        purchaseRequest: entry.purchaseRequest?.itemId ? {
          itemId: text(entry.purchaseRequest.itemId),
          supplierId: text(entry.purchaseRequest.supplierId) || null,
          quantity: quantity(entry.purchaseRequest.quantity),
          raisedToMinimum: Boolean(entry.purchaseRequest.raisedToMinimum),
        } : null,
      },
    }))
}

// The match status of an invoice whose every match exception was approved
// (MATCH_VARIANCE_APPROVED in operational-finance-command-service.mjs).
const MATCH_VARIANCE_APPROVED = 'variance_approved'

// The next step a bill waits for, as the bills page offers it
// (operational-finance-read-service.mjs actions). An exception bill whose
// every difference was approved (matchStatus variance_approved, written when
// the last match exception is approved) keeps its status until it is
// approved itself: it waits for approval, as the bills page and the approval
// email say, and has nothing left to review (design audit L11-07).
export function billNextStep(invoice) {
  const status = text(invoice?.status).toLowerCase()
  const links = { status, relatedPoId: invoice?.relatedPoId ?? invoice?.poId ?? invoice?.relatedPo ?? null, relatedGrnId: invoice?.relatedGrnId ?? invoice?.receiptId ?? invoice?.relatedGrn ?? null }
  if (status === 'submitted' && awaitingReceipt(links)) return 'bill_awaiting_receipt'
  if (status === 'submitted' || status === 'matching') return 'bill_to_match'
  if (status === 'matched') return 'bill_to_approve'
  if (status === 'exception') return text(invoice?.matchStatus).toLowerCase() === MATCH_VARIANCE_APPROVED ? 'bill_to_approve' : 'bill_exception'
  return null
}

function billWork(supplierInvoices, timeZone, today) {
  return array(supplierInvoices).flatMap((invoice) => {
    const kind = billNextStep(invoice)
    if (!kind) return []
    const id = text(invoice.id)
    // A bill the match held (stored status "exception": a difference to
    // review, or every difference approved and the bill still to approve) is
    // owed although it has no payable yet: past its due date it is overdue
    // (design audit L2-01). It keeps its invoice date, so the row stays where
    // it was and a decision on it still holds.
    const due = text(invoice.status).toLowerCase() === 'exception' ? calendarDay(invoice.dueDate) : ''
    const pastDue = daysLate(due, today)
    return [row(kind, 'supplier_invoice', id, {
      label: text(invoice.invoiceNumber) || id,
      name: text(invoice.supplierName) || null,
      href: `/app/procurement/bills/${encode(id)}`,
      date: calendarDay(invoice.invoiceDate) || instantCalendarDay(invoice.createdAt, timeZone) || null,
      dateKind: 'invoice',
      overdueDays: pastDue,
      detail: {
        amount: quantity(invoice.totalAmount ?? invoice.amount),
        currency: text(invoice.currency) || null,
        ...(pastDue ? { dueDate: due } : {}),
      },
    })]
  })
}

const CUSTOMER_INVOICE_WORK_KIND = Object.freeze({ submitted: 'customer_invoice_to_approve', approved: 'customer_invoice_to_issue' })
function customerInvoiceWork(customerInvoices, timeZone) {
  return array(customerInvoices)
    .filter((invoice) => Object.hasOwn(CUSTOMER_INVOICE_WORK_KIND, text(invoice.status)))
    .map((invoice) => {
      const id = text(invoice.id)
      return row(CUSTOMER_INVOICE_WORK_KIND[text(invoice.status)], 'customer_invoice', id, {
        label: text(invoice.invoiceNumber) || id,
        name: text(invoice.customerName) || null,
        href: `/app/sales/invoices/${encode(id)}`,
        date: calendarDay(invoice.invoiceDate) || instantCalendarDay(invoice.createdAt, timeZone) || null,
        dateKind: 'invoice',
        detail: { amount: quantity(invoice.totalAmount), currency: text(invoice.currency) || null },
      })
    })
}

// A submitted return waits for its approval, the longest waiting first: a
// return has no due date, so the day it was submitted orders it.
function returnWork(returns, timeZone) {
  return array(returns)
    .filter((entry) => text(entry.status) === 'submitted')
    .map((entry) => {
      const id = text(entry.id)
      return row('return_to_approve', 'return_request', id, {
        label: text(entry.requestNumber) || id,
        name: text(entry.partnerName) || null,
        href: `/app/inventory/returns/requests/${encode(id)}`,
        date: instantCalendarDay(entry.submittedAt, timeZone) || null,
        dateKind: 'submitted',
        detail: { returnType: text(entry.returnType) || null },
      })
    })
}

// Overdue as the finance landing counts it (overdueReceivableWhere): money
// still owed on an open, partly settled or overdue receivable past its due
// date, by calendar day.
const OVERDUE_RECEIVABLE_STATUSES = new Set(['open', 'partially_settled', 'overdue'])
function receivableWork(receivables, today) {
  return array(receivables).flatMap((receivable) => {
    const due = calendarDay(receivable.dueDate)
    const outstanding = quantity(receivable.outstandingAmount)
    // A hidden amount is null; the read already asked for money still owed.
    const owed = outstanding === null ? receivable.amountHidden === true : outstanding > 0
    if (!OVERDUE_RECEIVABLE_STATUSES.has(text(receivable.status)) || !owed || !due || due >= today) return []
    const invoiceId = text(receivable.customerInvoiceId)
    return [row('receivable_overdue', 'customer_invoice', invoiceId || text(receivable.id), {
      label: text(receivable.customerInvoiceNumber) || text(receivable.obligationNumber) || text(receivable.id),
      name: text(receivable.customerName) || null,
      href: invoiceId ? `/app/sales/invoices/${encode(invoiceId)}` : '/app/finance/receivables',
      date: due,
      dateKind: 'due',
      overdueDays: daysLate(due, today),
      detail: { outstanding, currency: text(receivable.currency) || null, disputed: text(receivable.disputeStatus) === 'open' },
    })]
  })
}

// Overdue as the payables list counts it (overduePayableWhere): money we
// still owe on an approved, export-ready, held or partly paid payable past
// its due date, by calendar day (design audit L7-12 / L7-18). A held payable
// is still owed, and says it is on hold. A bill has a payable only once it
// is approved, so no bill is also a bill_* row.
const OVERDUE_PAYABLE_STATUSES = new Set(['approved', 'export_ready', 'held', 'partially_settled'])
function payableWork(payables, today) {
  return array(payables).flatMap((payable) => {
    const due = calendarDay(payable.dueDate)
    const outstanding = quantity(payable.outstandingAmount)
    const owed = outstanding === null ? payable.amountHidden === true : outstanding > 0
    if (!OVERDUE_PAYABLE_STATUSES.has(text(payable.status)) || !owed || !due || due >= today) return []
    const invoiceId = text(payable.supplierInvoiceId)
    return [row('payable_overdue', 'supplier_invoice', invoiceId || text(payable.id), {
      label: text(payable.supplierInvoiceNumber) || text(payable.obligationNumber) || text(payable.id),
      name: text(payable.supplierName) || null,
      href: invoiceId ? `/app/procurement/bills/${encode(invoiceId)}` : '/app/finance/payables?status=overdue',
      date: due,
      dateKind: 'due',
      overdueDays: daysLate(due, today),
      detail: { outstanding, currency: text(payable.currency) || null, held: text(payable.status) === 'held' },
    })]
  })
}

// Confirmed sales orders with quantity still to reserve, else still to ship.
// Quantities are added only across lines in one unit; otherwise the row
// counts lines.
function salesOrderWork(salesOrders, today) {
  return array(salesOrders).flatMap((order) => {
    if (text(order.workflowStatus) !== 'confirmed' || text(order.fulfillmentStatus) === 'fulfilled') return []
    const lines = array(order.lines).map((line) => {
      const ordered = quantity(line.orderedQuantity) ?? 0
      const reserved = quantity(line.reservedQuantity) ?? 0
      const fulfilled = quantity(line.fulfilledQuantity) ?? 0
      return { unit: text(line.unit), toReserve: Math.max(0, round(ordered - reserved - fulfilled)), toShip: Math.max(0, round(ordered - fulfilled)) }
    })
    const reserveLines = lines.filter((line) => line.toReserve > 0)
    const shipLines = lines.filter((line) => line.toShip > 0)
    if (!shipLines.length) return []
    const kind = reserveLines.length ? 'sales_order_to_reserve' : 'sales_order_to_ship'
    const open = reserveLines.length ? reserveLines : shipLines
    const units = [...new Set(open.map((line) => line.unit))]
    const total = units.length === 1 && units[0] ? round(open.reduce((sum, line) => sum + (reserveLines.length ? line.toReserve : line.toShip), 0)) : null
    const id = text(order.id || order.salesOrderId)
    const promised = calendarDay(order.promisedDate)
    return [row(kind, 'sales_order', id, {
      label: text(order.orderNumber) || id,
      name: text(order.customerName) || null,
      href: `/app/sales/orders/${encode(id)}`,
      date: promised || null,
      dateKind: 'promised',
      overdueDays: daysLate(promised, today),
      detail: { quantity: total, unit: total === null ? null : units[0], lines: open.length },
    })]
  })
}

// An approved request with an RFQ that is neither cancelled nor closed cannot
// be turned into a purchase order yet (design audit L11-06): Today leaves it
// out until the RFQ is cancelled, and shows what the RFQ waits for instead
// (rfqWork).
const RFQ_DONE = new Set(['cancelled', 'closed'])
function requestsWithOpenRfq(rfqs) {
  return new Set(array(rfqs).filter((rfq) => !RFQ_DONE.has(text(rfq.status))).map((rfq) => text(rfq.linkedPr || rfq.sourceRequest || rfq.sourceRequestId)).filter(Boolean))
}

function purchasingWork(purchaseRequests, purchaseOrders, rfqs, today) {
  const openRfqFor = requestsWithOpenRfq(rfqs)
  const requestRows = array(purchaseRequests).flatMap((request) => {
    const status = text(request.status)
    const kind = status === 'submitted' ? 'purchase_request_to_approve' : status === 'approved' ? 'purchase_request_to_convert' : null
    if (!kind) return []
    const id = text(request.id)
    if (kind === 'purchase_request_to_convert' && openRfqFor.has(id)) return []
    return [row(kind, 'purchase_request', id, {
      label: text(request.number) || id,
      href: `/app/procurement/requests/${encode(id)}`,
      date: requestNeedBy(request) || null,
      dateKind: 'required',
      overdueDays: requestDaysLate(request, today),
      detail: kind === 'purchase_request_to_approve'
        ? { amount: quantity(request.totalAmount), currency: text(request.defaultCurrency || request.currency) || null }
        : {},
    })]
  })
  const orderRows = array(purchaseOrders).flatMap((po) => {
    const status = purchaseOrderStatus(po.status)
    const kind = status === PURCHASE_ORDER_STATUS.DRAFT ? 'draft_purchase_order' : status === PURCHASE_ORDER_STATUS.PENDING_APPROVAL ? 'purchase_order_to_approve' : po.pendingChange ? 'purchase_order_change_to_approve' : null
    if (!kind) return []
    const id = text(po.id)
    return [row(kind, 'purchase_order', id, {
      label: text(po.orderNumber) || id,
      name: text(po.supplierSnapshot?.supplierName || po.supplierName || po.supplierId) || null,
      href: `/app/procurement/orders/${encode(id)}`,
      date: purchaseOrderDueDay(po) || null,
      dateKind: 'due',
      detail: {},
    })]
  })
  return [...requestRows, ...orderRows]
}

// The RFQs that wait for the buyer (rfq-next-step.mjs): opened, chased when
// nobody quoted, decided, or ordered. The date is the day its request is
// needed, late once it is past, as on the request's own row; an RFQ without quotes has its reply
// date, and is late from the day after. awards: RFQ id to the supplier chosen,
// null when it could not be read, and then nothing is said about an RFQ that
// has quotes.
const RFQ_WORK_KIND = Object.freeze({ open: 'rfq_to_open', award: 'rfq_to_award', order: 'rfq_to_order', no_quotes: 'rfq_without_quotes' })
function rfqWork(rfqs, purchaseRequests, awards, today) {
  const requests = new Map(array(purchaseRequests).map((request) => [text(request.id), request]))
  return array(rfqs).flatMap((rfq) => {
    const id = text(rfq.id)
    const status = text(rfq.status)
    if (!id || (status === 'collecting_quotes' && !awards)) return []
    const asked = quantity(rfq.suppliers ?? rfq.supplierCount) ?? 0
    const quoted = quantity(rfq.quoted ?? rfq.respondedSupplierCount) ?? 0
    const waiting = Math.max(0, asked - quoted)
    const due = calendarDay(rfq.due || rfq.dueDate)
    const awarded = awards?.has(id) || false
    const kind = RFQ_WORK_KIND[rfqNextStep({ status, waiting, due, today, awarded })]
    if (!kind) return []
    const request = requests.get(text(rfq.linkedPr || rfq.sourceRequest || rfq.sourceRequestId))
    const late = kind === 'rfq_without_quotes' && Boolean(due)
    const page = `/app/procurement/rfq/${encode(id)}`
    return [row(kind, 'rfq', id, {
      label: text(rfq.number) || id,
      name: awarded ? text(awards.get(id)) || null : null,
      href: kind === 'rfq_to_award' ? `${page}/comparison` : page,
      date: (late ? due : requestNeedBy(request)) || null,
      dateKind: late ? 'due' : 'required',
      overdueDays: late ? daysLate(due, today) : requestDaysLate(request, today),
      detail: { title: text(rfq.title) || null, asked, quoted, waiting },
    })]
  })
}

// Contracts (docs/contracts-module-design.md §5), as readContractWork reads
// them for this reader. Each row names the contract number (label), its
// title, the supplier and the key date, and opens the contract.
const CONTRACT_WORK_KIND = Object.freeze({ notice_due: 'contract_notice_due', ending: 'contract_ending', past_end: 'contract_past_end', ended: 'contract_past_end' })
const CONTRACT_DATE_KIND = Object.freeze({ contract_notice_due: 'notice_by', contract_ending: 'ends', contract_past_end: 'ended' })
function contractWork(contracts, today) {
  return array(contracts).flatMap((contract) => {
    const kind = CONTRACT_WORK_KIND[text(contract.state)]
    if (!kind) return []
    const id = text(contract.id)
    const date = calendarDay(contract.keyDate) || null
    // Terminated from a day still to come: it ends on that day (L9-09).
    const terminatesOn = calendarDay(contract.terminatesOn) || null
    return [row(kind, 'contract', id, {
      label: text(contract.number) || id,
      name: text(contract.supplierName) || null,
      href: `/app/contracts/${encode(id)}`,
      date,
      dateKind: terminatesOn ? 'terminates' : CONTRACT_DATE_KIND[kind],
      overdueDays: kind === 'contract_past_end' ? daysLate(date, today) : 0,
      detail: {
        title: text(contract.title) || null,
        renewal: text(contract.renewal) || null,
        endDate: calendarDay(contract.endDate) || null,
        noticeDeadline: calendarDay(contract.noticeDeadline) || null,
        terminatesOn,
      },
    })]
  })
}

// Earliest date first, undated last; ties by kind, then label, then id.
export function compareTodayWork(a, b) {
  if (a.date !== b.date) return !a.date ? 1 : !b.date ? -1 : a.date < b.date ? -1 : 1
  return (KIND_RANK.get(a.kind) ?? 99) - (KIND_RANK.get(b.kind) ?? 99)
    || a.label.localeCompare(b.label, 'en')
    || a.recordId.localeCompare(b.recordId, 'en')
}

// The rows the response carries, still earliest date first: the first
// TODAY_WORK_PER_KIND of each kind, then the earliest of the rest up to
// TODAY_WORK_LIMIT.
export function todayWorkResponseRows(items, { limit = TODAY_WORK_LIMIT, perKind = TODAY_WORK_PER_KIND } = {}) {
  if (items.length <= limit) return items
  const kept = new Set()
  const byKind = new Map()
  items.forEach((item, index) => {
    const count = byKind.get(item.kind) || 0
    if (count < perKind) { kept.add(index); byKind.set(item.kind, count + 1) }
  })
  for (let index = 0; index < items.length && kept.size < limit; index += 1) kept.add(index)
  return items.filter((_, index) => kept.has(index))
}

// sources: what the reader may read, already scoped (see buildHomeOverview).
// The rows that wait for an approval, and the permission that gives it.
export const APPROVAL_ROW_PERMISSIONS = Object.freeze({
  purchase_request_to_approve: 'procurement.purchase_request.approve',
  purchase_order_to_approve: 'procurement.purchase_order.approve',
  purchase_order_change_to_approve: 'procurement.purchase_order.approve',
  bill_to_approve: 'finance.supplier_invoice.approve',
  customer_invoice_to_approve: 'finance.customer_invoice.approve',
  return_to_approve: 'returns.authorization.approve',
})

// An approval row goes to someone who may give the approval (design audit
// L11-12): a reader with the permission, and not who raised or submitted the
// request, order, invoice or return unless no one else may approve it, as the approval
// itself rules (self-approval.mjs). approver = { userId, permissionCodes:
// Set, soleApprover: Set of the permissions only this reader holds }; without
// one (no database) every row stays. authorsOf(recordId, kind) gives the
// record's authors (an id or a list).
export function rowForApprover(row, approver, authorsOf = () => []) {
  const permission = APPROVAL_ROW_PERMISSIONS[row.kind]
  if (!permission || !approver) return true
  if (!approver.permissionCodes?.has(permission)) return false
  const authors = [].concat(authorsOf(row.recordId, row.kind) ?? []).map(text)
  return !authors.includes(text(approver.userId)) || Boolean(approver.soleApprover?.has(permission))
}

export function buildTodayWork(sources = {}, { now = new Date(), timeZone = DEFAULT_TENANT_TIMEZONE, approver = null } = {}) {
  const today = tenantCalendarDay(now, timeZone)
  // Who raised or submitted each request, order and bill (the read model's
  // approvalAuthorIds; a request read without them, its requester).
  const authorsBy = (rows, fallback = () => []) => new Map(array(rows).map((entry) => [text(entry.id), Array.isArray(entry.approvalAuthorIds) ? entry.approvalAuthorIds : fallback(entry)]))
  const authors = {
    purchase_request_to_approve: authorsBy(sources.purchaseRequests, (request) => [request.requesterId, request.requester]),
    purchase_order_to_approve: authorsBy(sources.purchaseOrders),
    purchase_order_change_to_approve: new Map(array(sources.purchaseOrders).map((po) => [text(po.id), array(po.changeAuthorIds)])),
    bill_to_approve: authorsBy(sources.supplierInvoices),
    customer_invoice_to_approve: authorsBy(sources.customerInvoices),
    return_to_approve: authorsBy(sources.returns),
  }
  const authorsOf = (id, kind) => authors[kind]?.get(text(id)) || []
  const reportOrders = sources.reportPurchaseOrders ?? sources.purchaseOrders
  const { asOf, rows } = purchaseOrderSignalRows(reportOrders, now, timeZone)
  // The assistant's signals over the same facts it reads: open purchase
  // orders and stock availability.
  // The reorder list decides "below the reorder point" for the stock
  // signals too, as the reorder rows below (product review 2026-11-20, item 8).
  const signals = buildAiSkillSignals({ asOf, purchaseOrders: { rows }, inventory: { rows: array(sources.allocationRows) }, reorder: sources.reorder ? { rows: array(sources.reorder.rows), notJudged: array(sources.reorder.notJudged) } : null })
  const items = [
    ...purchaseOrderWork(signals, new Map(rows.map((entry) => [entry.id, entry]))),
    ...reorderWork(sources.reorder, stockSignalBySku(signals)),
    ...billWork(sources.supplierInvoices, timeZone, today),
    ...customerInvoiceWork(sources.customerInvoices, timeZone),
    ...returnWork(sources.returns, timeZone),
    ...receivableWork(sources.receivables, today),
    ...payableWork(sources.payables, today),
    ...salesOrderWork(sources.salesOrders, today),
    ...purchasingWork(sources.purchaseRequests, sources.purchaseOrders, sources.rfqs, today),
    ...rfqWork(sources.rfqs, sources.purchaseRequests, sources.rfqAwards, today),
    ...contractWork(sources.contracts, today),
  ].filter((row) => rowForApprover(row, approver, authorsOf)).sort(compareTodayWork)
  const countByKind = (rows) => rows.reduce((counts, item) => ({ ...counts, [item.kind]: (counts[item.kind] || 0) + 1 }), {})
  const overdue = items.filter((item) => item.overdueDays > 0)
  return {
    today,
    items: todayWorkResponseRows(items),
    total: items.length,
    // How many of each kind, also those past the rows the response carries.
    byKind: countByKind(items),
    overdue: overdue.length,
    overdueByKind: countByKind(overdue),
    // Every row, for the decision items (server/services/decision-item-service.mjs);
    // the response carries only items.
    all: items,
    // Items whose stock does not cover their open sales orders, by the signal
    // attention_list counts: also one with no reorder row (no reorder point,
    // or enough on order).
    itemsShort: new Set(signals.filter((signal) => signal.type === 'stock_shortage').map((signal) => text(signal.data?.sku || signal.label))).size,
  }
}

// The first-day checklist: import items, suppliers, customers, opening
// stock, then invite a teammate. Each step is done by a real count, and the
// checklist is shown while any step is open. A step links to the import page
// for its record type; when import is not turned on, items, suppliers and
// customers link to their own pages and opening stock to a new inventory
// adjustment, if adjustments are turned on. Invitations are made in Users &
// Roles. A reader who may not do a step gets no link ('permission'), and a
// step this workspace has no page for gets none either ('unavailable').
export function buildFirstRunChecklist(setup, options = {}) {
  const checklist = firstRunSetupSteps(setup, options)
  return checklist && checklist.done < checklist.total ? checklist : null
}

// Every step of the checklist, also once all are done: Today hides a
// finished checklist, the assistant's setup_status still reports it.
export function firstRunSetupSteps(setup, { permissions = {}, importEnabled = false, adjustmentsEnabled = false } = {}) {
  if (!setup) return null
  const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
  const importPage = (type, fallback) => (importEnabled ? `/app/master-data/import?type=${type}` : fallback)
  const steps = [
    { id: 'items', count: count(setup.items), href: importPage('items', '/app/master-data/items'), permitted: permissions.items },
    // Done with suppliers; the note says when no item is linked to one yet,
    // since a purchase request names an item's approved supplier.
    { id: 'suppliers', count: count(setup.suppliers), href: importPage('suppliers', '/app/master-data/suppliers'), permitted: permissions.suppliers,
      note: count(setup.suppliers) > 0 && setup.itemSupplierSources !== undefined && count(setup.itemSupplierSources) === 0 ? { id: 'no_item_suppliers', href: permissions.items ? importPage('item-suppliers', '/app/master-data/suppliers') : null } : null },
    { id: 'customers', count: count(setup.customers), href: importPage('customers', '/app/master-data/customers'), permitted: permissions.customers },
    // Drafted opening stock is not stock until posted: the note says so
    // instead of "Not started", linking to the adjustments for those who may post.
    { id: 'opening_stock', count: count(setup.stockedItems), href: importPage('opening-stock', adjustmentsEnabled ? '/app/inventory/adjustments/new' : null), permitted: permissions.openingStock,
      note: count(setup.stockedItems) === 0 && count(setup.openingStockToPost) > 0 ? { id: 'opening_stock_to_post', count: count(setup.openingStockToPost), href: adjustmentsEnabled && permissions.postOpeningStock ? '/app/inventory/adjustments' : null } : null },
    // Done once someone else has joined or been invited.
    { id: 'teammates', count: Math.max(0, count(setup.activeUsers) - 1) + count(setup.pendingInvitations), href: '/app/settings/roles', permitted: permissions.teammates },
  ].map(({ permitted, href, note = null, ...step }) => ({
    ...step,
    ...(note ? { note } : {}),
    done: step.count > 0,
    href: permitted && href ? href : null,
    blocked: !permitted ? 'permission' : !href ? 'unavailable' : null,
  }))
  return { steps, done: steps.filter((step) => step.done).length, total: steps.length }
}

// How many documents the reader can open were last changed on the workspace
// day. A document changed five times today counts once.
export function countDocumentsUpdatedToday(documents, { now = new Date(), timeZone = DEFAULT_TENANT_TIMEZONE } = {}) {
  const today = tenantCalendarDay(now, timeZone)
  const seen = new Set()
  for (const document of array(documents)) {
    const key = `${document.type}:${document.id}`
    if (!seen.has(key) && instantCalendarDay(document.updatedAt, timeZone) === today) seen.add(key)
  }
  return seen.size
}
