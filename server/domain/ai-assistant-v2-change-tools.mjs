import { AI_TOOL_LIMITS, aiToolRef, aiToolSupplier, defineAiTool } from './ai-read-tool-contract.mjs'
import { SALES_BASIS, salesDay, salesItem } from './ai-read-service-tools.mjs'
import { comparedPeriods, explainAmountChange, explainLateDeliveries, partyChanges, shortened } from './change-breakdown.mjs'
import { SUPPLIER_SCORECARD_RULES } from './supplier-scorecard.mjs'
import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'

// explain_change: what a change between two periods is made of (owner
// 2026-12-22: 把对话框好好做起来; docs/report-collaboration-design.md §5). "Why
// did we spend more in November?" could only be answered with two totals and
// a guess; this gives the parts, worked out in code (change-breakdown.mjs):
//
//   purchase_spend   committed purchase orders, as the reports count them
//                    (committed-purchases.mjs), for a reader who may see
//                    their amounts
//   sales            customer invoices (sales_summary's basis), added up by
//                    the database, so no period is cut short
//   late_deliveries  the supplier scorecard's deliveries, by promised date
//
// The parts are arithmetic. The result says so, and the answer never turns
// one into a cause the records do not hold.

const text = (value) => String(value ?? '').trim()
const array = (value) => (Array.isArray(value) ? value : [])
const fold = (value) => text(value).toLowerCase()
const number = (value) => Number(value) || 0
const upper = (value) => text(value).toUpperCase() || null
const rowsOf = (limit) => Math.min(AI_TOOL_LIMITS.rows, Math.max(1, limit || ROWS))
const can = (context, permission) => Boolean(context?.actor?.permissionCodes?.has?.(permission))
// Every request carries the parameters, so they stay short: the days are
// checked by comparedPeriods, the currency and the limit below.
const named = { type: 'string' }
const ROWS = 8
// One item's invoice lines in one period, read with their invoices.
const ITEM_LINES_MAX = 50000

const mayReadSales = (context) => Boolean(context?.actor && context.prisma) && can(context, 'finance.customer_invoice.read')
const COMPARED_AS = Object.freeze({
  months_before: 'as many whole months before',
  same_days_months_before: 'the same days, as many months before, because the last month is not over',
  days_before: 'the same number of days just before',
  given: 'the period asked for',
})
const READING = 'Arithmetic, not a cause: say the change is accounted for by these parts, never caused by them. in_both: the item is in both periods; price is the change in its average price times the quantity now, quantity the rest of its change. only_now and only_before: the item is in that period only, which does not say it is new or discontinued. not_split: a quantity is missing or the units differ. not_on_lines: tax, charges or documents without lines. A lower price is not a saving.'
const SPEND_BASIS = 'Committed purchase orders (approved, issued or received) by order date, as the reports count them; one closed short counts what was received. Ordered, not paid.'
const LATE_BASIS = 'Deliveries by the date first promised, late when received after it or still not received; the supplier scorecard\'s count.'

const inPeriod = (range) => (row) => row.date >= range.from && row.date <= range.to
const sameItem = (item) => (line) => (item.itemId && text(line.itemId) === item.itemId) || fold(line.sku) === fold(item.sku)

// The currency compared: the one asked for, else the workspace's when either
// period has it, else the one with the largest amount.
function currencyOf(asked, workspace, totals) {
  if (asked) return asked
  if (totals.has(workspace)) return workspace
  return [...totals].sort((a, b) => b[1].now + b[1].before - a[1].now - a[1].before)[0]?.[0] || workspace || null
}

function totalsOf(now, before) {
  const totals = new Map()
  const add = (rows, side) => { for (const row of rows) { const entry = totals.get(row.currency) || { now: 0, before: 0 }; entry[side] += number(row.amount); totals.set(row.currency, entry) } }
  add(now, 'now')
  add(before, 'before')
  return totals
}

// Documents added up by supplier or customer: [{ name, id, amount, documents }].
function byParty(rows) {
  const parties = new Map()
  for (const row of rows) {
    const key = text(row.party)
    const entry = parties.get(key) || { name: key, id: row.partyId || null, amount: 0, documents: 0 }
    entry.amount += number(row.amount)
    entry.documents += row.documents ?? 1
    parties.set(key, entry)
  }
  return [...parties.values()]
}

