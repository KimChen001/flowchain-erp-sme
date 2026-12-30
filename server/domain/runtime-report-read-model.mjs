import { buildRuntimeInventoryAllocation, isInventoryRiskSku } from './runtime-inventory-allocation-read-model.mjs'
import { allocationTruncatedSubjects } from './reorder-list-read-service.mjs'
import { OVERVIEW_TABS, buildBusinessOverview } from './business-overview.mjs'
import { isCommittedPurchaseOrder, isOpenPurchaseOrder, isPurchaseOrderLineClosed, purchaseOrderBusinessDate, reportCalendarDay } from './open-purchase-order.mjs'
import { purchaseOrderReportLine } from './open-purchase-orders-report.mjs'
import { RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES } from './procurement-status-authority.mjs'
import { buildDashboardFacts, buildDashboardVisuals, invoiceMatchOutcome, isClosedShortPurchaseOrder, partialMonths, purchaseOrderAgreedValue, reportSupplierName } from './report-dashboard-visuals.mjs'
import { isImportedOrderHistory } from './imported-history.mjs'
import { summarizeSalesPromises } from './sales-promises.mjs'
import { STOCK_HEALTH_FILTERS, summarizeStockHealth } from './stock-health.mjs'
import { inventoryStockSignals, stockSignalCounts } from '../../shared/inventory-stock-signals.mjs'
import { reportCurrencyCode } from './report-currency.mjs'
import { SUPPLIER_SCORECARD_RULES, addDays, daysBetween } from './supplier-scorecard.mjs'
import { salesOrderReportAmount } from '../repositories/db-sales-order-read-repository.mjs'
import { DEFAULT_TENANT_TIMEZONE, instantCalendarDay, tenantCalendarDay } from './tenant-calendar-day.mjs'

const array = value => Array.isArray(value) ? value : []
const text = value => String(value ?? '').trim()
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0
// One business date per document type, shared with the open purchase orders
// report: purchase and sales orders use the order date, invoices the invoice
// date, each falling back to the creation date. Never the last update. Order
// and invoice dates are calendar days; the creation date is an instant and
// counts on its day in the workspace timezone.
const salesOrderDate = (row, timeZone) => reportCalendarDay(row.orderDate) || instantCalendarDay(row.createdAt, timeZone)
const invoiceDate = (row, timeZone) => reportCalendarDay(row.invoiceDate) || instantCalendarDay(row.createdAt, timeZone)
// A document amount that was never recorded is unknown, not zero. So is a quantity.
const amountOf = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value)
const quantityOf = amountOf
const round4 = value => Math.round(value * 10000) / 10000
const knownTotal = rows => rows.some(row => row.amount === null) ? null : round4(rows.reduce((total, row) => total + row.amount, 0))
const inactiveSalesStatuses = ['draft', 'cancelled', 'canceled']

// A quantity total over lines of one SKU in one unit, with that unit.
// Quantities are never added across units or across SKUs: lines in different
// units give the unit 'mixed', lines of different SKUs (or several lines that
// do not all name their SKU) the unit 'multiple_skus', and no total.
// requireUnit leaves lines without a recorded unit untotalled, as the open
// purchase orders report does.
function oneItemTotal(lines, key, { requireUnit = false } = {}) {
  const units = [...new Set(lines.map(line => line.unit))]
  if (units.length > 1) return { total: null, unit: 'mixed' }
  const skus = new Set(lines.map(line => line.sku))
  if (skus.size > 1 || (lines.length > 1 && skus.has(''))) return { total: null, unit: 'multiple_skus' }
  if (!lines.length || (requireUnit && !units[0]) || lines.some(line => line[key] === null)) return { total: null, unit: units[0] || '' }
  return { total: round4(lines.reduce((total, line) => total + line[key], 0)), unit: units[0] || '' }
}

// The lines of a sales order, each on its own SKU and unit. The order-level
// quantities add lines in different units (10 pcs and 50 ft read as 60), so
// demand is never read from them. An order read without lines falls back to
// its order-level fields. A quantity that was not recorded stays null.
export function salesOrderLines(order) {
  const lines = array(order?.lines)
  const rows = lines.length
    ? lines.map(line => ({ sku: text(line.sku || line.itemId), unit: text(line.unit || line.unitSnapshot), ordered: quantityOf(line.orderedQuantity ?? line.orderedQty ?? line.quantity), fulfilled: quantityOf(line.fulfilledQuantity ?? line.fulfilledQty ?? line.shippedQty) }))
    : [{ sku: text(order?.sku || order?.itemId), unit: text(order?.unit), ordered: quantityOf(order?.orderedQty ?? order?.quantity), fulfilled: quantityOf(order?.fulfilledQty ?? order?.shippedQty) }]
  return rows.map(row => ({ ...row, open: row.ordered === null || row.fulfilled === null ? null : Math.max(0, round4(row.ordered - row.fulfilled)) }))
}

// Open demand of active sales order lines: a total only while every line with
// demand left is the same SKU in the same unit, else null with the reason.
// Never added across units or SKUs; the "Open demand by SKU" chart shows the
// demand of each SKU.
function salesDemandTotal(demandLines) {
  const open = demandLines.filter(line => line.active && line.open !== 0)
  if (open.some(line => line.open === null)) return { total: null, unit: null, limitation: 'sales_demand_quantity_missing' }
  const { total, unit } = oneItemTotal(open, 'open')
  if (unit === 'mixed') return { total: null, unit: null, limitation: 'sales_demand_units_mixed' }
  if (unit === 'multiple_skus') return { total: null, unit: null, limitation: 'sales_demand_skus_mixed' }
  return { total: total ?? 0, unit: unit || null, limitation: null }
}

// How far an order has shipped, decided per line as the sales visuals decide
// it: shipped when any line has shipped, shipped in full when every line has
// shipped its ordered quantity; reserved when any quantity is reserved.
function salesShipping(order) {
  const lines = salesOrderLines(order)
  return {
    reserved: (amountOf(order?.reservedQty) || 0) > 0,
    shipped: lines.some(line => line.fulfilled > 0),
    shippedInFull: lines.length > 0 && lines.every(line => line.ordered > 0 && line.fulfilled !== null && line.fulfilled >= line.ordered),
  }
}
// A group of orders counts its orders; any other row is one record.
const weight = row => Number.isFinite(row?.count) ? row.count : 1
const totalWeight = rows => rows.reduce((total, row) => total + weight(row), 0)

// The units the inventory list's items are kept in, for the mixed-units note.
// When the allocation read its inputs over every record (allocationInputs,
// design audit C1), each of that read's stock rows in its item's recorded unit
// (a row whose item records none adds no unit); else the capped list's units,
// where an item past the 500th row was never checked.
function inventoryUnits(context, allocationInputs) {
  if (!allocationInputs) return [...new Set(array(context.inventoryItems).map(row => text(row.unit)).filter(Boolean))]
  const recorded = new Map()
  for (const row of array(allocationInputs.itemUnits)) {
    for (const key of [text(row.sku), text(row.itemId)]) if (key && !recorded.has(key)) recorded.set(key, text(row.unit))
  }
  const unitOf = row => recorded.get(text(row.sku)) ?? recorded.get(text(row.itemId)) ?? ''
  return [...new Set(array(allocationInputs.inventoryItems).map(unitOf).filter(Boolean))]
}

