import { isCommittedPurchaseOrder, isOpenPurchaseOrder, isPurchaseOrderLineClosed, purchaseOrderBusinessDate, reportCalendarDay } from './open-purchase-order.mjs'
import { purchaseOrderDueDay } from './open-purchase-orders-report.mjs'
import { ALL_PURCHASE_ORDERS, OVERVIEW_TABS, WITHHELD_RECORDS, WITHHELD_SUBJECT } from './business-overview.mjs'
import { RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES } from './procurement-status-authority.mjs'
import { reportCurrencyCode } from './report-currency.mjs'
import { SUPPLIER_SCORECARD_RULES, evaluatePromiseLine, scorecardPurchaseOrderStanding, summarizeScorecardLines } from './supplier-scorecard.mjs'
import { NOT_IN_FULL, ON_TIME, SHIPPED_LATE } from './sales-promises.mjs'
import { BEYOND_LIMIT, WITHIN_LIMIT } from './stock-health.mjs'
import { instantCalendarDay } from './tenant-calendar-day.mjs'

// The analytics visuals of each report dashboard. Every visual aggregates the
// whole filtered scope, not the detail page, and reads only recorded values:
//   - a missing amount, quantity or date is left out and the visual says so; it
//     is never counted as zero;
//   - amounts are added only within one currency (the currency filter, or the
//     single currency every row is in). Otherwise a visual counts documents, or
//     asks for a currency, and names the limitation;
//   - quantities are added only within one SKU and unit, because SKUs use
//     different units;
//   - a stored instant (creation or arrival time) counts on its calendar day in
//     the workspace timezone; date-only values (expected, promised and invoice
//     dates) are read as the day they hold.
// Titles, stage names and measure names are English interface copy that the
// dashboard translates; supplier, customer and SKU names are business values
// and stay as recorded.

const array = value => Array.isArray(value) ? value : []
const text = value => String(value ?? '').trim()
const known = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value)
const money = value => Math.round(value * 100) / 100
const share = (part, whole) => whole ? Math.round(part / whole * 1000) / 10 : null
const sampledShare = (part, whole) => whole >= SUPPLIER_SCORECARD_RULES.minimumSample ? share(part, whole) : null
const monthOf = day => day ? day.slice(0, 7) : 'Undated'
const inRange = (day, query) => (!query.from || Boolean(day && day >= query.from)) && (!query.to || Boolean(day && day <= query.to))
const sumKnown = values => values.some(value => value === null) ? null : money(values.reduce((total, value) => total + value, 0))
const byValue = (a, b) => b.value - a.value || String(a.name).localeCompare(String(b.name))
// A group of sales orders (the database's totals) counts its orders; any other
// row is one record.
const weight = row => Number.isFinite(row?.count) ? row.count : 1
const totalWeight = rows => rows.reduce((total, row) => total + weight(row), 0)
const DAY = /^\d{4}-\d{2}-\d{2}$/
const lastDayOfMonth = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)

// The months a monthly visual holds only part of: the month of today, which
// is still running ('to_date'), and a month the date range starts after its
// first day or ends before its last ('range'). A partial month is drawn as
// such and left out of sparklines and month-on-month findings, where it would
// read as a fall.
export function partialMonths({ today = '', from = '', to = '' } = {}) {
  const months = new Map()
  if (DAY.test(from) && !from.endsWith('-01')) months.set(from.slice(0, 7), 'range')
  if (DAY.test(to) && to < lastDayOfMonth(to.slice(0, 7))) months.set(to.slice(0, 7), 'range')
  if (DAY.test(today) && (!DAY.test(to) || to >= today) && (!DAY.test(from) || from <= today)) months.set(today.slice(0, 7), 'to_date')
  return months
}
// The partial months among a visual's month names, in their order.
export const partialPeriodsOf = (names, partial = new Map()) => names.filter(name => partial.has(name)).map(period => ({ period, reason: partial.get(period) }))
const submittedInvoiceStatuses = new Set(RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES)
const inactiveSalesStatuses = new Set(['draft', 'cancelled', 'canceled'])
const voidReceiptStatuses = new Set(['draft', 'cancelled', 'canceled', 'void', 'voided'])
const OTHER_SUPPLIERS = 'Other suppliers'
const OTHER_CUSTOMERS = 'Other customers'

const poSupplier = row => text(row?.supplierSnapshot?.supplierName || row?.supplierName || row?.supplierId)

// The name a report gives a supplier: the supplier master's current name by
// the record's supplier id, so a supplier renamed since its orders stays one
// row and one filter value (design audit L9-15); the name on the record when
// the master has none for it (a reader without supplier records).
const supplierNamers = new WeakMap()
export function reportSupplierName(context) {
  const key = context && typeof context === 'object' ? context : {}
  if (!supplierNamers.has(key)) {
    const names = new Map(array(key.suppliers).map(row => [text(row.id || row.supplierId), text(row.supplierName || row.name)]).filter(([id, name]) => id && name))
    supplierNamers.set(key, row => names.get(text(row?.supplierId)) || poSupplier(row))
  }
  return supplierNamers.get(key)
}

// A purchase order closed short: closed with a line still short of its
// ordered quantity. The rest will never be delivered or billed, so it counts
// what was received (design audit L9-07). receivedValue: the received
// quantities at the line prices (or the line amount pro rata); null when a
// line lacks its quantity or price. An order whose last open line arrived
// after another line's remainder was closed is closed short as well.
const isShortLine = line => {
  const ordered = known(line.orderedQuantity ?? line.quantity), received = known(line.receivedQuantity)
  return ordered === null || received === null || received < ordered
}
export function isClosedShortPurchaseOrder(row) {
  if (text(row?.status).toLowerCase() === 'closed') return array(row.lines).some(isShortLine)
  return isCommittedPurchaseOrder(row) && !isOpenPurchaseOrder(row) && array(row?.lines).some(line => isPurchaseOrderLineClosed(line) && isShortLine(line))
}
// What an order is worth: its amount, or what was received of it once it is
// closed short. An order still open leaves out the closed remainder of a line.
// null when a quantity or price it needs is not known.
export function purchaseOrderAgreedValue(row) {
  if (isClosedShortPurchaseOrder(row)) return closedShortReceivedValue(row)
  const total = known(row?.totalAmount ?? row?.amount)
  const closed = array(row?.lines).filter(line => isPurchaseOrderLineClosed(line) && isShortLine(line))
  if (total === null || !closed.length) return total
  const received = closedShortReceivedValue({ lines: closed })
  const ordered = closed.map(line => known(line.amount) ?? (known(line.orderedQuantity ?? line.quantity) === null || known(line.unitPrice) === null ? null : known(line.orderedQuantity ?? line.quantity) * known(line.unitPrice)))
  return received === null || ordered.includes(null) ? null : money(total - ordered.reduce((sum, value) => sum + value, 0) + received)
}
export function closedShortReceivedValue(row) {
  const lines = array(row?.lines)
  if (!lines.length) return null
  let total = 0
  for (const line of lines) {
    const received = known(line.receivedQuantity), ordered = known(line.orderedQuantity ?? line.quantity), unitPrice = known(line.unitPrice), amount = known(line.amount)
    if (received === 0) continue
    const value = received === null ? null : unitPrice !== null ? received * unitPrice : amount !== null && ordered ? amount * received / ordered : null
    if (value === null) return null
    total += value
  }
  return money(total)
}

// The three-way match engine records matched or exception on the invoice;
// older records call an exception a variance. An invoice whose differences a
// person approved (variance_approved) has a match result and counts as
// matched, not as awaiting match, so a paid invoice never reads "awaiting
// match" (product review 2026-11-20). An invoice the engine has not decided
// yet is awaiting match. Which bucket Bills, Today and the assistant use for
// it is a separate decision (D7).
export function invoiceMatchOutcome(invoice) {
  const match = text(invoice?.matchStatus).toLowerCase()
  const status = text(invoice?.status).toLowerCase()
  if (['matched', 'variance_approved'].includes(match) || (!match && ['matched', 'approved'].includes(status))) return 'matched'
  if (['exception', 'variance'].includes(match) || (!match && status === 'exception')) return 'exception'
  return 'pending'
}

