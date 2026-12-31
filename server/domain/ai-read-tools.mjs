import { AI_TOOL_LIMITS, aiStockSku, aiToolList, aiToolPartial, aiToolPurchaseOrder, aiToolRef, aiToolSupplier, defineAiTool } from './ai-read-tool-contract.mjs'
// The item lookup lives with the contract, so the service tools can use it too.
export { aiStockSku }
import { runLateOrderImpact } from './ai-skill-late-order-impact.mjs'
import { runSpendAnalysis } from './ai-skill-spend-analysis.mjs'
import { aiSkillPrepareComparison, runSupplierComparison } from './ai-skill-supplier-comparison.mjs'
import { AI_READ_SERVICE_TOOLS } from './ai-read-service-tools.mjs'
import { latestSupplierReplyByOrder, supplierRepliesOfOrder } from './ai-assistant-v2-history-tools.mjs'
import { notesForAssistant, notesInAnswer } from './record-note-service.mjs'
import { AI_SKILL_RECENT_DAYS, aiSkillPurchaseOrderNotSent } from './ai-skill-signals.mjs'
import { asideFor, decisionsSetAside } from './ai-decision-aside.mjs'
import { isDay } from './change-breakdown.mjs'
import { instantCalendarDay } from './tenant-calendar-day.mjs'
import { SUPPLIER_TIER_NAMES } from '../../shared/supplier-tiers.mjs'

// The read tools of the model-first assistant (docs/ai-model-first-design.md
// §4). Each reads the asking user's facts (readAiSkillFacts), which hold only
// what the user may read: a source the user cannot read is null, so its tools
// are not offered, and amounts the user may not see are null. The analyses
// reuse the skills' own calculations (spend, supplier performance, the effect
// of a late order), so a tool gives the same figures as the skill answer and
// the dashboards. Rows are ranked by date, most overdue or soonest first
// (owner decision of 2026-10-03), never by a score. Contact details are never
// returned.

