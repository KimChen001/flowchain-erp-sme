import { isOpenPurchaseOrder, purchaseOrderBusinessDate, purchaseOrderLineRemaining } from './open-purchase-order.mjs'
import { DEFAULT_TENANT_TIMEZONE, isCalendarDay, tenantCalendarDay } from './tenant-calendar-day.mjs'
const text = value => String(value ?? '').trim()
const numeric = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value)
const day = value => {
  const candidate = text(value).slice(0, 10)
  return isCalendarDay(candidate) ? candidate : ''
}
const round = value => Math.round(value * 10000) / 10000
const sumKnown = values => values.length && values.every(value => value !== null) ? round(values.reduce((a, b) => a + b, 0)) : null
const daysLate = (due, today) => due && Number.isFinite(Date.parse(due)) ? Math.max(0, Math.floor((Date.parse(today) - Date.parse(due)) / 86400000)) : null

// One purchase order line by this report's rules: its SKU, quantities, unit
// and the promised day the report counts lateness from (the line's, else the
// order's expected date). A line is still to receive when its remaining
// quantity is above zero or unknown.
export function purchaseOrderReportLine(line, po) {
  const ordered = numeric(line.orderedQuantity ?? line.quantity)
  const received = numeric(line.receivedQuantity)
  const remaining = purchaseOrderLineRemaining(line)
  return { sku: text(line.sku || line.itemId), ordered, received, remaining, open: remaining === null || remaining > 0, unit: text(line.unit || line.unitSnapshot), due: day(line.promisedDate || line.metadata?.promisedDate || po?.expectedDate) }
}

// An order's quantities are its lines' totals only while every line is the
// same SKU in the same recorded unit, as on the analytics detail rows. Lines in
// different units read 'mixed', lines of different SKUs (or several lines that
// do not all name their SKU) 'multiple_skus', and neither has totals.
function orderQuantities(lines) {
  const units = [...new Set(lines.map(line => line.unit))]
  if (units.length > 1) return { ordered: null, received: null, remaining: null, unit: 'mixed' }
  const skus = new Set(lines.map(line => line.sku))
  if (skus.size > 1 || (lines.length > 1 && skus.has(''))) return { ordered: null, received: null, remaining: null, unit: 'multiple_skus' }
  if (!units[0]) return { ordered: null, received: null, remaining: null, unit: '' }
  return { ordered: sumKnown(lines.map(line => line.ordered)), received: sumKnown(lines.map(line => line.received)), remaining: sumKnown(lines.map(line => line.remaining)), unit: units[0] }
}

// The day a purchase order is due, shared by this report and the dashboards'
// overdue KPI: the earliest promised day of its lines still to receive (each
// line's own date, else the order's expected date), or the expected date of an
// order without lines. A received line's date no longer counts. '' when no
// open line has a date.
export function purchaseOrderDueDay(po) {
  const lines = (po?.lines || []).map(line => purchaseOrderReportLine(line, po))
  const dates = lines.filter(line => line.open).map(line => line.due).filter(Boolean).sort()
  return dates[0] || (!lines.length ? day(po?.expectedDate) : '')
}

// When an open order is due, in the stretches the report's columns show:
// 'overdue', due within 7 days (today counts), 8 to 14, 15 to 21 and 22 to 28
// days from today, 'later', or 'none' when no line still to receive has a date.
export const DUE_WINDOWS = ['overdue', 'd7', 'd14', 'd21', 'd28', 'later', 'none']
function dueWindow(row, today) {
  if (!row.isOpen) return ''
  if (!row.dueDate) return 'none'
  const ahead = Math.round((Date.parse(row.dueDate) - Date.parse(today)) / 86400000)
  if (ahead < 0) return 'overdue'
  return ahead <= 7 ? 'd7' : ahead <= 14 ? 'd14' : ahead <= 21 ? 'd21' : ahead <= 28 ? 'd28' : 'later'
}

// Overdue days count to the tenant's calendar day (options.timeZone, the
// workspace timezone), so an order due today is not late in the evening
// merely because UTC has moved on to tomorrow.
// A row's supplier key: its supplier id, or its name when it has none.
const supplierKey = row => row.supplierId || row.supplier

// Orders equally late (above all those not late): the open ones first, the one
// due soonest on top, an order without a date last.
const soonestDue = (a, b) => Number(b.isOpen) - Number(a.isOpen) || (a.dueDate || '9999').localeCompare(b.dueDate || '9999')