const MATCH_OUTCOME_LABELS = { matched: 'Matched', exception: 'Match exception', pending: 'Awaiting match' }

// A reader who cannot see the amounts gets counts, as for mixed currencies.
const RESTRICTED_SCOPE = Object.freeze({ ok: false, currencyCode: null, limitation: 'amount_restricted' })
const RESTRICTED_EMPTY = 'Your role cannot view amounts.'
// With no records there is nothing to compare, whatever the currencies.
const NO_RECORDS = 'No records in the selected range.'
const noAmountsState = (scope, rows = null) => scope.limitation === 'amount_restricted' ? RESTRICTED_EMPTY : Array.isArray(rows) && !rows.length ? NO_RECORDS : 'Select a currency to compare amounts.'

// Amounts can be totalled within one currency only.
function moneyScope(rows, query) {
  if (query.currency) return { ok: true, currencyCode: query.currency, limitation: null }
  if (!rows.length) return { ok: false, currencyCode: null, limitation: null }
  const codes = new Set(rows.map(row => row.currency))
  if (codes.has('')) return { ok: false, currencyCode: null, limitation: 'currency_missing_or_invalid' }
  if (codes.size > 1) return { ok: false, currencyCode: null, limitation: 'multi_currency_unconverted' }
  return { ok: true, currencyCode: [...codes][0], limitation: null }
}

// The card shows `brief`, one plain line; the enlarged chart shows the whole
// `description`. A visual with a short description has only that.
function visual(id, title, type, data, extra = {}) {
  const unit = extra.unit || 'number'
  return { id, title, type, data, categoryKey: 'name', valueKey: 'value', legend: true, tooltip: true, crossFilter: null, emptyState: 'No records in the selected range.', limitations: [], ...extra, unit, valueFormat: extra.valueFormat || unit }
}

const moneyLimitations = (scope, rows) => [...(scope.limitation ? [scope.limitation] : []), ...(scope.ok && rows.some(row => row.amount === null) ? ['amount_missing'] : [])]

// Counts (and amounts, when they can be totalled) per business month. Records
// without a business date are grouped as Undated, after the dated months.
function monthly(rows, scope, { countKey, amountKey }) {
  const months = new Map()
  for (const row of rows) {
    const key = monthOf(row.date)
    if (!months.has(key)) months.set(key, { name: key, ...(scope.ok ? { [amountKey]: 0 } : {}), [countKey]: 0 })
    const entry = months.get(key)
    entry[countKey] += weight(row)
    if (scope.ok && row.amount !== null) entry[amountKey] = money(entry[amountKey] + row.amount)
  }
  return [...months.values()].sort((a, b) => (a.name === 'Undated') - (b.name === 'Undated') || a.name.localeCompare(b.name))
}

// partialPeriods names the months the range or today cuts short; the chart
// draws them lighter and labels them, and findings skip them.
function trendVisual(id, title, rows, scope, { countKey, amountKey, drilldownPath, brief, description, partial }) {
  const measures = [...(scope.ok ? [{ key: amountKey, kind: 'bar', unit: 'currency', axis: 0 }] : []), { key: countKey, kind: scope.ok ? 'line' : 'bar', unit: 'number', axis: scope.ok ? 1 : 0 }]
  const data = monthly(rows, scope, { countKey, amountKey })
  return visual(id, title, 'combo', data, { measures, seriesKeys: measures.map(item => item.key), unit: scope.ok ? 'currency' : 'number', currencyCode: scope.currencyCode, drilldownPath, crossFilter: 'period', brief, description, limitations: moneyLimitations(scope, rows), partialPeriods: partialPeriodsOf(data.map(row => row.name), partial) })
}

function grouped(rows, keyOf, valueOf) {
  const groups = new Map()
  for (const row of rows) {
    const name = keyOf(row) || 'Unspecified'
    const value = valueOf(row)
    if (value === null) continue
    groups.set(name, (groups.get(name) || 0) + value)
  }
  return [...groups].map(([name, value]) => ({ name, value: money(value), filterValue: name === 'Unspecified' ? '' : name })).sort(byValue)
}

// Sorted contributions with the running share of the total, the first
// 12 named and the rest folded into one bar. A, B and C classes follow the
// 80% and 95% cumulative-share thresholds.
function paretoRows(groups, otherLabel) {
  const total = groups.reduce((sum, row) => sum + row.value, 0)
  const top = groups.slice(0, 12)
  const rest = groups.slice(12).reduce((sum, row) => sum + row.value, 0)
  const rows = rest > 0 ? [...top, { name: otherLabel, value: money(rest), filterValue: '' }] : top
  let running = 0
  return rows.map(row => {
    running += row.value
    return { ...row, 'Cumulative share': share(running, total) }
  })
}

function paretoVisual(id, title, rows, scope, keyOf, { otherLabel, drilldownPath, crossFilter, countLabel, amountLabel = 'Committed amount' }) {
  const values = scope.ok ? grouped(rows, keyOf, row => row.amount) : grouped(rows, keyOf, weight)
  return visual(id, title, 'pareto', paretoRows(values, otherLabel), { unit: scope.ok ? 'currency' : 'number', currencyCode: scope.currencyCode, measures: [{ key: 'value', kind: 'bar', unit: scope.ok ? 'currency' : 'number', axis: 0, label: scope.ok ? amountLabel : countLabel }, { key: 'Cumulative share', kind: 'line', unit: 'percentage', axis: 1 }], drilldownPath, crossFilter, ...(scope.ok ? { brief: 'Largest first. The line is the running share of the total.' } : {}), description: scope.ok ? 'Sorted by amount. The line is the running share of the total; A, B and C classes split at 80% and 95%.' : 'Amounts need one currency, so documents are counted. The line is the running share of the total.', limitations: moneyLimitations(scope, rows) })
}

function statusVisual(id, title, rows, drilldownPath, description) {
  const counts = grouped(rows, row => row.status, weight)
  return visual(id, title, 'donut', counts, { drilldownPath, crossFilter: 'status', ...(description ? { description } : {}) })
}

// SKUs per stock status. A status shows its items: on the inventory dashboard
// it filters the page, from the overview it opens that dashboard.
function stockStatusVisual(id, title, balances, drilldownPath, description, brief) {
  return visual(id, title, 'donut', grouped(balances, row => row.stockStatus, () => 1), { drilldownPath, crossFilter: 'stock', statusLabels: true, ...(brief ? { brief } : {}), ...(description ? { description } : {}) })
}

// A chart over records the reader may not read: no figures, and the reason.
const withheldVisual = (id, title, type, emptyState, extra = {}) => visual(id, title, type, [], { ...extra, emptyState })