// On hand over the inventory rows: a total only while they are one SKU in one
// unit, else null with the reason, as for open sales demand. The "On hand by
// SKU" chart shows each SKU in its own unit. No rows is an empty inventory, 0.
function inventoryOnHandTotal(rows, inventoryUnits) {
  if (inventoryUnits.length > 1) return { total: null, unit: null, limitation: 'inventory_units_mixed' }
  if (!rows.length) return { total: 0, unit: null, limitation: null }
  if (rows.some(row => row.quantity === null)) return { total: null, unit: null, limitation: 'inventory_on_hand_incomplete' }
  const { total, unit } = oneItemTotal(rows.map(row => ({ sku: row.id, unit: row.unit, onHand: row.quantity })), 'onHand')
  if (unit === 'mixed') return { total: null, unit: null, limitation: 'inventory_units_mixed' }
  if (unit === 'multiple_skus') return { total: null, unit: null, limitation: 'inventory_skus_mixed' }
  return { total, unit: unit || null, limitation: null }
}
// Spend totals count committed documents only. A purchase order is committed
// once approved (see isCommittedPurchaseOrder). A supplier invoice is committed
// once submitted: the statuses that hold receipt lines against double
// invoicing, so drafts, rejections and cancellations are left out. A sales
// order counts unless it is a draft or cancelled.
const committedInvoiceStatuses = new Set(RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES)
const committed = {
  purchase_orders: row => isCommittedPurchaseOrder(row),
  supplier_invoices: row => committedInvoiceStatuses.has(row.status.toLowerCase()),
  sales_orders: row => !inactiveSalesStatuses.includes(row.status),
  sales_order_groups: row => !inactiveSalesStatuses.includes(row.status),
}
// Money figures over sales orders read the groups, which cover every order.
const moneySubject = subject => subject === 'sales_orders' ? 'sales_order_groups' : subject
// The words this model writes for a state (the currency mix, a comparison,
// the data scope) are English copy keys that the dashboard translates through
// its copy table (src/modules/reports/analyticsCopy.ts), never Chinese words
// it has to look up backwards (design audit L6-20). Currency codes stay codes.
const currencyNames = { CNY: 'Chinese yuan', USD: 'US dollar', EUR: 'Euro' }
const currencyCode = reportCurrencyCode
const currencyLabel = code => code ? (currencyNames[code] ? `${currencyNames[code]} (${code})` : code) : 'All currencies'
const unknownCurrencyLabel = 'Missing or invalid currency'
export const REPORT_STATE_LABELS = Object.freeze({
  multiCurrency: 'Multiple currencies, not converted',
  noCurrencyData: 'No currency data',
  insufficientData: 'Insufficient data',
  notCompared: 'Not compared',
  previousPeriod: 'Previous period',
  scope: 'Current workspace records',
  source: 'Business records',
  recordsLoaded: 'Records loaded: {n}',
  noRecords: 'No business records in this range',
})

const metricDefinitions = {
  sales_order_count: ['销售订单数量', 'sales_orders', 'number', '当前范围内真实销售订单记录数。', '/app/sales/orders'],
  open_sales_demand: ['未履约销售需求', 'sales_orders', 'number', 'Ordered less fulfilled quantity on confirmed sales order lines, before inventory reservations. Shown only while every line with demand left is the same SKU in the same unit.', '/app/sales/orders'],
  purchase_order_amount: ['Committed PO amount', 'purchase_orders', 'currency', '已承诺采购订单（已批准、已下达、部分收货或全部收货）的金额合计，部分到货后关闭的订单按已收金额计；不含草稿、待审批、已驳回和已取消的订单；有订单缺少金额时不显示合计。', '/app/procurement/orders'],
  open_po_count: ['未结 PO', 'purchase_orders', 'number', '已承诺（已批准、已下达或部分收货）且仍有待收数量的采购订单数。', '/app/reports/procurement?status=open'],
  inventory_on_hand: ['在手库存', 'inventory_balances', 'number', 'On-hand quantity recorded in inventory. Shown only while all inventory is the same SKU in the same unit.', '/app/inventory'],
  inventory_risk_sku: ['SKUs short for sales orders', 'inventory_balances', 'number', 'SKUs whose open sales demand, less its reservations, is more than the available stock. Incoming purchase orders are not counted.', '/app/reports/inventory?stock=short_for_sales'],
  invoice_amount: ['采购发票金额', 'supplier_invoices', 'currency', '已提交采购发票（已提交、匹配中、有差异、已匹配、已批准或暂挂）的金额合计，不含草稿、已驳回和已取消的发票；有发票缺少金额时不显示合计。', '/app/reports/finance?match=submitted'],
  supplier_count: ['供应商数量', 'suppliers', 'number', '当前供应商基础资料记录数。', '/app/master-data/suppliers'],
  overdue_open_po_count: ['Overdue open POs', 'purchase_orders', 'number', "Open purchase orders whose earliest line still to receive was due before today in the workspace timezone (the line's promised date, else the order's expected date).", '/app/reports/procurement?scope=overdue'],
  on_time_receipt_rate: ['On-time deliveries (date on the PO)', 'receipts', 'percentage', "Deliveries (the lines of one PO with one date) first promised in range whose every line had a posted receipt by the date on the PO, which may be the buyer's need date. Orders approved but not sent to the supplier are left out. Needs at least 5 deliveries.", '/app/reports/suppliers'],
  active_supplier_count: ['Suppliers with committed orders', 'purchase_orders', 'number', 'Suppliers with at least one committed purchase order in range.', '/app/master-data/suppliers'],
  invoice_match_rate: ['Invoices matched', 'supplier_invoices', 'percentage', 'Share of submitted supplier invoices whose three-way match passed, or whose differences a person approved.', '/app/reports/finance?match=submitted'],
  invoices_awaiting_match: ['Invoices awaiting match', 'supplier_invoices', 'number', 'Submitted supplier invoices without a three-way match result yet.', '/app/reports/finance?match=pending'],
  invoices_with_exception: ['Match exceptions', 'supplier_invoices', 'number', 'Submitted supplier invoices whose three-way match found an exception.', '/app/reports/finance?match=exception'],
  sales_order_amount: ['Sales order amount', 'sales_orders', 'currency', 'Total of sales orders in the current range, without drafts and cancellations. No total is shown across currencies.', '/app/sales/orders'],
  order_fulfillment_rate: ['Orders shipped in full', 'sales_orders', 'percentage', 'Share of confirmed sales orders whose every line has shipped its ordered quantity.', '/app/sales/orders'],
  // Stock worth and pace (stock-health.mjs), on the inventory dashboard only.
  stock_value: ['Stock value', 'inventory_balances', 'currency', "On hand at each item's supplier price.", '/app/inventory'],
  stock_cover_days: ['Days of supply', 'inventory_balances', 'number', 'Stock value divided by the cost of what shipped a day in the last 13 weeks.', '/app/inventory/demand'],
  stock_unsold_value: ['Stock with no sales in 13 weeks', 'inventory_balances', 'currency', 'Value of the stock of items with no posted shipment in the last 13 weeks.', '/app/reports/inventory?stock=not_sold'],
  // Against each order's promised date (sales-promises.mjs), on the sales
  // dashboard when the workspace records those dates.
  shipped_on_time_rate: ['Shipped on time and in full', 'sales_orders', 'percentage', 'Share of orders promised in range whose every line had shipped in full by the promised date. Needs at least 5 orders.', '/app/sales/orders'],
  overdue_sales_order_count: ['Overdue sales orders', 'sales_orders', 'number', 'Confirmed orders past their promised date with something still to ship.', '/app/sales/orders?overdue=true&sort=promisedDate&direction=asc'],
  out_of_stock_sku: ['Out-of-stock SKUs', 'inventory_balances', 'number', 'SKUs with no available stock under the shared availability calculation.', '/app/reports/inventory?stock=out_of_stock'],
  negative_atp_sku: ['SKUs short after incoming', 'inventory_balances', 'number', 'SKUs whose available-to-promise quantity (available stock plus incoming purchase orders, less open demand) is below zero.', '/app/reports/inventory?stock=short_after_incoming'],
  // The inventory pages' "Below safety stock (on hand)" (shared/inventory-
  // stock-signals.mjs), not a mix of shelf and position statuses (design audit
  // L3-07, L6-06): the reorder list's "order now" is its own figure, "Items to
  // reorder", in Needs attention, as on Today.
  low_stock_sku: ['Below safety stock (on hand)', 'inventory_balances', 'number', 'SKUs whose stock on hand is under their safety stock, whether or not orders are coming, as the inventory warnings count them. Items to reorder by stock position are counted apart, as on the reorder list.', '/app/inventory/warnings?signal=below_safety'],
}