const text = (value) => String(value ?? '').trim()
const array = (value) => (Array.isArray(value) ? value : [])
const partialOf = aiToolPartial
const fold = (value) => text(value).toLowerCase()
const round1 = (value) => (value === null || value === undefined ? null : Math.round(value * 1000) / 10)
// How many rows a result holds, said as the other limits say it: every
// request carries it (2026-11-18: room for trace_document_chain).
const limitParam = { type: 'integer', minimum: 1, maximum: AI_TOOL_LIMITS.maxRows, description: `${AI_TOOL_LIMITS.rows} by default.` }
const PERIODS = ['all', 'this_month', 'last_month', 'this_quarter', 'last_quarter', 'this_year', 'last_year']
const periodParam = { type: 'string', enum: PERIODS, description: 'Counted from the workspace day; all by default. Or from and to (YYYY-MM-DD).' }
const dayParam = { type: 'string' }
const periodOf = (value) => (value && value !== 'all' ? { kind: value } : null)
// from and to, both included, take the place of a named period (12/22, "Ask
// about this": a report's dates are rarely one of the names).
const datesOf = (args, named) => (args.from || args.to ? (isDay(args.from) && isDay(args.to) && args.from <= args.to ? { kind: 'dates', from: args.from, to: args.to } : 'invalid') : named)
// The scorecard's periods: its own last 90 days (the default, read as no
// period), or a calendar one.
const SCORECARD_PERIODS = ['last_90_days', ...PERIODS.filter((value) => value !== 'all')]
const scorecardPeriodOf = (value) => (value && value !== 'last_90_days' ? periodOf(value) : null)
const byDue = (a, b) => (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99') || text(a.orderNumber).localeCompare(text(b.orderNumber))
const supplierError = (found) => ({ error: found.error, candidates: found.candidates || [] })

// An approved order not yet issued: the supplier does not have it, so its next
// step is to send it and mark it issued, before any receiving (decision V5).
// On 2026-11-03 the model skipped that step for a PO just created.
const NOT_ISSUED_NEXT_STEP = 'Not yet issued: the supplier does not have this order. Next step: the user sends the PO document to the supplier (print or save it), then marks it issued on the purchase order page. Receiving comes after that.'
// The names of an order's items, from the stock rows the reader may see, so an
// answer and a draft name the item, not only its SKU (2026-11-07: "the T-Light
// Holder" after a draft that said only SKU 85123A drew "which one?").
const itemNamesOf = (facts, skus) => {
  const names = new Map([...array(facts.inventory?.rows), ...array(facts.inventory?.masterOnly)].map((row) => [fold(row.sku), text(row.itemName)]))
  return array(skus).map((sku) => names.get(fold(sku))).filter(Boolean)
}
// What an answer says of an order finished before it was imported, so it is
// never read as this workspace's own work.
const IMPORTED_ORDER = 'Imported history: finished in the system used before this workspace. Nothing on it is left to do here.'
const orderRow = (row) => ({
  orderNumber: row.orderNumber, supplier: row.supplier, status: row.status, dueDate: row.dueDate || null,
  overdueDays: row.overdueDays || 0, ordered: row.ordered ?? null, received: row.received ?? null, remaining: row.remaining ?? null, unit: row.unit || null,
  amount: row.amount ?? null, currency: row.currency || null, open: Boolean(row.isOpen), skus: array(row.skus),
  ...(row.earlierNumber ? { earlierNumber: row.earlierNumber } : {}),
  ...(row.importedHistory ? { importedHistory: IMPORTED_ORDER } : {}),
  ...(aiSkillPurchaseOrderNotSent(row) ? { issuedToSupplier: false, nextStep: NOT_ISSUED_NEXT_STEP } : {}),
  ref: aiToolRef('purchase_order', row.id, row.orderNumber),
})
// How many of the matching orders each supplier has, counted over every
// matching order and not only the rows returned, so a count per supplier
// ("Acme has 2") is the tool's own figure.
const ordersBySupplier = (rows) => {
  const counts = new Map()
  for (const row of rows) {
    const entry = counts.get(row.supplierId) || { supplier: row.supplier, orders: 0, ref: aiToolRef('supplier', row.supplierId, row.supplier) }
    entry.orders += 1
    counts.set(row.supplierId, entry)
  }
  return [...counts.values()].sort((a, b) => b.orders - a.orders || text(a.supplier).localeCompare(text(b.supplier))).slice(0, AI_TOOL_LIMITS.maxRows)
}
const orderNumberOf = (facts, id) => array(facts.purchaseOrders?.index).find((row) => row.id === id)?.orderNumber || null
const salesOrderNumberOf = (facts, id) => array(facts.salesOrders).find((row) => row.id === id)?.number || null
// A stock row's purchase orders, each once, in order: the read model gives an
// order's id once per line, so an order with two lines of the item came twice
// (2026-11-23 review: LDM-001 read PO-001, PO-008, PO-008, three orders to
// count where there are two).
export const stockRowOrderIds = (row) => [...new Set(array(row?.purchaseOrderIds))]
// The promised date of each open purchase order behind a stock row, from the
// same order index as its number, so the model never calls the dates unrecorded.
const orderDatesOf = (facts, ids) => [...new Set(array(ids))].map((id) => array(facts.purchaseOrders?.index).find((row) => row.id === id)).filter(Boolean)
  .map((row) => ({ orderNumber: row.orderNumber, dueDate: row.dueDate || null, overdueDays: row.overdueDays || 0 }))

// The amounts of some orders added up by currency, never across currencies;
// null when the role does not see amounts (2026-11-12 on Flash: "What is the
// total value of our open purchase orders?" was answered with committedSpend,
// £613,812.39, which counts every approved, issued or received order, open or
// closed, over the report period, against open orders worth far less).
function orderAmounts(rows) {
  if (rows.length && rows.every((row) => row.amount === null || row.amount === undefined)) return null
  const byCurrency = new Map()
  let withoutAmount = 0
  for (const row of rows) {
    const value = Number(row.amount)
    if (row.amount === null || row.amount === undefined || row.amount === '' || !Number.isFinite(value)) { withoutAmount += 1; continue }
    const entry = byCurrency.get(row.currency || null) || { currency: row.currency || null, amount: 0, orders: 0 }
    entry.amount += value
    entry.orders += 1
    byCurrency.set(row.currency || null, entry)
  }
  return { amounts: [...byCurrency.values()].map((entry) => ({ ...entry, amount: Math.round(entry.amount * 100) / 100 })), ...(withoutAmount ? { ordersWithoutAmount: withoutAmount } : {}) }
}
const COMMITTED_SPEND = 'committedSpend is every approved, issued, partly or fully received order, open or closed, as the dashboard counts it: never the value of the open orders.'

const listPurchaseOrders = defineAiTool({
  name: 'list_purchase_orders',
  description: `Purchase orders the user may read, with supplier, status, the SKUs and item names, promised date, days overdue, quantities still to receive and amount. Filter by status, supplier, supplier tier or SKU. Most overdue first, then by promised date. total counts every matching order and bySupplier counts them per supplier. amountTotal adds up the amounts of every matching order by currency: the value of the open (or overdue, or one supplier\'s) orders. ${COMMITTED_SPEND}`,
  parameters: {
    status: { type: 'string', enum: ['open', 'overdue', 'pending_approval', 'all'], description: 'open (default): not closed or fully received; overdue: open and past the promised date; pending_approval; all.' },
    supplier: { type: 'string', description: 'A supplier name, code or id.' },
    tier: { type: 'integer', minimum: 1, maximum: 3, description: `Only orders from suppliers of this tier (${SUPPLIER_TIER_NAMES}).` },
    sku: { type: 'string', description: 'Only orders with a line for this SKU.' },
    limit: limitParam,
  },
  available: (facts) => Boolean(facts.purchaseOrders),
  async run(args, { facts, context }) {
    const status = args.status || 'open'
    let rows = status === 'pending_approval' ? array(facts.purchaseOrders.pendingApproval) : array(facts.purchaseOrders.index)
    if (status === 'open') rows = rows.filter((row) => row.isOpen)
    if (status === 'overdue') rows = rows.filter((row) => row.isOpen && (row.overdueDays || 0) > 0)
    if (args.supplier) {
      const found = aiToolSupplier(facts, args.supplier)
      if (!found.supplier) return supplierError(found)
      rows = rows.filter((row) => row.supplierId === found.supplier.id)
    }
    if (args.tier) {
      // Tiers are the suppliers' own field; a role that cannot read suppliers
      // cannot filter by them.
      if (!Array.isArray(facts.suppliers)) return { error: 'tiers_not_readable' }
      const tiered = new Set(facts.suppliers.filter((row) => row.tier === args.tier).map((row) => row.id))
      rows = rows.filter((row) => tiered.has(row.supplierId))
    }
    if (args.sku) rows = rows.filter((row) => array(row.skus).some((sku) => fold(sku) === fold(args.sku)))
    rows = [...rows].sort((a, b) => (b.overdueDays || 0) - (a.overdueDays || 0) || byDue(a, b))
    const listed = aiToolList(rows.map((row) => ({ ...orderRow(row), itemNames: itemNamesOf(facts, row.skus) })), args.limit)
    // The latest supplier reply on each order shown, when there is one: what
    // the supplier said, as the order's card keeps it.
    const replies = await latestSupplierReplyByOrder(context, rows.slice(0, listed.rows.length).map((row) => row.id)).catch(() => new Map())
    listed.rows = listed.rows.map((row, index) => (replies.has(rows[index].id) ? { ...row, supplierReply: replies.get(rows[index].id) } : row))
    return {
      asOf: facts.asOf,
      workspace: { open: facts.purchaseOrders.open, overdue: facts.purchaseOrders.overdue, committedSpend: facts.purchaseOrders.committedSpend ?? null },
      amountTotal: rows.length ? orderAmounts(rows) : null,
      ...listed,
      bySupplier: ordersBySupplier(rows),
      ...partialOf(facts, ['purchase_orders']),
    }
  },
})

const getPurchaseOrder = defineAiTool({
  name: 'get_purchase_order',
  description: 'One purchase order by its number: status, supplier, its lines to receive (openLines) and done (closedLines) with quantities, unit price when your role sees prices and promised dates, its receipts and invoice differences.',
  parameters: { order: { type: 'string', description: 'The order number, e.g. PO-202611-0014.' } },
  required: ['order'],
  available: (facts) => Boolean(facts.purchaseOrders),
  async run(args, { facts, context }) {
    const row = aiToolPurchaseOrder(facts, args.order)
    if (!row) return { error: 'not_found' }
    // What the supplier replied on this order, as its card and history keep
    // it; an empty list says none is recorded (2026-11-20 live runs: the
    // model read the order, never its history, for "What did Acme say?").
    const [replies, notes] = await Promise.all([supplierRepliesOfOrder(context, { id: row.id, order: row }).catch(() => null), notesForAssistant(context, 'purchase_order', row.id)])
    // Every receipt read for the order (facts.receipts.byPo); facts read
    // without them give the rejected and unposted ones, as before.
    const byPo = facts.receipts?.byPo
    const receipts = byPo ? array(byPo[row.id]) : [...array(facts.receipts?.rejected), ...array(facts.receipts?.unposted)].filter((entry) => entry.poId === row.id)
    const seen = new Set()
    const lineOf = (line) => ({ sku: line.sku, itemName: line.itemName, ordered: line.ordered, received: line.received, remaining: line.remaining, unit: line.unit, promisedDate: line.promisedDate, originalPromisedDate: line.originalPromisedDate, ...(line.unitPrice !== null && line.unitPrice !== undefined ? { unitPrice: line.unitPrice, currency: row.currency || null } : {}) })
    return {
      asOf: facts.asOf,
      order: { ...orderRow(row), itemNames: itemNamesOf(facts, row.skus), createdDate: row.createdDate || null },
      openLines: array(row.openLines).map(lineOf),
      closedLines: array(row.closedLines).map(lineOf),
      receipts: receipts.filter((entry) => !seen.has(entry.id) && seen.add(entry.id)).map((entry) => ({ documentNumber: entry.documentNumber, arrived: entry.arrivedDay, postingStatus: entry.postingStatus, ...(entry.accepted !== undefined ? { accepted: entry.accepted } : {}), rejected: entry.rejected, unit: entry.unit, ...(entry.reversed ? { reversed: true } : {}), ...(entry.importedHistory ? { importedHistory: true } : {}), ref: aiToolRef('receiving_doc', entry.id, entry.documentNumber) })),
      ...partialOf(facts, ['purchase_orders', 'receipts']),
      invoiceDifferences: array(facts.invoices?.variances).filter((entry) => entry.poId === row.id).map((entry) => ({ invoiceNumber: entry.invoiceNumber, matchStatus: entry.matchStatus, variance: entry.variance, currency: entry.currency, ref: aiToolRef('supplier_invoice', entry.id, entry.invoiceNumber) })),
      ...(replies ? { supplierReplies: replies.rows, ...(replies.more ? { moreSupplierReplies: true } : {}) } : {}),
      ...notesInAnswer(notes),
    }
  },
})

// The inventory page's terms, said with every result: its status is not the
// reorder list's rule, and on 2026-11-03 the model took stock_position's "ok"
// as reversing the reorder list's "order now".

const STOCK_BASIS = 'incomingOnPurchaseOrders counts every open approved purchase order line. status compares available stock with safety stock, then available to promise (available + incoming - unreserved demand) with the reorder point. Safety stock is judged on the stock available now (on hand less reserved), the reorder point on the stock position (adding open orders): an item can be below safety stock while its open orders cover the reorder point. belowSafetyStock gives that judgement. It is not the reorder list: for whether, when and how much to order, use reorder_list.'
// At risk as the parameter says: short against open sales orders, or out of
// stock, below safety stock or at or below the reorder point (2026-11-07: on
// public data, with every sales order shipped, the shortage-only list was
// empty while items were below safety stock, and the model said none was).
const RISK_STATUSES = new Set(['out_of_stock', 'below_safety_stock', 'below_reorder_point'])
const stockCounts = (facts, rows) => {
  const short = new Set(array(facts.inventory.atRisk))
  const count = (status) => rows.filter((row) => row.stockStatus === status).length
  return { atRisk: rows.filter((row) => short.has(row.sku) || RISK_STATUSES.has(row.stockStatus)).length, shortAgainstSalesOrders: rows.filter((row) => short.has(row.sku)).length, outOfStock: count('out_of_stock'), belowSafetyStock: count('below_safety_stock'), belowReorderPoint: count('below_reorder_point') }
}
// Available to promise without what overdue purchase orders still owe: the
// promise a customer can be given if late lines do not come (design audit
// 2026-11-15, L5-17: availableToPromise counts them as arriving, 408 for
// 85123A with 48 on hand). Null when available to promise is unknown.
function withoutOverdue(facts, row) {
  if (row.availableToPromise === null || row.availableToPromise === undefined) return null
  const counted = new Set(array(row.purchaseOrderIds))
  const late = array(facts.purchaseOrders?.index).filter((po) => counted.has(po.id) && po.isOpen && (po.overdueDays || 0) > 0)
  const owed = late.reduce((sum, po) => sum + array(po.openLines).filter((line) => line.sku === row.sku).reduce((total, line) => total + (Number(line.remaining) || 0), 0), 0)
  return row.availableToPromise - owed
}

const stockPosition = defineAiTool({
  name: 'stock_position',
  description: 'Stock per SKU in the inventory page\'s terms: on hand, reserved, available, open sales demand, incoming on approved purchase orders (each order\'s promised date and days overdue in purchaseOrderDates), available to promise (available plus incoming less unreserved demand), safety stock, reorder point and status; counts gives how many SKUs are at risk, short against open sales orders, out of stock, below safety stock and below the reorder point.',
  parameters: {
    sku: { type: 'string', description: 'One SKU, or the item\'s name.' },
    only: { type: 'string', enum: ['all', 'at_risk', 'below_safety_stock'], description: 'at_risk: short against open sales orders or below safety stock or the reorder point. all by default.' },
    limit: limitParam,
  },
  available: (facts) => Boolean(facts.inventory),
  async run(args, { facts, context }) {
    const all = array(facts.inventory.rows)
    let rows = all
    // One item asked for: its recorded daily demand too, the shipped rate
    // the reorder list plans on (2026-11-20 question set: "the average daily
    // demand for 22423" got "the stock records don't hold one"). Loaded on
    // use: the assistant v2 tools import this module.
    let demand = null
    if (args.sku) {
      const found = aiStockSku(facts, args.sku)
      if (found.error) return found
      rows = rows.filter((row) => fold(row.sku) === fold(found.sku))
      if (!rows.length) return { asOf: facts.asOf, sku: found.sku, noStockOrOrders: true }
      if (rows.length === 1 && context?.prisma && context.actor) {
        const { recordedDemandOfSku } = await import('./ai-assistant-v2-data-tools.mjs')
        demand = await recordedDemandOfSku(context, facts, rows[0].sku).catch(() => null)
      }
    }
    if (args.only === 'at_risk') rows = rows.filter((row) => array(facts.inventory.atRisk).includes(row.sku) || RISK_STATUSES.has(row.stockStatus))
    // The rows counts.belowSafetyStock counts, so the list and its count
    // agree: the status below_safety_stock (stock available, under the safety
    // stock). An item out of stock has its own status and count (2026-11-21
    // question set: the 22 below safety stock could only be read among the
    // 70 at risk, 20 a page by SKU).
    if (args.only === 'below_safety_stock') rows = rows.filter((row) => row.stockStatus === 'below_safety_stock')
    rows = [...rows].sort((a, b) => text(a.sku).localeCompare(text(b.sku)))
    return {
      asOf: facts.asOf,
      basis: STOCK_BASIS,
      counts: stockCounts(facts, all),
      ...(demand ? { recordedDemand: demand } : {}),
      ...aiToolList(rows.map((row) => ({
        sku: row.sku, itemName: row.itemName, unit: row.unit, onHand: row.onHand, reserved: row.reserved, available: row.available,
        openSalesDemand: row.openSalesDemand, incomingOnPurchaseOrders: row.incomingApprovedPo, availableToPromise: row.availableToPromise,
        availableToPromiseWithoutOverdue: withoutOverdue(facts, row),
        shortage: row.shortage, safetyStock: row.safetyStock, reorderPoint: row.reorderPoint, status: row.stockStatus,
        belowSafetyStock: row.safetyStock !== null && row.safetyStock !== undefined && row.available !== null && row.available !== undefined ? row.available < row.safetyStock : null,
        purchaseOrders: stockRowOrderIds(row).map((id) => orderNumberOf(facts, id)).filter(Boolean),
        purchaseOrderDates: orderDatesOf(facts, row.purchaseOrderIds),
        salesOrders: array(row.salesOrderIds).map((id) => salesOrderNumberOf(facts, id)).filter(Boolean),
        orderMinimum: row.orderMinimum ? { quantity: row.orderMinimum.quantity ?? null } : null,
        ref: aiToolRef('item', row.itemId || row.sku, row.sku),
      })), args.limit),
    }
  },
})

// What a sales order still needs reserved, over its lines.
const toReserve = (row) => array(row.lines).reduce((total, line) => total + (Number(line.open) || 0), 0)
// What reserving a line would leave of its item, worked out here (2026-12-31:
// left to compare four items itself, the answer said all four would fall below
// their safety stock; one would). Nothing for a line with no stock figure.
function afterReserving(facts, line) {
  const open = Number(line.open) || 0
  const stock = open > 0 ? array(facts.inventory?.rows).find((row) => fold(row.sku) === fold(line.sku)) : null
  if (!stock || stock.available === null || stock.available === undefined) return {}
  const left = Math.max(0, Number((stock.available - open).toFixed(4)))
  return { availableNow: stock.available, leftAfterReserving: left, ...(stock.safetyStock === null || stock.safetyStock === undefined ? {} : { belowSafetyStockAfterReserving: left < stock.safetyStock }) }
}

const listSalesOrders = defineAiTool({
  name: 'list_sales_orders',
  description: 'Open sales orders that still need stock: customer, the day promised to the customer, and per SKU the quantity not yet shipped or reserved. Soonest promised first.',
  parameters: {
    customer: { type: 'string', description: 'Part of a customer name.' },
    sku: { type: 'string', description: 'Only orders that need this SKU.' },
    limit: limitParam,
  },
  available: (facts) => Array.isArray(facts.salesOrders),
  run(args, { facts }) {
    let rows = array(facts.salesOrders)
    if (args.customer) rows = rows.filter((row) => fold(row.customer).includes(fold(args.customer)))
    if (args.sku) rows = rows.filter((row) => array(row.lines).some((line) => fold(line.sku) === fold(args.sku)))
    rows = [...rows].sort((a, b) => (a.promisedDate || '9999').localeCompare(b.promisedDate || '9999') || text(a.number).localeCompare(text(b.number)))
    return {
      asOf: facts.asOf,
      // Every open order still to ship some of its lines (2026-11-20: a
      // reserved line read "0 not yet shipped or reserved" as nothing to ship).
      // toReserve (2026-12-31): asked which orders had stock to reserve, the
      // answer added the lines up wrong and named another set each time.
      note: 'Open sales orders still to ship. Per line: stillToShip (ordered less shipped), reserved (of it), notShippedOrReserved (still to reserve). toReserve: the order\'s total still to reserve; 0 when all of it is reserved. availableNow, leftAfterReserving, belowSafetyStockAfterReserving: the item\'s stock before and after reserving that line alone.',
      ...(facts.salesOrdersNotRead ? { partial: { ordersNotRead: facts.salesOrdersNotRead } } : {}),
      ordersToReserve: rows.filter((row) => toReserve(row) > 0).length,
      ...aiToolList(rows.map((row) => ({
        orderNumber: row.number, customer: row.customer, promisedDate: row.promisedDate, status: row.status || null,
        toReserve: toReserve(row),
        lines: array(row.lines).map((line) => ({ sku: line.sku, stillToShip: line.toShip ?? line.open, reserved: line.reserved ?? 0, notShippedOrReserved: line.open, ...afterReserving(facts, line) })),
        ref: aiToolRef('sales_order', row.id, row.number),
      })), args.limit),
    }
  },
})

const REVIEWED_READ = 500
// The supplier invoice differences a person already reviewed at the match
// (approved, accepted at the quantity received, or rejected), by invoice, with
// the latest. The facts hold only the open ones, so "how many were reviewed,
// and the latest?" was answered "none" (2026-11-20 question set). null when
// the records cannot be read.
async function reviewedDifferences(context) {
  // As the match exceptions page reads them (operational-finance-read-service.mjs).
  if (!context?.actor?.permissionCodes?.has?.('finance.three_way_match.read')) return null
  if (typeof context?.prisma?.financeMatchException?.findMany !== 'function' || !context.tenantId) return null
  const rows = await context.prisma.financeMatchException.findMany({
    where: { tenantId: context.tenantId, status: { in: ['approved', 'rejected'] }, resolvedById: { not: null } },
    select: { supplierInvoiceId: true, status: true, exceptionType: true, resolvedAt: true, supplierInvoice: { select: { invoiceNumber: true } } },
    orderBy: [{ resolvedAt: 'desc' }, { id: 'asc' }],
    take: REVIEWED_READ + 1,
  }).catch(() => null)
  if (!Array.isArray(rows)) return null
  const read = rows.slice(0, REVIEWED_READ)
  const invoices = new Set(read.map((row) => text(row.supplierInvoiceId)).filter(Boolean))
  const [latest] = read
  return {
    invoices: invoices.size,
    // More reviews than read: the count is of the latest ones only.
    ...(rows.length > REVIEWED_READ ? { partial: { limit: REVIEWED_READ } } : {}),
    ...(latest ? { latest: { invoice: text(latest.supplierInvoice?.invoiceNumber || latest.supplierInvoiceId), decision: text(latest.status), kind: text(latest.exceptionType) || null, reviewedOn: instantCalendarDay(latest.resolvedAt, context.tenant?.timezone) || null, ref: aiToolRef('supplier_invoice', latest.supplierInvoiceId, text(latest.supplierInvoice?.invoiceNumber || latest.supplierInvoiceId)) } } : {}),
  }
}

// The window of the receipts and invoices called recent, as the facts read them.
const RECENT_DAYS = AI_SKILL_RECENT_DAYS
const listReceipts = defineAiTool({
  name: 'list_receipts',
  description: 'Goods receipts: those with rejected quantities on open purchase orders, those not yet posted to stock, or those that arrived in the last 7 days. With sku, that item\'s latest receipts (up to 3, newest first).',
  parameters: { kind: { type: 'string', enum: ['rejected', 'unposted', 'recent'], description: 'rejected by default.' }, sku: { type: 'string', description: 'One item: its latest receipts.' }, limit: limitParam },
  available: (facts) => Boolean(facts.receipts),
  run(args, { facts }) {
    if (args.sku) {
      const sku = Object.keys(facts.receipts.latestBySku || {}).find((key) => fold(key) === fold(args.sku))
      const rows = sku ? facts.receipts.latestBySku[sku] : []
      return {
        asOf: facts.asOf,
        sku: sku || args.sku,
        receiptsRead: facts.receipts.read ?? null,
        ...(rows.length ? {} : { note: `No receipt of this item among the ${facts.receipts.read ?? 0} newest receipts read.` }),
        rows: rows.map((row) => ({ documentNumber: row.documentNumber, arrived: row.arrivedDay, accepted: row.accepted, rejected: row.rejected, unit: row.unit, purchaseOrder: row.poId ? orderNumberOf(facts, row.poId) : null, supplier: row.supplier, postingStatus: row.postingStatus, ref: aiToolRef('receiving_doc', row.id, row.documentNumber) })),
        ...partialOf(facts, ['receipts']),
      }
    }
    const kind = args.kind || 'rejected'
    const rows = [...array(facts.receipts[kind])].sort((a, b) => text(a.arrivedDay).localeCompare(text(b.arrivedDay)))
    return {
      asOf: facts.asOf,
      counts: { rejected: array(facts.receipts.rejected).length, unposted: array(facts.receipts.unposted).length, recent: array(facts.receipts.recent).length },
      // "Recent" is the last 7 days; the answer may say so (it was only in the description).
      recentWindowDays: RECENT_DAYS,
      ...aiToolList(rows.map((row) => ({ documentNumber: row.documentNumber, supplier: row.supplier, arrived: row.arrivedDay, purchaseOrder: orderNumberOf(facts, row.poId), postingStatus: row.postingStatus ?? null, rejected: row.rejected ?? null, unit: row.unit ?? null, ref: aiToolRef('receiving_doc', row.id, row.documentNumber) })), args.limit),
      ...partialOf(facts, ['receipts']),
    }
  },
})

const listSupplierInvoices = defineAiTool({
  name: 'list_supplier_invoices',
  description: 'Supplier invoices: the committed total and how many are matched, in exception or pending three-way match; the invoices with a price or quantity difference; or those dated in the last 7 days.',
  parameters: { kind: { type: 'string', enum: ['summary', 'differences', 'recent'], description: 'summary by default.' }, limit: limitParam },
  available: (facts) => Boolean(facts.invoices),
  async run(args, { facts, context }) {
    const kind = args.kind || 'summary'
    const summary = { committedTotal: facts.invoices.committed ?? null, committedCount: facts.invoices.committedCount, match: facts.invoices.matchCounts, differences: array(facts.invoices.variances).length, recentWindowDays: RECENT_DAYS }
    if (kind === 'summary') {
      const reviewed = await reviewedDifferences(context)
      return { asOf: facts.asOf, summary: { ...summary, ...(reviewed ? { reviewedDifferences: reviewed } : {}) }, ...partialOf(facts, ['supplier_invoices']) }
    }
    const rows = kind === 'differences' ? array(facts.invoices.variances) : array(facts.invoices.recent)
    // A held invoice set aside on Today (bill_exception; design audit
    // 2026-11-15, L5-09).
    const aside = await decisionsSetAside(context)
    return {
      asOf: facts.asOf,
      summary,
      ...(aside.size ? { setAsideCount: rows.filter((row) => asideFor(aside, 'supplier_invoice', row.id)).length } : {}),
      ...aiToolList([...rows].sort((a, b) => text(a.invoiceDate).localeCompare(text(b.invoiceDate))).map((row) => {
        const setAside = asideFor(aside, 'supplier_invoice', row.id)
        return {
          invoiceNumber: row.invoiceNumber, supplier: row.supplier ?? null, invoiceDate: row.invoiceDate, purchaseOrder: row.poId ? orderNumberOf(facts, row.poId) : null,
          matchStatus: row.matchStatus ?? null, difference: row.variance ?? null, currency: row.currency ?? null,
          ...(setAside ? { setAside } : {}),
          ref: aiToolRef('supplier_invoice', row.id, row.invoiceNumber),
        }
      }), args.limit),
      ...partialOf(facts, ['supplier_invoices']),
    }
  },
})

const listPurchaseRequests = defineAiTool({
  name: 'list_purchase_requests',
  description: 'Purchase requests waiting for approval: SKU, quantity, unit, priority and required date. Soonest required first.',
  parameters: { limit: limitParam },
  available: (facts) => Boolean(facts.purchaseRequests),
  run(args, { facts }) {
    const rows = [...array(facts.purchaseRequests.awaitingApproval)].sort((a, b) => (a.requiredDate || '9999').localeCompare(b.requiredDate || '9999'))
    return { asOf: facts.asOf, ...aiToolList(rows.map((row) => ({ request: row.number || row.id, skus: row.skus, quantity: row.quantity, unit: row.unit, priority: row.priority, requiredDate: row.requiredDate, ref: aiToolRef('purchase_request', row.id, row.number || row.id) })), args.limit), ...partialOf(facts, ['purchase_requests']) }
  },
})

const listRfqs = defineAiTool({
  name: 'list_rfqs',
  description: 'Open requests for quotation without an award: title, suppliers invited, quotes received, the quote due date, and whether it is ready to award (at least one quote).',
  parameters: { limit: limitParam },
  available: (facts) => Boolean(facts.rfqs),
  run(args, { facts }) {
    const ready = new Set(array(facts.rfqs.readyToAward).map((row) => row.id))
    const rows = [...array(facts.rfqs.open)].sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'))
    // The RFQ is named by its number, as the app shows it; its title is beside it.
    return { asOf: facts.asOf, ...aiToolList(rows.map((row) => ({ rfq: row.number || row.id, title: row.title, invited: row.invited ?? null, quotes: row.responses, due: row.due, readyToAward: ready.has(row.id), ref: aiToolRef('rfq', row.id, row.number || row.title || row.id) })), args.limit), ...partialOf(facts, ['rfqs']) }
  },
})

const listSuppliers = defineAiTool({
  name: 'list_suppliers',
  description: `Suppliers the user may read, with their code and tier (${SUPPLIER_TIER_NAMES}, or none). A tiered supplier gives tierReason (why, as its setter wrote), tierSetOn and tierSetBy. Use it to find a supplier's exact name.`,
  parameters: { name: { type: 'string', description: 'Part of a supplier name.' }, tier: { type: 'integer', minimum: 1, maximum: 3 }, limit: limitParam },
  available: (facts) => Array.isArray(facts.suppliers),
  run(args, { facts }) {
    let rows = array(facts.suppliers)
    if (args.name) rows = rows.filter((row) => fold(row.name).includes(fold(args.name)) || fold(row.code) === fold(args.name))
    if (args.tier) rows = rows.filter((row) => row.tier === args.tier)
    rows = [...rows].sort((a, b) => text(a.name).localeCompare(text(b.name)))
    return aiToolList(rows.map((row) => ({ name: row.name, code: row.code, tier: row.tier, ...(row.tierReason ? { tierReason: row.tierReason, tierSetOn: row.tierSetOn ?? null, tierSetBy: row.tierSetBy ?? null } : {}), ref: aiToolRef('supplier', row.id, row.name) })), args.limit)
  },
})

const spendAnalysis = defineAiTool({
  name: 'spend_analysis',
  description: 'Committed purchase spend, as the procurement dashboard counts it: by supplier with each one\'s share and ABC class (the largest suppliers only), by item for one supplier, or by month. For one supplier\'s spend ("how much with Acme this quarter?") pass supplier. Without permission to see prices it gives order counts.',
  parameters: {
    view: { type: 'string', enum: ['suppliers', 'trend'], description: 'suppliers (default), or trend for spend by month.' },
    period: periodParam, from: dayParam, to: dayParam,
    supplier: { type: 'string', description: 'One supplier: its spend by item.' },
    currency: { type: 'string', pattern: '^[A-Z]{3}$', description: 'A currency code such as USD.' },
  },
  available: (facts) => Boolean(facts.purchaseOrders) && typeof facts.procurementReport === 'function',
  run(args, { facts }) {
    const period = datesOf(args, periodOf(args.period))
    if (period === 'invalid') return { error: 'invalid_period' }
    let suppliers = []
    if (args.supplier) {
      const found = aiToolSupplier(facts, args.supplier)
      if (!found.supplier) return supplierError(found)
      suppliers = [found.supplier]
    }
    const result = runSpendAnalysis(facts, { route: { signals: { spend: { mode: args.view === 'trend' ? 'trend' : 'suppliers', period, currency: args.currency || null } }, entities: { suppliers } } })
    if (result.hidden) return { error: 'not_allowed' }
    const spendRow = (row) => ({ name: row.name, amount: row.value, sharePercent: round1(row.share), rank: row.rank ?? null, spendClass: row.spendClass ?? null, ...(row.record ? { ref: aiToolRef('supplier', row.record.id, row.record.name) } : {}) })
    return {
      asOf: facts.asOf,
      period: result.period || 'all dates',
      currency: result.currency || null,
      amounts: result.amounts,
      ...(result.amounts ? {} : { countsInsteadOfAmounts: result.countReason || true }),
      total: result.total,
      supplierCount: result.supplierCount,
      otherCurrencies: array(result.others),
      ...(result.mode === 'trend' ? { months: array(result.months), undatedOrders: result.undated, peakMonth: result.peak || null } : {}),
      ...(result.mode === 'supplier' ? { supplier: result.supplier.name, supplierTotal: result.supplier.row ? spendRow(result.supplier.row) : null, items: array(result.supplier.items).map((row) => ({ name: row.name, amount: row.value })), itemCount: result.supplier.itemCount } : {}),
      ...(result.mode === 'suppliers' ? { suppliers: array(result.suppliers).map(spendRow), more: result.more, ...(result.more ? { notListed: 'More suppliers have spend than are listed here. Pass supplier to read one of them.' } : {}), classASuppliers: result.classA } : {}),
    }
  },
})

const supplierPerformance = defineAiTool({
  name: 'supplier_performance',
  description: 'Delivery performance from the supplier scorecard: on-time, in-full and on-time-in-full rates with their counts, rejection rate and average delay. Every figure counts only deliveries promised in the period and judges them against the original promised date, so its count of deliveries still undelivered past that date can differ from the orders overdue today; for those, use list_purchase_orders. Name up to 5 suppliers to compare them, or none for the best or worst.',
  parameters: {
    suppliers: { type: 'array', items: { type: 'string' }, maxItems: 5, description: 'Supplier names or codes.' },
    order: { type: 'string', enum: ['best', 'worst'], description: 'Without suppliers: best (default) or worst on-time-in-full first.' },
    // The scorecard's own window is the last 90 days (2026-11-09 on Flash: told
    // the period was "all", the model said the scorecard had no 90-day view
    // and gave a quarter instead).
    period: { type: 'string', enum: SCORECARD_PERIODS, description: 'Counted from the workspace day; last_90_days (the scorecard\'s own window) by default. Or from and to.' }, from: dayParam, to: dayParam,
  },
  available: (facts) => typeof facts.supplierScorecard === 'function',
  async run(args, { facts }) {
    const period = datesOf(args, scorecardPeriodOf(args.period))
    if (period === 'invalid') return { error: 'invalid_period' }
    const named = []
    for (const query of array(args.suppliers)) {
      const found = aiToolSupplier(facts, query)
      if (!found.supplier) return supplierError(found)
      named.push(found.supplier)
    }
    const route = await aiSkillPrepareComparison({ skillId: 'supplier_comparison', signals: { compare: { mode: args.order === 'worst' ? 'worst' : 'best', period } }, entities: { suppliers: named } }, facts)
    const result = runSupplierComparison(facts, { route })
    if (result.unavailable) return { error: 'scorecard_unavailable' }
    if (result.hidden) return { error: 'not_allowed' }
    const rate = (metric) => (metric && metric.rate !== null && metric.rate !== undefined ? { percent: round1(metric.rate), count: metric.count ?? null, of: metric.of ?? null } : null)
    return {
      period: result.period,
      minimumDeliveriesForARate: 5,
      suppliers: array(result.suppliers).map((row) => ({
        name: row.name, deliveries: row.deliveries, onTime: rate(row.onTime), inFull: rate(row.inFull), onTimeInFull: rate(row.otif), rejection: rate(row.rejection),
        // Receipt lines with a rejection: the scorecard's measure when the
        // quantities are of several SKUs or units and cannot be added.
        rejectedReceiptLines: rate(row.rejectedLines),
        ...(row.withheld ? { withheldDeliveries: row.withheld } : {}),
        averageDelayDays: row.delay?.value ?? null, lateDeliveries: row.delay?.lateCount ?? null,
        // The scorecard's count, in its own terms (see the description).
        undeliveredPastOriginalPromiseInPeriod: row.overdue,
        spend: row.spend ? { amount: row.spend.amount, sharePercent: round1(row.spend.share) } : null, ref: aiToolRef('supplier', row.id, row.name),
      })),
      currency: result.currency,
      // Spend counts the orders dated in the period; the delivery figures,
      // the deliveries promised in it (design audit L9-18).
      ...(result.currency ? { spendOf: 'orders dated in the period' } : {}),
      ...(result.few ? { tooFewDeliveries: result.few } : {}),
      ...(result.more ? { more: result.more } : {}),
    }
  },
})

const lateOrderImpact = defineAiTool({
  name: 'late_order_impact',
  description: 'What late purchase orders put at risk, in the inventory page\'s terms: per SKU, available to promise with and without the late lines, how much more the open sales orders would fall short, and those sales orders with their customers and promised days. availableToPromise counts every late line as arriving; withoutTheseLines is available to promise if the lines of the row\'s judgedOrders never arrive, never what one order brings on its own; additionalShortfall is how much more the sales orders then fall short. withoutEveryLateLine is on the rows that leave out every late line of the SKU: the figure for "without the late lines" or "if none arrive"; a row that leaves out only some of them gives the figure without those orders, named as such. Name orders to judge each on its own (a SKU on more than one named order also gets a row for them together, marked together); with none, the overdue orders of every supplier are judged together, so for one supplier\'s delay name that supplier\'s orders (list_purchase_orders with supplier). It counts open sales orders only: for stock that sells without them, stock_projection\'s atRecordedRate shows what a delay does at the shipped rate. No arrival dates are guessed.',
  parameters: { orders: { type: 'array', items: { type: 'string' }, maxItems: 5, description: 'Purchase order numbers.' } },
  available: (facts) => Boolean(facts.purchaseOrders) && Boolean(facts.inventory),
  run(args, { facts }) {
    const named = []
    for (const query of array(args.orders)) {
      const row = aiToolPurchaseOrder(facts, query)
      if (!row) return { error: 'not_found', order: query }
      named.push(row)
    }
    const result = runLateOrderImpact(facts, { route: named.length ? { entities: { purchaseOrders: named } } : null })
    if (result.hidden) return { error: 'not_allowed' }
    return {
      asOf: facts.asOf,
      judged: result.mode === 'named' ? 'each named order on its own' : 'the overdue orders together',
      orders: array(result.pos).map((po) => ({ orderNumber: po.orderNumber, overdueDays: po.overdueDays || 0, ref: aiToolRef('purchase_order', po.id, po.orderNumber) })),
      skus: array(result.groups).map((group) => ({
        sku: group.sku, judgedOrders: array(group.pos).map((po) => po.orderNumber), ...(group.together ? { together: true } : {}),
        unit: group.unit, stillToReceive: group.remaining, known: group.known,
        availableToPromise: group.known ? group.atp : null, withoutTheseLines: group.known ? group.without : null,
        ...(group.known && group.coversEveryLateLine ? { withoutEveryLateLine: group.without } : {}),
        additionalShortfall: group.known ? group.added : null,
        countedAsIncoming: group.known ? group.counted : null,
        salesOrdersWaiting: result.salesVisible ? array(group.orders).map((order) => ({ orderNumber: order.number, customer: order.customer, promisedDate: order.promisedDate, needs: order.open, ref: aiToolRef('sales_order', order.id, order.number) })) : null,
      })),
      salesOrdersVisible: Boolean(result.salesVisible),
      ...(result.more ? { moreSkus: result.more } : {}),
    }
  },
})

const workspaceSummary = defineAiTool({
  name: 'workspace_summary',
  description: `Counts across the workspace as the reports show them: open and overdue purchase orders, the open orders' amount (openOrdersAmount) and committed spend, orders waiting for approval, SKUs at risk as the reports count them (short against open sales orders; stock_position counts those below safety stock or the reorder point too), supplier invoice matching, open RFQs, receipts with rejections or not posted, and records missing data. What the user may not read is left out. ${COMMITTED_SPEND}`,
  available: () => true,
  run(_args, { facts }) {
    return {
      asOf: facts.asOf,
      currency: facts.currency,
      purchaseOrders: facts.purchaseOrders ? { open: facts.purchaseOrders.open, overdue: facts.purchaseOrders.overdue, openOrdersAmount: orderAmounts(array(facts.purchaseOrders.index).filter((row) => row.isOpen)), committedSpend: facts.purchaseOrders.committedSpend ?? null, waitingForApproval: array(facts.purchaseOrders.pendingApproval).length } : null,
      purchaseRequestsWaitingForApproval: facts.purchaseRequests ? array(facts.purchaseRequests.awaitingApproval).length : null,
      inventory: facts.inventory ? { skus: array(facts.inventory.rows).length, atRisk: facts.inventory.atRiskCount, atRiskSkus: array(facts.inventory.atRisk) } : null,
      supplierInvoices: facts.invoices ? { committedTotal: facts.invoices.committed ?? null, committedCount: facts.invoices.committedCount, match: facts.invoices.matchCounts } : null,
      rfqs: facts.rfqs ? { open: array(facts.rfqs.open).length, readyToAward: array(facts.rfqs.readyToAward).length } : null,
      receipts: facts.receipts ? { rejected: array(facts.receipts.rejected).length, unposted: array(facts.receipts.unposted).length } : null,
      recordsMissingData: array(facts.records).length,
      notReadable: array(facts.hidden),
      ...partialOf(facts, ['purchase_orders', 'purchase_requests', 'rfqs', 'receipts', 'supplier_invoices']),
    }
  },
})

// Analysis tool 4, the stock projection (owner decision 3 of 2026-10-07):
// one SKU week by week from what is available today, with each open purchase
// order line added in the week it is promised and each open sales order's
// unshipped, unreserved demand taken off in the week promised to the customer
// (demand already past its day counts in the first week). Lines past their
// promised day or with no day are listed apart, never placed in a week: no
// arrival date is guessed. Lines in another unit than the item's are left out,
// as the inventory page leaves them out of incoming.
const dayIndex = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86400000)
const dayOfIndex = (index) => new Date(index * 86400000).toISOString().slice(0, 10)
// Exported for the assistant's purchase suggestions (ai-assistant-v2-data-tools.mjs),
// which warn when the stock runs short before the need-by date.
export function aiStockProjection(facts, { sku, weeks = 4 }) {
  const found = aiStockSku(facts, sku)
  if (found.error) return found
  const row = array(facts.inventory?.rows).find((entry) => fold(entry.sku) === fold(found.sku))
  if (!row) return { asOf: facts.asOf, sku: found.sku, noStockOrOrders: true }
  const start = dayIndex(facts.asOf || facts.today)
  const sameUnit = (unit) => !unit || !row.unit || fold(unit) === fold(row.unit)
  const incoming = []
  const apart = { incomingPastPromisedDate: [], incomingWithoutDate: [], demandWithoutDate: [] }
  if (facts.purchaseOrders) {
    for (const po of array(facts.purchaseOrders.index).filter((entry) => entry.isOpen)) {
      for (const line of array(po.openLines).filter((entry) => fold(entry.sku) === fold(row.sku) && sameUnit(entry.unit) && (entry.remaining || 0) > 0)) {
        // received: what already came in on the line, so a partly received
        // order is told from one with nothing received (2026-11-21
        // only-partly-en: "the projection shows no partly received order").
        const entry = { orderNumber: po.orderNumber, quantity: line.remaining, received: Number(line.received) || 0, promisedDate: line.promisedDate || null, ref: aiToolRef('purchase_order', po.id, po.orderNumber) }
        if (!line.promisedDate) apart.incomingWithoutDate.push(entry)
        else if (dayIndex(line.promisedDate) < start) apart.incomingPastPromisedDate.push(entry)
        else incoming.push(entry)
      }
    }
  } else apart.incomingDatesNotReadable = row.incomingApprovedPo ?? null
  const demand = []
  if (Array.isArray(facts.salesOrders)) {
    for (const order of facts.salesOrders) {
      const open = array(order.lines).filter((line) => fold(line.sku) === fold(row.sku)).reduce((sum, line) => sum + (line.open || 0), 0)
      if (!open) continue
      const entry = { orderNumber: order.number, customer: order.customer, quantity: open, promisedDate: order.promisedDate || null, ref: aiToolRef('sales_order', order.id, order.number) }
      if (order.promisedDate) demand.push(entry)
      else apart.demandWithoutDate.push(entry)
    }
  } else apart.demandDatesNotReadable = row.openSalesDemand ?? null
  const projected = []
  let balance = row.available ?? 0
  for (let week = 0; week < weeks; week += 1) {
    const from = start + week * 7
    const to = from + 6
    const inWeek = (entry) => { const day = dayIndex(entry.promisedDate); return day >= from && day <= to }
    const arriving = incoming.filter(inWeek)
    const due = demand.filter((entry) => inWeek(entry) || (week === 0 && dayIndex(entry.promisedDate) < start))
    const received = arriving.reduce((sum, entry) => sum + entry.quantity, 0)
    const shipped = due.reduce((sum, entry) => sum + entry.quantity, 0)
    balance += received - shipped
    projected.push({ from: dayOfIndex(from), to: dayOfIndex(to), incoming: received, demand: shipped, endAvailable: balance, belowSafetyStock: row.safetyStock !== null && row.safetyStock !== undefined && balance < row.safetyStock, short: balance < 0, purchaseOrders: arriving.map((entry) => entry.orderNumber), salesOrders: due.map((entry) => entry.orderNumber) })
  }
  return {
    asOf: facts.asOf, sku: row.sku, itemName: row.itemName, unit: row.unit,
    availableToday: row.available, onHand: row.onHand, reserved: row.reserved, safetyStock: row.safetyStock, reorderPoint: row.reorderPoint,
    weeks: projected,
    firstWeekBelowSafetyStock: projected.find((entry) => entry.belowSafetyStock)?.from || null,
    firstWeekShort: projected.find((entry) => entry.short)?.from || null,
    dated: { incoming, demand },
    notPlacedInAWeek: apart,
    ref: aiToolRef('item', row.itemId || row.sku, row.sku),
  }
}