// Committed purchases and confirmed sales per business month, side by side,
// never added. Each series is a subject the reader may read with amounts the
// reader may see; the rest are left out, as a KPI over them is restricted.
// Both series are drawn in one currency only: amounts in different currencies,
// or a series that does not total in one, leave the chart empty with a request
// to choose a currency.
function purchasesAndSalesVisual(id, series, { restrictedSubjects, partial, drilldownPath, brief, description }) {
  const title = 'Purchases and sales by month'
  const base = { unit: 'currency', drilldownPath, crossFilter: 'period', brief, description }
  const readable = series.filter(item => !restrictedSubjects.has(item.subject))
  if (!readable.length) return withheldVisual(id, title, 'bar', WITHHELD_RECORDS, base)
  const shown = readable.filter(item => item.scope.limitation !== 'amount_restricted')
  if (!shown.length) return withheldVisual(id, title, 'bar', RESTRICTED_EMPTY, base)
  const withRows = shown.filter(item => item.rows.length)
  if (!withRows.length) return visual(id, title, 'bar', [], { ...base, seriesKeys: shown.map(item => item.key) })
  const codes = new Set(withRows.map(item => item.scope.currencyCode))
  if (withRows.some(item => !item.scope.ok) || codes.size > 1) return visual(id, title, 'bar', [], { ...base, emptyState: 'Select a currency to compare amounts.' })
  const months = new Map()
  for (const item of shown) {
    for (const row of item.rows) {
      const key = monthOf(row.date)
      if (!months.has(key)) months.set(key, { name: key, ...Object.fromEntries(shown.map(entry => [entry.key, 0])) })
      if (row.amount !== null) months.get(key)[item.key] = money(months.get(key)[item.key] + row.amount)
    }
  }
  const data = [...months.values()].sort((a, b) => (a.name === 'Undated') - (b.name === 'Undated') || a.name.localeCompare(b.name))
  return visual(id, title, 'bar', data, { ...base, seriesKeys: shown.map(item => item.key), colors: shown.map(item => item.color), currencyCode: [...codes][0], limitations: withRows.some(item => item.rows.some(row => row.amount === null)) ? ['amount_missing'] : [], partialPeriods: partialPeriodsOf(data.map(row => row.name), partial) })
}

// Committed purchase orders in scope, with their receipt and invoice progress.
function purchaseOrderFacts(context, all, receiptsByPo, invoicesByPo, timeZone) {
  const inScope = new Set(all.purchase_orders.map(row => row.id))
  const supplierOf = reportSupplierName(context)
  return array(context.purchaseOrders).filter(row => inScope.has(text(row.id || row.po)) && isCommittedPurchaseOrder(row)).map(row => {
    const id = text(row.id || row.po)
    const lines = array(row.lines).map(line => {
      const ordered = known(line.orderedQuantity ?? line.quantity)
      const received = known(line.receivedQuantity)
      const unitPrice = known(line.unitPrice)
      const amount = known(line.amount) ?? (ordered !== null && unitPrice !== null ? ordered * unitPrice : null)
      return { item: text(line.itemName || line.itemNameSnapshot || line.sku), sku: text(line.sku), ordered, received, unitPrice, amount, receivedValue: received !== null && unitPrice !== null ? received * unitPrice : null }
    })
    const closedShort = isClosedShortPurchaseOrder(row)
    // Closed short: what was received of it (design audit L9-07).
    const amount = purchaseOrderAgreedValue(row)
    const invoices = invoicesByPo.get(id) || []
    const open = isOpenPurchaseOrder(row)
    // "Fully received" is an order that got everything; an order closed short
    // did not, and has its own stage.
    const fullyReceived = !open && !closedShort
    return {
      id, supplier: supplierOf(row), date: purchaseOrderBusinessDate(row, timeZone), amount, currency: reportCurrencyCode(row.currency || row.lines?.[0]?.currency),
      due: purchaseOrderDueDay(row), open, lines,
      receivingStarted: !open || lines.some(line => line.received > 0) || receiptsByPo.has(id),
      fullyReceived, closedShort, invoiced: invoices.length > 0,
      matched: invoices.length > 0 && invoices.every(invoice => invoiceMatchOutcome(invoice) === 'matched'),
      orderedValue: lines.length ? sumKnown(lines.map(line => line.amount)) : amount,
      receivedValue: lines.length ? sumKnown(lines.map(line => line.receivedValue)) : null,
      invoicedValue: sumKnown(invoices.map(invoice => {
        const invoiceLines = array(invoice.lines)
        return invoiceLines.length ? sumKnown(invoiceLines.map(line => known(line.amount))) : known(invoice.amount ?? invoice.totalAmount)
      })),
    }
  })
}

// Each stage counts the committed orders that reached it, whatever happened
// at the other stages, so every stage reads as its name says: "Fully
// received" is every order fully received, as on the status chart beside it.
// An order can be invoiced before it is fully received, or fully received
// with no invoice yet, so the stages do not narrow like a funnel
// (nested: false).
function lifecycleVisual(id, pos) {
  const stages = [
    ['Committed', () => true],
    ['Receiving started', po => po.receivingStarted],
    ['Fully received', po => po.fullyReceived],
    ['Closed short', po => po.closedShort],
    ['Invoiced', po => po.invoiced],
    ['Invoice matched', po => po.matched],
  ]
  // "Closed short" shows only when an order was closed short (design audit L9-07).
  const data = stages.map(([name, test]) => ({ name, value: pos.filter(test).length })).filter(row => row.name !== 'Closed short' || row.value > 0)
  return visual(id, 'Purchase order lifecycle', 'funnel', pos.length ? data : [], { nested: false, drilldownPath: '/app/procurement/orders', brief: 'Committed orders that reached each step.', description: 'Committed purchase orders in range. Each bar counts the orders that reached that step, whatever happened at the others: an order can be invoiced before it is fully received.' })
}

// Ordered value, then what is still to be received, then what is received but
// not invoiced. Line values are net of tax: ordered and received quantities at
// the order's unit price, and the invoice lines linked to the order.
function valueBridgeVisual(id, pos, scope) {
  const base = { unit: 'currency', currencyCode: scope.currencyCode, totals: ['Ordered', 'Received', 'Invoiced'], drilldownPath: '/app/procurement/orders', brief: 'From ordered to received to invoiced, net of tax.', description: 'Committed purchase orders in range, net of tax: ordered and received quantities at the order price, and the invoice lines linked to each order.' }
  if (!scope.ok) return visual(id, 'Ordered, received and invoiced value', 'waterfall', [], { ...base, emptyState: noAmountsState(scope, pos), limitations: moneyLimitations(scope, pos) })
  const ordered = sumKnown(pos.map(po => po.orderedValue))
  const received = sumKnown(pos.map(po => po.receivedValue))
  const invoiced = sumKnown(pos.map(po => po.invoicedValue))
  if (!pos.length || ordered === null || received === null || invoiced === null) {
    return visual(id, 'Ordered, received and invoiced value', 'waterfall', [], { ...base, emptyState: pos.length ? 'Some order lines have no quantity or price, so the value bridge is not shown.' : 'No records in the selected range.', limitations: pos.length ? ['amount_missing'] : [] })
  }
  return visual(id, 'Ordered, received and invoiced value', 'waterfall', [
    { name: 'Ordered', value: ordered },
    { name: received <= ordered ? 'Not yet received' : 'Received above order', value: money(received - ordered) },
    { name: 'Received', value: received },
    { name: invoiced <= received ? 'Received, not invoiced' : 'Invoiced above receipts', value: money(invoiced - received) },
    { name: 'Invoiced', value: invoiced },
  ], base)
}

// Supplier, then the items ordered from it, sized by committed line value.
function spendTreemapVisual(id, pos, scope) {
  if (!scope.ok) {
    return visual(id, 'Committed spend by supplier and item', 'treemap', grouped(pos, po => po.supplier, () => 1), { title: 'Purchase orders by supplier', breakdown: {}, drilldownPath: '/app/procurement/orders', crossFilter: 'supplier', description: 'Amounts need one currency, so purchase orders are counted per supplier.', limitations: moneyLimitations(scope, pos) })
  }
  const breakdown = {}
  for (const po of pos) {
    const items = po.lines.filter(line => line.amount !== null)
    if (!items.length) continue
    const supplier = po.supplier || 'Unspecified'
    const current = new Map((breakdown[supplier] || []).map(row => [row.name, row]))
    for (const line of items) {
      const name = line.item || 'Unspecified'
      const sum = current.get(name) || { name, value: 0, filterValue: line.sku }
      // Two SKUs under one name are one block, which opens neither.
      current.set(name, { name, value: money(sum.value + line.amount), filterValue: sum.filterValue === line.sku ? line.sku : '' })
    }
    breakdown[supplier] = [...current.values()].sort(byValue)
  }
  return visual(id, 'Committed spend by supplier and item', 'treemap', grouped(pos, po => po.supplier, po => po.amount), { unit: 'currency', currencyCode: scope.currencyCode, breakdown, drilldownPath: '/app/procurement/orders', crossFilter: 'supplier', brief: 'Select a supplier to see its items.', description: 'Sized by committed order amount. Select a supplier to see the net line value of each item ordered.', limitations: moneyLimitations(scope, pos) })
}

