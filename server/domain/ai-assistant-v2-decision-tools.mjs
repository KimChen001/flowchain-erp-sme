import { readTodayForReader, todayDecisions } from '../services/today-read-service.mjs'
import { APPROVAL_ROW_PERMISSIONS } from './today-work.mjs'
import { AI_TOOL_LIMITS, aiToolPurchaseOrder, aiToolRef, defineAiTool } from './ai-read-tool-contract.mjs'

// The assistant's view of Today's decision items (docs/drafted-decisions-design.md
// §4.8): the same items, drafts and decisions the Today page shows, read the
// same way (server/services/today-read-service.mjs), so "what should I handle
// first?" and the welcome card agree with Today. The model reads compact
// rows: no email address and no contact name ever reach it. The chat's
// decision cards (show_decisions) fetch the full drafts themselves.

const text = (value) => String(value ?? '').trim()
const array = (value) => (Array.isArray(value) ? value : [])
const number = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))
const fold = (value) => text(value).toLowerCase()

const ENTITY_TYPES = Object.freeze({ reorder_now: 'item', purchase_order_overdue: 'purchase_order', purchase_request_to_convert: 'purchase_request', bill_exception: 'supplier_invoice' })

// What a draft prepares, in figures the answer may state.
function preparedOf(draft, today) {
  if (!draft) return null
  if (draft.type === 'purchase_request') {
    const lead = number(draft.supplier?.leadTimeDays)
    return {
      // The day an order placed today would arrive, by the recorded lead time.
      ...(lead !== null && lead >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(today || '')) ? { arrivesIfOrderedToday: addDays(today, lead) } : {}),
      type: 'purchase_request',
      quantity: number(draft.quantity), unit: draft.unit || null, supplier: draft.supplier?.name || null,
      raisedToMinimum: Boolean(draft.raisedToMinimum), minimumOrderQuantity: number(draft.supplier?.minimumOrderQuantity), leadTimeDays: number(draft.supplier?.leadTimeDays),
      shortfall: number(draft.shortfall), position: number(draft.position), reorderPoint: number(draft.reorderPoint), orderByDate: draft.orderByDate || null,
      openRequests: array(draft.openRequests).map((request) => request.number),
    }
  }
  if (draft.type === 'supplier_follow_up') {
    return {
      type: 'supplier_follow_up',
      orderNumber: draft.orderNumber, supplier: draft.supplier?.name || null, dueDate: draft.dueDate || null, overdueDays: number(draft.overdueDays),
      linesStillToReceive: array(draft.lines).length + (Number(draft.moreLines) || 0),
      lines: array(draft.lines).slice(0, 5).map((line) => ({ sku: line.sku || null, remaining: number(line.remaining), unit: line.unit || null, promisedDate: line.promisedDate || null })),
      // Whether an address is on record for the send step; never the address.
      emailOnRecord: Boolean(text(draft.supplier?.email)),
    }
  }
  if (draft.type === 'purchase_orders_from_request') {
    return {
      type: 'purchase_orders_from_request',
      requestNumber: draft.number,
      orders: array(draft.orders).map((order) => ({ supplier: order.supplierName, currency: order.currency, lines: order.lines })),
      linesMissingData: array(draft.missing).length,
    }
  }
  if (draft.type === 'invoice_exception') {
    // What the match found different and the likely cause the records show;
    // prices only for a reader who may see amounts (the draft leaves them null).
    return {
      type: 'invoice_exception',
      invoiceNumber: draft.invoiceNumber, orderNumber: draft.orderNumber || null, supplier: draft.supplier?.name || null, currency: draft.currency || null,
      step: draft.step,
      differences: array(draft.differences).slice(0, 5).map((row) => ({
        kind: row.kind, cause: row.cause || null, sku: row.sku || null, unit: row.unit || null,
        orderPrice: row.kind === 'price' ? number(row.expected) : null, invoicePrice: row.kind === 'price' ? number(row.actual) : null, percent: number(row.percent),
        ordered: number(row.ordered), received: number(row.received), previouslyInvoiced: number(row.previouslyInvoiced), invoiced: number(row.invoiced), missing: number(row.missing),
        expectedAmount: row.kind === 'amount' ? number(row.expected) : null, invoicedAmount: row.kind === 'amount' ? number(row.actual) : null,
        orderWithInvoicePrice: row.evidenceOrder || null,
      })),
      moreDifferences: Number(draft.moreDifferences) || 0,
      emailOnRecord: Boolean(text(draft.supplier?.email)),
    }
  }
  return null
}