// A KPI's drill-through filter for the report's own detail rows: each value
// keeps the rows its KPI counts, so the rows shown are that KPI (design audit
// L6-05). stock applies to inventory rows, match to supplier invoices.
const STOCK_FILTERS = Object.freeze({
  out_of_stock: row => row.stockStatus === 'out_of_stock',
  short_for_sales: row => isInventoryRiskSku(row),
  short_after_incoming: row => row.availableToPromise !== null && row.availableToPromise !== undefined && row.availableToPromise < 0,
  // The other statuses of the stock status chart, and the bars of the charts
  // that value the stock.
  ...Object.fromEntries(['below_safety_stock', 'below_reorder_point', 'ok', 'unknown'].map(status => [status, row => row.stockStatus === status])),
  ...STOCK_HEALTH_FILTERS,
})
// submitted: every submitted invoice; the others, its three-way match outcome.
const MATCH_FILTERS = Object.freeze(['submitted', 'pending', 'matched', 'exception'])
export const REPORT_DRILL_FILTERS = Object.freeze({ stock: Object.freeze(Object.keys(STOCK_FILTERS)), match: MATCH_FILTERS })

// The overview has one figure per area (owner review, round 8): purchasing,
// sales, inventory and supplier invoices. Open purchase orders and SKUs short
// for sales orders are its Needs attention cards. Each figure opens its
// area's analytics tab rather than a record list.
const OVERVIEW_DRILLDOWNS = { purchase_order_amount: OVERVIEW_TABS.procurement, sales_order_amount: OVERVIEW_TABS.sales, low_stock_sku: OVERVIEW_TABS.inventory, invoice_amount: OVERVIEW_TABS.finance }
const drilldownOf = (id, subject) => (subject === 'overview' && OVERVIEW_DRILLDOWNS[id]) || metricDefinitions[id][4]

const dashboardMetrics = {
  overview: ['purchase_order_amount', 'sales_order_amount', 'low_stock_sku', 'invoice_amount'],
  procurement: ['purchase_order_amount', 'open_po_count', 'overdue_open_po_count', 'on_time_receipt_rate'],
  sales: ['sales_order_count', 'open_sales_demand', 'sales_order_amount', 'order_fulfillment_rate'],
  inventory: ['inventory_on_hand', 'inventory_risk_sku', 'out_of_stock_sku', 'negative_atp_sku'],
  finance: ['invoice_amount', 'invoice_match_rate', 'invoices_awaiting_match', 'invoices_with_exception'],
  suppliers: ['supplier_count', 'purchase_order_amount', 'active_supplier_count', 'on_time_receipt_rate'],
}

// The sales dashboard's figures when orders carry promised dates.
const SALES_PROMISE_METRICS = ['sales_order_amount', 'sales_order_count', 'shipped_on_time_rate', 'overdue_sales_order_count']
// The inventory dashboard's figures when stock can be valued.
const STOCK_HEALTH_METRICS = ['stock_value', 'stock_cover_days', 'stock_unsold_value', 'inventory_risk_sku']
const stockHealthMoney = (amount, health) => health
  ? { total: amount, currencyCode: health.currency, currencyLabel: currencyLabel(health.currency), currencies: [health.currency], currencyAggregationStatus: 'single_currency', currencyAmounts: [{ currencyCode: health.currency, currencyLabel: currencyLabel(health.currency), amount, recordCount: 1 }], limitations: [] }
  : { total: null, currencyCode: null, currencyLabel: null, currencies: [], currencyAggregationStatus: 'single_currency', currencyAmounts: [], limitations: [] }

// Detail rows per subject. An order's quantity is its lines' total only while
// they are one SKU in one unit (unit 'mixed' or 'multiple_skus' and no
// quantity otherwise); a sales order names a SKU only when it has one line.
function runtimeRows(context, inventory, timeZone) {
  // An inventory row names its item and unit; the SKU is its business ID.
  // The capped lists name it as before; the allocation's item units fill in
  // the SKUs past them.
  const units = new Map([...array(inventory.itemUnits), ...array(context.items), ...array(context.inventoryItems)].map(row => [text(row.sku || row.itemId || row.id), text(row.unit)]).filter(([sku, unit]) => sku && unit))
  const inventoryUnit = sku => units.get(sku) || ''
  const supplierOf = reportSupplierName(context)
  const purchaseQuantity = row => {
    const { total, unit } = oneItemTotal(array(row.lines).map(line => ({ ...purchaseOrderReportLine(line, row), sku: text(line.sku || line.itemId) })), 'ordered', { requireUnit: true })
    return { quantity: total, unit }
  }
  const salesQuantity = row => {
    const lines = salesOrderLines(row)
    const ordered = oneItemTotal(lines, 'ordered')
    return { sku: lines.length === 1 ? lines[0].sku : '', quantity: ordered.total, unit: ordered.unit, fulfilled: oneItemTotal(lines, 'fulfilled').total }
  }
  const sales = array(context.salesOrders).map(row => ({ id: text(row.salesOrderId || row.id), number: text(row.orderNumber), date: salesOrderDate(row, timeZone), customer: text(row.customerName || row.customerId), ...salesQuantity(row), status: text(inactiveSalesStatuses.includes(row.workflowStatus) ? row.workflowStatus : row.status || row.statusLabel), amount: amountOf(salesOrderReportAmount(row)), currency: currencyCode(row.currency) }))
  return {
    // number: what the order shows (PO-202611-0001); before numbering, its id.
    // A supplier is named as the supplier master names it now, so a renamed
    // supplier is one row (design audit L9-15); an order closed short counts
    // what was received of it (L9-07).
    purchase_orders: array(context.purchaseOrders).map(row => ({ id: text(row.id || row.po), number: text(row.number || row.orderNumber), date: purchaseOrderBusinessDate(row, timeZone), supplier: supplierOf(row), amount: array(row.lines).some(isPurchaseOrderLineClosed) || isClosedShortPurchaseOrder(row) ? purchaseOrderAgreedValue(row) : amountOf(row.totalAmount ?? row.amount), ...purchaseQuantity(row), status: text(row.status), isOpen: isOpenPurchaseOrder(row), currency: currencyCode(row.currency || row.lines?.[0]?.currency) })),
    // id opens the record; number is what people call it (SO-1042, AV-5512).
    sales_orders: sales,
    // The sales figures (counts, amounts, months, customers, status and
    // shipping) read these groups of orders, each with its number of orders
    // (count). From the database's totals over every order when the context
    // carries them (salesOrderGroups), else one group per order read.
    sales_order_groups: Array.isArray(context.salesOrderGroups)
      ? context.salesOrderGroups.map(row => ({ date: reportCalendarDay(row.date), customer: text(row.customer), currency: currencyCode(row.currency), status: text(row.status), count: Math.max(0, Math.floor(number(row.count))), amount: amountOf(row.amount), reserved: Boolean(row.reserved), shipped: Boolean(row.shipped), shippedInFull: Boolean(row.shippedInFull) })).filter(row => row.count > 0)
      : array(context.salesOrders).map((order, index) => ({ date: sales[index].date, customer: sales[index].customer, currency: sales[index].currency, status: sales[index].status, count: 1, amount: sales[index].amount, ...salesShipping(order) })),
    inventory_balances: inventory.availability.map(row => ({ id: row.sku, itemName: row.itemName === row.sku ? '' : row.itemName, unit: inventoryUnit(row.sku), quantity: row.onHand, reserved: row.reserved, available: row.available, shortage: row.shortage, availableToPromise: row.availableToPromise, stockStatus: row.stockStatus, status: row.riskLevel })),
    // match: the three-way match outcome of a submitted invoice (null before
    // it is submitted), for the drill-through filter; not a table column.
    supplier_invoices: array(context.supplierInvoices).map(row => ({ id: text(row.id || row.invoiceNumber), number: text(row.invoiceNumber), date: invoiceDate(row, timeZone), supplier: supplierOf(row), amount: amountOf(row.totalAmount ?? row.amount), status: text(row.status), currency: currencyCode(row.currency), match: committedInvoiceStatuses.has(text(row.status).toLowerCase()) ? invoiceMatchOutcome(row) : null })),
    // number: the supplier code the lists show; id stays for the link.
    suppliers: array(context.suppliers).map(row => ({ id: text(row.id || row.supplierCode), number: text(row.supplierCode), supplier: text(row.supplierName || row.name), status: text(row.status) })),
  }
}