export function buildOpenPurchaseOrdersReport(purchaseOrders = [], filters = {}, now = new Date(), { timeZone = DEFAULT_TENANT_TIMEZONE } = {}) {
  if (['from', 'to'].some(key => filters[key] && (!day(filters[key]) || text(filters[key]).length !== 10)) || (filters.from && filters.to && filters.from > filters.to)) {
    throw Object.assign(new Error('Enter a valid date range in YYYY-MM-DD format.'), { status: 422, code: 'REPORT_DATE_RANGE_INVALID' })
  }
  const timezone = text(timeZone) || DEFAULT_TENANT_TIMEZONE
  const asOf = tenantCalendarDay(now, timezone)
  const recordedNames = new Map()
  const source = purchaseOrders.map(po => {
    const lines = (po.lines || []).map(line => purchaseOrderReportLine(line, po))
    const openLines = lines.filter(line => line.open)
    // One definition shared with the overview card, the analytics KPI, the
    // supplier risk table and saved views: committed and still to receive.
    const isOpen = isOpenPurchaseOrder(po)
    const dueDate = purchaseOrderDueDay(po)
    const overdueDays = isOpen ? daysLate(dueDate, asOf) : 0
    const dataIncomplete = !lines.length || lines.some(line => line.ordered === null || line.received === null) || (isOpen && (!dueDate || openLines.some(line => !line.due)))
    // The supplier by its current name in Suppliers (listForReport reads it),
    // else the name the order recorded: a renamed supplier is one name here,
    // on Today and in the assistant, and its old orders stay under it.
    const recorded = text(po.supplierSnapshot?.supplierName || po.supplierName || po.supplierId)
    if (recorded) recordedNames.set(text(po.id), recorded)
    return {
      id: text(po.id), orderNumber: text(po.orderNumber || po.id), supplier: text(po.currentSupplierName) || recorded,
      supplierId: text(po.supplierId), createdDate: purchaseOrderBusinessDate(po, timezone), dueDate, overdueDays, owner: text(po.owner),
      ...orderQuantities(lines),
      // Lines still to receive and in all: an order of several SKUs has no
      // quantity totals, so its row says how many lines are open instead.
      openLines: openLines.length, lineCount: lines.length,
      amount: numeric(po.totalAmount ?? po.amount), currency: text(po.currency), status: text(po.status), isOpen, dataIncomplete,
    }
  })
  const query = { from: day(filters.from), to: day(filters.to), supplierId: text(filters.supplierId), supplier: text(filters.supplier), currency: text(filters.currency), search: text(filters.search), scope: ['all', 'overdue', 'incomplete'].includes(filters.scope) ? filters.scope : filters.overdue === 'true' ? 'overdue' : 'open', due: DUE_WINDOWS.includes(filters.due) ? filters.due : '', sort: text(filters.sort) || 'overdueDays', direction: filters.direction === 'asc' ? 'asc' : 'desc' }
  // The orders the search, supplier, currency and dates match. The due columns
  // and the count of orders with missing data read these, so choosing a scope
  // or a column does not change the figures beside it.
  const matched = source.filter(row =>
    (!query.from || row.createdDate >= query.from) && (!query.to || Boolean(row.createdDate) && row.createdDate <= query.to) &&
    // A supplier is chosen by its id (an order with no supplier id by its
    // name); a link that names one by name finds its current or recorded name.
    (!query.supplierId || supplierKey(row) === query.supplierId) &&
    (!query.supplier || row.supplier === query.supplier || recordedNames.get(row.id) === query.supplier) && (!query.currency || row.currency === query.currency) &&
    (!query.search || [row.orderNumber, row.supplier, row.owner].some(value => value.toLowerCase().includes(query.search.toLowerCase())))
  )
  const rows = matched.filter(row =>
    (query.scope === 'all' || row.isOpen) && (query.scope !== 'overdue' || row.overdueDays > 0) && (query.scope !== 'incomplete' || row.dataIncomplete) &&
    (!query.due || dueWindow(row, asOf) === query.due)
  )
  const sortKey = ['orderNumber', 'supplier', 'createdDate', 'dueDate', 'overdueDays', 'remaining', 'owner', 'status'].includes(query.sort) ? query.sort : 'overdueDays'
  rows.sort((a, b) => {
    const av = a[sortKey], bv = b[sortKey]
    if (av === null || av === '') return bv === null || bv === '' ? a.id.localeCompare(b.id) : 1
    if (bv === null || bv === '') return -1
    const comparison = typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv))
    return comparison * (query.direction === 'asc' ? 1 : -1) || (sortKey === 'overdueDays' ? soonestDue(a, b) : 0) || a.id.localeCompare(b.id)
  })
  const pageSize = [15, 25, 50, 100].includes(Number(filters.pageSize)) ? Number(filters.pageSize) : 25
  const total = rows.length
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const page = Math.min(pages, Math.max(1, Math.floor(Number(filters.page) || 1)))
  const currencies = [...new Set(rows.map(row => row.currency))].sort()
  const totals = currencies.map(currency => ({ currency, amount: sumKnown(rows.filter(row => row.currency === currency).map(row => row.amount)) }))
  const openMatched = matched.filter(row => row.isOpen)
  const windowOf = new Map(openMatched.map(row => [row, dueWindow(row, asOf)]))
  return {
    // Every stretch, also an empty one, so the columns keep their places; the
    // orders without a date only when there are some.
    dueWindows: DUE_WINDOWS.map(key => ({ key, orders: openMatched.filter(row => windowOf.get(row) === key).length })).filter(({ key, orders }) => key !== 'none' || orders > 0),
    missingData: openMatched.filter(row => row.dataIncomplete).length,
    asOf, timezone, generatedAt: now.toISOString(), query, total, page, pageSize, pages,
    summary: { open: rows.filter(row => row.isOpen).length, overdue: rows.filter(row => row.isOpen && row.overdueDays > 0).length, incomplete: rows.filter(row => row.dataIncomplete).length, totals },
    suppliers: [...new Set(source.map(row => row.supplier).filter(Boolean))].sort(),
    // The supplier filter's choices: each supplier once, by id, with its current name.
    supplierOptions: [...new Map(source.filter(row => row.supplier).map(row => [supplierKey(row), { id: supplierKey(row), name: row.supplier }])).values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    currencies: [...new Set(source.map(row => row.currency).filter(Boolean))].sort(),
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    ...(filters.export === 'true' ? { exportRows: rows } : {}),
  }
}