// --- purchase_spend ----------------------------------------------------------

function purchaseSides(facts, { periods, supplier, item }) {
  const scoped = facts.committedPurchases().filter((row) => !supplier || row.supplierId === supplier.id || (!row.supplierId && fold(row.supplier) === fold(supplier.name)))
  const side = (range) => {
    const orders = scoped.filter(inPeriod(range)).map((row) => {
      const lines = row.lines.filter((line) => !item || sameItem(item)(line))
      const amount = item ? (lines.some((line) => line.amount === null) ? null : lines.reduce((sum, line) => sum + line.amount, 0)) : row.amount
      return { ...row, lines, amount, party: row.supplier, partyId: row.supplierId }
    }).filter((row) => !item || row.lines.length)
    return { rows: orders.filter((row) => row.amount !== null), leftOut: orders.filter((row) => row.amount === null).length }
  }
  const now = side(periods.now)
  const before = side(periods.before)
  const of = (rows) => (currency) => {
    const kept = rows.filter((row) => row.currency === currency)
    return { rows: kept, lines: kept.flatMap((row) => row.lines.map((line) => ({ ...line, party: row.supplier }))) }
  }
  return { now: now.rows, before: before.rows, sideNow: of(now.rows), sideBefore: of(before.rows), leftOut: now.leftOut + before.leftOut }
}

// --- sales -------------------------------------------------------------------

const invoiceWhere = (context, range, party) => ({
  tenantId: context.tenantId, status: { notIn: ['draft', 'cancelled'] },
  invoiceDate: { gte: new Date(`${range.from}T00:00:00Z`), lt: new Date(`${addCalendarDays(range.to, 1)}T00:00:00Z`) },
  ...(party ? { customerNameSnapshot: { contains: text(party), mode: 'insensitive' } } : {}),
})

async function salesSides(context, { periods, party, item }) {
  const { prisma } = context
  // One item: its lines with their invoices. Otherwise the database adds up
  // the invoices by customer, then the lines by item.
  const itemSide = async (range) => {
    const found = await prisma.customerInvoiceLine.findMany({
      where: { customerInvoice: invoiceWhere(context, range, party), OR: [...(item.itemId ? [{ itemId: item.itemId }] : []), { sku: { equals: item.sku, mode: 'insensitive' } }] },
      select: { itemId: true, sku: true, itemName: true, quantity: true, unit: true, lineAmount: true, customerInvoice: { select: { id: true, currency: true, customerNameSnapshot: true } } },
      orderBy: { id: 'asc' }, take: ITEM_LINES_MAX + 1,
    })
    const lines = array(found).slice(0, ITEM_LINES_MAX).map((line) => ({ ...line, invoice: line.customerInvoice.id, currency: upper(line.customerInvoice.currency), party: text(line.customerInvoice.customerNameSnapshot) || null, amount: number(line.lineAmount) }))
    const invoices = new Map()
    for (const line of lines) {
      const entry = invoices.get(line.invoice) || { currency: line.currency, party: line.party, amount: 0, documents: 1 }
      entry.amount += line.amount
      invoices.set(line.invoice, entry)
    }
    return { rows: [...invoices.values()], linesOf: async (currency) => lines.filter((line) => line.currency === currency), cut: array(found).length > ITEM_LINES_MAX }
  }
  const wholeSide = async (range) => {
    const where = invoiceWhere(context, range, party)
    const groups = array(await prisma.customerInvoice.groupBy({ by: ['currency', 'customerNameSnapshot'], where, _sum: { subtotalAmount: true }, _count: { _all: true } }))
    const rows = groups.map((group) => ({ currency: upper(group.currency), stored: group.currency, party: text(group.customerNameSnapshot) || null, amount: number(group._sum?.subtotalAmount), documents: number(group._count?._all) }))
    const linesOf = async (currency) => {
      const stored = [...new Set(rows.filter((row) => row.currency === currency).map((row) => row.stored))]
      if (!stored.length) return []
      const lines = await prisma.customerInvoiceLine.groupBy({ by: ['itemId', 'sku', 'itemName', 'unit'], where: { customerInvoice: { ...where, currency: { in: stored } } }, _sum: { quantity: true, lineAmount: true } })
      return array(lines).map((line) => ({ itemId: line.itemId, sku: line.sku, itemName: line.itemName, unit: line.unit, quantity: number(line._sum?.quantity), amount: number(line._sum?.lineAmount) }))
    }
    return { rows, linesOf, cut: false }
  }
  const [now, before] = await Promise.all([periods.now, periods.before].map(item ? itemSide : wholeSide))
  const of = (side) => async (currency) => ({ rows: side.rows.filter((row) => row.currency === currency), lines: await side.linesOf(currency) })
  return { now: now.rows, before: before.rows, sideNow: of(now), sideBefore: of(before), leftOut: 0, cut: now.cut || before.cut }
}