// "open" is not a stored purchase order status, so an exact match returned no
// rows. For purchase orders, which carry isOpen, it means the shared open
// definition. Every other status, and every other subject, still matches exactly.
function statusMatches(row, status) {
  if (status === 'open' && Object.hasOwn(row, 'isOpen')) return row.isOpen === true
  return row.status === status
}

// A filter narrows only the subjects that carry its field: a supplier filter
// leaves sales orders and inventory alone, a customer filter leaves purchase
// orders alone. Status values belong to one subject, so a status filter (set
// from the purchase order status chart, for example) applies only to the
// dashboard's primary subject. A dated subject's record without a business
// date is outside every date range.
const subjectFilters = {
  purchase_orders: ['from', 'to', 'supplier', 'currency'], sales_orders: ['from', 'to', 'customer', 'currency'],
  supplier_invoices: ['from', 'to', 'supplier', 'currency', 'match'], inventory_balances: ['stock'], suppliers: ['supplier'],
  receipts: ['from', 'to', 'supplier', 'currency'],
}
// Groups of sales orders take the sales order filters.
const filterSubject = subject => subject === 'sales_order_groups' ? 'sales_orders' : subject
const applicableFilters = (subject, primaryKey) => [...subjectFilters[filterSubject(subject)], ...(filterSubject(subject) === primaryKey ? ['status'] : [])]

function filtered(rows, query, filters, stockFacts = null) {
  const applies = key => query[key] && filters.includes(key)
  return rows.filter(row => (!applies('stock') || STOCK_FILTERS[query.stock](row, stockFacts)) && (!applies('match') || (Boolean(row.match) && (query.match === 'submitted' || row.match === query.match))) && (!applies('from') || (row.date && row.date >= query.from)) && (!applies('to') || (row.date && row.date <= query.to)) && (!applies('supplier') || row.supplier === query.supplier) && (!applies('customer') || row.customer === query.customer) && (!applies('currency') || row.currency === query.currency) && (!applies('status') || statusMatches(row, query.status)))
}

function value(id, all, inventory, facts) {
  if (id === 'sales_order_count') return totalWeight(all.sales_order_groups)
  if (id === 'open_sales_demand') return facts.salesDemandTotal.total
  if (id === 'open_po_count') return all.purchase_orders.filter(row => row.isOpen).length
  if (id === 'inventory_on_hand') return facts.inventoryOnHand.total
  if (id === 'inventory_risk_sku') return all.inventory_balances.filter(isInventoryRiskSku).length
  if (id === 'supplier_count') return all.suppliers.length
  if (id === 'overdue_open_po_count') return facts.overdueOpenPurchaseOrders
  if (id === 'on_time_receipt_rate') return facts.onTimeReceiptRate
  if (id === 'active_supplier_count') return facts.activeSuppliers
  if (id === 'invoice_match_rate') return facts.invoiceMatchRate
  if (id === 'invoices_awaiting_match') return facts.invoicesAwaitingMatch
  if (id === 'invoices_with_exception') return facts.invoicesWithException
  if (id === 'order_fulfillment_rate') return facts.orderFulfillmentRate
  if (id === 'shipped_on_time_rate') return facts.salesPromises?.rate ?? null
  if (id === 'overdue_sales_order_count') return facts.salesPromises?.overdue ?? null
  if (id === 'out_of_stock_sku') return all.inventory_balances.filter(STOCK_FILTERS.out_of_stock).length
  if (id === 'negative_atp_sku') return all.inventory_balances.filter(STOCK_FILTERS.short_after_incoming).length
  if (id === 'low_stock_sku') return facts.stockSignals.belowSafetyOnHand
  if (id === 'stock_cover_days') return facts.stockHealth?.coverDays ?? null
  return 0
}

// The monthly series behind a KPI's sparkline: committed amounts while they
// total in one currency, or counts. Undated records are left out, and so is a
// month the range or today cuts short (partial), which would read as a fall;
// a series needs two months to show a direction.
const trendSubjects = { purchase_order_amount: 'purchase_orders', invoice_amount: 'supplier_invoices', sales_order_amount: 'sales_order_groups', sales_order_count: 'sales_order_groups' }
function metricTrend(id, all, money, partial = new Map()) {
  const subject = trendSubjects[id]
  const counting = id === 'sales_order_count'
  if (!subject || (!counting && money?.total === null)) return null
  const months = new Map()
  for (const row of counting ? all[subject] : all[subject].filter(committed[subject])) {
    if (!row.date || partial.has(row.date.slice(0, 7))) continue
    const period = row.date.slice(0, 7)
    months.set(period, Math.round(((months.get(period) || 0) + (counting ? weight(row) : row.amount)) * 10000) / 10000)
  }
  const trend = [...months].sort(([a], [b]) => a.localeCompare(b)).map(([period, value]) => ({ period, value }))
  return trend.length > 1 ? trend : null
}

// Money is grouped by currency and never added across currencies. A missing
// or invalid currency code is a group of its own and blocks the total, because
// nothing says which currency those amounts are in. Each money metric calls
// this with its own rows, so a metric is never labelled with the currency of
// a different subject.
function currencySummary(rows, query) {
  const groups = new Map()
  for (const row of rows) { if (!groups.has(row.currency)) groups.set(row.currency, []); groups.get(row.currency).push(row) }
  const known = [...groups.keys()].filter(Boolean).sort()
  const unknown = groups.has('')
  const status = query.currency ? 'filtered_currency' : !rows.length ? 'no_currency_data' : known.length > 1 ? 'multi_currency_unconverted' : unknown ? 'currency_unknown' : 'single_currency'
  const code = query.currency || (status === 'single_currency' ? known[0] : null)
  const codes = query.currency ? [query.currency] : [...known, ...(unknown ? [''] : [])]
  return {
    currencyCode: code,
    currencyLabel: status === 'multi_currency_unconverted' ? REPORT_STATE_LABELS.multiCurrency : status === 'no_currency_data' ? REPORT_STATE_LABELS.noCurrencyData : status === 'currency_unknown' ? unknownCurrencyLabel : currencyLabel(code),
    currencies: query.currency ? [query.currency] : known,
    currencyAggregationStatus: status,
    currencyAmounts: codes.map(group => ({ currencyCode: group || null, currencyLabel: group ? currencyLabel(group) : unknownCurrencyLabel, amount: knownTotal(groups.get(group) || []), recordCount: totalWeight(groups.get(group) || []) })),
    total: ['single_currency', 'filtered_currency', 'no_currency_data'].includes(status) ? knownTotal(rows) : null,
    limitations: [...(status === 'multi_currency_unconverted' ? ['multi_currency_unconverted'] : []), ...(unknown ? ['currency_missing_or_invalid'] : []), ...(rows.some(row => row.amount === null) ? ['amount_missing'] : [])],
  }
}