function rowOf(entry) {
  const row = entry.row || {}
  return {
    key: entry.key, kind: row.kind, label: row.label || row.recordId, name: row.name || null,
    date: row.date || null, dateKind: row.dateKind || null, overdueDays: Number(row.overdueDays) || 0,
    ref: aiToolRef(row.entityType || ENTITY_TYPES[row.kind], row.recordId, row.label || row.recordId),
  }
}

const ALSO_WAITING = 20
const alsoWaiting = (entries) => entries.filter((entry) => entry.row?.kind !== 'reorder_now').slice(0, ALSO_WAITING).map((entry) => {
  const { key, kind, label, name, overdueDays, ref } = rowOf(entry)
  return { key, kind, label, name, overdueDays, ref }
})

// The tool's result from the Today decisions (todayDecisions).
const addDays = (day, days) => {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

// Counts over every waiting item, not only the rows listed (2026-11-13: with
// 27 held invoices and 10 rows listed, "how many charge more than the order"
// was answered 10): per kind, and for held invoices how many have each kind
// of difference, each likely cause, and a price above the order's.
function waitingCounts(waiting) {
  const byKind = {}
  for (const entry of waiting) byKind[entry.row?.kind] = (byKind[entry.row?.kind] || 0) + 1
  const held = waiting.filter((entry) => entry.draft?.type === 'invoice_exception')
  if (!held.length) return { waitingByKind: byKind }
  const withDifference = {}
  const byCause = {}
  let priceAboveOrder = 0
  for (const entry of held) {
    const differences = array(entry.draft.differences)
    for (const kind of new Set(differences.map((row) => row.kind))) withDifference[kind] = (withDifference[kind] || 0) + 1
    for (const cause of new Set(differences.map((row) => row.cause).filter(Boolean))) byCause[cause] = (byCause[cause] || 0) + 1
    if (differences.some((row) => row.kind === 'price' && number(row.actual) !== null && number(row.expected) !== null && number(row.actual) > number(row.expected))) priceAboveOrder += 1
  }
  return { waitingByKind: byKind, heldInvoices: { total: held.length, withDifference, byCause, priceAboveOrder } }
}

// The approvals waiting for this user on Today, beside the decisions: the
// same rows the Today page shows them (only those they may give). The
// decisions hold the four prepared kinds only, so "what is waiting for my
// approval?" answered from them alone said none was (2026-11-20 question
// set, sme-waiting-approval-en: "None of them is an approval step assigned
// to you" with two requests and an order waiting for the asker).
function approvalsOf(workRows, take) {
  const rows = array(workRows).filter((row) => Object.hasOwn(APPROVAL_ROW_PERMISSIONS, row?.kind))
  return {
    approvalsTotal: rows.length,
    approvals: rows.slice(0, take).map((row) => ({
      kind: row.kind, label: row.label || row.recordId, name: row.name || null, date: row.date || null, dateKind: row.dateKind || null,
      ref: aiToolRef(row.entityType, row.recordId, row.label || row.recordId),
    })),
  }
}

export function decisionItemsResult(decisions, { include = 'waiting', limit = 10 } = {}, { today = null, workRows = null } = {}) {
  const waiting = array(decisions.waiting)
  const setAside = array(decisions.setAside)
  const take = Math.min(Math.max(Number(limit) || 10, 1), AI_TOOL_LIMITS.maxRows)
  return {
    // The person decides on each with their own click, in the card.
    canDecide: decisions.canDecide === true,
    supplierEmailOn: decisions.supplierEmail?.canSend === true,
    waitingTotal: waiting.length,
    setAsideTotal: setAside.length,
    ...waitingCounts(waiting),
    ...(Array.isArray(workRows) && include !== 'set_aside' ? approvalsOf(workRows, take) : {}),
    ...(include !== 'set_aside' ? {
      waiting: waiting.slice(0, take).map((entry) => ({ ...rowOf(entry), returned: entry.returned === true, prepared: preparedOf(entry.draft, today) })),
      // Orders, requests and invoices past those rows, by key, so their cards
      // can be shown too (2026-12-31: of a supplier's two late orders only
      // the listed one was chased). Items to reorder have the reorder list.
      ...(alsoWaiting(waiting.slice(take)).length ? { alsoWaiting: alsoWaiting(waiting.slice(take)) } : {}),
    } : {}),
    ...(include !== 'waiting' ? {
      setAside: setAside.slice(0, take).map((entry) => ({
        ...rowOf(entry), decision: entry.decision, reasonCode: entry.reasonCode || null, note: entry.note ? text(entry.note).slice(0, AI_TOOL_LIMITS.text) : null,
        returnOn: entry.returnOn || null, decidedOn: entry.decidedOn || null, decidedBy: entry.decidedBy?.name || null,
        documentNumber: entry.documentNumber || null,
      })),
    } : {}),
  }
}

// Read through the request's own services when it carries them
// (aiReadServices, as the other read tools do in tests), else Today's read.
async function readDecisions(context) {
  const route = context?.routeContext
  if (!route) return { error: 'decisions_unavailable' }
  const injected = route.aiReadServices?.todayDecisions
  if (typeof injected === 'function') {
    const decisions = await injected()
    return decisions?.available ? { decisions } : { error: 'decisions_unavailable' }
  }
  try {
    const reader = await readTodayForReader(route)
    const decisions = await todayDecisions(route, reader)
    return decisions.available ? { decisions, reader } : { error: 'decisions_unavailable' }
  } catch {
    return { error: 'decisions_unavailable' }
  }
}

export const decisionItemsTool = defineAiTool({
  name: 'decision_items',
  description: 'The decisions waiting for this user on Today, each with the next step FlowChain prepared, and the ones set aside: the same items the Today page shows. Kinds: reorder_now (prepared: a purchase request with its supplier and quantity, the shortfall raised to the supplier\'s minimum order), purchase_order_overdue (prepared: a follow-up to the supplier with the lines still to receive), purchase_request_to_convert (prepared: the purchase orders the approved request would make) and bill_exception (a held supplier invoice; prepared: each difference with its kind, likely cause and the step). waiting rows are in Today\'s order: the earliest of each kind first, then the rest by date; returned marks one that came back after being set aside. setAside rows say what was decided (not_now until returnOn, not_needed with a reasonCode, chased, accepted, covered by an open request), by whom and when. waitingTotal, waitingByKind and heldInvoices (by difference, byCause, priceAboveOrder) count every item, beyond the rows listed: answer "how many" from them, never by counting rows. canDecide: whether this user may act on them; supplierEmailOn: whether a follow-up can be emailed from the card. Use it for "what should I handle first?" and what is waiting for a decision, then show_decisions to show the cards.',
  parameters: {
    include: { type: 'string', enum: ['waiting', 'set_aside', 'all'], description: 'waiting by default.' },
    limit: { type: 'integer', minimum: 1, maximum: AI_TOOL_LIMITS.maxRows, description: '10 by default.' },
  },
  available: (_facts, context) => Boolean(context?.routeContext && context.prisma && context.tenantId),
  assistantV2Only: true,
  async run(args, { context }) {
    const read = await readDecisions(context)
    if (read.error) return read
    return decisionItemsResult(read.decisions, args, { today: read.reader?.today || context.today || null, workRows: read.reader?.work?.all ?? null })
  },
})

// The record a history question names: a purchase order by its number, an
// item by its SKU, a purchase request by its number, or a supplier invoice
// by its number (design audit 2026-11-15, L5-09: invoices could not be asked
// about), among what the user may read. An invoice outside the facts' lists
// is looked up by its number for a reader of supplier invoices.
async function historyRecord(facts, query, context) {
  const po = facts.purchaseOrders ? aiToolPurchaseOrder(facts, query) : null
  if (po) return { entityType: 'purchase_order', recordId: po.id, label: po.orderNumber }
  const item = [...array(facts.inventory?.rows), ...array(facts.inventory?.masterOnly)].find((row) => fold(row.sku) === fold(query))
  if (item?.itemId) return { entityType: 'item', recordId: item.itemId, label: item.sku }
  const request = [...array(facts.purchaseRequests?.open), ...array(facts.purchaseRequests?.rows)].find((row) => fold(row.number) === fold(query) || fold(row.id) === fold(query))
  if (request) return { entityType: 'purchase_request', recordId: request.id, label: request.number || request.id }
  if (!facts.invoices) return null
  const invoice = [...array(facts.invoices.variances), ...array(facts.invoices.recent)].find((row) => fold(row.invoiceNumber) === fold(query) || fold(row.id) === fold(query))
  if (invoice) return { entityType: 'supplier_invoice', recordId: invoice.id, label: invoice.invoiceNumber || invoice.id }
  if (!context?.actor?.permissionCodes?.has?.('finance.supplier_invoice.read') || typeof context.prisma?.supplierInvoice?.findFirst !== 'function') return null
  const stored = await context.prisma.supplierInvoice.findFirst({ where: { tenantId: context.tenantId, invoiceNumber: text(query) }, select: { id: true, invoiceNumber: true } }).catch(() => null)
  return stored ? { entityType: 'supplier_invoice', recordId: stored.id, label: stored.invoiceNumber || stored.id } : null
}

// A record's decision items and the follow-up emails sent on it, newest first.
function prismaHistory(prisma) {
  if (!prisma?.decisionItem) return null
  return {
    async read({ tenantId, recordId, entityType }) {
      const items = await prisma.decisionItem.findMany({
        where: { tenantId, recordId },
        include: { decidedBy: { select: { name: true } } },
        orderBy: { raisedAt: 'desc' },
        take: 10,
      })
      const emails = entityType === 'purchase_order'
        ? await prisma.auditLog.findMany({ where: { tenantId, entityType: 'purchase_order', entityId: recordId, action: 'supplier_follow_up_sent' }, select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 10 })
        : []
      return { items, emails }
    },
  }
}

const day = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value ? String(value).slice(0, 10) : null)

