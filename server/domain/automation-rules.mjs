import { createHash } from 'node:crypto'
import { comesBack } from './decision-items.mjs'
import { COVERING_REQUEST_STATUSES } from './decision-drafts.mjs'

// Standing instructions (docs/ai-onboarding-and-automation-design.md §4,
// decisions A1-A6): what an instruction may say, what a run would make, and
// what it leaves out. Everything here is pure; the service
// (server/services/automation-service.mjs) reads and writes.
//
// An instruction is one of a closed set of templates with typed values. The
// first one, reorder_drafts, makes draft purchase requests for the items the
// reorder list says to order now, one request per supplier. No model is asked
// when it runs: the same records give the same drafts. A run never submits,
// sends, approves, posts, pays or deletes anything.

export const AUTOMATION_TEMPLATES = Object.freeze(['reorder_drafts'])
export const AUTOMATION_RULE_STATES = Object.freeze({ on: 'on', paused: 'paused', off: 'off' })
export const AUTOMATION_RUN_STATES = Object.freeze({ running: 'running', done: 'done', failed: 'failed', skipped: 'skipped' })
// Why the system paused a rule. The owner switches it on again after a new
// dry run.
export const AUTOMATION_PAUSE_REASONS = Object.freeze({
  // The owner's account is disabled or no longer in the workspace.
  ownerInactive: 'owner_inactive',
  // The owner lost a permission the instruction needs.
  permissionLost: 'permission_lost',
  // The owner no longer sees every warehouse, and a reorder point covers all.
  warehouseScope: 'warehouse_scope',
  // The drafts of the last AUTOMATION_CANCELLED_RUNS runs were all cancelled (A6).
  draftsCancelled: 'drafts_cancelled',
})
export const AUTOMATION_CANCELLED_RUNS = 3
export const AUTOMATION_RULES_PER_WORKSPACE = 20
// Limits of one run (A3), the amount in the workspace currency. An owner may
// set lower ones; raising them needs an administrator's setting, not built yet.
export const AUTOMATION_LIMITS = Object.freeze({ drafts: 10, amount: 5000 })
export const AUTOMATION_SENTENCE_MAX = 500
// What reorder_drafts needs of its owner, checked at every run: raising a
// request, reading the stock it is sized from, and reading prices, since the
// amount limit cannot be checked without them.
export const REORDER_DRAFTS_PERMISSIONS = Object.freeze(['procurement.purchase_request.create', 'inventory.balance.read', 'procurement.prices.read'])
// Reads that must be whole for a quantity to be right. Shipments cut short
// only make daily demand look lower, so that one is noted on the run instead.
export const AUTOMATION_WHOLE_READS = Object.freeze(['items', 'inventory_items', 'sales_orders', 'purchase_orders', 'purchase_requests'])
// How many left-out items a run record lists; its counts hold them all.
export const AUTOMATION_LEFT_OUT_LISTED = 200

const array = (value) => (Array.isArray(value) ? value : [])
const text = (value) => String(value ?? '').trim()
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const SCALE = 10_000

export class AutomationError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.name = 'AutomationError'
    this.status = status
    this.code = code
    if (details) this.details = details
  }
}
const invalid = (field, message) => new AutomationError(400, 'AUTOMATION_RULE_INVALID', message, { field })

// The instruction as it is saved: { template, parameters, trigger, limits },
// with nothing the sender added beyond them.
export function parseAutomationSpec(input) {
  const spec = isObject(input) ? input : {}
  const template = text(spec.template)
  if (!AUTOMATION_TEMPLATES.includes(template)) throw invalid('template', 'Choose one of the instructions FlowChain can run.')
  const parameters = spec.parameters === undefined ? {} : spec.parameters
  // reorder_drafts takes every item on the reorder list; a parameter nobody
  // reads would look like a choice that was kept.
  if (!isObject(parameters) || Object.keys(parameters).length) throw invalid('parameters', 'This instruction takes no other settings.')
  const trigger = isObject(spec.trigger) ? spec.trigger : {}
  const frequency = text(trigger.frequency)
  if (!['daily', 'weekly'].includes(frequency)) throw invalid('trigger.frequency', 'Choose daily or weekly.')
  const time = text(trigger.time)
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw invalid('trigger.time', 'Enter the time as HH:MM.')
  // 1 is Monday and 7 Sunday, as ISO 8601 numbers them.
  const weekday = frequency === 'weekly' ? Number(trigger.weekday) : null
  if (frequency === 'weekly' && !(Number.isInteger(weekday) && weekday >= 1 && weekday <= 7)) throw invalid('trigger.weekday', 'Choose the day of the week.')
  const asked = isObject(spec.limits) ? spec.limits : {}
  const drafts = asked.drafts === undefined ? AUTOMATION_LIMITS.drafts : asked.drafts
  const amount = asked.amount === undefined ? AUTOMATION_LIMITS.amount : asked.amount
  if (!Number.isInteger(drafts) || drafts < 1 || drafts > AUTOMATION_LIMITS.drafts) throw invalid('limits.drafts', `A run makes 1 to ${AUTOMATION_LIMITS.drafts} drafts.`)
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > AUTOMATION_LIMITS.amount) throw invalid('limits.amount', `A run drafts at most ${AUTOMATION_LIMITS.amount} in the workspace currency.`)
  return { template, parameters: {}, trigger: { frequency, weekday, time }, limits: { drafts, amount } }
}