// A figure over records the reader cannot read, or an amount the reader
// cannot see, is restricted: no value, never 0.
const RESTRICTED_FIGURE_SUBJECTS = { on_time_receipt_rate: ['purchase_orders', 'receipts'], active_supplier_count: ['purchase_orders'], overdue_open_po_count: ['purchase_orders'], invoice_match_rate: ['supplier_invoices'], invoices_awaiting_match: ['supplier_invoices'], invoices_with_exception: ['supplier_invoices'], order_fulfillment_rate: ['sales_orders'], shipped_on_time_rate: ['sales_orders'], overdue_sales_order_count: ['sales_orders'] }
function restrictedMetric(base, reason) {
  const currency = base.unit === 'currency' ? { currencyAmounts: (base.currencyAmounts || []).map(group => ({ ...group, amount: null })) } : {}
  return { ...base, ...currency, value: null, currentValue: null, dataStatus: 'restricted', limitations: [reason], comparisonLabel: 'Restricted', trend: null }
}

function metric(id, all, inventory, query, primaryKey, facts, restriction = {}, partial) {
  const built = unrestrictedMetric(id, all, inventory, query, primaryKey, facts, partial)
  const subjects = [built.subject, ...(RESTRICTED_FIGURE_SUBJECTS[id] || [])]
  if (subjects.some(subject => restriction.subjects?.has(subject))) return restrictedMetric(built, 'subject_restricted')
  if (built.unit === 'currency' && restriction.amounts?.[built.subject]) return restrictedMetric(built, 'amount_restricted')
  return built
}

function unrestrictedMetric(id, all, inventory, query, primaryKey, facts, partial) {
  const [label, subject, unit, description] = metricDefinitions[id]
  const drilldownPath = drilldownOf(id, query.subject)
  const money = id === 'stock_value' ? stockHealthMoney(facts.stockHealth?.value ?? null, facts.stockHealth) : id === 'stock_unsold_value' ? stockHealthMoney(facts.stockHealth?.unsoldValue ?? null, facts.stockHealth) : unit === 'currency' ? currencySummary(all[moneySubject(subject)].filter(committed[moneySubject(subject)]), query) : null
  const currentValue = money ? money.total : value(id, all, inventory, facts)
  const unconverted = money?.currencyAggregationStatus === 'multi_currency_unconverted'
  // A quantity KPI totals one SKU in one unit and names that unit.
  const demand = id === 'open_sales_demand' ? facts.salesDemandTotal : id === 'inventory_on_hand' ? facts.inventoryOnHand : null
  // Fewer deliveries than the scorecard's minimum sample give no on-time rate,
  // and neither does a receipt list that was not loaded in full.
  const smallSample = id === 'on_time_receipt_rate' && currentValue === null && facts.onTimeDeliveries > 0
  const fewOrders = id === 'shipped_on_time_rate' && currentValue === null && facts.salesPromises?.total > 0
  const receiptsCut = id === 'on_time_receipt_rate' && facts.onTimeWithheld === 'truncated'
  const periodTooLong = id === 'on_time_receipt_rate' && facts.onTimeWithheld === 'period_too_long'
  // Stock that does not sell lasts no number of days: nothing is missing.
  const noRecentSales = id === 'stock_cover_days' && currentValue === null && facts.stockHealth?.value > 0
  const incomplete = noRecentSales ? false : money ? currentValue === null : (['inventory_on_hand', 'open_sales_demand', 'stock_cover_days'].includes(id) && currentValue === null) || smallSample || fewOrders || receiptsCut || periodTooLong
  // A rate with nothing to divide by has no records, not a rate of zero.
  const dataStatus = incomplete ? 'incomplete' : id === 'inventory_on_hand' && !inventory.availability.length ? 'empty' : noRecentSales || (unit === 'percentage' && currentValue === null) ? 'no_records' : 'complete'
  const limitations = money ? money.limitations : demand ? (demand.limitation ? [demand.limitation] : []) : receiptsCut ? ['receipts_truncated'] : periodTooLong ? ['period_too_long'] : smallSample ? ['insufficient_sample'] : fewOrders ? ['insufficient_orders'] : noRecentSales ? ['no_recent_sales'] : []
  const currency = money ? { currencyCode: money.currencyCode, currencyLabel: money.currencyLabel, currencies: money.currencies, currencyAggregationStatus: money.currencyAggregationStatus, currencyAmounts: money.currencyAmounts } : {}
  // Below safety stock carries how many of those SKUs open orders cover (W-03).
  const detail = id === 'low_stock_sku' ? { detail: { coveredByOpenOrders: facts.stockSignals?.coveredByOpenOrders ?? null } } : {}
  return { ...detail, id, label, subject, unit, format: unit, aggregation: description, numerator: description, denominator: null, dateField: 'date', applicableFilters: applicableFilters(subject, primaryKey), drilldownPath, emptyValue: 0, version: '3.0.0-runtime', description, value: currentValue, currentValue, dataStatus, limitations, ...currency, ...(demand ? { quantityUnit: demand.unit } : id === 'stock_cover_days' ? { quantityUnit: 'days' } : {}), comparisonValue: null, comparisonDelta: null, comparisonRate: null, comparisonDirection: 'flat', comparisonLabel: unconverted ? REPORT_STATE_LABELS.multiCurrency : incomplete ? REPORT_STATE_LABELS.insufficientData : REPORT_STATE_LABELS.notCompared, comparisonUnit: unit, calculationLabel: description, trend: metricTrend(id, all, money, partial), generatedAt: new Date().toISOString() }
}