// Receipts whose arrival is in range. Every other filter follows the receipt's
// purchase order, so a supplier, currency or status filter narrows receipts the
// way it narrows the orders. Receipts use the arrival day in the workspace
// timezone, falling back to the posting and then the creation time.
function receiptFacts(context, query, poById, purchaseOrderIdsAnyDate, timeZone) {
  const supplierOf = reportSupplierName(context)
  return array(context.receipts).filter(row => !voidReceiptStatuses.has(text(row.status).toLowerCase())).map(row => {
    const po = poById.get(text(row.poId))
    const day = instantCalendarDay(row.arrivedAt || row.postedAt || row.createdAt, timeZone)
    const lines = array(row.lines).map(line => ({ accepted: known(line.acceptedQty), rejected: known(line.rejectedQty) }))
    return { id: text(row.id), poId: text(row.poId), po, supplier: po ? supplierOf(po) : supplierOf(row), date: day, lines }
  }).filter(row => inRange(row.date, query) && (row.po ? !purchaseOrderIdsAnyDate || purchaseOrderIdsAnyDate.has(row.poId) : (!query.supplier || row.supplier === query.supplier) && !query.currency && !query.status))
}

// On time is measured by the supplier scorecard's rules (supplier-scorecard.mjs),
// so a page never shows two on-time figures: the PO lines of the orders the
// scorecard measures (committed, not cancelled, and issued to the supplier or
// with a posted receipt; scorecardPurchaseOrderStanding: an approved order
// never sent is not measured) that pass every filter but the date range are
// grouped into deliveries (the
// lines of one PO with one original promised date) and judged against that
// date, plus the grace days, by each line's first POSTED receipt, in the
// workspace timezone. A delivery counts when its original promise falls in the
// date range; past its promise with a line not received, it is late. The lines
// not received and not yet due are returned too: they hold their delivery
// back. A rate needs at least SUPPLIER_SCORECARD_RULES.minimumSample (5)
// deliveries.
// warehouseIds, when the reader is limited to some warehouses, leaves out
// receipts in other warehouses from the on-time judgement, as the scorecard
// does; a posted receipt anywhere still marks its order as measured. purchaseOrderIds, when
// given, are the orders measured in place of purchaseOrderIdsAnyDate.
export function promiseLineFacts(context, query, purchaseOrderIdsAnyDate, today, timeZone, { graceDays = SUPPLIER_SCORECARD_RULES.graceDays, warehouseIds = null, purchaseOrderIds = null } = {}) {
  const measured = purchaseOrderIds || purchaseOrderIdsAnyDate
  const readable = Array.isArray(warehouseIds) ? new Set(warehouseIds.map(text)) : null
  const receiptLines = new Map()
  const receivedPurchaseOrderIds = new Set()
  // Orders with a posted receipt in a warehouse the reader cannot see: without
  // it a delivered line would read as late, and with it the reader would learn
  // when that warehouse received it, so they are left out, as on the supplier
  // scorecard (design audit V-C-05, L9-06).
  const withheld = new Set()
  for (const document of array(context.receipts)) {
    if (text(document.postingStatus).toLowerCase() !== 'posted') continue
    // A posted receipt in any warehouse means the supplier got the order.
    if (text(document.poId)) receivedPurchaseOrderIds.add(text(document.poId))
    if (readable && text(document.warehouseId) && !readable.has(text(document.warehouseId))) {
      if (text(document.poId)) withheld.add(text(document.poId))
      continue
    }
    const day = instantCalendarDay(document.arrivedAt || document.postedAt, timeZone) || null
    for (const line of array(document.lines)) {
      const lineId = text(line.purchaseOrderLineId)
      if (lineId) receiptLines.set(lineId, [...(receiptLines.get(lineId) || []), { receivingDocumentId: document.id, day, accepted: line.acceptedQty, rejected: line.rejectedQty }])
    }
  }
  const from = query.from || '0001-01-01'
  const to = query.to || '9999-12-31'
  const supplierOf = reportSupplierName(context)
  return array(context.purchaseOrders)
    .filter(po => !withheld.has(text(po.id || po.po)))
    .filter(po => (!measured || measured.has(text(po.id || po.po))) && scorecardPurchaseOrderStanding({ ...po, id: text(po.id || po.po) }, { receiptLinesByLine: receiptLines, receivedPurchaseOrderIds }) === 'measured')
    .flatMap(po => array(po.lines).map(line => ({ ...evaluatePromiseLine({ line, purchaseOrder: { ...po, id: text(po.id || po.po) }, receipts: receiptLines.get(text(line.id)) || [], asOfDay: today || null, graceDays, timeZone }), supplier: supplierOf(po) })))
    .filter(line => ['evaluated', 'not_received'].includes(line.status) && line.originalPromisedDate && line.originalPromisedDate >= from && line.originalPromisedDate <= to)
}

const FROM_SUPPLIERS = 'From suppliers'
const TO_CUSTOMERS = 'To customers'
// The on-time rate of the deliveries the lines make up, as a percentage, null
// below the minimum sample, with the number of deliveries judged.
const percentOf = rate => rate === null || rate === undefined ? null : Math.round(rate * 1000) / 10
const onTimeOf = lines => {
  const { metrics, sampleSize } = summarizeScorecardLines({ lines })
  return { percent: percentOf(metrics.onTime.rate), otif: percentOf(metrics.otif.rate), deliveries: sampleSize }
}

function receiptCalendarVisual(id, receipts, query) {
  const days = grouped(receipts.filter(row => row.date), row => row.date, () => 1).sort((a, b) => a.name.localeCompare(b.name)).map(({ name, value }) => ({ name, value }))
  const last = query.to || days.at(-1)?.name || ''
  const first = query.from || days[0]?.name || ''
  return visual(id, 'Receiving activity by day', 'calendar', days, { range: [first, last], drilldownPath: '/app/procurement/receiving', description: 'Receipts per arrival day.' })
}

function supplierPerformance(pos, receipts, invoices, scope, promiseLines = [], supplierOf = poSupplier) {
  const suppliers = new Map()
  const entry = name => {
    if (!suppliers.has(name)) suppliers.set(name, { name, amount: 0, amountKnown: true, orders: 0, receipts: 0, promised: [], lines: 0, accepted: 0, decided: 0, matched: 0 })
    return suppliers.get(name)
  }
  for (const line of promiseLines) entry(line.supplier || 'Unspecified').promised.push(line)
  for (const po of pos) {
    const row = entry(po.supplier || 'Unspecified')
    row.orders += 1
    if (po.amount === null) row.amountKnown = false
    else row.amount = money(row.amount + po.amount)
  }
  for (const receipt of receipts) {
    const row = entry(receipt.supplier || 'Unspecified')
    row.receipts += 1
    for (const line of receipt.lines) if (line.rejected !== null) { row.lines += 1; if (line.rejected === 0) row.accepted += 1 }
  }
  for (const invoice of invoices) {
    const outcome = invoiceMatchOutcome(invoice)
    if (outcome === 'pending') continue
    const row = entry(supplierOf(invoice) || 'Unspecified')
    row.decided += 1
    if (outcome === 'matched') row.matched += 1
  }
  const totalAmount = [...suppliers.values()].reduce((sum, row) => sum + row.amount, 0)
  const totalOrders = pos.length
  return [...suppliers.values()].map(({ promised, ...row }) => {
    const onTime = onTimeOf(promised)
    return {
      ...row,
      spend: scope.ok && row.amountKnown ? row.amount : null,
      promisedDeliveries: onTime.deliveries,
      onTimeRate: onTime.percent,
      otifRate: onTime.otif,
      // Rates only from the scorecard's minimum sample (5), as on-time is.
      acceptedRate: sampledShare(row.accepted, row.lines),
      matchRate: sampledShare(row.matched, row.decided),
      spendShare: scope.ok ? share(row.amount, totalAmount) : share(row.orders, totalOrders),
    }
  })
}