// --- the result --------------------------------------------------------------

const documentsIn = (rows) => rows.reduce((sum, row) => sum + (row.documents ?? 1), 0)

async function amountChange(args, { facts, context, periods, item, supplier }) {
  const purchases = args.metric === 'purchase_spend'
  const sides = purchases ? purchaseSides(facts, { periods, supplier, item }) : await salesSides(context, { periods, party: args.party, item })
  const totals = totalsOf(sides.now, sides.before)
  const currency = currencyOf(upper(args.currency), upper(facts.currency), totals)
  const [now, before] = await Promise.all([sides.sideNow(currency), sides.sideBefore(currency)])
  const total = (side) => (item ? null : side.rows.reduce((sum, row) => sum + number(row.amount), 0))
  const { parts, items, ...figures } = explainAmountChange({ now: { lines: now.lines, total: total(now) }, before: { lines: before.lines, total: total(before) } })
  const ids = new Map([...now.rows, ...before.rows].filter((row) => row.partyId).map((row) => [text(row.party), row.partyId]))
  const limit = rowsOf(args.limit)
  const shownItems = shortened(items.map(({ itemId, parties, ...row }) => ({ ...row, ...(purchases && !supplier && parties.length ? { suppliers: parties } : {}), ...(itemId || row.sku ? { ref: aiToolRef('item', itemId || row.sku, row.sku) } : {}) })), limit)
  const shownParties = shortened(partyChanges(byParty(now.rows), byParty(before.rows)).map((row) => ({ ...row, ...(ids.has(row.name) ? { ref: aiToolRef('supplier', ids.get(row.name), row.name) } : {}) })), limit)
  const documentsNow = documentsIn(now.rows)
  const documentsBefore = documentsIn(before.rows)
  return {
    basis: purchases ? SPEND_BASIS : SALES_BASIS, currency, ...figures,
    documents: purchases ? 'purchase orders' : 'customer invoices', documentsNow, documentsBefore,
    ...(documentsBefore ? {} : { nothingBefore: 'No records in the earlier period: there is nothing to compare with, so do not call this growth.' }),
    parts, items: shownItems.rows, ...(shownItems.rest ? { moreItems: shownItems.rest } : {}),
    parties: shownParties.rows, ...(shownParties.rest ? { moreParties: shownParties.rest } : {}),
    ...(sides.leftOut ? { ordersWithoutAmountLeftOut: sides.leftOut } : {}),
    ...(sides.cut ? { onlyFirstLines: ITEM_LINES_MAX } : {}),
    otherCurrencies: [...totals].filter(([code]) => code !== currency).map(([code, entry]) => ({ currency: code, amountNow: Math.round(entry.now * 100) / 100, amountBefore: Math.round(entry.before * 100) / 100 })),
    reading: READING,
  }
}