// Period comparison (docs/report-collaboration-design.md §5.1): a figure over
// the range beside the same figure over the period of the same length just
// before it, both computed by buildRuntimeGovernedReport, so both sides count
// alike. Only flow figures are compared. A state as of today (open, overdue,
// in stock, awaiting match, shipped in full) would read today's state for the
// earlier period too, and master record counts have no period.
export const COMPARABLE_METRICS = new Set(['purchase_order_amount', 'sales_order_amount', 'sales_order_count', 'invoice_amount', 'on_time_receipt_rate', 'active_supplier_count', 'shipped_on_time_rate'])
const isCalendarDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value)
export function previousPeriod(from, to) {
  if (!isCalendarDay(from) || !isCalendarDay(to) || from > to) return null
  const before = addDays(from, -1)
  return { from: addDays(before, -daysBetween(from, to)), to: before }
}
// No comparison when the earlier period has no records for the figure or no
// figure (a rate under its minimum sample), or when the two amounts are not
// in one currency.
function compareKpi(current, earlier, range) {
  if (!COMPARABLE_METRICS.has(current.id)) return current
  const none = { ...current, comparisonLabel: 'No figure for the previous period', comparisonRange: range }
  if (!earlier || current.dataStatus !== 'complete' || earlier.dataStatus !== 'complete' || current.currentValue === null || earlier.currentValue === null) return none
  if (current.unit === 'currency' && (!current.currencyCode || current.currencyCode !== earlier.currencyCode || !(earlier.currencyAmounts || []).some(group => group.recordCount > 0))) return none
  if (current.unit === 'number' && earlier.currentValue === 0) return none
  const points = current.unit === 'percentage'
  const delta = round4(current.currentValue - earlier.currentValue)
  return { ...current, comparisonValue: earlier.currentValue, comparisonDelta: delta, comparisonRate: points ? null : round4(delta / Math.abs(earlier.currentValue) * 100), comparisonDirection: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat', comparisonLabel: REPORT_STATE_LABELS.previousPeriod, comparisonUnit: points ? 'percentage_points' : current.unit, comparisonRange: range }
}

// Notes about inventory data belong on the dashboards that show inventory
// figures (inventory and the overview); the warehouse and bin notes only on
// the inventory dashboard, the one that would show stock by location.
const INVENTORY_DASHBOARD_NOTES = new Set(['warehouse_runtime_not_connected', 'bin_runtime_not_connected'])
const inventoryNote = code => /^(inventory_|on_hand_|reserved_|sales_reservation_|sales_demand_quantity_missing|open_po_remaining_|po_line_unit_)/.test(code)
// "No invoices" belongs on the invoice dashboard and "no receipts" on the
// dashboards that measure receiving; elsewhere they said nothing about the
// figures shown.
const SUBJECT_NOTES = { invoice_runtime_has_no_records: ['finance'], receipt_runtime_has_no_records: ['procurement', 'suppliers'] }
const noteApplies = (code, subject) => SUBJECT_NOTES[code] ? SUBJECT_NOTES[code].includes(subject) : INVENTORY_DASHBOARD_NOTES.has(code) ? subject === 'inventory' : inventoryNote(code) ? ['inventory', 'overview'].includes(subject) : true

// The subjects each dashboard's figures read. A subject cut off at the read
// limit is named only on the dashboards it changes: customers and the other
// document lists change none (filter lists also take the names on orders).
// The overview reads no receipts since its figures are one per area (round 8).
const DASHBOARD_TRUNCATION_SUBJECTS = {
  overview: ['purchase_orders', 'supplier_invoices', 'sales_orders', 'inventory_items', 'items'],
  procurement: ['purchase_orders', 'receipts', 'supplier_invoices'],
  sales: ['sales_orders'],
  inventory: ['inventory_items', 'items', 'purchase_orders', 'sales_orders'],
  finance: ['supplier_invoices'],
  suppliers: ['suppliers', 'purchase_orders', 'receipts', 'supplier_invoices'],
}
// The subjects a dashboard reads only for its stock figures (stock, available,
// in transit, the stock signals), which the allocation model builds. When the
// allocation read its inputs over every record (allocationInputs, design
// audit C1), those subjects are named from that read's own cuts, as on the
// reorder list and Today (allocationTruncatedSubjects), not from the read
// context's capped lists. The overview's purchase order, invoice and sales
// figures, its open and unfulfilled order cards and its table still count the
// capped lists, so they keep naming them.
const STOCK_ONLY_SUBJECTS = {
  overview: ['inventory_items', 'items'],
  inventory: ['inventory_items', 'items', 'purchase_orders', 'sales_orders'],
}
// Sales orders are read newest first, up to a limit. Their figures are still
// whole when the context carries the database's totals over every order
// (salesOrderGroups) and every order with open demand was read
// (openDemandComplete): the overview and inventory then need no note, nor
// does the sales dashboard when its table's orders were read for it
// (salesOrderDetails). Otherwise it says that the figures count every order
// (figuresComplete, with their number, total) and what does not:
// the table (listComplete false) or open demand (openDemandComplete false).
// allocationSource is the context the allocation model was built from.
function dashboardTruncation(context, subject, allOrders, allocationSource = context) {
  const groupsComplete = Array.isArray(context.salesOrderGroups)
  const fromAllocation = Boolean(allocationSource?.allocationInputs) && Object.hasOwn(STOCK_ONLY_SUBJECTS, subject)
  const stockOnly = fromAllocation ? STOCK_ONLY_SUBJECTS[subject] : []
  const listed = array(context.truncatedSubjects)
    .filter(entry => text(entry?.subject) && Number.isFinite(Number(entry?.limit)) && DASHBOARD_TRUNCATION_SUBJECTS[subject].includes(text(entry.subject)) && !stockOnly.includes(text(entry.subject)))
    .flatMap(entry => {
      const base = { subject: text(entry.subject), limit: Number(entry.limit) }
      if (base.subject !== 'sales_orders') return [base]
      const openDemandComplete = entry.openDemandComplete === true
      if (subject === 'inventory') return openDemandComplete ? [] : [base]
      if (subject === 'overview') return groupsComplete && openDemandComplete ? [] : [base]
      if (!groupsComplete) return [base]
      const listComplete = Array.isArray(context.salesOrderDetails) && context.salesOrderDetailsWhole !== false
      return listComplete && openDemandComplete ? [] : [{ ...base, figuresComplete: true, openDemandComplete, listComplete, total: allOrders }]
    })
  // A subject named for a capped list is named once, at that list's limit.
  const stock = fromAllocation
    ? allocationTruncatedSubjects(allocationSource)
      .filter(entry => Number.isFinite(Number(entry?.limit)) && !listed.some(row => row.subject === text(entry.subject)))
      .map(entry => ({ subject: text(entry.subject), limit: Number(entry.limit) }))
    : []
  return [...listed, ...stock]
}

// The rows a detail table lists: dated documents newest first by their
// business date (undated last), so the first page shows the latest orders
// whatever was edited last. Documents of one day keep the order they were
// read in (the sort is stable).
const DATED_SUBJECTS = new Set(['purchase_orders', 'sales_orders', 'supplier_invoices'])
const byBusinessDate = (a, b) => Number(Boolean(b.date)) - Number(Boolean(a.date)) || String(b.date || '').localeCompare(String(a.date || ''))

// options.now and options.timeZone set the workspace's "today" for overdue
// counts; the route passes the tenant timezone.
// options.allocationContext, when the context was scoped to a reader, is the
// unscoped context: each SKU's reserved and available quantity counts every
// sales order, whether or not the reader can read sales orders.
// The overview's stock figures: the inventory pages' two signals over the
// report's stock rows and the reorder list (shared/inventory-stock-signals.mjs).
// needsReplenishment is the reorder list's "order now", as Today and the list
// count it; belowSafetyOnHand the shelf under its safety stock, and
// coveredByOpenOrders those of them open orders cover (design audit L3-07,
// L6-06, W-03). A reader the reorder list cannot judge has no position: the
// two position figures are null.
function overviewStockSignals(inventory, reorder) {
  const reorderList = reorder && Array.isArray(reorder.rows) ? reorder : null
  const balances = inventory.availability.map(row => ({ sku: row.sku, availableQuantity: row.available, safetyStock: row.safetyStock, reorderPoint: row.reorderPoint }))
  const counts = stockSignalCounts(inventoryStockSignals({ balances, reorderList }))
  return {
    needsReplenishment: Number.isInteger(reorder?.orderNow) ? reorder.orderNow : null,
    belowSafetyOnHand: counts.belowSafetyOnHand,
    coveredByOpenOrders: reorderList ? counts.coveredByOpenOrders : null,
  }
}

const reportQuery = (input) => ({ subject: dashboardMetrics[input.subject] ? input.subject : 'overview', from: text(input.filters?.from || ''), to: text(input.filters?.to || ''), supplier: text(input.filters?.supplier || ''), customer: text(input.filters?.customer || ''), currency: currencyCode(input.filters?.currency), status: text(input.filters?.status || ''), stock: REPORT_DRILL_FILTERS.stock.includes(text(input.filters?.stock)) ? text(input.filters?.stock) : '', match: REPORT_DRILL_FILTERS.match.includes(text(input.filters?.match)) ? text(input.filters?.match) : '', limit: Math.max(1, Math.min(200, number(input.limit || 50))) })

// The sales orders a sales report's table lists, from the database's totals
// (salesOrderGroups, each naming its orders): the newest by business date
// under the report's filters, or every one for a download.
export function reportSalesOrderIds(salesOrderGroups, input = {}, { everyRow = false } = {}) {
  const query = reportQuery(input)
  const groups = array(salesOrderGroups).map(row => ({ date: reportCalendarDay(row.date), customer: text(row.customer), currency: currencyCode(row.currency), status: text(row.status), orderIds: array(row.orderIds) }))
  const ids = filtered(groups, query, applicableFilters('sales_order_groups', 'sales_orders')).sort(byBusinessDate).flatMap(row => row.orderIds)
  return everyRow ? ids : ids.slice(0, query.limit)
}

export function buildRuntimeGovernedReport(context, input = {}, options = {}) {
  const restriction = { subjects: new Set(array(context.restrictedSubjects)), amounts: context.restrictedAmounts || {} }
  const allocationSource = options.allocationContext && !restriction.subjects.has('inventory_balances') ? options.allocationContext : context
  const inventory = buildRuntimeInventoryAllocation(allocationSource)
  // The recorded unit of every item the allocation read, for the stock rows
  // past the capped item and inventory lists.
  inventory.itemUnits = array(allocationSource.allocationInputs?.itemUnits)
  inventory.units = inventoryUnits(context, allocationSource.allocationInputs)
  if (inventory.units.length > 1) inventory.dataLimitations.push('inventory_units_mixed')
  const query = reportQuery(input)
  const timeZone = options.timeZone || DEFAULT_TENANT_TIMEZONE
  const today = tenantCalendarDay(options.now instanceof Date && Number.isFinite(options.now.getTime()) ? options.now : new Date(), timeZone)
  // The supplier dashboard shares its page with the supplier scorecard, so it
  // takes the scorecard's period (the 90 days to today by default) and grace
  // days: one page, one on-time figure.
  if (query.subject === 'suppliers') {
    query.to ||= today
    query.from ||= addDays(query.to, -(SUPPLIER_SCORECARD_RULES.periodDays - 1))
  }
  const grace = Number(text(input.filters?.graceDays))
  query.graceDays = Number.isInteger(grace) && grace >= 0 && grace <= SUPPLIER_SCORECARD_RULES.maxGraceDays ? grace : SUPPLIER_SCORECARD_RULES.graceDays
  const source = runtimeRows(context, inventory, timeZone)
  const primaryKey = query.subject === 'sales' ? 'sales_orders' : query.subject === 'inventory' ? 'inventory_balances' : query.subject === 'finance' ? 'supplier_invoices' : query.subject === 'suppliers' ? 'suppliers' : 'purchase_orders'
  const all = Object.fromEntries(Object.entries(source).map(([key, value]) => [key, filtered(value, query, applicableFilters(key, primaryKey), options.stockFacts)]))
  // A stock filter narrows the KPIs and the charts to the same items. With none
  // of them on hand there is no value to chart, and the KPIs say so.
  const allStockHealth = query.subject === 'inventory' ? summarizeStockHealth(source.inventory_balances, options.stockFacts) : null
  const stockHealth = allStockHealth && query.stock ? summarizeStockHealth(all.inventory_balances, options.stockFacts, { chosen: true }) : allStockHealth
  const shownStockHealth = stockHealth?.value ? stockHealth : null
  // The promised-date counts carry no status, so one chosen on the sales
  // dashboard narrows them by the orders that have it.
  const ordersWithStatus = query.subject === 'sales' && query.status
    ? new Set((Array.isArray(context.salesOrderGroups) ? context.salesOrderGroups : source.sales_orders).filter(row => statusMatches(row, query.status)).flatMap(row => row.orderIds || [row.id]))
    : null
  const salesPromises = ['sales', 'overview'].includes(query.subject) && !restriction.subjects.has('sales_orders') ? summarizeSalesPromises(options.salesPromises, query, ordersWithStatus) : null
  const metricIds = array(input.measures).filter(id => metricDefinitions[id]).length ? input.measures.filter(id => metricDefinitions[id]) : stockHealth ? STOCK_HEALTH_METRICS : salesPromises && query.subject === 'sales' ? SALES_PROMISE_METRICS : dashboardMetrics[query.subject]
  const currencySubject = query.subject === 'sales' ? 'sales_order_groups' : query.subject === 'finance' ? 'supplier_invoices' : ['overview', 'procurement', 'suppliers'].includes(query.subject) ? 'purchase_orders' : null
  const unscopedMoney = stockHealth ? stockHealthMoney(stockHealth.value, stockHealth) : currencySummary(currencySubject ? all[currencySubject].filter(committed[currencySubject]) : [], query)
  const scopeMoney = currencySubject && restriction.amounts[filterSubject(currencySubject)] ? { ...unscopedMoney, total: null, currencyAmounts: unscopedMoney.currencyAmounts.map(group => ({ ...group, amount: null })), limitations: ['amount_restricted'] } : unscopedMoney
  const aggregationStatus = scopeMoney.currencyAggregationStatus
  // The sales table lists the orders read for it (salesOrderDetails, the ones
  // reportSalesOrderIds names) when the context's list stops at the latest.
  const tableRows = primaryKey === 'sales_orders' && Array.isArray(context.salesOrderDetails)
    ? filtered(runtimeRows({ ...context, salesOrders: context.salesOrderDetails, salesOrderGroups: [], purchaseOrders: [], supplierInvoices: [] }, inventory, timeZone).sales_orders, query, applicableFilters('sales_orders', primaryKey))
    : all[primaryKey]
  const listed = DATED_SUBJECTS.has(primaryKey) ? [...tableRows].sort(byBusinessDate) : tableRows
  const details = listed.slice(0, query.limit)
  // Months the range or today cuts short: drawn as such, left out of sparklines.
  const partial = partialMonths({ today, from: query.from, to: query.to })
  // Receipts follow their purchase order's filters other than the date range.
  const purchaseOrderIdsAnyDate = new Set(filtered(source.purchase_orders, { ...query, from: '', to: '' }, applicableFilters('purchase_orders', primaryKey)).map(row => row.id))
  // Sales demand per order line in scope, on the line's own SKU and unit.
  const salesInScope = new Map(all.sales_orders.map(row => [row.id, row]))
  const salesDemand = array(context.salesOrders).flatMap(order => {
    const row = salesInScope.get(text(order.salesOrderId || order.id))
    return row ? salesOrderLines(order).map(line => ({ ...line, orderId: row.id, active: !inactiveSalesStatuses.includes(row.status) })) : []
  })
  // On time is not measured from receipts the reader cannot see, nor from a
  // partial receipt list, where a line whose receipt was not loaded would
  // count as late. options.warehouseIds limits receipts to the reader's
  // warehouses, as on the supplier scorecard.
  // Nor, on the supplier page, over a range longer than the scorecard beside
  // it accepts: the table could not show the figure to match.
  const periodTooLong = query.subject === 'suppliers' && /^\d{4}-\d{2}-\d{2}$/.test(query.from) && /^\d{4}-\d{2}-\d{2}$/.test(query.to) && daysBetween(query.from, query.to) + 1 > SUPPLIER_SCORECARD_RULES.maxPeriodDays
  const onTimeWithheld = restriction.subjects.has('receipts') || restriction.subjects.has('purchase_orders') ? 'restricted' : array(context.truncatedSubjects).some(entry => entry?.subject === 'receipts') ? 'truncated' : periodTooLong ? 'period_too_long' : null
  // On the supplier page the on-time figures measure the scorecard's lines,
  // and the scorecard has no currency filter: a currency has no bearing on
  // delivery, so those figures count orders in every currency.
  const promisePurchaseOrderIds = query.subject === 'suppliers' && query.currency ? new Set(filtered(source.purchase_orders, { ...query, from: '', to: '', currency: '' }, applicableFilters('purchase_orders', primaryKey)).map(row => row.id)) : null
  const promiseOptions = { graceDays: query.graceDays, warehouseIds: Array.isArray(options.warehouseIds) ? options.warehouseIds : null, purchaseOrderIds: promisePurchaseOrderIds }
  const stockSignals = overviewStockSignals(inventory, options.reorder)
  const facts = { ...buildDashboardFacts({ context, all, query, purchaseOrderIdsAnyDate, today, timeZone, salesDemand, onTimeWithheld, promiseOptions }), salesDemandTotal: salesDemandTotal(salesDemand), inventoryOnHand: inventoryOnHandTotal(all.inventory_balances, inventory.units), stockSignals, stockHealth, salesPromises }
  const visuals = options.kpisOnly ? [] : buildDashboardVisuals({ subject: query.subject, context, all, query, purchaseOrderIdsAnyDate, restrictedAmounts: restriction.amounts, restrictedSubjects: restriction.subjects, today, timeZone, salesDemand, onTimeWithheld, promiseOptions, partial, stockHealth: shownStockHealth, salesPromises })
  const inventoryLabels = primaryKey === 'inventory_balances' ? { id: 'SKU', itemName: '物料名称', status: 'Risk' } : primaryKey === 'suppliers' ? { number: '供应商编号' } : {}
  const repeatsId = key => key === 'number' && details.every(row => !text(row.number) || text(row.number) === text(row.id))
  const columns = [...new Set(details.flatMap(row => Object.keys(row)))].filter(key => !repeatsId(key) && key !== 'match').map(key => ({ key, label: inventoryLabels[key] || ({ id: '业务编号', number: '单据号', date: '业务日期', supplier: '供应商', customer: '客户', amount: '金额', quantity: '数量', unit: '单位', fulfilled: '已履约', reserved: 'Reserved quantity', status: '状态', currency: '币种', sku: 'SKU', available: '可用量', shortage: 'Short now', availableToPromise: 'Available to promise', stockStatus: '库存状态', isOpen: '未结' })[key] || key, type: ['amount'].includes(key) ? 'currency' : key === 'isOpen' ? 'boolean' : ['quantity', 'fulfilled', 'available', 'shortage', 'availableToPromise'].includes(key) ? 'number' : key === 'date' ? 'date' : key === 'id' ? 'business_link' : 'text', subject: primaryKey }))
  // input.comparison 'previous_period' sets the comparison; options.kpisOnly
  // marks the inner run for the earlier period, which needs only its KPIs.
  const comparisonRange = input.comparison === 'previous_period' && !options.kpisOnly ? previousPeriod(query.from, query.to) : null
  const earlier = comparisonRange ? buildRuntimeGovernedReport(context, { ...input, comparison: 'none', measures: metricIds, filters: { ...(input.filters || {}), from: comparisonRange.from, to: comparisonRange.to } }, { ...options, kpisOnly: true }).kpis : []
  const kpis = metricIds.map(id => metric(id, all, inventory, query, primaryKey, facts, restriction, partial)).map(item => comparisonRange ? compareKpi(item, earlier.find(entry => entry.id === item.id), comparisonRange) : item)
  const moneyLimitations = ['multi_currency_unconverted', 'currency_missing_or_invalid', 'amount_missing', 'amount_restricted', 'subject_restricted']
  const importedHistory = currencySubject === 'purchase_orders' ? new Set(array(context.purchaseOrders).filter(isImportedOrderHistory).map(row => text(row.id || row.po))) : new Set()
  const limitations = [...new Set([...(all.purchase_orders.some(row => importedHistory.has(row.id)) ? ['order_history_included'] : []), ...array(context.dataLimitations), ...inventory.dataLimitations, ...(stockHealth?.withoutPrice ? ['inventory_price_missing'] : []), ...(inventory.availability.length && inventory.availability.some(row => row.onHand === null) ? ['inventory_on_hand_incomplete'] : []), ...scopeMoney.limitations, ...kpis.flatMap(item => item.limitations.filter(code => moneyLimitations.includes(code)))])].filter(code => noteApplies(code, query.subject))
  const distinct = values => [...new Set(values.map(text).filter(Boolean))]
  // A sales dashboard counts every order its groups cover, not only the
  // orders read for the table.
  const totalRecords = primaryKey === 'sales_orders' ? totalWeight(all.sales_order_groups) : all[primaryKey].length
  // What the figures were read from, by source (design audit L7-28: the line
  // counted purchase orders only, beside sales figures from thousands of
  // sales orders). Each dashboard names the sources its figures read.
  const DASHBOARD_SOURCES = { overview: ['purchase_orders', 'sales_orders', 'supplier_invoices', 'inventory_balances'], procurement: ['purchase_orders'], sales: ['sales_orders'], inventory: ['inventory_balances'], finance: ['supplier_invoices'], suppliers: ['suppliers', 'purchase_orders'] }
  const recordCounts = Object.fromEntries((DASHBOARD_SOURCES[query.subject] || []).filter(subject => !restriction.subjects.has(subject)).map(subject => [subject, subject === 'sales_orders' ? totalWeight(all.sales_order_groups) : all[subject].length]))
  const dataScope = { label: REPORT_STATE_LABELS.scope, company: null, currencyCode: scopeMoney.currencyCode, currencyLabel: scopeMoney.currencyLabel, currencies: scopeMoney.currencies, currencyAggregationStatus: aggregationStatus, currencyAmounts: scopeMoney.currencyAmounts, fxConverted: false, from: query.from, to: query.to, activeFilterCount: ['from', 'to', 'supplier', 'customer', 'currency', 'status'].filter(key => ['from', 'to'].includes(key) ? text(input.filters?.[key]) : query[key]).length, sourceLabel: REPORT_STATE_LABELS.source, completenessLabel: totalRecords ? REPORT_STATE_LABELS.recordsLoaded : REPORT_STATE_LABELS.noRecords, recordCounts, filterOptions: { companies: [], suppliers: distinct([...array(context.suppliers).map(row => row.supplierName || row.name), ...source.purchase_orders.map(row => row.supplier)]), customers: distinct([...array(context.customers).map(row => row.name || row.customerName), ...source.sales_order_groups.map(row => row.customer)]), warehouses: distinct(array(context.warehouses).map(row => row.name || row.warehouseName)), categories: distinct(array(context.items).map(row => row.category || row.categoryName)), currencies: distinct([...source.purchase_orders, ...source.sales_order_groups, ...source.supplier_invoices].map(row => row.currency)) } }
  const overview = query.subject === 'overview' && !options.kpisOnly ? buildBusinessOverview(all, { salesDemand, reorder: options.reorder || null, restrictedSubjects: restriction.subjects }) : null
  // Subjects the read context could not load in full whose cut changes this
  // dashboard's figures; totals over them may be low.
  const truncatedSubjects = dashboardTruncation(context, query.subject, totalWeight(source.sales_order_groups), allocationSource)
  return { query, generatedAt: new Date().toISOString(), dataScope, truncatedSubjects, ...(query.subject === 'overview' && !restriction.subjects.has('inventory_balances') ? { stockSignals } : {}), restrictedSubjects: [...restriction.subjects], restrictedAmounts: Object.keys(restriction.amounts).filter(key => restriction.amounts[key]), kpis, charts: overview ? [...visuals, ...overview.charts] : visuals, attention: overview?.attention || [], totalRecords, rankings: [], details, columnDefinitions: columns, warnings: limitations, limitations, drilldowns: metricIds.map(id => ({ metricId: id, path: drilldownOf(id, query.subject) })), exportRows: listed, metricDefinitions: kpis }
}

export function getRuntimeReportCatalog() {
  const subjects = {
    purchase_orders: ['采购订单', '/app/procurement/orders'], sales_orders: ['销售订单', '/app/sales/orders'],
    inventory_balances: ['库存余额', '/app/inventory'], supplier_invoices: ['采购发票', '/app/procurement/bills'],
    suppliers: ['供应商', '/app/master-data/suppliers'], purchase_requests: ['采购申请', '/app/procurement/requests'],
    rfqs: ['询报价', '/app/procurement/rfq'], receiving: ['收货', '/app/procurement/receiving'],
  }
  const fieldDefinitions = [
    { key: 'id', label: '业务编号', type: 'business_link' }, { key: 'date', label: '业务日期', type: 'date' },
    { key: 'supplier', label: '供应商', type: 'business_link' }, { key: 'customer', label: '客户', type: 'business_link' },
    { key: 'sku', label: 'SKU', type: 'business_link' }, { key: 'amount', label: '金额', type: 'currency' },
    { key: 'quantity', label: '数量', type: 'number' }, { key: 'status', label: '状态', type: 'enum' },
  ]
  const fields = Object.fromEntries(Object.keys(subjects).map(id => [id, fieldDefinitions]))
  return { subjects: Object.entries(subjects).map(([id, [label, detailRoute]]) => ({ id, label, detailRoute, fields: fieldDefinitions.map(field => field.key) })), fields, metrics: Object.keys(metricDefinitions).map(id => ({ id, label: metricDefinitions[id][0], subject: metricDefinitions[id][1], unit: metricDefinitions[id][2] })), templates: dashboardMetrics }
}