// Suppliers placed by spend (or order count) and on-time deliveries. The guides
// are the median of the horizontal measure and the average on-time rate, so
// the quadrants come from the data, not from an assumed target.
function performanceMatrixVisual(id, performance, scope, emptyState = ON_TIME_EMPTY) {
  const xKey = scope.ok ? 'Committed amount' : 'Purchase orders'
  const rows = performance.filter(row => row.onTimeRate !== null && row.name !== 'Unspecified' && (scope.ok ? row.spend !== null : true)).map(row => ({ name: row.name, [xKey]: scope.ok ? row.spend : row.orders, 'On-time deliveries': row.onTimeRate, 'Deliveries': row.promisedDeliveries, filterValue: row.name }))
  const xs = rows.map(row => row[xKey]).sort((a, b) => a - b)
  const median = xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : null
  const average = rows.length ? Math.round(rows.reduce((sum, row) => sum + row['On-time deliveries'], 0) / rows.length * 10) / 10 : null
  return visual(id, 'Supplier performance matrix', 'scatter', rows, { unit: scope.ok ? 'currency' : 'number', currencyCode: scope.currencyCode, measures: [{ key: xKey, unit: scope.ok ? 'currency' : 'number', axis: 'x' }, { key: 'On-time deliveries', unit: 'percentage', axis: 'y' }, { key: 'Deliveries', unit: 'number', axis: 'size' }], guides: { x: median, y: average }, seriesKeys: [xKey, 'On-time deliveries', 'Deliveries'], drilldownPath: '/app/master-data/suppliers', crossFilter: 'supplier', brief: 'Spend against deliveries on time. A bigger bubble is more deliveries.', description: 'Deliveries on time against the date on the PO. Bubble size is the number of deliveries measured. The guides are the median spend and the average on-time rate.', emptyState, limitations: moneyLimitations(scope, []) })
}

const ON_TIME_EMPTY = 'No supplier has 5 or more deliveries first promised in the selected range.'
// On time is not measured when the reader cannot see receipts, or when not
// every receipt was loaded: a delivery whose receipt is missing would count as late.
// Nor, on the supplier page, over a range the scorecard there does not accept.
const ON_TIME_WITHHELD = { restricted: 'Your role cannot view receipts.', truncated: 'Not every receipt could be loaded, so on-time deliveries are not measured here.', period_too_long: 'The range is longer than the supplier scorecard allows, so on-time deliveries are not measured. Choose a shorter range.' }

function scorecardVisual(id, performance, scope) {
  // The supplier scorecard's measures, by its names (design audit L9-05):
  // "Lines accepted in full" read as the table's "In full" (received in the
  // end) though it counted receipt lines with nothing rejected, and a share of
  // spend is no measure of performance.
  const indicators = [['On-time deliveries', 'onTimeRate'], ['OTIF', 'otifRate'], ['Receipt lines without rejection', 'acceptedRate'], ['Invoices matched', 'matchRate']]
  const size = row => scope.ok ? row.spend ?? -1 : row.orders
  const candidates = performance.filter(row => row.name !== 'Unspecified').sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name)).slice(0, 5)
  const used = indicators.filter(([, key]) => candidates.some(row => row[key] !== null))
  const rows = candidates.filter(row => used.every(([, key]) => row[key] !== null)).map(row => ({ name: row.name, ...Object.fromEntries(used.map(([label, key]) => [label, row[key]])), filterValue: row.name }))
  return visual(id, 'Supplier scorecard', 'radar', used.length >= 3 ? rows : [], { unit: 'percentage', seriesKeys: used.map(([label]) => label), drilldownPath: '/app/master-data/suppliers', crossFilter: 'supplier', description: 'The largest suppliers by spend, on measures each of them has data for.', emptyState: 'Not enough receipt and invoice history to compare suppliers.' })
}

// total is the number of rows before the first `limit` are kept, so a reader
// of the chart knows whether its last bar is the lowest of all.
function rankingVisual(id, title, rows, { unit = 'number', currencyCode = null, drilldownPath, crossFilter = null, brief, description, emptyState, limit = 10, ascending = false }) {
  const sorted = [...rows].sort((a, b) => (ascending ? a.value - b.value : b.value - a.value) || String(a.name).localeCompare(String(b.name))).slice(0, limit)
  return visual(id, title, 'horizontal_bar', sorted, { unit, currencyCode, drilldownPath, crossFilter, ...(brief ? { brief } : {}), description, total: rows.length, ...(emptyState ? { emptyState } : {}) })
}

// Purchase orders per supplier and month, for the ten busiest suppliers.
function activityHeatmapVisual(id, pos, partial) {
  const months = [...new Set(pos.map(po => monthOf(po.date)))].sort((a, b) => (a === 'Undated') - (b === 'Undated') || a.localeCompare(b))
  const top = grouped(pos, po => po.supplier, () => 1).slice(0, 10).map(row => row.name)
  const rows = top.map(name => ({ name, ...Object.fromEntries(months.map(key => [key, pos.filter(po => (po.supplier || 'Unspecified') === name && monthOf(po.date) === key).length])), filterValue: name === 'Unspecified' ? '' : name }))
  return visual(id, 'Purchase orders by supplier and month', 'heatmap', rows, { seriesKeys: months, partialPeriods: partialPeriodsOf(months, partial), drilldownPath: '/app/procurement/orders', crossFilter: 'supplier', description: 'Committed purchase orders, by order date.' })
}

function invoiceFacts(context, all, timeZone) {
  const inScope = new Set(all.supplier_invoices.map(row => row.id))
  return array(context.supplierInvoices).filter(row => inScope.has(text(row.id || row.invoiceNumber)) && submittedInvoiceStatuses.has(text(row.status).toLowerCase())).map(row => ({ id: text(row.id || row.invoiceNumber), supplier: reportSupplierName(context)(row), date: reportCalendarDay(row.invoiceDate) || instantCalendarDay(row.createdAt, timeZone), amount: known(row.totalAmount ?? row.amount), variance: known(row.varianceAmount), currency: reportCurrencyCode(row.currency), outcome: invoiceMatchOutcome(row), raw: row }))
}

function matchGaugeVisual(id, invoices) {
  const matched = invoices.filter(row => row.outcome === 'matched').length
  return visual(id, 'Invoices matched', 'gauge', invoices.length ? [{ name: 'Invoices matched', value: share(matched, invoices.length) }] : [], { unit: 'percentage', detail: { count: matched, total: invoices.length, exception: invoices.filter(row => row.outcome === 'exception').length, pending: invoices.filter(row => row.outcome === 'pending').length }, drilldownPath: '/app/reports/finance?match=submitted', description: 'Share of submitted invoices whose three-way match passed.' })
}

function matchOutcomeVisual(id, invoices) {
  const data = ['matched', 'exception', 'pending'].map(outcome => ({ name: MATCH_OUTCOME_LABELS[outcome], value: invoices.filter(row => row.outcome === outcome).length, filterValue: outcome })).filter(row => row.value > 0)
  return visual(id, 'Match outcome', 'donut', data, { drilldownPath: '/app/reports/finance?match=submitted', crossFilter: 'match', description: 'Submitted invoices by three-way match result.' })
}