async function lateDeliveries(args, { facts, periods, supplier }) {
  const { now, before } = periods
  const first = now.from < before.from ? now : before
  const last = first === now ? before : now
  // One read of the scorecard over both periods when they fit in it, so its
  // orders are read once.
  const spanned = Math.round((Date.parse(last.to) - Date.parse(first.from)) / 86_400_000) + 1 <= SUPPLIER_SCORECARD_RULES.maxPeriodDays
  const cards = await Promise.all((spanned ? [{ from: first.from, to: last.to }] : [first, last]).map(({ from, to }) => facts.supplierScorecard({ from, to, ...(supplier ? { supplierId: supplier.id } : {}) })))
  const { suppliers, ...figures } = explainLateDeliveries({ suppliers: mergedSuppliers(cards), now, before, minimumSample: SUPPLIER_SCORECARD_RULES.minimumSample })
  const shown = suppliers.slice(0, rowsOf(args.limit)).map(({ supplierId, ...row }) => ({ ...row, ref: aiToolRef('supplier', supplierId, row.name) }))
  const withheld = cards.flatMap((card) => array(card.suppliers)).reduce((sum, row) => sum + number(row.withheldCount), 0)
  return {
    basis: LATE_BASIS, ...figures, minimumDeliveriesForARate: SUPPLIER_SCORECARD_RULES.minimumSample,
    ...(figures.deliveriesBefore ? {} : { nothingBefore: 'No deliveries were promised in the earlier period: there is nothing to compare with.' }),
    suppliers: shown, ...(suppliers.length > shown.length ? { moreSuppliers: suppliers.length - shown.length } : {}),
    ...(withheld ? { deliveriesToOtherWarehousesLeftOut: withheld } : {}),
    reading: 'Counts, not a cause: say which suppliers account for the change, never why they were late.',
  }
}

function mergedSuppliers(cards) {
  const merged = new Map()
  for (const row of cards.flatMap((card) => array(card.suppliers))) {
    const entry = merged.get(row.supplierId) || { supplierId: row.supplierId, supplierName: row.supplierName, obligations: [] }
    entry.obligations.push(...array(row.obligations))
    merged.set(row.supplierId, entry)
  }
  return [...merged.values()]
}

const allowedMetrics = (facts, context) => ({
  purchase_spend: typeof facts?.committedPurchases === 'function',
  sales: mayReadSales(context),
  late_deliveries: typeof facts?.supplierScorecard === 'function',
})

const explainChange = defineAiTool({
  name: 'explain_change',
  description: 'What moved a figure between two periods (YYYY-MM-DD days), for "why did spend/sales go up": committed spend or invoiced sales by price, quantity, item and supplier or customer; late deliveries by supplier. Against the period before, unless compareFrom and compareTo are given.',
  parameters: {
    metric: { type: 'string', enum: ['purchase_spend', 'sales', 'late_deliveries'] },
    from: named, to: named, compareFrom: named, compareTo: named,
    sku: named, party: { type: 'string', description: 'One supplier or customer.' }, currency: named,
    limit: { type: 'integer' },
  },
  required: ['metric', 'from', 'to'],
  available: (facts, context) => Object.values(allowedMetrics(facts, context)).some(Boolean),
  assistantV2Only: true,
  async run(args, { facts, context }) {
    if (!allowedMetrics(facts, context)[args.metric]) return { error: 'not_allowed' }
    const periods = comparedPeriods(args, salesDay(facts.today || facts.asOf))
    if (periods.error) return { error: periods.error }
    const late = args.metric === 'late_deliveries'
    if (late && args.sku) return { error: 'sku_not_supported', details: ['late_deliveries counts whole deliveries: leave sku out'] }
    const found = args.sku ? salesItem(facts, args.sku) : null
    if (found?.error === 'ambiguous') return { error: 'ambiguous', candidates: found.candidates }
    // An SKU no item holds any more is still on its documents.
    const item = found ? { sku: found.sku || text(args.sku), itemId: found.itemId || null } : null
    const match = args.party && args.metric !== 'sales' ? aiToolSupplier(facts, args.party) : null
    if (match && !match.supplier) return { error: match.error, candidates: match.candidates || [] }
    const supplier = match?.supplier || null
    const scope = { facts, context, periods, item, supplier }
    const { basis, ...result } = late ? await lateDeliveries(args, scope) : await amountChange(args, scope)
    return {
      metric: args.metric, period: periods.now, ...(periods.endsToday ? { periodEndsToday: true } : {}),
      comparedWith: periods.before, comparedAs: COMPARED_AS[periods.basis], basis,
      ...(item ? { sku: item.sku } : {}), ...(supplier ? { supplier: supplier.name } : args.party ? { customer: args.party } : {}),
      ...result,
    }
  },
})

export const AI_ASSISTANT_V2_CHANGE_TOOLS = Object.freeze([explainChange])