const stockProjection = defineAiTool({
  name: 'stock_projection',
  description: 'How one SKU\'s available stock moves over the next weeks: from what is available today, adding open purchase order lines in the week they are promised and taking off open sales order demand in the week promised to the customer (open sales orders only, not the rate of past shipments). Lines already past their promised date, or with none, are listed apart and not placed in a week, because no arrival date is guessed. Gives the first week the SKU falls below safety stock or short.',
  parameters: { sku: { type: 'string', description: 'The SKU, or the item\'s name.' }, weeks: { type: 'integer', minimum: 1, maximum: 12, description: '4 by default.' } },
  required: ['sku'],
  available: (facts) => Boolean(facts.inventory) && Boolean(facts.asOf || facts.today),
  run(args, { facts }) {
    return aiStockProjection(facts, { sku: args.sku, weeks: args.weeks || 4 })
  },
})

const OPERATIONS = ['sum', 'difference', 'product', 'ratio', 'percent', 'percent_change', 'average', 'days_between', 'add_days']
const ISO_DAY = '^\\d{4}-\\d{2}-\\d{2}$'
const dayNumber = (day) => Date.parse(`${day}T00:00:00Z`) / 86400000
// Several figures in one call (2026-11-04: a longer explanation spent the
// answer's 12 calls on one calculation each).
const MAX_CALCULATIONS = 20
const isDayText = (value) => typeof value === 'string' && new RegExp(ISO_DAY).test(value)
// One calculation from the model's list, checked as the parameters would be:
// the validator does not look inside the list's items.
function calculationOf(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { error: 'invalid_arguments', details: ['each calculation must be an object'] }
  if (!OPERATIONS.includes(entry.operation)) return { error: 'invalid_arguments', details: [`operation must be one of ${OPERATIONS.join(', ')}`] }
  if (entry.values !== undefined && (!Array.isArray(entry.values) || entry.values.length > 50 || entry.values.some((value) => typeof value !== 'number' || !Number.isFinite(value)))) return { error: 'invalid_arguments', details: ['values must be up to 50 numbers'] }
  if (entry.dates !== undefined && (!Array.isArray(entry.dates) || entry.dates.length > 2 || !entry.dates.every(isDayText))) return { error: 'invalid_arguments', details: ['dates must be up to 2 YYYY-MM-DD dates'] }
  return calculateOne(entry)
}
const calculate = defineAiTool({
  name: 'calculate',
  description: `Arithmetic done by the server, for every figure the answer derives instead of reading: sum or average of values; difference (first minus second); product (the values multiplied, such as a quantity times a unit price); ratio (first divided by second); percent (first as a percent of second); percent_change (from first to second); days_between two dates; add_days to a date. For several figures, pass calculations, up to ${MAX_CALCULATIONS} in one call, each with a short label. The answer may state a derived figure only if it came from here.`,
  parameters: {
    operation: { type: 'string', enum: OPERATIONS },
    values: { type: 'array', items: { type: 'number' }, maxItems: 50, description: 'The numbers, from tool results.' },
    dates: { type: 'array', items: { type: 'string', pattern: ISO_DAY }, maxItems: 2, description: 'YYYY-MM-DD dates for days_between and add_days.' },
    calculations: {
      type: 'array',
      maxItems: MAX_CALCULATIONS,
      description: 'Several calculations at once, instead of operation, values and dates: each { label, operation, values, dates }.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', maxLength: 60, description: 'What the figure is, such as "SKU-123 cost".' },
          operation: { type: 'string', enum: OPERATIONS },
          values: { type: 'array', items: { type: 'number' }, maxItems: 50 },
          dates: { type: 'array', items: { type: 'string', pattern: ISO_DAY }, maxItems: 2 },
        },
        required: ['operation'],
      },
    },
  },
  available: () => true,
  run(args) {
    if (Array.isArray(args.calculations) && args.calculations.length) {
      return { results: args.calculations.map((entry) => ({ label: typeof entry?.label === 'string' ? entry.label.slice(0, 60) : null, operation: OPERATIONS.includes(entry?.operation) ? entry.operation : null, ...calculationOf(entry) })) }
    }
    if (!args.operation) return { error: 'invalid_arguments', details: ['give operation (with values or dates), or calculations'] }
    return calculateOne(args)
  },
})