// Supplier to match outcome, counting invoices: the eight suppliers with the
// most invoices, the rest folded into one node.
function invoiceFlowVisual(id, invoices) {
  const top = grouped(invoices, row => row.supplier, () => 1).slice(0, 8).map(row => row.name)
  const links = new Map()
  for (const invoice of invoices) {
    const source = top.includes(invoice.supplier || 'Unspecified') ? invoice.supplier || 'Unspecified' : OTHER_SUPPLIERS
    const key = `${source}\u0000${invoice.outcome}`
    links.set(key, (links.get(key) || 0) + 1)
  }
  const rows = [...links].map(([key, value]) => {
    const [source, outcome] = key.split('\u0000')
    return { source, target: MATCH_OUTCOME_LABELS[outcome], value, supplier: [OTHER_SUPPLIERS, 'Unspecified'].includes(source) ? '' : source, match: outcome }
  }).sort((a, b) => b.value - a.value || a.source.localeCompare(b.source))
  return visual(id, 'Invoices from supplier to match outcome', 'sankey', rows.map(row => ({ name: `${row.source} → ${row.target}`, value: row.value, filterValue: row.supplier })), { links: rows, targets: Object.values(MATCH_OUTCOME_LABELS), drilldownPath: '/app/procurement/bills', crossFilter: 'supplier', description: 'Each band is a number of submitted invoices.' })
}

// Sales orders in scope with their shipping progress, decided per line
// (salesDemand: { orderId, ordered, fulfilled }): shipped when any line has
// shipped, shipped in full when every line has shipped its ordered quantity.
// Order-level quantities add lines in different units, so they are not used.
function salesFacts(context, all, salesDemand = []) {
  const reserved = new Map(array(context.salesOrders).map(order => [text(order.salesOrderId || order.id), known(order.reservedQty) || 0]))
  const linesByOrder = new Map()
  for (const line of salesDemand) linesByOrder.set(line.orderId, [...(linesByOrder.get(line.orderId) || []), line])
  return all.sales_orders.map(row => {
    const lines = linesByOrder.get(row.id) || []
    return {
      ...row, active: !inactiveSalesStatuses.has(row.status), reserved: reserved.get(row.id) || 0,
      shipped: lines.some(line => line.fulfilled > 0),
      shippedInFull: lines.length > 0 && lines.every(line => line.ordered > 0 && line.fulfilled !== null && line.fulfilled >= line.ordered),
    }
  })
}

// The sales orders the figures count: the groups of orders the read model
// built (all.sales_order_groups, over every order when the database's totals
// were read), else one row per order read. Each group carries its number of
// orders (count), so every count below adds the groups' weights.
function salesOrderRows(context, all, salesDemand = []) {
  if (Array.isArray(all.sales_order_groups)) return all.sales_order_groups.map(row => ({ ...row, active: !inactiveSalesStatuses.has(row.status) }))
  return salesFacts(context, all, salesDemand)
}

// Active orders that are reserved or shipped, then shipped, then shipped in full.
function fulfillmentFunnelVisual(id, orders) {
  const active = orders.filter(row => row.active)
  const stages = [['Active orders', () => true], ['Reserved or shipped', row => row.reserved > 0 || row.shipped], ['Shipped', row => row.shipped], ['Shipped in full', row => row.shippedInFull]]
  let reached = active
  const data = stages.map(([name, test]) => { reached = reached.filter(test); return { name, value: totalWeight(reached) } })
  return visual(id, 'Sales order fulfillment', 'funnel', active.length ? data : [], { drilldownPath: '/app/sales/orders', brief: 'Confirmed orders that reached each stage.', description: 'Confirmed sales orders in range, without drafts and cancellations. Each stage counts the orders that reached it.' })
}

function fulfillmentGaugeVisual(id, orders) {
  const active = orders.filter(row => row.active)
  const full = totalWeight(active.filter(row => row.shippedInFull))
  const total = totalWeight(active)
  return visual(id, 'Orders shipped in full', 'gauge', active.length ? [{ name: 'Orders shipped in full', value: share(full, total) }] : [], { unit: 'percentage', detail: { count: full, total }, drilldownPath: '/app/sales/orders', description: 'Share of confirmed sales orders whose every line has shipped its ordered quantity.' })
}

// Both ends of the promise by month: the share of supplier deliveries and of
// customer orders on time and in full, as the supplier scorecard and the sales
// report count them, once their promised day has come: the early ones alone
// would make every coming month look perfect. A month under the minimum sample
// has no share. A side the reader may not read, or that is not measured, is left
// out. Bars, not lines: two sides at 100% would lie on one another.
function serviceVisual(id, { deliveries, promises, today }) {
  const months = new Map()
  const add = (month, key, value) => months.set(month, { ...(months.get(month) || { name: month }), [key]: value })
  const sides = []
  if (deliveries) {
    const lines = new Map()
    for (const line of deliveries.filter(row => !today || row.originalPromisedDate <= today)) lines.set(monthOf(line.originalPromisedDate), [...(lines.get(monthOf(line.originalPromisedDate)) || []), line])
    for (const [month, rows] of lines) add(month, FROM_SUPPLIERS, onTimeOf(rows).otif)
    if (lines.size) sides.push([FROM_SUPPLIERS, '#2563eb'])
  }
  if (promises?.months.length) {
    for (const row of promises.months) add(row.name, TO_CUSTOMERS, sampledShare(row[ON_TIME], row[ON_TIME] + row[SHIPPED_LATE] + row[NOT_IN_FULL]))
    sides.push([TO_CUSTOMERS, '#14b8a6'])
  }
  const rows = [...months.values()].filter(row => sides.some(([key]) => typeof row[key] === 'number')).sort((a, b) => a.name.localeCompare(b.name))
    .map(row => ({ name: row.name, ...Object.fromEntries(sides.map(([key]) => [key, row[key] ?? null])) }))
  return visual(id, 'On time and in full by month', 'bar', rows, { unit: 'percentage', seriesKeys: sides.map(([key]) => key), colors: sides.map(([, color]) => color), drilldownPath: OVERVIEW_TABS.sales, crossFilter: 'period', description: 'Supplier deliveries and customer orders by promised month, from 5 a month.', emptyState: 'Too few deliveries or orders were due in the selected range.' })
}

// Orders by the month they were promised for and how they met it
// (sales-promises.mjs). The current month is not marked as cut short: it holds
// the orders already due.
function salesPromiseVisual(id, promises) {
  return visual(id, 'Shipped by the promised date', 'stacked_bar', promises.months, { seriesKeys: [ON_TIME, SHIPPED_LATE, NOT_IN_FULL], colors: ['#16a34a', '#f59e0b', '#dc2626'], drilldownPath: '/app/sales/orders', crossFilter: 'period', description: 'Orders by the month they were promised for.', emptyState: 'No orders were due in the selected range.' })
}

// Stock position per SKU. Quantities are never added across SKUs. "Short now"
// is the shortage the "SKUs short for sales orders" KPI counts: open demand that available
// stock does not cover, before incoming purchase orders (those are in ATP).
// crossFilter 'item', here and below: a bar is one item, and opens it.
function stockPositionVisual(id, balances) {
  const rows = balances.filter(row => row.quantity !== null).map(row => ({ name: row.id, Available: Math.max(0, known(row.available) ?? 0), 'Reserved quantity': Math.max(0, known(row.reserved) ?? 0), 'Short now': Math.max(0, known(row.shortage) ?? 0) }))
    .sort((a, b) => b['Short now'] - a['Short now'] || (b.Available + b['Reserved quantity']) - (a.Available + a['Reserved quantity']) || a.name.localeCompare(b.name)).slice(0, 12)
  return visual(id, 'Stock position by SKU', 'stacked_bar', rows, { seriesKeys: ['Available', 'Reserved quantity', 'Short now'], colors: ['#16a34a', '#2563eb', '#dc2626'], orientation: 'horizontal', crossFilter: 'item', drilldownPath: '/app/inventory', brief: 'Available, reserved and short, each SKU in its own unit.', description: 'Each SKU in its own unit. Shortage is open demand that available stock does not cover; incoming purchase orders are not counted.' })
}