export const decisionHistoryTool = defineAiTool({
  name: 'decision_history',
  description: 'What was decided on one record on Today, newest first: each time it came up (raisedOn), what was decided (not_now, not_needed with a reasonCode, chased, accepted, covered), by whom and when, and how it ended (resolved when the record no longer needed it, expired when that happened before anyone decided). emailedOn lists the days a follow-up was emailed to the supplier. Use it for "did we chase PO-…?", "why isn\'t 22423 on Today?" or "who set this aside?".',
  parameters: {
    record: { type: 'string', description: 'A purchase order, purchase request or supplier invoice number, or a SKU.' },
  },
  required: ['record'],
  available: (_facts, context) => Boolean(context?.prisma && context.tenantId),
  assistantV2Only: true,
  async run(args, { facts, context }) {
    const record = await historyRecord(facts, args.record, context)
    if (!record) return { error: 'not_found' }
    const store = context.routeContext?.aiReadServices?.decisionHistory || prismaHistory(context.prisma)
    if (!store) return { error: 'decisions_unavailable' }
    const { items, emails } = await store.read({ tenantId: context.tenantId, recordId: String(record.recordId), entityType: record.entityType })
    return {
      record: { label: record.label, ref: aiToolRef(record.entityType, record.recordId, record.label) },
      items: items.map((item) => ({
        kind: item.kind, state: item.state, raisedOn: item.snapshot?.raisedOn || day(item.raisedAt),
        decision: item.decision || null, reasonCode: item.reasonCode || null, note: item.note ? text(item.note).slice(0, AI_TOOL_LIMITS.text) : null,
        decidedOn: item.snapshot?.decidedOn || day(item.decidedAt), decidedBy: item.decidedBy?.name || null, returnOn: item.returnOn || null,
        endedOn: day(item.resolvedAt),
      })),
      emailedOn: [...new Set(emails.map((row) => day(row.createdAt)))],
    }
  },
})