// One calculation: { operation, values, dates } → { result, unit? } or an error.
function calculateOne(args) {
  const values = array(args.values)
  const dates = array(args.dates)
  const need = (count) => (values.length < count ? { error: 'invalid_arguments', details: [`${args.operation} needs ${count} value(s)`] } : null)
  const round = (value) => Math.round(value * 10000) / 10000
  switch (args.operation) {
    case 'sum': return need(1) || { result: round(values.reduce((total, value) => total + value, 0)) }
    case 'average': return need(1) || { result: round(values.reduce((total, value) => total + value, 0) / values.length) }
    case 'difference': return need(2) || { result: round(values[0] - values[1]) }
    case 'product': return need(2) || { result: round(values.reduce((total, value) => total * value, 1)) }
    case 'ratio': return need(2) || (values[1] === 0 ? { error: 'division_by_zero' } : { result: round(values[0] / values[1]) })
    case 'percent': return need(2) || (values[1] === 0 ? { error: 'division_by_zero' } : { result: round((values[0] / values[1]) * 100), unit: 'percent' })
    case 'percent_change': return need(2) || (values[0] === 0 ? { error: 'division_by_zero' } : { result: round(((values[1] - values[0]) / Math.abs(values[0])) * 100), unit: 'percent' })
    case 'days_between': return dates.length < 2 ? { error: 'invalid_arguments', details: ['days_between needs two dates'] } : { result: dayNumber(dates[1]) - dayNumber(dates[0]), unit: 'days' }
    case 'add_days': {
      if (dates.length < 1 || values.length < 1 || !Number.isInteger(values[0])) return { error: 'invalid_arguments', details: ['add_days needs a date and a whole number of days'] }
      return { result: new Date((dayNumber(dates[0]) + values[0]) * 86400000).toISOString().slice(0, 10) }
    }
    default: return { error: 'invalid_arguments' }
  }
}

// The tools over the facts, then those that read services with the
// request's context (ai-read-service-tools.mjs).
export const AI_READ_TOOLS = Object.freeze([
  workspaceSummary, listPurchaseOrders, getPurchaseOrder, stockPosition, stockProjection, listSalesOrders, listReceipts, listSupplierInvoices,
  listPurchaseRequests, listRfqs, listSuppliers, spendAnalysis, supplierPerformance, lateOrderImpact, calculate,
  ...AI_READ_SERVICE_TOOLS,
])