// Where the money in stock sits (stock-health.mjs): by how long it lasts, by
// A/B/C class, and the items with the most stock past 90 days of sales.
function stockHealthVisuals(health) {
  const money = { unit: 'currency', currencyCode: health.currency }
  return [
    visual('inventory_value_by_cover', 'Stock value by days of supply', 'bar', health.cover, { ...money, crossFilter: 'stock', drilldownPath: '/app/inventory/demand', description: 'Days each item lasts at its sales of the last 13 weeks.' }),
    ...(health.classes.length ? [visual('inventory_value_by_class', 'Stock value by A/B/C class', 'stacked_bar', health.classes, { ...money, crossFilter: 'stock', seriesKeys: [WITHIN_LIMIT, BEYOND_LIMIT], colors: ['#2563eb', '#f59e0b'], drilldownPath: '/app/inventory/demand', description: 'A items make 80% of sales, B the next 15%, C the rest.' })] : []),
    rankingVisual('inventory_value_beyond', 'Most stock beyond 90 days of sales', health.beyond, { ...money, crossFilter: 'item', drilldownPath: '/app/inventory/demand', description: 'Value of the stock that outlasts 90 days of sales.', emptyState: 'No stock beyond 90 days of sales.' }),
  ]
}

function atpVisual(id, balances) {
  const rows = balances.filter(row => known(row.availableToPromise) !== null).map(row => ({ name: row.id, value: known(row.availableToPromise) }))
  return rankingVisual(id, 'Available to promise by SKU', rows, { crossFilter: 'item', drilldownPath: '/app/inventory', brief: 'What can still be promised to customers.', description: 'On hand plus incoming, less reservations and open demand, in each SKU\'s unit. Negative values cannot be promised.', ascending: true, limit: 12 })
}

const STOCK_STATUS_ORDER = ['out_of_stock', 'below_safety_stock', 'below_reorder_point', 'ok', 'unknown']
const RISK_ORDER = ['high', 'medium', 'low', 'unknown']

function riskMatrixVisual(id, balances) {
  const statuses = STOCK_STATUS_ORDER.filter(code => balances.some(row => row.stockStatus === code))
  const risks = RISK_ORDER.filter(code => balances.some(row => row.status === code))
  const rows = statuses.map(code => ({ name: code, ...Object.fromEntries(risks.map(risk => [risk, balances.filter(row => row.stockStatus === code && row.status === risk).length])) }))
  return visual(id, 'SKUs by stock status and risk', 'heatmap', rows, { seriesKeys: risks, statusLabels: true, drilldownPath: '/app/inventory', description: 'Number of SKUs in each combination.' })
}