// Ties a dry run to exactly the instruction it was made for: switching a rule
// on or changing it needs the fingerprint its dry run gave (§4.6).
export function automationFingerprint(spec, { tenantId, ownerId }) {
  const { template, parameters, trigger, limits } = spec
  return createHash('sha256').update(JSON.stringify([text(tenantId), text(ownerId), template, parameters, trigger.frequency, trigger.weekday, trigger.time, limits.drafts, limits.amount])).digest('hex')
}

// Whether a decision on Today still keeps an item out of the drafts. Today
// itself brings an item back when it is opened; a run must not wait for that.
// entry: the reorder list's row.
export function stillSetAside(item, entry, today) {
  if (!item) return false
  const covered = array(entry.requests).some((request) => COVERING_REQUEST_STATUSES.includes(text(request.status)))
  return !comesBack(item, { kind: 'reorder_now', date: null, detail: { shortfall: entry.shortfall } }, today, { covered })
}

const units = (value) => BigInt(Math.round(Number(value) * SCALE))
// As the purchase request command rounds a line: four places, half up.
const lineUnits = (quantity, price) => (units(quantity) * units(price) + BigInt(SCALE / 2)) / BigInt(SCALE)
const fromUnits = (value) => Number(value) / SCALE

// The requests a run makes, from the lines it may draft: one per supplier, in
// the order of the reorder list, each kept whole. A request that would pass a
// limit is left out whole and the next one is still tried, so one large order
// does not stop the small ones.
// lines: { itemId, sku, itemName, unit, quantity, unitPrice, supplierId,
// supplierName, warehouseId, needByDate }. made: the drafts an earlier try of
// the same run already made ({ amount }), counted in the limits.
export function planAutomationRequests(lines, { limits, made = [] }) {
  const bySupplier = new Map()
  for (const line of array(lines)) {
    const request = bySupplier.get(line.supplierId) || { supplierId: line.supplierId, supplierName: line.supplierName, amountUnits: 0n, lines: [] }
    request.lines.push(line)
    request.amountUnits += lineUnits(line.quantity, line.unitPrice)
    bySupplier.set(line.supplierId, request)
  }
  const requests = []
  const leftOut = []
  const limitsHit = new Set()
  let count = array(made).length
  let total = array(made).reduce((sum, entry) => sum + units(entry.amount || 0), 0n)
  for (const { amountUnits, ...request } of bySupplier.values()) {
    const over = count + 1 > limits.drafts ? 'limit_drafts' : total + amountUnits > units(limits.amount) ? 'limit_amount' : null
    if (over) {
      limitsHit.add(over)
      for (const line of request.lines) leftOut.push({ itemId: line.itemId, sku: line.sku, itemName: line.itemName, supplierId: line.supplierId, supplierName: line.supplierName, reason: over })
      continue
    }
    count += 1
    total += amountUnits
    requests.push({ ...request, amount: fromUnits(amountUnits) })
  }
  return { requests, leftOut, limitsHit: [...limitsHit] }
}

// Whether the last runs' drafts were all cancelled (A6). runs: the rule's
// finished runs since it was switched on that made drafts, newest first, each
// with its document ids; statusOf: the status of each document still there.
export function allDraftsCancelled(runs, statusOf) {
  const recent = array(runs).slice(0, AUTOMATION_CANCELLED_RUNS)
  if (recent.length < AUTOMATION_CANCELLED_RUNS) return false
  return recent.every((run) => run.documentIds.length > 0 && run.documentIds.every((id) => statusOf.get(id) === 'cancelled'))
}