// Builds the visuals of one dashboard. `all` holds the filtered runtime rows;
// `purchaseOrderIdsAnyDate` the purchase orders that pass every filter except
// the date range, so receipts can follow their order's filters.
// onTimeWithheld ('restricted', 'truncated' or 'period_too_long') leaves the on-time measures
// out; promiseOptions carries the grace days and the reader's warehouses.
// partial: the months the range or today cuts short (partialMonths).
// restrictedSubjects: the subjects the reader may not read (the overview
// leaves their series out and says its charts over them are withheld).
export function buildDashboardVisuals({ subject, context, all, query, purchaseOrderIdsAnyDate, restrictedAmounts = {}, restrictedSubjects = new Set(), today = '', timeZone, salesDemand = [], onTimeWithheld = null, promiseOptions = {}, stockHealth = null, salesPromises = null, partial = partialMonths({ today, from: query?.from, to: query?.to }) }) {
  const hidden = restrictedSubjects instanceof Set ? restrictedSubjects : new Set(array(restrictedSubjects))
  const poById = new Map(array(context.purchaseOrders).map(row => [text(row.id || row.po), row]))
  const receiptsByPo = new Map()
  for (const receipt of array(context.receipts)) if (text(receipt.poId)) receiptsByPo.set(text(receipt.poId), true)
  const invoicesByPo = new Map()
  for (const invoice of array(context.supplierInvoices)) {
    if (!submittedInvoiceStatuses.has(text(invoice.status).toLowerCase())) continue
    const poId = text(invoice.poId || invoice.relatedPo)
    if (poId) invoicesByPo.set(poId, [...(invoicesByPo.get(poId) || []), invoice])
  }
  const lazy = fn => { let value; return () => (value ||= fn()) }
  const pos = lazy(() => purchaseOrderFacts(context, all, receiptsByPo, invoicesByPo, timeZone))
  const poScope = lazy(() => restrictedAmounts.purchase_orders ? RESTRICTED_SCOPE : moneyScope(pos(), query))
  const receipts = lazy(() => receiptFacts(context, query, poById, purchaseOrderIdsAnyDate, timeZone))
  const invoices = lazy(() => invoiceFacts(context, all, timeZone))
  const promiseLines = lazy(() => onTimeWithheld ? [] : promiseLineFacts(context, query, purchaseOrderIdsAnyDate, today, timeZone, promiseOptions))
  const performance = lazy(() => supplierPerformance(pos(), receipts(), invoices().map(row => row.raw), poScope(), promiseLines(), reportSupplierName(context)))

  // The overview shows each area once (owner review, round 8): purchases and
  // sales side by side by month here, stock status, on time and in full both
  // ways, and from business-overview.mjs the suppliers. Each chart
  // opens its area's analytics tab. Only the stock status repeats a chart of
  // another tab (Inventory analytics); the rest are the overview's own.
  if (subject === 'overview') {
    const salesOrders = salesOrderRows(context, all, salesDemand).filter(row => row.active)
    const salesScope = restrictedAmounts.sales_orders ? RESTRICTED_SCOPE : moneyScope(salesOrders, query)
    return [
      purchasesAndSalesVisual('overview_purchases_and_sales', [
        { key: 'Committed PO amount', subject: 'purchase_orders', rows: hidden.has('purchase_orders') ? [] : pos(), scope: hidden.has('purchase_orders') ? RESTRICTED_SCOPE : poScope(), color: '#2563eb' },
        { key: 'Sales order amount', subject: 'sales_orders', rows: salesOrders, scope: salesScope, color: '#14b8a6' },
      ], { restrictedSubjects: hidden, partial, drilldownPath: OVERVIEW_TABS.sales, brief: 'By order date.', description: 'Committed purchase orders and confirmed sales orders in range, by order date. The two are shown side by side, never added.' }),
      hidden.has('inventory_balances')
        ? withheldVisual('overview_stock_status', 'SKUs by stock status', 'donut', WITHHELD_SUBJECT.inventory_balances, { drilldownPath: OVERVIEW_TABS.inventory, statusLabels: true })
        : stockStatusVisual('overview_stock_status', 'SKUs by stock status', all.inventory_balances, OVERVIEW_TABS.inventory, 'Every SKU with stock, open demand or incoming orders, by its stock status today.', 'By stock status today.'),
      hidden.has('purchase_orders') && hidden.has('sales_orders')
        ? withheldVisual('overview_service', 'On time and in full by month', 'bar', WITHHELD_RECORDS, { drilldownPath: OVERVIEW_TABS.sales })
        : serviceVisual('overview_service', { deliveries: onTimeWithheld ? null : promiseLines(), promises: salesPromises, today }),
    ]
  }

  if (subject === 'procurement') return [
    trendVisual('procurement_spend_trend', 'Committed spend by month', pos(), poScope(), { countKey: 'Purchase orders', amountKey: 'Committed amount', drilldownPath: '/app/procurement/orders', brief: 'By order date.', description: 'Committed purchase orders by order date. Bars are amounts, the line is the number of orders.', partial }),
    lifecycleVisual('procurement_lifecycle', pos()),
    paretoVisual('procurement_supplier_pareto', 'Spend concentration by supplier', pos(), poScope(), po => po.supplier, { otherLabel: OTHER_SUPPLIERS, drilldownPath: '/app/procurement/orders', crossFilter: 'supplier', countLabel: 'Purchase orders' }),
    valueBridgeVisual('procurement_value_bridge', pos(), poScope()),
    spendTreemapVisual('procurement_spend_treemap', pos(), poScope()),
    statusVisual('procurement_po_status', 'Purchase order status', all.purchase_orders, '/app/procurement/orders', ALL_PURCHASE_ORDERS),
    receiptCalendarVisual('procurement_receipt_calendar', receipts(), query),
  ]

  if (subject === 'finance') {
    const scope = restrictedAmounts.supplier_invoices ? RESTRICTED_SCOPE : moneyScope(invoices(), query)
    const variance = scope.ok ? grouped(invoices(), row => row.supplier, row => row.variance === null ? null : Math.abs(row.variance)).filter(row => row.value > 0) : []
    return [
      trendVisual('finance_invoice_trend', 'Submitted invoices by month', invoices(), scope, { countKey: 'Invoices', amountKey: 'Invoice amount', drilldownPath: '/app/procurement/bills', brief: 'By invoice date.', description: 'Submitted supplier invoices by invoice date. Bars are amounts, the line is the number of invoices.', partial }),
      matchGaugeVisual('finance_match_rate', invoices()),
      matchOutcomeVisual('finance_match_outcome', invoices()),
      invoiceFlowVisual('finance_invoice_flow', invoices()),
      rankingVisual('finance_variance_by_supplier', 'Invoice variance by supplier', variance, { unit: 'currency', currencyCode: scope.currencyCode, drilldownPath: '/app/procurement/bills', crossFilter: 'supplier', description: 'Absolute variance between invoices and their orders and receipts.', emptyState: scope.ok ? 'No invoice variance in the selected range.' : noAmountsState(scope, invoices()) }),
      statusVisual('finance_invoice_status', 'Invoice status', all.supplier_invoices, '/app/procurement/bills'),
    ]
  }

  if (subject === 'sales') {
    const orders = salesOrderRows(context, all, salesDemand)
    const active = orders.filter(row => row.active)
    const scope = restrictedAmounts.sales_orders ? RESTRICTED_SCOPE : moneyScope(active, query)
    // Open demand per SKU and unit, from the order lines: an SKU sold in two
    // units is two bars, and no bar adds quantities across units.
    const demand = new Map()
    for (const line of salesDemand) {
      if (!line.active || !line.sku || !(line.open > 0)) continue
      const key = `${line.sku}\u0000${line.unit}`
      demand.set(key, { name: line.unit ? `${line.sku} (${line.unit})` : line.sku, unit: line.unit, filterValue: line.sku, value: Math.round(((demand.get(key)?.value || 0) + line.open) * 10000) / 10000 })
    }
    const demandUnits = [...new Set([...demand.values()].map(row => row.unit))].sort()
    return [
      trendVisual('sales_order_trend', 'Sales orders by month', active, scope, { countKey: 'Sales orders', amountKey: 'Order amount', drilldownPath: '/app/sales/orders', brief: 'By order date.', description: 'Confirmed sales orders by order date. Bars are amounts, the line is the number of orders.', partial }),
      fulfillmentFunnelVisual('sales_fulfillment', orders),
      paretoVisual('sales_customer_pareto', 'Sales concentration by customer', active, scope, row => row.customer, { otherLabel: OTHER_CUSTOMERS, drilldownPath: '/app/sales/orders', crossFilter: 'customer', countLabel: 'Sales orders', amountLabel: 'Order amount' }),
      salesPromises ? salesPromiseVisual('sales_promised_dates', salesPromises) : fulfillmentGaugeVisual('sales_shipped_in_full', orders),
      { ...rankingVisual('sales_open_demand', 'Open demand by SKU', [...demand.values()].map(({ name, value, filterValue }) => ({ name, value, filterValue })), { crossFilter: 'item', drilldownPath: '/app/sales/orders', description: demandUnits.length > 1 ? 'Ordered less shipped quantity, in each SKU\'s unit. Bars in different units are not comparable.' : 'Ordered less shipped quantity, in each SKU\'s unit.', limit: 12 }), units: demandUnits },
      statusVisual('sales_order_status', 'Sales order status', orders, '/app/sales/orders'),
    ]
  }

  if (subject === 'inventory') {
    const balances = all.inventory_balances
    // Valued, the stock charts replace the two that compare SKUs in
    // different units or repeat the stock status.
    if (stockHealth) return [
      ...stockHealthVisuals(stockHealth),
      stockStatusVisual('inventory_stock_status', 'Stock status', balances, '/app/inventory'),
      stockPositionVisual('inventory_stock_position', balances),
      atpVisual('inventory_available_to_promise', balances),
    ]
    return [
      rankingVisual('inventory_on_hand_by_sku', 'On hand by SKU', balances.filter(row => row.quantity !== null).map(row => ({ name: row.id, value: row.quantity })), { crossFilter: 'item', drilldownPath: '/app/inventory', description: 'Recorded on-hand quantity, in each SKU\'s unit.', limit: 15 }),
      stockPositionVisual('inventory_stock_position', balances),
      atpVisual('inventory_available_to_promise', balances),
      stockStatusVisual('inventory_stock_status', 'Stock status', balances, '/app/inventory'),
      riskMatrixVisual('inventory_risk_matrix', balances),
    ]
  }

  if (subject === 'suppliers') {
    const scope = poScope()
    const onTime = performance().filter(row => row.onTimeRate !== null && row.name !== 'Unspecified').map(row => ({ name: row.name, value: row.onTimeRate, filterValue: row.name }))
    const onTimeEmpty = ON_TIME_WITHHELD[onTimeWithheld] || ON_TIME_EMPTY
    return [
      performanceMatrixVisual('supplier_performance_matrix', performance(), scope, onTimeEmpty),
      scorecardVisual('supplier_scorecard', performance(), scope),
      rankingVisual('supplier_on_time', 'On-time deliveries by supplier', onTime, { unit: 'percentage', drilldownPath: '/app/procurement/receiving', crossFilter: 'supplier', brief: 'Deliveries received by the date on the PO.', description: 'Deliveries (the lines of one PO with one date) first promised in range whose every line had a posted receipt by the date on the PO. Orders approved but not sent to the supplier are left out. Each supplier needs at least 5 deliveries.', emptyState: onTimeEmpty }),
      spendTreemapVisual('supplier_spend_treemap', pos(), scope),
      activityHeatmapVisual('supplier_activity_heatmap', pos(), partial),
    ]
  }

  return []
}

// Facts behind the dashboards' KPIs and summary sentences, from the same
// scope as the visuals.
export function buildDashboardFacts({ context, all, query, purchaseOrderIdsAnyDate, today, timeZone, salesDemand = [], onTimeWithheld = null, promiseOptions = {} }) {
  const poById = new Map(array(context.purchaseOrders).map(row => [text(row.id || row.po), row]))
  const onTime = onTimeOf(onTimeWithheld ? [] : promiseLineFacts(context, query, purchaseOrderIdsAnyDate, today, timeZone, promiseOptions))
  const invoices = invoiceFacts(context, all, timeZone)
  const orders = salesOrderRows(context, all, salesDemand).filter(row => row.active)
  const openPurchaseOrders = all.purchase_orders.filter(row => row.isOpen)
  // The open purchase orders report's rule: due on the earliest promised day of
  // the lines still to receive, overdue once that day is before today.
  const overdue = openPurchaseOrders.filter(row => {
    const due = purchaseOrderDueDay(poById.get(row.id))
    return Boolean(due && today && due < today)
  })
  return {
    onTimeReceiptRate: onTime.percent,
    onTimeDeliveries: onTime.deliveries,
    onTimeWithheld,
    overdueOpenPurchaseOrders: overdue.length,
    invoiceMatchRate: share(invoices.filter(row => row.outcome === 'matched').length, invoices.length),
    invoicesAwaitingMatch: invoices.filter(row => row.outcome === 'pending').length,
    invoicesWithException: invoices.filter(row => row.outcome === 'exception').length,
    submittedInvoices: invoices.length,
    orderFulfillmentRate: share(totalWeight(orders.filter(row => row.shippedInFull)), totalWeight(orders)),
    activeSuppliers: new Set(all.purchase_orders.filter(row => isCommittedPurchaseOrder(poById.get(row.id) || row)).map(row => row.supplier).filter(Boolean)).size,
  }
}
