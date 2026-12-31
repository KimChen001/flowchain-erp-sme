import { BATCH_RECORD_ACTIONS, CHART_KINDS, CHOICE_PROMPTS, DECISION_CARDS_MAX, NEW_SUPPLIER_LINK, ORDER_CHANGE_ROWS, PR_FORM_LINES, RECORD_ACTION_TYPES, RECORD_BATCH_MAX, RECORD_EMPHASES, REORDER_POINT_ROWS, RFQ_INVITATION_LINES, RFQ_INVITATION_SUPPLIERS, SETUP_FORM_ROWS, SETUP_STEP_IDS, refSchema, safeParsePartProps } from '../../shared/assistant-protocol.mjs'
import { RECORD_ACTION_RULES, recordActionsNow } from '../../shared/assistant-record-actions.mjs'
import { PURCHASE_SUGGESTION_SOURCES, suggestNeedByDate } from '../../shared/purchase-suggestion.mjs'
import { can } from '../auth/authorization-service.mjs'
import { PURCHASE_REQUEST_PERMISSIONS } from '../services/procurement-request-command-service.mjs'
import { PURCHASE_ORDER_COMMANDS } from './procurement-db-command-service.mjs'
import { PURCHASE_ORDER_STATUS, PURCHASE_REQUEST_STATUS, RFQ_STATUS } from './procurement-workflow.mjs'
import { RFQ_SUPPLIER_PARTICIPATION_STATUS, normalizeProcurementAuthorityStatus } from './procurement-status-authority.mjs'
import { AI_READ_TOOL_COLUMNS } from './ai-read-tool-runner.mjs'
import { aiSkillVisibility } from './ai-skill-registry.mjs'
import { askedSteps, asksToReject, leftOutItems, saysNotToReject } from './asked-record-steps.mjs'
import { checkAiModelFirstGrounding } from './ai-model-first-grounding.mjs'
import { aiSkillUnitLabel } from './ai-skill-copy.mjs'
import { itemStockUnit } from './item-stock-unit.mjs'
import { findPaymentTerm } from './standard-payment-terms.mjs'
import { capabilityForEnvironment } from './capability-registry.mjs'
import { OrderChangePreviewError, previewOrderChange } from './order-change-preview.mjs'
import { approvalAuthorIds, approverStanding, mayApprove } from './self-approval.mjs'
import { supplierInvoiceSteps } from './operational-finance-read-service.mjs'
import { customerInvoiceSteps, customerPastDue } from './operational-finance-o2c-read-service.mjs'
import { awaitingReceipt } from './operational-finance-policy.mjs'
import { canPostShipment, salesOrderSteps } from './outbound-workbench-read-service.mjs'
import { currentSalesOrderLines } from './sales-order-revision.mjs'
import { rfqComparisonEligibility, rfqRevisionCoverage } from './rfq-comparison-eligibility.mjs'

// The UI tools of assistant v2 (docs/ai-assistant-v2-design.md §3.6, §4, §4.1,
// §5.2). The model never writes a figure: it names a data tool result of this
// answer (its source) and the columns, refs or keys to show, and the server
// builds the part's props from that result's rows. A column must be one the
// data tool declares (AI_READ_TOOL_COLUMNS), a ref must be in the result, and
// the props must pass the stream protocol, or the model gets an error in
// English to correct its call.
//
// A source is the handle the loop puts on each data result the model reads
// ("list_purchase_orders#1": the tool and its count in this answer). Models
// on chat completions providers name a call by its tool, not by the call id
// (measured 2026-11-02 on Sonnet 5.5 and GPT-5.5), so the tool's name alone
// (its latest result; "functions." in front is ignored) and the tool_use id
// are taken too.
//
// build(input, ctx) with ctx = { results: Map<toolUseId, { tool, output }>,
// facts, actor, language, threadId, messageId, partId, userNamedSkus,
// userText, prisma, tenantId, workspaceCurrency } returns (or resolves to)
// { component, props, refs } or { error: { code, message } }. `output` is the
// data tool's result as the model read it. The display tools (display: true)
// are the ones the loop withdraws after repeated failures.
//
// One UI tool takes values from the user rather than from a result: the setup
// card (suggest_setup_records) shows the suppliers and items the user typed or
// pasted. Each value must be in the user's own words of this conversation
// (userText); the server reads the workspace's records for duplicates and
// marks what is wrong with each row, and nothing is created until the user
// clicks Create in the card. The request form takes the same check for the
// price, currency and lead time of a supplier the user named that the item
// has not approved yet, which the form adds when the user clicks Create.

const text = (value) => String(value ?? '').trim()
const array = (value) => (Array.isArray(value) ? value : [])
const fold = (value) => text(value).toLowerCase()
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
// A number as recorded: several services return decimals as strings ("4.2000").
const numberOf = (value) => (isNumber(value) ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : null)
// A calendar day, or a timestamp on one; 2026-02-30 is not a day.
function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return false
  const time = Date.parse(`${value.slice(0, 10)}T00:00:00Z`)
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value.slice(0, 10)
}
const isCode = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value)
const currencyCode = (value) => (typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : null)
const at = (value, path) => (path ? path.split('.').reduce((entry, key) => (entry === null || entry === undefined ? undefined : entry[key]), value) : value)
const missing = (value) => value === null || value === undefined
// A dated signal ({ kind, days, date }, as supplier_risks returns it) reads as its day.
const isWhen = (value) => isObject(value) && typeof value.kind === 'string' && 'date' in value && !('ref' in value)
const valueAt = (row, key) => {
  const value = at(row, key)
  return isWhen(value) ? value.date ?? null : value
}
const fail = (code, message) => ({ error: { code, message } })
const MAX_TEXT = 200
const TABLE_ROWS = 20
// The page that lists every row of a data tool, for the table's "Show all"
// (2026-11-22: a reorder answer showed 20 of 64 items due with no way to
// the rest).
const LIST_ROUTES = Object.freeze({ reorder_list: 'inventory:reorder' })
const CHART_POINTS = 60

// The input schemas the model sees double as the first check of its input.
// Only the keywords used below are understood.
function invalidInput(schema, value, path = 'input') {
  if (schema.type === 'object') {
    if (!isObject(value)) return `${path} must be an object`
    for (const key of Object.keys(value)) if (!schema.properties[key]) return `${path} has an unknown field ${key}`
    for (const key of schema.required || []) if (value[key] === undefined || value[key] === null) return `${path}.${key} is required`
    for (const [key, rule] of Object.entries(schema.properties)) {
      if (value[key] === undefined || value[key] === null) continue
      const problem = invalidInput(rule, value[key], `${path}.${key}`)
      if (problem) return problem
    }
    return null
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${path} must be a list`
    if (value.length < (schema.minItems ?? 0) || value.length > schema.maxItems) return `${path} takes ${schema.minItems ?? 0} to ${schema.maxItems} entries`
    for (const [index, entry] of value.entries()) {
      const problem = invalidInput(schema.items, entry, `${path}[${index}]`)
      if (problem) return problem
    }
    return null
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return `${path} must be a string`
    if (schema.enum && !schema.enum.includes(value)) return `${path} must be one of ${schema.enum.join(', ')}`
    if (value.length < (schema.minLength ?? 0) || value.length > schema.maxLength) return `${path} must be ${schema.minLength ?? 0} to ${schema.maxLength} characters`
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${path} has the wrong format`
    return null
  }
  if (!isNumber(value) || (schema.type === 'integer' && !Number.isInteger(value))) return `${path} must be ${schema.type === 'integer' ? 'a whole number' : 'a number'}`
  if ((schema.minimum !== undefined && value < schema.minimum) || (schema.maximum !== undefined && value > schema.maximum)) return `${path} must be between ${schema.minimum} and ${schema.maximum}`
  if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) return `${path} must be above ${schema.exclusiveMinimum}`
  return null
}

const sourceParam = { type: 'string', minLength: 1, maxLength: 120, description: 'The source of a data tool result of this answer, exactly as the result gives it, for example list_purchase_orders#1.' }
// A ref as the result gives it; the label is the result's, so the model's is not used.
const refParam = { type: 'object', properties: { type: { type: 'string', minLength: 1, maxLength: 40 }, id: { type: 'string', minLength: 1, maxLength: 120 }, label: { type: 'string', maxLength: 200 } }, required: ['type', 'id'], additionalProperties: false }
const titleParam = { type: 'string', minLength: 1, maxLength: 120, description: 'A short heading in the answer\'s language.' }
const listParam = { type: 'string', minLength: 1, maxLength: 64, description: 'Which list of the result when it has several (for example months or suppliers of spend_analysis). By default the first list that has every column.' }

// Each data result of this answer by its handle, in the order the results
// came: the nth result of a tool is "<tool>#n".
export function aiUiSourceHandles(results) {
  const handles = new Map()
  const counts = new Map()
  for (const [id, entry] of results instanceof Map ? results : []) {
    if (!AI_READ_TOOL_COLUMNS[entry?.tool]) continue
    counts.set(entry.tool, (counts.get(entry.tool) || 0) + 1)
    handles.set(id, `${entry.tool}#${counts.get(entry.tool)}`)
  }
  return handles
}

// The data tool result a UI tool names: one of this answer's, by its handle,
// its tool_use id or its tool's name (the latest result of that tool). The
// part's source is the call it resolved to (its tool_use id), which also
// stands for it in a form's suggestion trail; a handle is numbered per answer.
function sourceOf(ctx, reference) {
  const results = ctx?.results instanceof Map ? ctx.results : new Map()
  const handles = aiUiSourceHandles(results)
  const name = text(reference).replace(/^functions\./, '')
  let id = results.has(reference) ? reference : [...handles].find(([, handle]) => handle === name)?.[0]
  if (id === undefined) id = [...results].filter(([, entry]) => entry?.tool === name).at(-1)?.[0]
  const entry = id === undefined ? undefined : results.get(id)
  if (!entry) {
    const known = [...handles.values()]
    return fail('source_missing', known.length
      ? `No data result of this answer is called ${reference}. Pass source exactly as a result gives it: ${known.join(', ')}.`
      : 'No data tool has returned a result in this answer yet. Call a data tool first, then pass the source its result gives.')
  }
  const label = handles.get(id) || reference
  if (!AI_READ_TOOL_COLUMNS[entry.tool]) return fail('source_not_data', `${reference} is a ${entry.tool} call; source must be a data tool result.`)
  if (!isObject(entry.output) || entry.output.error) return fail('source_failed', `The ${entry.tool} result ${label} has nothing to show.`)
  return { id, tool: entry.tool, output: entry.output }
}

// A column's code in the parts: the client's existing label where one fits,
// otherwise the result key in snake case ("inFull.percent" -> in_full_percent).
const CODE_ALIASES = Object.freeze({
  orderNumber: 'order', overdueDays: 'days_overdue', remaining: 'remaining_quantity', itemName: 'item', request: 'purchase_request',
  accepted: 'received', shipment: 'document_number', shipped: 'date',
  incomingOnPurchaseOrders: 'incoming', availableToPromise: 'atp', withoutTheseLines: 'atp_without_late', sharePercent: 'share', spendClass: 'abc_class',
  'onTime.percent': 'on_time_rate', 'item.sku': 'sku', 'item.name': 'item', 'item.unit': 'unit', 'suggestedQuantity.value': 'suggested_quantity',
  'suggestedQuantity.source': 'suggested_quantity_source', 'supplier.name': 'supplier', 'needByDate.value': 'need_by_date', 'estimatedUnitPrice.value': 'unit_price',
  'estimatedUnitPrice.currency': 'currency', '1_30': 'days_1_30', '31_60': 'days_31_60', '61_90': 'days_61_90', '90_plus': 'days_90_plus',
  'purchaseOrders.open': 'open_purchase_orders', 'purchaseOrders.overdue': 'overdue_purchase_orders', 'purchaseOrders.waitingForApproval': 'pending_approvals',
  'details.sku': 'sku', 'details.remaining': 'remaining_quantity', 'details.unit': 'unit', 'details.available': 'available', 'details.demand': 'demand',
  'details.shortage': 'shortage', 'details.incoming': 'incoming', 'details.safety': 'safety_stock', 'details.reorder': 'reorder_point', 'details.pendingRequests': 'open_requests',
  'details.covered': 'covered', 'details.variance': 'variance', 'details.currency': 'currency', 'details.rejected': 'rejected', 'details.quantity': 'quantity',
  'details.priority': 'priority', 'details.requiredDate': 'required_date', 'details.responses': 'quotes', 'details.title': 'title', 'details.count': 'count', referencePrice: 'unit_price', leadTimeDays: 'lead_time_days',
})

const snakeCase = (key) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/\./g, '_').toLowerCase()

export function aiUiColumnCode(key) {
  return CODE_ALIASES[key] || snakeCase(key)
}

// Amounts, with the currency beside them in the row or, failing that, on the
// result: the keys that name an amount in every tool (get_purchase_order's
// order and supplier_risks rows carry them too), and the keys that are
// amounts in one tool only. Spend counted in orders (no permission to see
// prices) is a count.
const MONEY_KEYS = new Set(['amount', 'outstandingAmount', 'paidAmount', 'originalAmount', 'totalValue', 'difference', 'variance', 'unitPrice'])
const MONEY_COLUMNS = Object.freeze({
  spend_analysis: ['value'],
  list_receivables: ['current', '1_30', '31_60', '61_90', '90_plus', 'total'],
  suggest_purchase_lines: ['estimatedUnitPrice.value'],
  optimize_order_plan: ['spend', 'holdingCost', 'shortageCost', 'expectedCost', 'costAboveOptimal', 'orderValue', 'minimumOrderValue', 'overBudgetAmount'],
  attention_list: ['details.variance'],
  item_suppliers: ['referencePrice'],
  supplier_payables: ['outstanding', 'owed', 'overdue', 'dueIn7Days', 'value'],
  cash_movements: ['receivedFromCustomers', 'paidToSuppliers', 'net'],
  gross_profit: ['revenue', 'cost', 'grossProfit'],
  explain_change: ['amountNow', 'amountBefore', 'amountChange', 'unitPriceNow', 'unitPriceBefore', 'priceEffect', 'quantityEffect'],
})
const QUANTITY_COLUMNS = new Set([
  'ordered', 'received', 'remaining', 'onHand', 'reserved', 'available', 'openSalesDemand', 'incomingOnPurchaseOrders', 'availableToPromise', 'shortage',
  'safetyStock', 'reorderPoint', 'incoming', 'demand', 'endAvailable', 'quantity', 'rejected', 'stillToReceive', 'withoutTheseLines', 'additionalShortfall',
  'position', 'shortfall', 'minimumOrderQuantity', 'requestQuantity', 'orderedQuantity', 'averageDailyDemand', 'suggestedQuantity.value',
  'expectedDemand', 'optimalQuantity', 'reorderListQuantity', 'planQuantity', 'openRequests', 'quantityNow', 'quantityBefore',
  'details.remaining', 'details.available', 'details.demand', 'details.shortage', 'details.incoming', 'details.safety', 'details.reorder', 'details.covered', 'details.rejected', 'details.quantity',
])
// A signal or record type (po_overdue, purchase_order) and a priority (high)
// are codes too: the panel words them, never showing the code (2026-11-05).
const STATUS_COLUMNS = new Set(['status', 'postingStatus', 'matchStatus', 'state', 'disputeStatus', 'severity', 'whenKind', 'suggestedQuantity.source', 'type', 'priority', 'details.priority', 'plan', 'reason', 'part'])
// Codes that name a kind of thing rather than a state (an order plan, why an
// item gets its quantity): worded, never coloured.
const NEUTRAL_CODE_COLUMNS = new Set(['type', 'plan', 'reason', 'part'])
const PRIORITY_TONES = Object.freeze({ urgent: 'danger', high: 'warning', medium: 'info', normal: 'neutral', low: 'neutral' })
// Closed records are late no more: their days overdue are not shown.
const CLOSED_STATES = new Set(['cancelled', 'canceled', 'closed', 'fully_received', 'received', 'completed', 'rejected'])
const NUMERIC_KINDS = Object.freeze({ number: 'count', quantity: 'quantity', money: 'money', percent: 'percent', days: 'days' })

const isMoneyColumn = (tool, key, output) => (MONEY_KEYS.has(key) || Boolean(MONEY_COLUMNS[tool]?.includes(key))) && !(tool === 'spend_analysis' && output.amounts === false)
const currencyBeside = (row, key, output) => currencyCode(at(row, key.includes('.') ? key.replace(/[^.]+$/, 'currency') : 'currency')) || currencyCode(output.currency)

function columnKind(tool, key, values, output) {
  if (isMoneyColumn(tool, key, output)) return 'money'
  if (/percent$/i.test(key)) return 'percent'
  if (key === 'days' || key === 'daysUntilOrderBy' || /Days$/.test(key)) return 'days'
  if (QUANTITY_COLUMNS.has(key)) return 'quantity'
  if (STATUS_COLUMNS.has(key)) return 'status'
  const present = values.filter((value) => !missing(value))
  if (!present.length) return 'text'
  if (present.every((value) => typeof value === 'boolean')) return 'status'
  if (present.every(isDay)) return 'date'
  if (present.every(isNumber)) return 'number'
  return 'text'
}

const refOf = (value) => {
  const parsed = isObject(value) ? refSchema.safeParse({ type: value.type, id: value.id, label: value.label }) : { success: false }
  return parsed.success ? parsed.data : null
}

// One table cell from a row value, as recorded: a missing or role-hidden value
// is null, an amount keeps its own currency, a record's code becomes its ref.
// undefined: an amount whose currency is not known, which is never shown bare.
const NUMBER_KINDS = new Set(['number', 'quantity', 'percent', 'days'])
function cellOf(kind, row, key, output) {
  const value = valueAt(row, key)
  if (kind === 'money') {
    const amount = numberOf(value)
    const currency = currencyBeside(row, key, output)
    if (!currency) return amount === null ? null : undefined
    return { amount, currency }
  }
  if (missing(value)) return null
  if (NUMBER_KINDS.has(kind) && numberOf(value) !== null) return numberOf(value)
  if (typeof value === 'boolean') return { code: value ? 'yes' : 'no', tone: 'neutral' }
  if (Array.isArray(value)) return value.every((entry) => typeof entry === 'string' || isNumber(entry)) ? value.join(', ').slice(0, MAX_TEXT) : null
  if (isObject(value)) return refOf(value) || (typeof value.name === 'string' ? value.name.slice(0, MAX_TEXT) : null)
  if (kind === 'status' && isCode(value) && NEUTRAL_CODE_COLUMNS.has(key)) return { code: value, tone: 'neutral' }
  if (kind === 'status' && isCode(value) && (key === 'priority' || key === 'details.priority')) return { code: value, ...(PRIORITY_TONES[value] ? { tone: PRIORITY_TONES[value] } : {}) }
  if (kind === 'status' && isCode(value)) return { code: value }
  if (kind === 'date') return value.slice(0, 10)
  if (typeof value === 'string') {
    const ref = refOf(row.ref)
    return ref && value === ref.label ? ref : value.slice(0, MAX_TEXT)
  }
  return value
}

const declaredOf = (tool) => Object.entries(AI_READ_TOOL_COLUMNS[tool])
// The model may name a column by its result key, its part code or the key in snake case.
// The model reads a display string and a label beside some values
// (dueDateText, statusLabel): naming one means the value's own column
// (2026-11-05: show_table failed twice on amountText and statusLabel).
const baseName = (name) => name.replace(/(?:Text|Label|_text|_label)$/, '')
const keyIn = (keys, name) => {
  const match = (wanted) => keys.find((key) => key === wanted || aiUiColumnCode(key) === wanted || snakeCase(key) === wanted)
  return match(name) || (baseName(name) !== name && baseName(name) ? match(baseName(name)) : undefined)
}
const describeColumns = (tool) => declaredOf(tool).map(([path, keys]) => `${path || 'result'}: ${keys.join(', ')}`).join('; ')

// The columns show_table takes from a data tool's result, by list, as the
// model reads them beside the result: the table's first call no longer
// guesses a column (2026-11-04: show_table failed with unknown_column on its
// first try in most answers, and the retry cost a round). Null for a tool
// that declares none.
export function aiUiTableColumns(tool) {
  if (!AI_READ_TOOL_COLUMNS[tool]) return null
  return Object.fromEntries(declaredOf(tool).map(([path, keys]) => [path || 'result', keys.map(aiUiColumnCode)]))
}

// The list of the result the columns come from, and their keys there. A list
// the result does not hold (spend_analysis for one supplier has items only)
// is never read as empty: the lists it holds are tried first, and the model is
// told which they are.
function resolveColumns(tool, names, list, output) {
  const declared = declaredOf(tool)
  if (list !== undefined && list !== null && !declared.some(([path]) => path === list)) return fail('unknown_list', `${tool} has no list ${list}. Its columns: ${describeColumns(tool)}.`)
  const held = (path) => !path || Array.isArray(at(output, path))
  const candidates = list ? declared.filter(([path]) => path === list) : declared
  let absent = null
  for (const [path, keys] of [...candidates.filter(([path]) => held(path)), ...candidates.filter(([path]) => !held(path))]) {
    const found = names.map((name) => keyIn(keys, name))
    if (!found.every(Boolean)) continue
    if (held(path)) return { path, keys: [...new Set(found)] }
    absent ??= path
  }
  if (absent) {
    const lists = declared.map(([path]) => path).filter((path) => path && held(path))
    return fail('list_missing', `This ${tool} result has no list ${absent}${lists.length ? `; it holds ${lists.join(', ')}. Pass list to name one` : ''}.`)
  }
  const unknown = names.filter((name) => !candidates.some(([, keys]) => keyIn(keys, name)))
  return fail('unknown_column', unknown.length
    ? `${tool} has no column ${unknown.join(', ')}. Its columns: ${describeColumns(tool)}.`
    : `The columns ${names.join(', ')} are not all in one list of ${tool}. Its columns: ${describeColumns(tool)}.`)
}

const rowsAt = (output, path) => (path ? array(at(output, path)).filter(isObject) : [output])

// Every object in a result that names a record, by its ref, first one kept.
function refHolders(output) {
  const holders = new Map()
  const walk = (value) => {
    if (Array.isArray(value)) { value.forEach(walk); return }
    if (!isObject(value)) return
    const ref = refOf(value.ref)
    if (ref && !holders.has(`${ref.type}:${ref.id}`)) holders.set(`${ref.type}:${ref.id}`, { ref, row: value })
    for (const [key, entry] of Object.entries(value)) if (key !== 'ref') walk(entry)
  }
  walk(output)
  return holders
}

function pickRefs(source, wanted, sourceId) {
  const holders = refHolders(source.output)
  const picked = []
  for (const ref of wanted) {
    const holder = holders.get(`${ref.type}:${ref.id}`)
    if (!holder) return fail('foreign_ref', `${ref.type} ${ref.id} is not in the result of ${sourceId}. Use refs from that result.`)
    if (!picked.includes(holder)) picked.push(holder)
  }
  return { picked }
}

function uniqueRefs(refs) {
  const seen = new Set()
  return refs.filter((ref) => ref && !seen.has(`${ref.type}:${ref.id}`) && seen.add(`${ref.type}:${ref.id}`)).slice(0, 60)
}

// The part as the stream sends it, once the protocol accepts its props.
function part(component, props, refs) {
  const parsed = safeParsePartProps(component, props)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    return fail('invalid_props', `The ${component} part could not be built from this source (${issue.path.join('.') || 'props'}: ${issue.message}).`)
  }
  return { component, props: parsed.data, refs: uniqueRefs(refs) }
}

// available(actor): whether the tool is offered to this user at all; build
// checks again, so a tool offered by mistake still refuses. display: the tool
// shows a result as a table, cards, a chart, tiles or choices.
const defineUiTool = ({ name, description, inputSchema, available = () => true, display = false, build }) => Object.freeze({
  name,
  kind: 'ui',
  description,
  inputSchema: Object.freeze(inputSchema),
  available,
  display,
  build(input, ctx) {
    const problem = invalidInput(inputSchema, input)
    return problem ? fail('invalid_input', `${problem}.`) : build(input, ctx)
  },
})

const compare = (left, right) => (numberOf(left) !== null && numberOf(right) !== null ? numberOf(left) - numberOf(right) : String(left).localeCompare(String(right), 'en', { numeric: true }))

const showTable = defineUiTool({
  name: 'show_table',
  display: true,
  description: 'Show rows of a data tool result as a table. Name the result (source) and 1 to 8 of its columns, as the result\'s keys; the server fills every cell from the result. Optional title, sort and limit (20 rows by default).',
  inputSchema: {
    type: 'object',
    properties: {
      source: sourceParam,
      columns: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Column keys of the source rows.' },
      list: listParam,
      title: titleParam,
      sort: { type: 'object', properties: { column: { type: 'string', minLength: 1, maxLength: 64 }, direction: { type: 'string', enum: ['asc', 'desc'] } }, required: ['column'], additionalProperties: false, description: 'Sort by one column; the result\'s order by default.' },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    },
    required: ['source', 'columns'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    const { tool, output } = source
    const table = resolveColumns(tool, input.sort ? [...input.columns, input.sort.column] : input.columns, input.list, output)
    if (table.error) return table
    let rows = rowsAt(output, table.path)
    if (input.sort) {
      const key = keyIn(table.keys, input.sort.column)
      const direction = input.sort.direction === 'desc' ? -1 : 1
      // Missing values go last whichever way the column sorts.
      rows = [...rows].sort((left, right) => {
        const [a, b] = [valueAt(left, key), valueAt(right, key)]
        return missing(a) || missing(b) ? Number(missing(a)) - Number(missing(b)) : compare(a, b) * direction
      })
    }
    const shown = rows.slice(0, input.limit ?? TABLE_ROWS)
    let keys = [...new Set(input.columns.map((name) => keyIn(table.keys, name)))]
    // A table of records leads with the record: when the model left its
    // column out (2026-11-04: an overdue list without its order numbers), the
    // list's first column, the one that names the record, comes first.
    const listKeys = declaredOf(tool).find(([path]) => (path || '') === (table.path || ''))?.[1] || []
    const namesRecord = (key) => shown.some((row) => {
      if (!isObject(row?.ref)) return false
      const value = valueAt(row, key)
      return isObject(value) ? value.id === row.ref.id : [row.ref.label, row.ref.id].includes(value)
    })
    if (listKeys[0] && !keys.includes(listKeys[0]) && !keys.some(namesRecord) && namesRecord(listKeys[0])) keys = [listKeys[0], ...keys].slice(0, 8)
    const columns = []
    const cells = shown.map(() => ({}))
    for (const key of keys) {
      const kind = columnKind(tool, key, shown.map((row) => valueAt(row, key)), output)
      const code = aiUiColumnCode(key)
      for (const [index, row] of shown.entries()) {
        let cell = cellOf(kind, row, key, output)
        if (cell === undefined) return fail('currency_missing', `${key} in ${input.source} has an amount without a currency; it cannot be shown.`)
        // Days overdue only on a record that is late: none on time, none on a
        // cancelled or received one (2026-11-05: "0 days" on every row).
        if (key === 'overdueDays' && (!(numberOf(cell) > 0) || row.open === false || CLOSED_STATES.has(text(row.status)))) cell = null
        cells[index][code] = cell
      }
      const isRefColumn = kind === 'text' && cells.some((row) => refOf(row[code]))
      columns.push({ code, kind: isRefColumn ? 'ref' : kind })
    }
    // A quantity carries its unit in its own cell ("7,000 pcs"): the row's
    // unit goes beside the cells as unit (moq_unit for a minimum order
    // quantity), worded in the answer's language ("300 boxes", "300 箱";
    // unit_one for a quantity of 1), and a column of units alone is not shown.
    if (columns.some((column) => column.kind === 'quantity')) {
      const worded = (cell, code, unit) => {
        const many = aiSkillUnitLabel(unit, ctx?.language, 2)
        const one = aiSkillUnitLabel(unit, ctx?.language, 1)
        cell[code] = many
        if (one !== many) cell[`${code}_one`] = one
      }
      for (const [index, row] of shown.entries()) {
        const unit = [row.unit, row.item?.unit, row.details?.unit].find((entry) => typeof entry === 'string' && entry.trim() && entry.length <= 20)
        if (unit) worded(cells[index], 'unit', unit.trim())
        if (typeof row.moqUnit === 'string' && row.moqUnit.trim() && row.moqUnit.length <= 20) worded(cells[index], 'moq_unit', row.moqUnit.trim())
      }
      for (const code of ['unit', 'moq_unit']) {
        const at = columns.findIndex((column) => column.code === code && column.kind === 'text')
        if (at >= 0 && columns.length > 1) columns.splice(at, 1)
      }
    }
    // A list cut by the data tool says how many it had in all.
    const total = Math.max(rows.length, table.path === 'rows' && Number.isInteger(output.total) ? output.total : 0)
    const listRoute = table.path === 'rows' && LIST_ROUTES[tool] ? { listRoute: { moduleId: LIST_ROUTES[tool] } } : {}
    const props = { ...(input.title ? { title: input.title } : {}), source: source.id, columns, rows: cells, total, more: total > shown.length, ...listRoute }
    return part('table', props, [...shown.map((row) => refOf(row.ref)), ...cells.flatMap((row) => Object.values(row).map(refOf))])
  },
})

// A record's date as the cards say it: days overdue, due or waiting, or the day.
const CARD_DATES = ['dueDate', 'promisedDate', 'requiredDate', 'due', 'date', 'needByDate.value', 'orderByDate', 'invoiceDate', 'arrived', 'endDate', 'when.date']
const WHEN_KINDS = Object.freeze({ overdue: 'overdue', due: 'due', waiting: 'waiting', open: 'waiting' })
function cardDate(row) {
  if (isNumber(row.overdueDays) && row.overdueDays > 0) return { kind: 'overdue', days: Math.round(row.overdueDays) }
  // attention_list flattens the signal's when; supplier_risks keeps it whole.
  const [whenKind, days] = isWhen(row.when) ? [row.when.kind, row.when.days] : [row.whenKind, row.days]
  if (WHEN_KINDS[whenKind] && Number.isInteger(days) && days >= 0) return { kind: WHEN_KINDS[whenKind], days }
  const day = CARD_DATES.map((key) => at(row, key)).find(isDay)
  return day ? { kind: 'on', value: day.slice(0, 10) } : undefined
}

const CARD_TITLES = ['title', 'itemName', 'name', 'label', 'item.name', 'customer', 'customerName', 'supplier']
const CARD_STATUSES = ['status', 'postingStatus', 'matchStatus', 'state']
const CARD_FIGURES = [
  'remaining', 'shortage', 'available', 'onHand', 'suggestedQuantity.value', 'quantity', 'requestQuantity', 'shortfall', 'rejected', 'stillToReceive',
  'additionalShortfall', 'amount', 'outstandingAmount', 'totalValue', 'difference', 'variance', 'unitPrice', 'quotes', 'lineCount', 'orders', 'deliveries',
]

// Up to two of the record's own figures, each with its unit; an amount only
// with its currency, a quantity with the record's unit.
function cardFigures(tool, row, output, language) {
  const figures = []
  for (const key of CARD_FIGURES) {
    const value = numberOf(at(row, key))
    if (value === null || figures.length === 2) continue
    const unit = NUMERIC_KINDS[columnKind(tool, key, [value], output)]
    if (!unit) continue
    const currency = unit === 'money' ? currencyBeside(row, key, output) : null
    if (unit === 'money' && !currency) continue
    const stored = unit === 'quantity' ? [row.unit, row.item?.unit].find((entry) => typeof entry === 'string' && entry && entry.length <= 20) : undefined
    // The unit in the answer's language and number: "300 boxes", "300 箱".
    const unitLabel = stored ? aiSkillUnitLabel(stored, language, value).slice(0, 20) : undefined
    figures.push({ code: aiUiColumnCode(key), value, unit, ...(currency ? { currency } : {}), ...(unitLabel ? { unitLabel } : {}) })
  }
  return figures
}

function cardOf(tool, { ref, row }, output, language) {
  const title = CARD_TITLES.map((key) => at(row, key)).find((value) => typeof value === 'string' && value.trim() && value !== ref.label)
  const status = CARD_STATUSES.map((key) => row[key]).find(isCode)
  const date = cardDate(row)
  const figures = cardFigures(tool, row, output, language)
  return { ref, ...(title ? { title: title.slice(0, MAX_TEXT) } : {}), ...(status ? { status: { code: status } } : {}), ...(date ? { date } : {}), ...(figures.length ? { figures } : {}) }
}

const showRecords = defineUiTool({
  name: 'show_records',
  display: true,
  description: 'Show 1 to 3 records of a data tool result as cards (for 4 or more use show_table): code, label, status, how late or how soon, and one or two of its figures, all from the result. Name each record by the type and id of a ref in that result.',
  inputSchema: {
    type: 'object',
    properties: {
      source: sourceParam,
      refs: { type: 'array', minItems: 1, maxItems: 6, items: refParam, description: 'Refs from the source result.' },
      emphasis: { type: 'string', enum: [...RECORD_EMPHASES] },
    },
    required: ['source', 'refs'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    const found = pickRefs(source, input.refs, input.source)
    if (found.error) return found
    const cards = found.picked.map((holder) => cardOf(source.tool, holder, source.output, ctx?.language))
    return part('records', { source: source.id, ...(input.emphasis ? { emphasis: input.emphasis } : {}), cards }, cards.map((card) => card.ref))
  },
})

const showChart = defineUiTool({
  name: 'show_chart',
  display: true,
  description: 'Chart one list of a data tool result: x is the column along the axis and series are 1 to 4 number columns in one unit; amounts must all be in one currency. Use it for a trend or a comparison the user asked to see.',
  inputSchema: {
    type: 'object',
    properties: {
      source: sourceParam,
      kind: { type: 'string', enum: [...CHART_KINDS] },
      x: { type: 'string', minLength: 1, maxLength: 64 },
      series: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string', minLength: 1, maxLength: 64 } },
      list: listParam,
      title: titleParam,
    },
    required: ['source', 'kind', 'x', 'series'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    const { tool, output } = source
    const resolved = resolveColumns(tool, [input.x, ...input.series], input.list, output)
    if (resolved.error) return resolved
    const xKey = keyIn(resolved.keys, input.x)
    const seriesKeys = [...new Set(input.series.map((name) => keyIn(resolved.keys, name)))].filter((key) => key !== xKey)
    if (!seriesKeys.length) return fail('invalid_input', 'series needs a column other than x.')
    const rows = rowsAt(output, resolved.path)
    if (!rows.length) return fail('no_rows', `${input.source} has no rows to chart.`)
    if (rows.length > CHART_POINTS) return fail('too_many_points', `A chart takes up to ${CHART_POINTS} points; ${input.source} has ${rows.length}. Use show_table.`)
    const units = new Set()
    for (const key of seriesKeys) {
      const unit = NUMERIC_KINDS[columnKind(tool, key, rows.map((row) => numberOf(at(row, key)) ?? at(row, key)), output)]
      if (!unit) return fail('not_numeric', `${key} is not a number column.`)
      units.add(unit)
    }
    if (units.size > 1) return fail('mixed_units', `The series ${seriesKeys.join(', ')} are in different units (${[...units].join(', ')}); chart one unit at a time.`)
    const [unit] = units
    const currencies = new Set()
    const series = []
    for (const key of seriesKeys) {
      const values = []
      for (const row of rows) {
        const raw = at(row, key)
        if (missing(raw)) { values.push(null); continue }
        const value = numberOf(raw)
        if (value === null) return fail('not_numeric', `${key} has a value that is not a number.`)
        if (unit === 'money') {
          const currency = currencyBeside(row, key, output)
          if (!currency) return fail('currency_missing', `${key} has an amount without a currency.`)
          currencies.add(currency)
        }
        values.push(value)
      }
      series.push({ code: aiUiColumnCode(key), values })
    }
    if (currencies.size > 1) return fail('mixed_currencies', `The amounts are in ${[...currencies].sort().join(' and ')}; a chart shows one currency. Ask the data tool for one currency, or use show_table.`)
    const currency = unit === 'money' ? [...currencies][0] || currencyCode(output.currency) : null
    if (unit === 'money' && !currency) return fail('currency_missing', `${input.source} does not say the currency of its amounts.`)
    const x = { code: aiUiColumnCode(xKey), values: rows.map((row) => { const value = valueAt(row, xKey); return isDay(value) ? value.slice(0, 10) : missing(value) ? '' : String(value).slice(0, 60) }) }
    const props = { source: source.id, kind: input.kind, ...(input.title ? { title: input.title } : {}), x, series, unit, ...(currency ? { currency } : {}) }
    return part('chart', props, rows.map((row) => refOf(row.ref)))
  },
})

const showKpis = defineUiTool({
  name: 'show_kpis',
  display: true,
  description: 'Show 2 to 6 workspace figures as tiles from a workspace_summary result, by its keys (for example purchaseOrders.overdue). A figure the user may not read shows as not available for their role.',
  inputSchema: {
    type: 'object',
    properties: {
      source: { ...sourceParam, description: 'The source of a workspace_summary result of this answer, for example workspace_summary#1.' },
      keys: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'string', minLength: 1, maxLength: 64 } },
    },
    required: ['source', 'keys'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    if (source.tool !== 'workspace_summary') return fail('wrong_source', `show_kpis takes a workspace_summary result; ${input.source} is ${source.tool}.`)
    const resolved = resolveColumns(source.tool, input.keys, undefined, source.output)
    if (resolved.error) return resolved
    if (resolved.keys.length < 2) return fail('invalid_input', 'keys takes 2 to 6 different keys.')
    // The summary leaves out (null) what the role may not read: no value goes with it.
    const tiles = resolved.keys.map((key) => {
      const value = at(source.output, key)
      return isNumber(value) ? { code: aiUiColumnCode(key), value, unit: 'count' } : { code: aiUiColumnCode(key), value: null, unit: 'count', hidden: true }
    })
    return part('kpis', { source: source.id, tiles }, [])
  },
})

const PROMPT_TYPES = Object.freeze({ pick_item: 'item', pick_supplier: 'supplier' })

const offerChoices = defineUiTool({
  name: 'offer_choices',
  display: true,
  description: 'When the question could mean several records, offer 2 to 6 of them from a data tool result as buttons; the user\'s pick comes back as the next turn. promptCode: pick_item (items), pick_supplier (suppliers) or pick_record.',
  inputSchema: {
    type: 'object',
    properties: {
      source: sourceParam,
      refs: { type: 'array', minItems: 2, maxItems: 6, items: refParam, description: 'Refs from the source result.' },
      promptCode: { type: 'string', enum: [...CHOICE_PROMPTS] },
    },
    required: ['source', 'refs', 'promptCode'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    const found = pickRefs(source, input.refs, input.source)
    if (found.error) return found
    const options = found.picked.map((holder) => holder.ref)
    const type = PROMPT_TYPES[input.promptCode]
    if (type && options.some((ref) => ref.type !== type)) return fail('wrong_ref_type', `${input.promptCode} offers ${type} records only.`)
    return part('choices', { source: source.id, promptCode: input.promptCode, options }, options)
  },
})

// The suggestion engine's codes (shared/purchase-suggestion.mjs and the data
// tool) in the form's terms. A row with no suggested quantity (covered, not
// needed, or no stock position) leaves the quantity to the user, as an item
// added from the search does.
const QUANTITY_SOURCE = Object.freeze({
  [PURCHASE_SUGGESTION_SOURCES.reorderGap]: 'reorder_gap',
  [PURCHASE_SUGGESTION_SOURCES.raisedToMoq]: 'reorder_gap_raised_to_moq',
  [PURCHASE_SUGGESTION_SOURCES.coverDays]: 'cover_days',
  [PURCHASE_SUGGESTION_SOURCES.coverDaysRaisedToMoq]: 'cover_days_raised_to_moq',
  [PURCHASE_SUGGESTION_SOURCES.userTyped]: 'user_named',
})
const SUPPLIER_SOURCE = Object.freeze({ preferred_supplier: 'preferred', only_approved_supplier: 'only_approved' })
const canDraft = (actor) => aiSkillVisibility(actor).canDraft
const MAX_FORM_LINES = PR_FORM_LINES

function suggestedQuantity(row) {
  const { value, source } = isObject(row.suggestedQuantity) ? row.suggestedQuantity : {}
  if (!isNumber(value) || value <= 0 || !QUANTITY_SOURCE[source]) return { value: null, source: 'none' }
  const raised = source === PURCHASE_SUGGESTION_SOURCES.raisedToMoq || source === PURCHASE_SUGGESTION_SOURCES.coverDaysRaisedToMoq
  const days = Number.isInteger(row.cover?.days) && row.cover.days > 0 ? row.cover.days : null
  return { value, source: QUANTITY_SOURCE[source], ...(raised ? { minimum: value } : {}), ...(days && QUANTITY_SOURCE[source].startsWith('cover_days') ? { coverDays: days } : {}) }
}

// A reference price as the form takes it: never a model value, and never an
// amount without its currency. Masked for the role, missing, or with no
// currency recorded, it has no value, so the form sends the user to the full
// form rather than assume a currency.
function priceOf(value, currency, output) {
  if (output.pricesHidden) return { value: null, currency: null, source: 'masked' }
  const amount = numberOf(value)
  return amount !== null && amount >= 0 && currencyCode(currency) ? { value: amount, currency, source: 'reference_price' } : { value: null, currency: null, source: 'missing' }
}

const referencePrice = (row, output) => (isObject(row.estimatedUnitPrice) ? priceOf(row.estimatedUnitPrice.value, row.estimatedUnitPrice.currency, output) : priceOf(null, null, output))

// The item's approved suppliers as the result lists them, each with its own
// lead time and price, so a user who picks another one gets that supplier's
// figures. A result without that list gives the chosen supplier only, or the
// ones a person chooses from.
function approvedSuppliers(row, output, price) {
  if (output.suppliersHidden) return []
  if (Array.isArray(row.approvedSuppliers) && row.approvedSuppliers.length) {
    return row.approvedSuppliers.map((entry) => {
      const own = priceOf(entry.unitPrice, entry.currency, output)
      return { id: entry.id, name: entry.name, preferred: Boolean(entry.preferred), leadTimeDays: Number.isInteger(entry.leadTimeDays) && entry.leadTimeDays >= 0 ? entry.leadTimeDays : null, unitPrice: own.value, currency: own.currency }
    })
  }
  const chosen = isObject(row.supplier) ? row.supplier : null
  if (chosen) {
    return [{ id: chosen.id, name: chosen.name, preferred: chosen.source === 'preferred_supplier', leadTimeDays: row.needByDate?.leadTimeDays ?? null, unitPrice: price.value, currency: price.currency }]
  }
  return array(row.supplierChoices).map((choice) => ({ id: choice.id, name: choice.name, preferred: false }))
}

const matchSupplier = (suppliers, wanted) => suppliers.find((supplier) => fold(supplier.id) === fold(wanted) || fold(supplier.name) === fold(wanted))

// The workspace's suppliers as stored: id, code, name, whether active, and
// the currency it records (null when none).
function storedSupplier(row) {
  const meta = isObject(row.metadata) ? row.metadata : {}
  return { id: text(row.id), code: text(row.code), name: text(row.name), active: fold(row.status || 'active') === 'active', currency: currencyCode(text(meta.defaultCurrency || meta.currency).toUpperCase()) }
}

// Every supplier of the user's workspace (master data is readable by every
// signed-in role), or null when they cannot be read.
async function workspaceSuppliers({ prisma, tenantId } = {}) {
  if (typeof prisma?.supplier?.findMany !== 'function' || !tenantId) return null
  try {
    return array(await prisma.supplier.findMany({ where: { tenantId }, select: { id: true, code: true, name: true, status: true, metadata: true }, take: 5000 })).map(storedSupplier)
  } catch {
    return null
  }
}

// A supplier the user named, among the workspace's: by id, code or name, else
// the one active supplier whose name holds the words the user wrote
// ("Northstar" for Northstar Electronics); several such are left to the user.
function findWorkspaceSupplier(records, wanted) {
  const key = said(wanted)
  const exact = records.filter((row) => [row.id, row.code, row.name].some((value) => value && said(value) === key))
  if (exact.length) return { found: exact.find((row) => row.active) || exact[0] }
  if (key.length < 3) return {}
  const partial = records.filter((row) => row.active && row.name && ` ${said(row.name)} `.includes(` ${key} `))
  return partial.length === 1 ? { found: partial[0] } : partial.length ? { several: partial.slice(0, 5) } : {}
}

// The price, currency and lead time the user typed for a supplier the form
// adds to the item: each must be in the user's own words.
function typedTerms(line, words) {
  const untyped = []
  if (isNumber(line.unitPrice) && !words.number(line.unitPrice)) untyped.push(`unitPrice ${line.unitPrice}`)
  if (isNumber(line.leadTimeDays) && !words.number(line.leadTimeDays)) untyped.push(`leadTimeDays ${line.leadTimeDays}`)
  const currency = missing(line.currency) ? null : text(line.currency).toUpperCase()
  if (currency && (!KNOWN_CURRENCIES.has(currency) || !words.currency(currency))) untyped.push(`currency "${line.currency}"`)
  if (untyped.length) return fail('not_typed', `Not in the user's words: ${untyped.join(', ')}. Pass a price, currency or lead time only as the user wrote it, or leave it out; the user can enter it in the form.`)
  return { unitPrice: isNumber(line.unitPrice) ? line.unitPrice : null, leadTimeDays: Number.isInteger(line.leadTimeDays) ? line.leadTimeDays : null, currency }
}

// A supplier the user named that the result does not list as approved for
// the item. One of the workspace's active suppliers comes back as one more
// option with link "new" when the user may add approved suppliers to items:
// the form adds it when the user clicks Create. Otherwise the model is told
// why it cannot be used. An approved supplier named by its code or a shorter
// name is that supplier.
function unlistedSupplier(row, approved, line, scope) {
  const sku = row.item.sku
  const listed = approved.map((entry) => entry.name).join(', ') || 'none'
  const unknown = (why) => fail('supplier_not_listed', `${line.supplier} is not among the approved suppliers the result lists for ${sku} (${listed})${why}. Leave supplier out; the user can choose in the form.`)
  if (!scope.records) return unknown('')
  const { found, several } = findWorkspaceSupplier(scope.records, line.supplier)
  if (several) return fail('supplier_unclear', `${line.supplier} could be any of ${several.map((entry) => entry.name).join(', ')}. Ask the user which one they mean, or pass its full name.`)
  if (!found) return unknown(', nor a supplier of this workspace')
  if (!found.active) return unknown(`; ${found.name} is inactive in this workspace`)
  const known = approved.find((entry) => entry.id === found.id)
  if (known) return { picked: known }
  const name = (found.name || found.code || found.id).slice(0, 200)
  if (!scope.mayLink) return fail('supplier_not_approved', `${name} is a supplier of this workspace but not an approved supplier of ${sku} (approved: ${listed}), and this user's role cannot add one. Say that a colleague with master data access can add ${name} as an approved supplier of ${sku}, then leave supplier out to show the form with the approved suppliers, or show no form.`)
  const terms = typedTerms(line, scope.words)
  if (terms.error) return terms
  return { picked: { id: found.id, name, preferred: false, leadTimeDays: terms.leadTimeDays, unitPrice: terms.unitPrice, currency: terms.currency || found.currency || scope.workspaceCurrency || null, link: NEW_SUPPLIER_LINK } }
}

// One form row. The model's quantity, supplier and date count only for an
// item the user named; otherwise every value is the server's. scope: what a
// supplier the item has not approved is checked against (unlistedSupplier).
function formRow(row, output, { named, line, scope }) {
  const price = referencePrice(row, output)
  const suppliers = approvedSuppliers(row, output, price)
  const chosen = isObject(row.supplier) && !output.suppliersHidden ? row.supplier : null
  let supplier = chosen && SUPPLIER_SOURCE[chosen.source] ? { id: chosen.id, name: chosen.name, source: SUPPLIER_SOURCE[chosen.source] } : null
  let estimatedUnitPrice = price
  let lead = row.needByDate?.leadTimeDays ?? null
  let shortWeekOf = isDay(row.needByDate?.warning?.weekOf) ? row.needByDate.warning.weekOf : null
  let leadDate = row.needByDate?.source === PURCHASE_SUGGESTION_SOURCES.leadTime && isDay(row.needByDate.value) ? row.needByDate.value : null
  if (named && line?.supplier) {
    let picked = matchSupplier(suppliers, line.supplier)
    if (!picked) {
      const unlisted = unlistedSupplier(row, suppliers, line, scope)
      if (unlisted.error) return unlisted
      picked = unlisted.picked
      if (picked.link) suppliers.push(picked)
    }
    supplier = { id: picked.id, name: picked.name, source: 'user_named', ...(picked.link ? { link: picked.link } : {}) }
    if (!chosen || picked.id !== chosen.id) {
      // That supplier's own price and lead time; the need-by date follows its
      // lead time as the form does when the user changes the supplier. A
      // supplier the form adds has no reference price yet: the user enters
      // the price in the form (any price they typed is on its option).
      estimatedUnitPrice = !picked.link && picked.unitPrice !== null && picked.unitPrice !== undefined ? { value: picked.unitPrice, currency: picked.currency, source: 'reference_price' } : { value: null, currency: null, source: price.source === 'masked' && !picked.link ? 'masked' : 'missing' }
      // A supplier with no lead time recorded keeps the item's need-by date
      // from its preferred supplier's lead time, never today (2026-11-05:
      // "from Northstar instead" set today while the answer said Nov 22).
      const moved = suggestNeedByDate({ today: output.today, leadTimeDays: picked.leadTimeDays ?? null, firstShortWeek: shortWeekOf })
      if (moved.source === PURCHASE_SUGGESTION_SOURCES.leadTime) {
        lead = moved.leadTimeDays
        leadDate = moved.value
        shortWeekOf = moved.warning?.weekOf ?? null
      }
    }
  }
  const needByDate = named && line?.needByDate
    ? { value: line.needByDate, source: 'user_named', leadTimeDays: lead, shortWeekOf }
    : leadDate
      ? { value: leadDate, source: 'lead_time', leadTimeDays: lead, shortWeekOf }
      : { value: output.today, source: 'today', leadTimeDays: null, shortWeekOf }
  const cover = isObject(row.covered) ? refOf(array(row.covered.by)[0]?.ref) : null
  // A quantity of the conversation's latest optimize_order_plan decision is
  // the server's, like any suggestion. That plan already counted the open
  // orders and requests, so they do not mark its line as covered.
  const fromPlan = isNumber(line?.quantity) && line.quantity > 0 && scope.orderPlan?.get(fold(row.item.sku)) === line.quantity
  // The supplier's minimum order is a limit the code keeps, not the model
  // (owner, 2026-11-11: "Order 30 cakestands" made a 30 pcs form against a
  // minimum of 60, and half the answers never said so). A quantity the user
  // named below it starts at the minimum, and the form shows what they asked
  // for; they can change it back. Another supplier the user picked has its
  // own terms, which this row does not hold.
  const otherSupplier = supplier?.source === 'user_named' && (!chosen || supplier.id !== chosen.id)
  const minimum = isNumber(row.minimumOrderQuantity) && row.minimumOrderQuantity > 0 && !otherSupplier ? row.minimumOrderQuantity : null
  const asked = named && isNumber(line?.quantity) ? line.quantity : null
  const quantity = fromPlan ? { value: line.quantity, source: 'order_plan' }
    : asked !== null && minimum !== null && asked < minimum ? { value: minimum, source: 'user_named_raised_to_moq', minimum, requested: asked }
      : asked !== null ? { value: asked, source: 'user_named' }
        : suggestedQuantity(row)
  return {
    item: { id: text(row.item.id) || row.ref.id, sku: row.item.sku, name: text(row.item.name), unit: row.item.unit ?? null },
    onHand: row.onHand ?? null,
    safetyStock: row.safetyStock ?? null,
    reorderPoint: row.reorderPoint ?? null,
    suggestedQuantity: quantity,
    supplier,
    suppliers,
    needByDate,
    estimatedUnitPrice,
    warehouse: row.warehouseId ? { id: row.warehouseId, label: row.warehouseId } : null,
    covered: cover && !fromPlan ? { ref: cover } : null,
    // Ticked only for an item the user named and nothing already covers.
    checked: named && (fromPlan || !row.covered),
  }
}

// Whether a question names an item at all: words other than asking for an
// order, the time and politeness. "帮我下个单" and "What should I reorder
// this week?" name none, so the item the model picks for them is its
// suggestion, not ticked as the user's (2026-11-11 on Flash: 22423 was ticked
// for both).
// A budget names no item either ("预算只有 300 英镑，这周该补什么货？" ticked
// the solver's pick as the user's, 2026-11-11).
// A spending limit in the question: a budget word, or an amount of money.
const BUDGET_QUESTION = /\bbudget\b|\b(?:can|could)\s+(?:only\s+)?spend\b|预算|[£$€¥￥]\s?\d|\d\s?(?:pounds?|quid|dollars?|euros?|英镑|镑|美元|欧元|元|块)/i
const ORDER_WORDS_EN = /\b(?:please|pls|can|could|would|will|you|help|me|i|we|us|our|my|should|shall|what|which|do|does|did|need|needs|want|wants|to|a|an|the|some|more|any|anything|something|for|this|that|these|now|today|tomorrow|week|month|order|orders|reorder|re-order|buy|purchase|place|make|create|draft|raise|request|requests|restock|replenish|stock|up|new|get|is|are|it|and|of|in|on|have|has|got|budget|spend|spending|only|limit|max|maximum|most|under|within|at|but|so|with|left|pounds?|quid|dollars?|euros?|gbp|usd|eur|money|cash)\b/gi
const ORDER_WORDS_ZH = /帮我|帮忙|给我|我们|我|请|一下|下个?单|下单|订单|订购|采购|补货|进货|补|买|订|要|需要|应该|什么|哪些|哪个|这周|本周|今天|现在|一些|一点|点|些|个|吧|呢|吗|的|了|货|单|再|还|预算|只有|只能|英镑|镑|美元|欧元|元|块钱|钱|花|最多|以内|之内|上限|不超过|该|有/g
export function namesAnItem(question) {
  return String(question || '').replace(ORDER_WORDS_EN, ' ').replace(ORDER_WORDS_ZH, ' ').replace(/[\s\p{P}\p{S}\d]+/gu, '').length > 0
}

// "Order everything that is due from Acme", "Acme 该补的都下单": every item the
// result lists for that supplier is what the user asked for. Asking whether it
// was done is no such order.
const ORDER_ALL = /\b(?:order|reorder|restock|request|buy)\s+(?:me\s+)?(?:everything|all|every)\b|(?:该补|要补|该订|要订|到期|缺)的?[^。？?！!\n]{0,6}(?:都|全)|(?:都|全部)(?:下单|下了|订了|补了|买了|补上|订上)/i
export const ordersAll = (question) => ORDER_ALL.test(said(question)) && !/[?？]|吗/.test(said(question))
// The user's own words for why, when the model left the reason out of the
// card: what follows a comma or "because", when it reads as a reason and not
// as another thing to do (2026-12-31: "Reject the request for the Paper Chain
// Kit, we have enough" opened with no reason).
const WHY = /(?:[,;，；。—]|\b(?=because|since\b)|(?=因为))\s*((?:because|since|as|we|it|they|this|that|the|there|i|not|no|too|already|wrong|duplicate)\b[^.!?\n]{4,200}|(?:因为|我们|仓库|库存|已经|不|太|这|价格|数量|重复|还有|够)[^。！？!?，,\n]{1,100})/iu
// Not one from a question that approves the record, says not to reject it, or
// names other records only (asksToReject).
export function saidReason(question, labels = []) {
  const words = String(question ?? '').normalize('NFKC')
  if (!asksToReject(words, labels)) return ''
  return text(words.match(WHY)?.[1]).replace(/^(?:because|since|as)\s+|^因为\s*/iu, '')
}
// Whether the question names the supplier: its whole name, or a word of it
// that is not a common one ("Globex" for Globex Party Supplies, "21xxx" for
// Supplier of 21xxx codes).
const COMMON_SUPPLIER_WORDS = new Set(['supplier', 'suppliers', 'supply', 'supplies', 'company', 'limited', 'group', 'trading', 'goods', 'products', 'codes', 'home', 'party', 'assumed', 'the', 'and', 'for', 'inc', 'ltd', 'llc'])
export function namesSupplier(question, name) {
  const asked = said(question)
  const full = said(name)
  if (!asked || !full) return false
  if (asked.includes(full)) return true
  return full.split(/[^\p{L}\p{N}]+/u).some((word) => (/[^\x00-\x7f]/.test(word) ? word.length >= 2 : word.length >= 3) && !COMMON_SUPPLIER_WORDS.has(word) && asked.includes(word))
}

// Of the things the user leaves out that no item of the result answers to,
// those that are no other item of this workspace either. The others are not
// due, so the rest of the list is still all the user's.
async function leftOutUnknown(ctx, things, listed) {
  const said = things.slice(0, 5)
  try {
    const found = await Promise.all(said.map((words) => ctx.prisma.item.findFirst({
      where: { tenantId: ctx.tenantId, sku: { notIn: array(listed).filter(Boolean) }, OR: [{ sku: { in: words, mode: 'insensitive' } }, { AND: words.slice(0, 5).map((word) => ({ name: { contains: word, mode: 'insensitive' } })) }] }, select: { id: true },
    })))
    return said.filter((_words, index) => !found[index]).map((words) => words.join(' '))
  } catch {
    return said.map((words) => words.join(' '))
  }
}

const suggestPurchaseRequest = defineUiTool({
  name: 'suggest_purchase_request',
  description: 'Show the in-chat purchase request form from a suggest_purchase_lines result (source). from user_named: the items the user named in this question, listed in lines; for a result with forSupplier, all its items, with only the ones the user changed in lines. from agreed: the items the user agreed to, named or proposed earlier in this conversation, listed in lines, or no lines for every item of the latest form. from suggestions: the suggested items (all, or those listed in lines), for the user to choose. Quantity, supplier and need-by date in a line are used only for an item the user named or agreed to, and only when the user gave or changed them; otherwise the server fills every value. A line may also carry an item\'s quantity from the latest optimize_order_plan decision, which the form shows as the best plan\'s: after that tool, pass each item\'s decided quantity. A quantity the user named below the item\'s minimum order (minimumOrderQuantity) starts at the minimum, and the form shows what they asked for: say so in one sentence. With another supplier the user named, their quantity stays. The result lists each line as the form shows it; describe those quantities. Named and agreed items are ticked.',
  inputSchema: {
    type: 'object',
    properties: {
      source: { ...sourceParam, description: 'The source of a suggest_purchase_lines result of this answer, for example suggest_purchase_lines#1.' },
      from: { type: 'string', enum: ['user_named', 'agreed', 'suggestions'] },
      lines: {
        type: 'array',
        maxItems: MAX_FORM_LINES,
        items: {
          type: 'object',
          properties: {
            sku: { type: 'string', minLength: 1, maxLength: 120 },
            quantity: { type: 'number', exclusiveMinimum: 0, description: 'Only a quantity the user typed or changed, or the item\'s quantity in the latest optimize_order_plan decision.' },
            supplier: { type: 'string', minLength: 1, maxLength: 200, description: 'Only a supplier the user named: its name, code or id.' },
            needByDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Only a date the user gave, YYYY-MM-DD.' },
            unitPrice: { type: 'number', minimum: 0, maximum: 1000000000, description: 'Only a unit price the user typed for a supplier that is not yet approved for the item.' },
            currency: { type: 'string', pattern: '^[A-Za-z]{3}$', description: 'Only a currency the user gave with that price (code or sign), as a 3-letter code.' },
            leadTimeDays: { type: 'integer', minimum: 0, maximum: 3650, description: 'Only a lead time in days the user typed for that supplier.' },
          },
          required: ['sku'],
          additionalProperties: false,
        },
      },
    },
    required: ['source', 'from'],
    additionalProperties: false,
  },
  available: (actor) => canDraft(actor),
  build(input, ctx) {
    // Nothing is offered to someone who could not create the request.
    if (!canDraft(ctx?.actor)) return fail('not_allowed', 'The user may not create purchase requests; explain and link to the record instead.')
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    if (source.tool !== 'suggest_purchase_lines') return fail('wrong_source', `suggest_purchase_request takes a suggest_purchase_lines result; ${input.source} is ${source.tool}. Call suggest_purchase_lines for the items first, then suggest_purchase_request with its result as source. No form is shown until then.`)
    const { output } = source
    const lines = array(input.lines)
    // Every item due from one supplier the user named: the server listed them
    // (forSupplier), so all of them are the user's, ticked, and a line only
    // carries what the user changed on one. The supplier is in the user's own
    // words, never one the model chose.
    // The same when the model listed them itself and every one is that
    // supplier's (2026-12-31: the ten lines of "order everything that is due"
    // came unticked).
    // What the user leaves out ("everything except the doormats") is in the
    // form, not ticked; one no item answers to is for the user to choose.
    const everything = (input.from === 'user_named' && isObject(output.forSupplier) && namesSupplier(ctx.question, output.forSupplier.name)) || ordersAll(ctx.question) || (input.from === 'agreed' && !lines.length)
    const leftOut = everything ? leftOutItems(ctx.question, array(output.rows).map((row) => ({ sku: row.item?.sku, name: row.item?.name }))) : { any: false, skus: new Set(), things: [] }
    // A thing no item of the list answers to: an item that is not due, or one
    // said in other words, which the form must not guess.
    if (leftOut.things.length && ctx.leftOutUnknown === undefined && ctx.prisma && ctx.tenantId) {
      return leftOutUnknown(ctx, leftOut.things, array(output.rows).map((row) => row.item?.sku)).then((unknown) => suggestPurchaseRequest.build(input, { ...ctx, leftOutUnknown: unknown }))
    }
    const unknownThings = leftOut.things.length ? ctx.leftOutUnknown ?? leftOut.things.map((words) => words.join(' ')) : []
    const wholeSupplier = !unknownThings.length && ((input.from === 'user_named' && isObject(output.forSupplier) && namesSupplier(ctx.question, output.forSupplier.name))
      || (input.from !== 'agreed' && ordersAll(ctx.question) && array(output.rows).length > 0 && array(output.rows).every((row) => namesSupplier(ctx.question, row.supplier?.name))))
    if (input.from === 'user_named' && !lines.length && !wholeSupplier) return fail('invalid_input', unknownThings.length ? 'The user leaves something out that no item of this result names: pass from suggestions, so the user ticks the items, and say which one you could not find.' : 'from user_named needs the named items in lines.')
    // from agreed (decision V2-4 as revised on 2026-11-04): the items the
    // user said yes to. Each listed one was named in this conversation or
    // offered on an earlier form; no lines means every item of the latest form.
    let agreed = null
    if (input.from === 'agreed') {
      const asked = lines.length ? lines.map((line) => line.sku) : array(ctx.lastFormSkus)
      if (!asked.length) return fail('nothing_agreed', 'No earlier form in this conversation to agree to. Pass from user_named with the SKUs the user named, or from suggestions.')
      const strangers = lines.filter((line) => !(typeof ctx.agreeable === 'function' && ctx.agreeable(line.sku))).map((line) => line.sku)
      if (strangers.length) return fail('not_agreed', `${strangers.join(', ')} was neither named in this conversation nor offered on an earlier form. Pass from suggestions to leave it unticked, or ask the user.`)
      agreed = new Set(asked.map(fold))
    }
    if (lines.some((line) => !missing(line.needByDate) && !isDay(line.needByDate))) return fail('invalid_input', 'needByDate must be a real day.')
    const rows = array(output.rows)
    const bySku = new Map(rows.map((row) => [fold(row.item?.sku), row]))
    const unknown = lines.filter((line) => !bySku.has(fold(line.sku))).map((line) => line.sku)
    if (unknown.length) return fail('foreign_sku', `${unknown.join(', ')} is not in the result of ${input.source} (${rows.map((row) => row.item.sku).join(', ') || 'no rows'}). Call suggest_purchase_lines with those SKUs first.`)
    const linesBySku = new Map(lines.map((line) => [fold(line.sku), line]))
    const chosen = wholeSupplier ? rows.filter((row) => !row.covered || linesBySku.has(fold(row.item?.sku))) : lines.length ? [...new Set(lines.map((line) => bySku.get(fold(line.sku))))] : agreed ? rows.filter((row) => agreed.has(fold(row.item?.sku))) : rows
    if (agreed && !lines.length && !chosen.length) return fail('foreign_sku', `The latest form's items (${[...agreed].join(', ')}) are not in the result of ${input.source}. Call suggest_purchase_lines with those SKUs first.`)
    // An item that is not active cannot be requested; the answer says why.
    const requestable = chosen.filter((row) => row.suggestedQuantity?.source !== PURCHASE_SUGGESTION_SOURCES.itemInactive)
    if (!requestable.length) return fail('nothing_to_request', `No item in ${input.source} can be requested (inactive or none). Say so instead of showing the form.`)
    if (requestable.length > MAX_FORM_LINES) return fail('too_many_lines', `The form takes up to ${MAX_FORM_LINES} items; list the SKUs to show in lines.`)
    const userNamed = new Set(array(ctx.userNamedSkus).map(fold))
    // An item the user described in their own words ("我需要 50 个温度传感器")
    // that the model resolved and listed from user_named is the user's too
    // (2026-11-05: the line stayed unticked while the answer asked to check
    // it): when the user typed its quantity in this question, or when it is
    // the one line and the question names no SKU at all. A quantity the user
    // did not type is the server's suggestion, not "you asked for this".
    const question = String(ctx.question ?? '').normalize('NFKC')
    const typedNumbers = new Set([...question.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) => Number(match[0].replace(/,/g, ''))))
    // The quantities typed in this conversation's questions, and the items of
    // its latest form.
    const typedEarlier = new Set([...String(ctx.userText ?? '').normalize('NFKC').matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) => Number(match[0].replace(/,/g, ''))))
    const lastForm = new Set(array(ctx.lastFormSkus).map(fold))
    const namesNoSku = !/[A-Za-z]+[A-Za-z0-9]*-\d/.test(question)
    // The quantity of the latest optimize_order_plan decision for the item.
    const planned = (line) => ctx.orderPlan instanceof Map && isNumber(line?.quantity) && ctx.orderPlan.get(fold(line.sku)) === line.quantity
    const resolved = (line) => {
      if (input.from !== 'user_named' || !line) return null
      const quantityTyped = isNumber(line.quantity) && typedNumbers.has(line.quantity)
      if (quantityTyped) return line
      // The item the user described keeps the solver's quantity for it
      // (2026-11-11: "I want 100 cakestands but I can only spend £1,000" got
      // the reorder list's 60 while the solver and the text said 78).
      if (lines.length === 1 && namesNoSku && question.trim() && namesAnItem(question)) return planned(line) ? line : { ...line, quantity: undefined }
      return null
    }
    // A question with a budget gets its quantities from optimize_order_plan,
    // not the model's own sum: a quantity that is neither typed, planned nor
    // the line's suggestion sends the model back to the solver before any
    // form is shown (2026-11-12 on Flash: "I want 100 cakestands but I can
    // only spend £1,000" passed 78 from calculate; the form fell back to the
    // reorder list's 60 and the text told the user to change it to 78).
    if (input.from === 'user_named' && BUDGET_QUESTION.test(question)) {
      const unbacked = lines.filter((line) => isNumber(line.quantity) && !typedNumbers.has(line.quantity) && !planned(line) && bySku.get(fold(line.sku))?.suggestedQuantity?.value !== line.quantity)
      if (unbacked.length) return fail('quantity_not_planned', `${unbacked.map((line) => `${line.quantity} for ${line.sku}`).join(', ')} is neither a quantity the user typed nor an optimize_order_plan decision. For the user's budget, call optimize_order_plan with budget and these SKUs, then call suggest_purchase_request again with each decided quantity. No form is shown until then.`)
    }
    const entries = requestable.map((row) => {
      const line = linesBySku.get(fold(row.item.sku))
      if (agreed && !leftOut.skus.has(fold(row.item.sku))) return { row, isNamed: agreed.has(fold(row.item.sku)) && !unknownThings.length, line }
      if (leftOut.skus.has(fold(row.item.sku)) && !(isNumber(line?.quantity) && typedNumbers.has(line.quantity))) return { row, isNamed: false, line: undefined }
      if (userNamed.has(fold(row.item.sku))) return { row, isNamed: true, line }
      // A quantity the user did not type leaves the server's.
      if (wholeSupplier) return { row, isNamed: true, line: line && isNumber(line.quantity) && !typedNumbers.has(line.quantity) ? { ...line, quantity: undefined } : line }
      // A line of the latest form at a quantity the user typed earlier in
      // this conversation stays theirs when they add to the form (2026-11-11
      // on Flash: "add 150 of 84879 too" after "Order 100 cakestands" showed
      // the cakestand at the suggested 60, unticked, while the text said 100).
      if (lastForm.has(fold(row.item.sku)) && isNumber(line?.quantity) && typedEarlier.has(line.quantity)) return { row, isNamed: true, line }
      const described = resolved(line)
      return { row, isNamed: Boolean(described), line: described || line }
    })
    // Adding an approved supplier to an item is what the item supplier route
    // allows (master-data.routes.mjs WRITE_RULES); a role that cannot see
    // suppliers in the assistant is not offered it.
    const mayLink = canLinkItemSuppliers(ctx.actor) && !output.suppliersHidden
    const workspaceCurrency = currencyCode(text(ctx.workspaceCurrency).toUpperCase())
    const finish = (records) => {
      const scope = { records, mayLink, words: userWords(ctx.userText), workspaceCurrency, orderPlan: ctx.orderPlan instanceof Map ? ctx.orderPlan : null }
      const named = []
      const suggested = []
      for (const { row, isNamed, line } of entries) {
        const built = formRow(row, output, { named: isNamed, line, scope })
        if (built.error) return built
        if (isNamed) named.push(built)
        else suggested.push(built)
      }
      const props = {
        formId: `${ctx.threadId}:${ctx.messageId}:${ctx.partId}`, source: source.id, suggested, lines: named, canCreate: true,
        canLinkSuppliers: mayLink, ...(mayLink && workspaceCurrency ? { workspaceCurrency } : {}),
      }
      const added = [...named, ...suggested].filter((row) => row.supplier?.link).map((row) => refOf({ type: 'supplier', id: row.supplier.id, label: row.supplier.name.slice(0, 120) }))
      const refs = [...requestable.flatMap((row) => [refOf(row.ref), ...array(row.covered?.by).map((entry) => refOf(entry.ref))]), ...added]
      const built = part('pr_form', props, refs)
      const out = suggested.filter((row) => leftOut.skus.has(fold(row.item.sku))).map((row) => row.item.sku)
      const note = [
        ...(out.length ? [`Not ticked, as the user left it out: ${out.join(', ')}. Say so.`] : []),
        ...(unknownThings.length ? [`Nothing is ticked: no item of this list answers to what the user leaves out (${unknownThings.join(', ')}). Say so and ask the user to tick the items.`] : []),
      ].join(' ')
      return built.error || !note ? built : { ...built, note }
    }
    // The workspace's suppliers are read only when the user named one that the
    // result does not list as approved for its item.
    const unlisted = !output.suppliersHidden && entries.some(({ row, isNamed, line }) => isNamed && line?.supplier && !matchSupplier(approvedSuppliers(row, output, referencePrice(row, output)), line.supplier))
    return unlisted ? workspaceSuppliers(ctx).then(finish) : finish(null)
  },
})

// ---------------------------------------------------------------- setup

// A page of the app as the parts route to it: /app/master-data/import?type=items
// is the route master-data:import with { type: 'items' } (src/app/routeRegistry.tsx).
function routeOfHref(href) {
  const match = text(href).match(/^\/app\/([a-z0-9-]+(?:\/[a-z0-9-]+)*)(?:\?([^#]*))?$/)
  if (!match) return null
  const query = Object.fromEntries(new URLSearchParams(match[2] || ''))
  return { moduleId: match[1].split('/').join(':'), ...(Object.keys(query).length ? { query } : {}) }
}

const showSetupSteps = defineUiTool({
  name: 'show_setup_steps',
  display: true,
  description: 'Show the setup checklist of a setup_status result: the steps in order, which are done, and for each open step the user may do, a link to its page (the import page, for many rows at once, when import is on). Use it when you explain how to set up the workspace.',
  inputSchema: {
    type: 'object',
    properties: { source: { ...sourceParam, description: 'The source of a setup_status result of this answer, for example setup_status#1.' } },
    required: ['source'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    if (source.tool !== 'setup_status') return fail('wrong_source', `show_setup_steps takes a setup_status result; ${input.source} is ${source.tool}.`)
    const { output } = source
    const steps = array(output.steps).filter((step) => SETUP_STEP_IDS.includes(step?.id)).map((step) => {
      // A link only where the user can act: an open step they may do.
      const route = step.done || step.blocked ? null : routeOfHref(step.href)
      return { id: step.id, done: Boolean(step.done), count: Number.isInteger(step.count) && step.count >= 0 ? step.count : 0, ...(step.blocked ? { blocked: step.blocked } : {}), ...(route ? { route } : {}) }
    })
    const gaps = isObject(output.gaps) ? { checked: output.gaps.checked, unit: output.gaps.unit, preferredSupplier: output.gaps.preferredSupplier, thresholds: output.gaps.thresholds } : null
    return part('setup_steps', { source: source.id, steps, done: output.done, total: output.total, ...(gaps ? { gaps } : {}) }, [])
  },
})

// Today's decision cards in the chat (docs/drafted-decisions-design.md §4.8),
// from a decision_items result: the waiting items it lists, or those of them
// named in keys. Each card reads its own draft from Today and carries the same
// buttons, so "go ahead" is the user's own click on the card.
const showDecisions = defineUiTool({
  name: 'show_decisions',
  display: true,
  description: `Show Today's decision cards from a decision_items result: each waiting item with the step FlowChain prepared and its buttons (open the prefilled request, copy or send the follow-up, create the orders, not now, not needed), the same cards as the Today page. Pass keys to show only some (at most ${DECISION_CARDS_MAX}, for example the one the user means by "the first one" or "go ahead"); without keys the first ${DECISION_CARDS_MAX} waiting items are shown. Use it after decision_items when the user asks what to handle first, what is waiting, or to act on one of them.`,
  inputSchema: {
    type: 'object',
    properties: {
      source: { ...sourceParam, description: 'The source of a decision_items result of this answer, for example decision_items#1.' },
      keys: { type: 'array', items: { type: 'string', minLength: 3, maxLength: 200 }, minItems: 1, maxItems: DECISION_CARDS_MAX, description: 'The key of each item to show, as the result gives it.' },
    },
    required: ['source'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    if (source.tool !== 'decision_items') return fail('wrong_source', `show_decisions takes a decision_items result; ${input.source} is ${source.tool}. Call decision_items first.`)
    const waiting = array(source.output.waiting)
    if (!waiting.length) return fail('nothing_waiting', 'Nothing is waiting for a decision in this result, so there are no cards to show. Say so in words.')
    const known = new Map([...waiting, ...array(source.output.alsoWaiting)].map((row) => [text(row.key), row]))
    const asked = array(input.keys).map(text)
    const unknown = asked.filter((key) => !known.has(key))
    if (unknown.length) return fail('unknown_key', `${unknown.join(', ')} is not a waiting item of ${input.source}. Pass keys exactly as the result gives them: ${[...known.keys()].slice(0, 10).join(', ')}.`)
    const keys = asked.length ? [...new Set(asked)] : waiting.slice(0, DECISION_CARDS_MAX).map((row) => text(row.key))
    const total = Number.isInteger(source.output.waitingTotal) ? source.output.waitingTotal : waiting.length
    const refs = keys.map((key) => known.get(key)?.ref).filter(Boolean).map((ref) => refOf(ref))
    return part('decisions', { source: source.id, keys, more: Math.max(0, total - keys.length) }, refs)
  },
})

const allowedTo = (actor, permission) => Boolean(actor?.tenantId) && can({ actor, permission, tenantId: actor.tenantId })
// The permissions of the Suppliers and Items pages' writes, and of an item's
// supplier links, which share the item's (master-data.routes.mjs WRITE_RULES).
const canAddSuppliers = (actor) => allowedTo(actor, 'master_data.supplier.manage')
const canAddItems = (actor) => allowedTo(actor, 'master_data.item.manage')
const canLinkItemSuppliers = (actor) => allowedTo(actor, 'master_data.item.manage')

// The user's words as values are found in them: NFKC, case and spacing folded.
const said = (value) => text(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
const CURRENCY_SIGNS = Object.freeze([[/US\$|\$/, ['USD']], [/€/, ['EUR']], [/£/, ['GBP']], [/¥|￥/, ['CNY', 'JPY']], [/元|人民币|RMB/i, ['CNY']], [/円/, ['JPY']]])
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf('currency'))
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// What this answer's calculate calls gave, one figure or several a call
// (2026-12-31: a new quantity from a call of several was refused as made up).
const calculatedIn = (results) => results.filter((entry) => entry?.tool === 'calculate').flatMap(({ output }) => [output?.result, ...array(output?.results).map((row) => row?.result)])

// Whether a value the model passed is in what the user wrote: a text as
// written (any case or spacing), a number written with or without thousands
// separators (its sign aside: a negative one is the row's problem), a
// currency by its code or its sign.
function userWords(userText) {
  const words = said(userText)
  const numbers = new Set([...String(userText ?? '').normalize('NFKC').matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) => Number(match[0].replace(/,/g, ''))).filter(Number.isFinite))
  return {
    text: (value) => Boolean(said(value)) && words.includes(said(value)),
    number: (value) => numbers.has(Math.abs(value)),
    currency: (value) => words.includes(value.toLowerCase()) || CURRENCY_SIGNS.some(([sign, codes]) => codes.includes(value.toUpperCase()) && sign.test(String(userText ?? ''))),
  }
}

const SUPPLIER_FIELDS = Object.freeze({ name: 200, code: 64, contact: 200, email: 200, phone: 60, paymentTerms: 60 })
const ITEM_TEXT_FIELDS = Object.freeze({ sku: 64, name: 200, unit: 20, category: 100, preferredSupplier: 200 })
const ITEM_NUMBER_FIELDS = Object.freeze({ safetyStock: 'safety_stock', reorderPoint: 'reorder_point', referencePrice: 'reference_price', leadTimeDays: 'lead_time_days' })
const SUPPLIER_CODE = /^SUP-(\d+)$/i

// The values of a row the user did not write, as "suppliers[0].email".
function untypedValues(rows, kind, fields, words) {
  const found = []
  for (const [index, row] of rows.entries()) {
    for (const field of Object.keys(fields)) if (row[field] !== undefined && !words.text(row[field])) found.push(`${kind}[${index}].${field} "${text(row[field]).slice(0, 40)}"`)
    if (kind === 'items') {
      for (const field of Object.keys(ITEM_NUMBER_FIELDS)) if (isNumber(row[field]) && !words.number(row[field])) found.push(`items[${index}].${field} ${row[field]}`)
      if (row.currency !== undefined && !words.currency(row.currency)) found.push(`items[${index}].currency "${row.currency}"`)
    }
  }
  return found
}

const given = (row, field, max) => (row[field] === undefined || !text(row[field]) ? { value: null, source: 'not_given' } : { value: text(row[field]).slice(0, max), source: 'user_typed' })
const givenNumber = (row, field) => (isNumber(row[field]) ? { value: row[field], source: 'user_typed' } : { value: null, source: 'not_given' })
const problem = (field, code, blocking = true, ref = null) => ({ field, code, blocking, ...(ref ? { ref } : {}) })
const supplierRef = (row) => refOf({ type: 'supplier', id: row.id, label: (row.name || row.code || row.id).slice(0, 120) })
const itemRef = (row) => refOf({ type: 'item', id: row.id, label: row.sku.slice(0, 120) })

// The workspace's records the card is checked against, every read in the
// user's workspace: its suppliers (for duplicates, preferred suppliers and the
// next free code), the items with a SKU or name of the card, and its payment terms.
async function setupRecords(ctx, items) {
  const { prisma, tenantId } = ctx
  const skus = items.map((row) => text(row.sku)).filter(Boolean)
  const names = items.map((row) => text(row.name)).filter(Boolean)
  const [suppliers, stored, terms] = await Promise.all([
    prisma.supplier.findMany({ where: { tenantId }, select: { id: true, code: true, name: true, status: true, metadata: true }, take: 5000 }),
    items.length ? prisma.item.findMany({ where: { tenantId, OR: [{ sku: { in: skus, mode: 'insensitive' } }, { name: { in: names, mode: 'insensitive' } }] }, select: { id: true, sku: true, name: true } }) : [],
    prisma.paymentTerm.findMany({ where: { tenantId }, select: { code: true, name: true }, orderBy: [{ code: 'asc' }] }),
  ])
  return {
    suppliers: array(suppliers).map(storedSupplier),
    items: array(stored).map((row) => ({ id: text(row.id), sku: text(row.sku), name: text(row.name) })),
    terms: array(terms).map((row) => ({ code: text(row.code), name: text(row.name) })).filter((row) => row.code),
  }
}

// The next free supplier code: past every SUP-number in the workspace and in
// the card, so a code the card makes up never collides with one there.
function codeSeedOf(existing, typed) {
  const numbers = [...existing, ...typed].map((code) => text(code).match(SUPPLIER_CODE)?.[1]).filter(Boolean)
  const width = Math.min(6, Math.max(3, ...numbers.map((digits) => digits.length)))
  return { prefix: 'SUP-', next: Math.max(0, ...numbers.map(Number)) + 1, width }
}

function supplierRows(input, records) {
  const rows = []
  for (const [index, row] of input.entries()) {
    const problems = []
    const name = given(row, 'name', SUPPLIER_FIELDS.name)
    const code = row.code !== undefined && text(row.code) ? given(row, 'code', SUPPLIER_FIELDS.code) : { value: null, source: 'generated' }
    const email = given(row, 'email', SUPPLIER_FIELDS.email)
    if (!name.value) problems.push(problem('name', 'required'))
    else {
      const existing = records.suppliers.find((entry) => fold(entry.name) === fold(name.value))
      if (existing) problems.push(problem('name', 'duplicate_existing', true, supplierRef(existing)))
      else if (rows.some((other) => fold(other.name.value) === fold(name.value))) problems.push(problem('name', 'duplicate_in_card'))
    }
    if (code.value) {
      const existing = records.suppliers.find((entry) => entry.code && fold(entry.code) === fold(code.value))
      if (existing) problems.push(problem('code', 'duplicate_existing', true, supplierRef(existing)))
      else if (rows.some((other) => other.code.value && fold(other.code.value) === fold(code.value))) problems.push(problem('code', 'duplicate_in_card'))
    }
    if (email.value && !EMAIL.test(email.value)) problems.push(problem('email', 'email_invalid'))
    let paymentTerms = { value: null, label: null, typed: null, source: 'not_given' }
    if (row.paymentTerms !== undefined && text(row.paymentTerms)) {
      // Only one of the workspace's terms, by code or name ("Net 30" is NET30).
      const term = findPaymentTerm(records.terms, row.paymentTerms)
      paymentTerms = { value: term?.code ?? null, label: term ? term.name || term.code : null, typed: text(row.paymentTerms).slice(0, 60), source: 'user_typed' }
      // Not one of them: the user picks one in the card or leaves it empty.
      if (!term) problems.push(problem('payment_terms', 'payment_terms_unknown', false))
    }
    rows.push({ key: `s${index + 1}`, name, code, contact: given(row, 'contact', SUPPLIER_FIELDS.contact), email, phone: given(row, 'phone', SUPPLIER_FIELDS.phone), paymentTerms, problems })
  }
  return rows
}

function itemRows(input, records, cardSuppliers, workspaceCurrency) {
  const rows = []
  for (const [index, row] of input.entries()) {
    const problems = []
    const sku = given(row, 'sku', ITEM_TEXT_FIELDS.sku)
    const name = given(row, 'name', ITEM_TEXT_FIELDS.name)
    const unit = given(row, 'unit', ITEM_TEXT_FIELDS.unit)
    if (!sku.value) problems.push(problem('sku', 'required'))
    else if (sku.value.length > 64 || /\s/.test(sku.value)) problems.push(problem('sku', 'invalid'))
    else {
      const existing = records.items.find((entry) => fold(entry.sku) === fold(sku.value))
      if (existing) problems.push(problem('sku', 'duplicate_existing', true, itemRef(existing)))
      else if (rows.some((other) => fold(other.sku.value) === fold(sku.value))) problems.push(problem('sku', 'duplicate_in_card'))
    }
    if (!name.value) problems.push(problem('name', 'required'))
    else {
      // Two items may share a name (sizes, colours): a warning, not a block.
      const existing = records.items.find((entry) => fold(entry.name) === fold(name.value))
      if (existing) problems.push(problem('name', 'duplicate_existing', false, itemRef(existing)))
      else if (rows.some((other) => fold(other.name.value) === fold(name.value))) problems.push(problem('name', 'duplicate_in_card', false))
    }
    // A unit is asked for, never assumed: the Items page would store pcs.
    if (!unit.value) problems.push(problem('unit', 'required'))
    const numbers = Object.fromEntries(Object.keys(ITEM_NUMBER_FIELDS).map((field) => [field, givenNumber(row, field)]))
    for (const [field, code] of Object.entries(ITEM_NUMBER_FIELDS)) {
      const value = numbers[field].value
      if (value === null) continue
      if (value < 0) problems.push(problem(code, 'negative'))
      else if (field === 'leadTimeDays' && !Number.isInteger(value)) problems.push(problem(code, 'whole_number'))
    }
    // The preferred supplier: one of this card's rows, else an existing one.
    let preferredSupplier = { supplierId: null, rowKey: null, name: null, typed: null, source: 'not_given' }
    let supplierCurrency = null
    if (row.preferredSupplier !== undefined && text(row.preferredSupplier)) {
      const wanted = fold(row.preferredSupplier)
      const typed = text(row.preferredSupplier).slice(0, 200)
      // A card row that repeats an existing supplier is not the one meant.
      const card = cardSuppliers.find((entry) => !entry.problems.some((found) => found.code === 'duplicate_existing') && (fold(entry.name.value) === wanted || (entry.code.value && fold(entry.code.value) === wanted)))
      const existing = card ? null : records.suppliers.find((entry) => fold(entry.name) === wanted || (entry.code && fold(entry.code) === wanted) || fold(entry.id) === wanted)
      if (card) {
        preferredSupplier = { supplierId: null, rowKey: card.key, name: card.name.value, typed, source: 'user_typed' }
        supplierCurrency = workspaceCurrency
      } else if (existing && existing.active) {
        preferredSupplier = { supplierId: existing.id, rowKey: null, name: existing.name || existing.code, typed, source: 'user_typed' }
        supplierCurrency = existing.currency || workspaceCurrency
      } else {
        preferredSupplier = { supplierId: null, rowKey: null, name: null, typed, source: 'user_typed' }
        problems.push(existing ? problem('preferred_supplier', 'supplier_inactive', true, supplierRef(existing)) : problem('preferred_supplier', 'supplier_unknown'))
      }
    }
    const hasSupplier = row.preferredSupplier !== undefined && text(row.preferredSupplier)
    // A price and a lead time belong to the item's link with its supplier.
    if (!hasSupplier && (numbers.referencePrice.value !== null || numbers.leadTimeDays.value !== null)) problems.push(problem(numbers.referencePrice.value !== null ? 'reference_price' : 'lead_time_days', 'needs_supplier'))
    let currency = supplierCurrency ? { value: supplierCurrency, source: 'default' } : { value: null, source: 'not_given' }
    if (row.currency !== undefined && text(row.currency)) {
      const typed = text(row.currency).toUpperCase()
      if (KNOWN_CURRENCIES.has(typed)) currency = { value: typed, source: 'user_typed' }
      else problems.push(problem('currency', 'currency_invalid'))
    }
    rows.push({
      key: `i${index + 1}`, sku, name, unit, category: given(row, 'category', ITEM_TEXT_FIELDS.category),
      safetyStock: numbers.safetyStock, reorderPoint: numbers.reorderPoint, referencePrice: numbers.referencePrice, leadTimeDays: numbers.leadTimeDays,
      currency, preferredSupplier, problems,
    })
  }
  return rows
}

const setupText = (max, description) => ({ type: 'string', minLength: 1, maxLength: max, description })
const suggestSetupRecords = defineUiTool({
  name: 'suggest_setup_records',
  description: `Show the setup card: new suppliers and/or new items the user described or pasted, for them to review, edit and create. Pass only values the user typed; the server refuses any other. Up to ${SETUP_FORM_ROWS} rows in all. The server marks duplicates of existing records, missing units, unknown payment terms or suppliers and other problems on each row; the user fixes them in the card. A supplier with no code gets the next free code. An item's preferredSupplier is an existing supplier or one in the same card, by name or code; its referencePrice and leadTimeDays are that supplier's.`,
  inputSchema: {
    type: 'object',
    properties: {
      suppliers: {
        type: 'array', maxItems: SETUP_FORM_ROWS,
        items: {
          type: 'object',
          properties: {
            name: setupText(SUPPLIER_FIELDS.name), code: setupText(SUPPLIER_FIELDS.code, 'Only a code the user gave.'), contact: setupText(SUPPLIER_FIELDS.contact, 'Contact person.'),
            email: setupText(SUPPLIER_FIELDS.email), phone: setupText(SUPPLIER_FIELDS.phone), paymentTerms: setupText(SUPPLIER_FIELDS.paymentTerms, 'As the user wrote it, for example Net 30.'),
          },
          required: ['name'],
          additionalProperties: false,
        },
      },
      items: {
        type: 'array', maxItems: SETUP_FORM_ROWS,
        items: {
          type: 'object',
          properties: {
            sku: setupText(ITEM_TEXT_FIELDS.sku), name: setupText(ITEM_TEXT_FIELDS.name), unit: setupText(ITEM_TEXT_FIELDS.unit, 'Unit of measure, for example pcs or box.'), category: setupText(ITEM_TEXT_FIELDS.category),
            safetyStock: { type: 'number' }, reorderPoint: { type: 'number' },
            preferredSupplier: setupText(ITEM_TEXT_FIELDS.preferredSupplier, 'Name or code of an existing supplier or of one in this card.'),
            referencePrice: { type: 'number', description: 'Unit price from the preferred supplier.' },
            currency: { type: 'string', minLength: 1, maxLength: 3, description: 'Only a currency the user gave (code or sign), as a 3-letter code.' },
            leadTimeDays: { type: 'number', description: 'Lead time in days from the preferred supplier.' },
          },
          required: ['sku', 'name'],
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  // Offered to someone who may add suppliers or items, as the request form is
  // offered only to someone who may create requests.
  available: (actor) => canAddSuppliers(actor) || canAddItems(actor),
  async build(input, ctx) {
    const actor = ctx?.actor
    const suppliersIn = array(input.suppliers)
    const itemsIn = array(input.items)
    const mayAddSuppliers = canAddSuppliers(actor)
    const mayAddItems = canAddItems(actor)
    if (!mayAddSuppliers && !mayAddItems) return fail('not_allowed', 'The user may not add suppliers or items; say so and that someone with master data access can.')
    if (!suppliersIn.length && !itemsIn.length) return fail('invalid_input', 'Pass at least one supplier or item.')
    if (suppliersIn.length + itemsIn.length > SETUP_FORM_ROWS) return fail('too_many_rows', `The card takes up to ${SETUP_FORM_ROWS} rows in all; pass the first ${SETUP_FORM_ROWS} and point the user to the import page for the rest.`)
    if (suppliersIn.length && !mayAddSuppliers) return fail('not_allowed', 'The user may not add suppliers; leave suppliers out and say that someone with supplier access can add them.')
    if (itemsIn.length && !mayAddItems) return fail('not_allowed', 'The user may not add items; leave items out and say that someone with item access can add them.')
    const words = userWords(ctx.userText)
    const untyped = [...untypedValues(suppliersIn, 'suppliers', SUPPLIER_FIELDS, words), ...untypedValues(itemsIn, 'items', ITEM_TEXT_FIELDS, words)]
    if (untyped.length) return fail('not_typed', `Not in the user's words: ${untyped.slice(0, 5).join(', ')}${untyped.length > 5 ? ` and ${untyped.length - 5} more` : ''}. Pass values only as the user wrote them, and leave out a field they did not give.`)
    if (!ctx.prisma || !ctx.tenantId) return fail('setup_unavailable', 'The workspace records cannot be read just now; answer in prose and point to the import page.')
    let records
    try {
      records = await setupRecords(ctx, itemsIn)
    } catch {
      return fail('setup_unavailable', 'The workspace records cannot be read just now; answer in prose and point to the import page.')
    }
    const workspaceCurrency = currencyCode(text(ctx.workspaceCurrency).toUpperCase()) || 'USD'
    const suppliers = supplierRows(suppliersIn, records)
    const items = itemRows(itemsIn, records, suppliers, workspaceCurrency)
    const named = new Set(items.map((row) => row.preferredSupplier.supplierId).filter(Boolean))
    // The suppliers an item may be linked to: those the card names first, then by name.
    const supplierOptions = records.suppliers.filter((row) => row.active && row.name)
      .sort((a, b) => Number(named.has(b.id)) - Number(named.has(a.id)) || a.name.localeCompare(b.name))
      .slice(0, 50)
      .map((row) => ({ id: row.id, name: row.name.slice(0, 200), currency: row.currency }))
    const props = {
      formId: `${ctx.threadId}:${ctx.messageId}:${ctx.partId}`,
      suppliers,
      items,
      codeSeed: codeSeedOf(records.suppliers.map((row) => row.code), suppliers.map((row) => row.code.value)),
      paymentTerms: records.terms.slice(0, 30).map((term) => ({ code: term.code.slice(0, 64), label: (term.name || term.code).slice(0, 120) })),
      supplierOptions,
      workspaceCurrency,
      canCreateSuppliers: mayAddSuppliers,
      canCreateItems: mayAddItems,
    }
    const refs = [...suppliers, ...items].flatMap((row) => row.problems.map((entry) => entry.ref)).filter(Boolean)
    return part('setup_form', props, refs)
  },
})

// ---------------------------------------------------------------- record actions

// The record card (offer_record_actions): the steps on a purchase request or
// purchase order this user may take now, each done with the user's own click
// in the card (and a second, confirming click for anything past submitting a
// draft) through the procurement routes, with the user's session. The
// assistant never takes a step (owner decision of 2026-11-04: approving and
// turning a request into an order may happen in the chat, but a person always
// presses the button). The steps' permissions are the routes' own
// (PURCHASE_REQUEST_PERMISSIONS, PURCHASE_ORDER_COMMANDS) and the status each
// starts from is the commands' (RECORD_ACTION_RULES, which a test pins to
// them); only its requester submits a request. The card is built from the
// record as stored in the user's workspace, never from the model's words.
const RECORD_STEP_PERMISSIONS = Object.freeze({
  purchase_request: Object.freeze({
    submit: PURCHASE_REQUEST_PERMISSIONS.submit,
    approve: PURCHASE_REQUEST_PERMISSIONS.approve,
    reject: PURCHASE_REQUEST_PERMISSIONS.reject,
    create_po: PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders,
  }),
  purchase_order: Object.freeze({
    approve: PURCHASE_ORDER_COMMANDS.approve.permission,
    issue: PURCHASE_ORDER_COMMANDS.issue.permission,
  }),
})
const RECORD_LINES_SHOWN = 3
const mayTakeRecordSteps = (actor) => Object.values(RECORD_STEP_PERMISSIONS).some((steps) => Object.values(steps).some((permission) => allowedTo(actor, permission)))
const actorUserId = (actor) => text(actor?.user?.id || actor?.userId)
// A stored decimal (Prisma's Decimal, a string or a number) as a number, or null.
const decimalOf = (value) => {
  if (value === null || value === undefined || value === '') return null
  const number = Number(typeof value === 'object' ? String(value) : value)
  return Number.isFinite(number) ? number : null
}
const metaOf = (row) => (isObject(row?.metadata) ? row.metadata : {})

// The record as stored in the user's workspace, with its lines; for an
// approved request also whether a purchase order or an open RFQ already
// comes from it (the routes then refuse another, assertNoActiveDownstream).
async function storedActionRecord({ prisma, tenantId }, ref) {
  const include = { lines: { orderBy: { id: 'asc' } } }
  if (ref.type === 'purchase_order') {
    const row = await prisma.purchaseOrder.findFirst({ where: { id: ref.id, tenantId }, include })
    return row ? { row, downstream: false } : null
  }
  const row = await prisma.purchaseRequest.findFirst({ where: { id: ref.id, tenantId }, include })
  if (!row) return null
  if (row.status !== PURCHASE_REQUEST_STATUS.APPROVED) return { row, downstream: false }
  const [order, rfq] = await Promise.all([
    prisma.purchaseOrder.findFirst({ where: { tenantId, sourceRequestId: row.id, status: { not: PURCHASE_ORDER_STATUS.CANCELLED } }, select: { id: true } }),
    prisma.rfq.findFirst({ where: { tenantId, sourceRequestId: row.id, status: { notIn: [RFQ_STATUS.CANCELLED, RFQ_STATUS.CLOSED] } }, select: { id: true } }),
  ])
  return { row, downstream: Boolean(order || rfq) }
}

// No RFQ path on the card (design audit L1-01, batch A7): an RFQ cannot yet
// become a purchase order, so the card neither offers one nor recommends one.

// Who can take the step this user cannot, for the model to say.
const RECORD_STEP_WHO = Object.freeze({
  submit: 'its requester, with a role that may create purchase requests (a buyer or manager)',
  approve: 'a manager or administrator whose role may approve',
  reject: 'a manager or administrator whose role may approve',
  create_po: 'a buyer or manager whose role may create purchase orders',
  issue: 'a buyer or manager whose role may create purchase orders',
})

// Why the card offers nothing, worded for the model: the record's status and
// who can take its next step, or that it has none.
function nothingToOffer(type, status, label, { steps, downstream, poBlocked, ownRecord }) {
  const waiting = Object.entries(RECORD_ACTION_RULES[type]).filter(([, from]) => from === status).map(([step]) => step)
  const kind = type === 'purchase_request' ? 'purchase request' : 'purchase order'
  if (ownRecord && waiting.includes('approve')) return fail('not_allowed', `${label} is ${status.replace(/_/g, ' ')}. This user raised or submitted it, so someone else who may approve it has to approve it. Say so, naming ${label} so its link shows; do not show a card.`)
  if (!waiting.length) return fail('nothing_to_offer', `${label} is ${status.replace(/_/g, ' ')}; no step of this ${kind} can be taken in the chat. Give its status and link it; do not show a card.`)
  if (downstream) return fail('nothing_to_offer', `A purchase order or an open RFQ already comes from ${label}. Say so and link the request; do not show a card.`)
  if (poBlocked && waiting.every((step) => step === 'create_po') && steps.includes('create_po')) return fail('nothing_to_offer', `Every line of ${label} needs a supplier, a currency and a delivery warehouse before a purchase order can be created. Say that the user completes the request on its page first; link it.`)
  const who = [...new Set(waiting.map((step) => RECORD_STEP_WHO[step]))].join(', or ')
  return fail('not_allowed', `${label} is ${status.replace(/_/g, ' ')}. This user cannot take its next step; it is for ${who}. Say who can, naming ${label} so its link shows; do not show a card.`)
}

// An RFQ's card: its steps from the draft to the purchase order, by the rules
// of its own page and the comparison page (open it, record a supplier's quote,
// choose a quote, order from it), and the invitation to quote for those asked
// who have not, for the user to copy and send. For a user without a step it is
// the invitation alone. The card reads the quotes itself, so no price is here.
const RFQ_INVITING = new Set([RFQ_STATUS.DRAFT, RFQ_STATUS.OPEN, RFQ_STATUS.COLLECTING_QUOTES])
const NOT_INVITED = new Set([RFQ_SUPPLIER_PARTICIPATION_STATUS.DECLINED, RFQ_SUPPLIER_PARTICIPATION_STATUS.WITHDRAWN, RFQ_SUPPLIER_PARTICIPATION_STATUS.CLOSED])
const dayOf = (value) => (value instanceof Date ? value.toISOString() : text(value)).match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null

// A status as the RFQ's page reads it: older rows hold "active" or 进行中.
const rfqStatusOf = (kind, status) => { try { return normalizeProcurementAuthorityStatus(kind, status) } catch { return fold(status) } }

// The suppliers asked who have not quoted.
const invitable = (row) => {
  const quoted = new Set(array(row.quotations).map((entry) => entry.supplierId))
  return array(row.supplierParticipations)
    .filter((entry) => text(entry.supplier?.name) && !quoted.has(entry.supplierId) && !NOT_INVITED.has(rfqStatusOf('rfqSupplierParticipation', entry.status)))
    .map((entry) => ({ id: entry.supplierId, name: text(entry.supplier.name).slice(0, 200), ...(entry.invitedAt ? { askedAt: new Date(entry.invitedAt).toISOString() } : {}) }))
}

// The invitation to quote, or null when nobody is to be invited any more or
// it is too long for a card (then it is copied on the RFQ's page).
function rfqInvitation(row, status, awarded) {
  const suppliers = invitable(row)
  if (!RFQ_INVITING.has(status) || awarded || !suppliers.length) return null
  const lines = array(row.lines).map((line) => ({
    label: [text(line.sku), text(line.itemName)].filter(Boolean).join(' · ').slice(0, 330) || text(line.itemId).slice(0, 330) || line.id,
    quantity: decimalOf(line.quantity),
    unit: text(line.unit).slice(0, 20) || null,
    needBy: dayOf(metaOf(line).requiredDate ?? metaOf(line).requiredByDate),
  }))
  if (!lines.length || lines.length > RFQ_INVITATION_LINES || suppliers.length > RFQ_INVITATION_SUPPLIERS) return null
  return { title: text(row.title).slice(0, 200) || null, dueDate: dayOf(row.dueDate), lines, suppliers }
}

// The steps in their order, by the permission each needs.
const RFQ_STEP_PERMISSIONS = Object.freeze({ open: PURCHASE_REQUEST_PERMISSIONS.openRfq, quote: 'procurement.rfq_response.create', award: 'procurement.rfq_award.create', order: PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders })

// Whether a quotation can be awarded: its latest revision is submitted, prices
// every line, and has a total and a currency (rfq-award-decision-service.mjs).
const awardable = (quotation, lines) => {
  const revision = array(quotation.revisions)[0]
  if (!revision || decimalOf(revision.quotedAmount) === null || !text(revision.currency)) return false
  return rfqComparisonEligibility({ revision, coverageState: rfqRevisionCoverage(lines, array(revision.lines)).state }).state === 'eligible'
}

async function rfqCard(ctx, ref) {
  if (!allowedTo(ctx.actor, 'procurement.purchase_order.read')) return fail('not_allowed', 'This user cannot open RFQs. Say so; do not show a card.')
  let row
  try {
    row = await ctx.prisma.rfq.findFirst({
      where: { id: ref.id, tenantId: ctx.tenantId },
      include: { lines: { orderBy: { id: 'asc' } }, supplierParticipations: { include: { supplier: { select: { name: true } } }, orderBy: { createdAt: 'asc' } }, quotations: { select: { supplierId: true, revisions: { take: 1, orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], include: { lines: true } } } }, awardDecisions: { select: { id: true }, take: 1 } },
    })
  } catch {
    row = null
  }
  if (!row) return fail('record_unavailable', `${ref.label} cannot be read just now; link it and say its page has the invitations.`)
  // An RFQ from before numbers shows its id, as its page does.
  const shown = { ...ref, label: text(row.number) || ref.id }
  const status = rfqStatusOf('rfq', row.status)
  const awarded = array(row.awardDecisions).length > 0
  const quotesIn = status === RFQ_STATUS.COLLECTING_QUOTES && (awarded || array(row.quotations).some((entry) => awardable(entry, array(row.lines))))
  const holds = (step) => allowedTo(ctx.actor, 'procurement.prices.read') && allowedTo(ctx.actor, RFQ_STEP_PERMISSIONS[step])
  const toQuote = invitable(row).length ? ['quote'] : []
  const [now, later] = status === RFQ_STATUS.DRAFT && !awarded ? [['open'], [...toQuote, 'award', 'order']]
    : quotesIn && awarded ? [['order'], []]
      : quotesIn ? [['award', ...toQuote], ['order']]
        : [RFQ_STATUS.OPEN, RFQ_STATUS.COLLECTING_QUOTES].includes(status) && !awarded ? [toQuote, ['award', 'order']] : [[], []]
  const steps = now.filter(holds)
  const invitation = rfqInvitation(row, status, awarded)
  if (steps.length) return part('rfq_actions', { ref: shown, steps, later: later.filter(holds), invitation }, [shown])
  if (invitation) return part('rfq_invitations', { ref: shown, ...invitation }, [shown])
  if (quotesIn && awarded) return fail('not_allowed', `${shown.label} is awarded and waits for its purchase order, which this user cannot create; it is for ${RECORD_STEP_WHO.create_po}. Say so, naming ${shown.label} so its link shows; do not show a card.`)
  if (quotesIn) return fail('not_allowed', `The quotes of ${shown.label} are in. This user cannot choose one; it is for an operations manager or administrator. Say so, naming ${shown.label} so its link shows; do not show a card.`)
  if (!RFQ_INVITING.has(status) || awarded) return fail('nothing_to_offer', `${ref.label} takes no more quotes, so nobody is invited to it. Say so and link it; do not show a card.`)
  return fail('nothing_to_offer', invitable(row).length
    ? `The invitation of ${ref.label} is copied on its page. Link it; do not show a card.`
    : `No supplier of ${ref.label} is still to be invited: each has quoted, declined or withdrawn, or none was added. Say so and link it; do not show a card.`)
}

// A supplier invoice's card: its open match differences to review, and the
// step its status admits (submit, match, approve), by the rules of its page.
// The card reads the invoice itself with the user's session; here the server
// only says whether this user has a step, and which.
const INVOICE_STEP_PERMISSIONS = Object.freeze({
  review: 'finance.match_exception.review',
  submit: 'finance.supplier_invoice.revise',
  match: 'finance.three_way_match.execute',
  approve: 'finance.supplier_invoice.approve',
})
const mayTakeInvoiceSteps = (actor) => allowedTo(actor, 'finance.supplier_invoice.read') && Object.values(INVOICE_STEP_PERMISSIONS).some((permission) => allowedTo(actor, permission))

async function invoiceActions(ctx, ref) {
  const { actor } = ctx
  if (!mayTakeInvoiceSteps(actor)) return fail('not_allowed', 'This user\'s role can take no step on supplier invoices. Say that finance or a manager reviews and approves them, and link the invoice; do not show a card.')
  let row
  let standing
  try {
    row = await ctx.prisma.supplierInvoice.findFirst({
      where: { id: ref.id, tenantId: ctx.tenantId },
      include: { matchRuns: { orderBy: { createdAt: 'desc' }, select: { exceptions: { select: { status: true, exceptionType: true } } } } },
    })
    standing = row && await approverStanding(ctx.prisma, { tenantId: ctx.tenantId, userId: actorUserId(actor) }, (permission) => allowedTo(actor, permission), ['supplier_invoice'])
  } catch {
    return fail('record_unavailable', `${ref.label} cannot be read just now; link it and say the user can act on its page.`)
  }
  if (!row) return fail('record_unavailable', `${ref.label} is not a record of this workspace the user can act on. Say so; do not show a card.`)
  const runs = array(row.matchRuns)
  // Open or rejected differences on any match block approval, as on the page.
  const blocking = runs.flatMap((run) => array(run.exceptions)).filter((entry) => entry.status === 'open' || entry.status === 'rejected')
  const open = array(runs[0]?.exceptions).some((entry) => entry.status === 'open')
  const offered = supplierInvoiceSteps(actor, { ...row, blockingExceptionCount: blocking.length, blockingQuantityException: blocking.some((entry) => entry.exceptionType === 'quantity') }, standing)
  const steps = [
    ...(open && allowedTo(actor, INVOICE_STEP_PERMISSIONS.review) && allowedTo(actor, 'finance.three_way_match.read') ? ['review'] : []),
    ...offered.filter((step) => step in INVOICE_STEP_PERMISSIONS),
  ]
  const label = text(row.invoiceNumber) || ref.id
  if (steps.length) return part('invoice_actions', { ref: { ...ref, label }, steps }, [{ ...ref, label }])
  const status = fold(row.status).replace(/_/g, ' ')
  const link = `naming ${label} so its link shows; do not show a card.`
  if (awaitingReceipt(row)) return fail('nothing_to_offer', `${label} waits for its goods: it is matched once their receipt is posted and linked on its page. Say so, ${link}`)
  if (!open && blocking.length) return fail('nothing_to_offer', `A difference on ${label} was rejected, so it cannot be approved: it is cancelled on its page, or the supplier sends a corrected invoice. Say so, ${link}`)
  if (['draft', 'submitted', 'matched', 'exception'].includes(fold(row.status))) return fail('not_allowed', `${label} is ${status}. This user cannot take its next step; it is for someone else in finance or a manager${open ? ' who may review its differences' : ' whose role may approve it'}. Say so, ${link}`)
  return fail('nothing_to_offer', `${label} is ${status}; no step of it can be taken in the chat. Give its status, ${link}`)
}

// A customer invoice's card: submit the draft, approve it, issue it, by the
// rules of its page. The same card part as a supplier invoice's.
const CUSTOMER_INVOICE_STEP_PERMISSIONS = Object.freeze({
  submit: 'finance.customer_invoice.submit',
  approve: 'finance.customer_invoice.approve',
  issue: 'finance.customer_invoice.issue',
})
const mayTakeCustomerInvoiceSteps = (actor) => allowedTo(actor, 'finance.customer_invoice.read') && Object.values(CUSTOMER_INVOICE_STEP_PERMISSIONS).some((permission) => allowedTo(actor, permission))

async function customerInvoiceActions(ctx, ref) {
  const { actor } = ctx
  if (!mayTakeCustomerInvoiceSteps(actor)) return fail('not_allowed', 'This user\'s role can take no step on customer invoices. Say that finance or a manager approves and issues them, and link the invoice; do not show a card.')
  let row
  let standing
  try {
    row = await ctx.prisma.customerInvoice.findFirst({ where: { id: ref.id, tenantId: ctx.tenantId }, include: { receivableObligation: true } })
    standing = row && await approverStanding(ctx.prisma, { tenantId: ctx.tenantId, userId: actorUserId(actor) }, (permission) => allowedTo(actor, permission), ['customer_invoice'])
  } catch {
    return fail('record_unavailable', `${ref.label} cannot be read just now; link it and say the user can act on its page.`)
  }
  if (!row) return fail('record_unavailable', `${ref.label} is not a record of this workspace the user can act on. Say so; do not show a card.`)
  const steps = customerInvoiceSteps(actor, row, standing).filter((step) => step in CUSTOMER_INVOICE_STEP_PERMISSIONS)
  // Issued and past due: the card holds the reminder to copy for the customer.
  if (!steps.length && allowedTo(actor, 'finance.receivable.read') && allowedTo(actor, 'finance.amounts.read') && await customerPastDue(ctx.prisma, row).catch(() => null)) steps.push('remind')
  const label = text(row.invoiceNumber) || ref.id
  if (steps.length) return part('invoice_actions', { ref: { ...ref, label }, steps }, [{ ...ref, label }])
  const status = fold(row.status).replace(/_/g, ' ')
  const link = `naming ${label} so its link shows; do not show a card.`
  if (['draft', 'submitted', 'approved'].includes(fold(row.status))) return fail('not_allowed', `${label} is ${status}. This user cannot take its next step; it is for someone else in finance or a manager. Say so, ${link}`)
  return fail('nothing_to_offer', `${label} is ${status}${fold(row.status) === 'issued' ? '; what follows is the customer\'s payment, recorded on its page' : ''}. Say so, ${link}`)
}

// A sales order's card: the steps that bring it to its customer (confirm the
// draft, reserve stock, put what is reserved on a shipment, post a shipment),
// by the rules of its page. It reads the order itself, as the invoice card does.
const SALES_ORDER_STEP_PERMISSIONS = Object.freeze({
  confirm: 'sales_order.submit',
  reserve: 'shipment.prepare',
  ship: 'shipment.prepare',
  post: 'shipment.post',
})
const mayTakeSalesOrderSteps = (actor) => allowedTo(actor, 'sales_order.read') && Object.values(SALES_ORDER_STEP_PERMISSIONS).some((permission) => allowedTo(actor, permission))

async function salesOrderActions(ctx, ref) {
  const { actor, tenantId } = ctx
  if (!mayTakeSalesOrderSteps(actor)) return fail('not_allowed', 'This user\'s role can take no step on sales orders. Say that operations confirms, reserves and ships them, and link the order; do not show a card.')
  let row
  let balances
  try {
    row = await ctx.prisma.salesOrder.findFirst({
      where: { id: ref.id, tenantId },
      include: { lines: true, reservations: true, shipments: { where: { workflowStatus: 'ready', postingStatus: 'unposted' }, include: { lines: { include: { allocations: true } } } } },
    })
    balances = row && await ctx.prisma.inventoryBalance.findMany({ where: { tenantId, itemId: { in: array(row.lines).map((line) => line.itemId) } } })
  } catch {
    return fail('record_unavailable', `${ref.label} cannot be read just now; link it and say the user can act on its page.`)
  }
  if (!row) return fail('record_unavailable', `${ref.label} is not a record of this workspace the user can act on. Say so; do not show a card.`)
  const env = ctx.env || process.env
  const capabilities = {
    lifecycle: capabilityForEnvironment('sales-order-lifecycle', env),
    reservation: capabilityForEnvironment('sales-reservation', env),
    shipmentDraft: capabilityForEnvironment('sales-shipment-draft', env),
    shipmentPosting: capabilityForEnvironment('sales-shipment-posting', env),
  }
  const order = { ...row, lines: currentSalesOrderLines(array(row.lines)) }
  const now = salesOrderSteps({ actor, order, balances: array(balances), reservations: array(row.reservations), capabilities })
  const toPost = array(row.shipments)
  const steps = [
    ...(now.canConfirm ? ['confirm'] : []),
    ...(now.canReserve ? ['reserve'] : []),
    ...(now.canCreateShipment ? ['ship'] : []),
    ...(allowedTo(actor, 'shipment.read') && toPost.some((shipment) => canPostShipment({ actor, order, shipment, allocations: array(shipment.lines).flatMap((line) => array(line.allocations)), capabilities })) ? ['post'] : []),
  ]
  const label = text(row.orderNumber) || ref.id
  if (steps.length) return part('sales_order_actions', { ref: { ...ref, label }, steps }, [{ ...ref, label }])
  const link = `naming ${label} so its link shows; do not show a card.`
  if (order.fulfillmentStatus === 'fully_fulfilled') return fail('nothing_to_offer', `${label} has shipped in full. What follows is its customer invoice, on its page. Say so, ${link}`)
  if (order.workflowStatus === 'on_hold') return fail('nothing_to_offer', `${label} is on hold: it is resumed on its page before anything is reserved or shipped. Say so, ${link}`)
  if (!['draft', 'confirmed'].includes(order.workflowStatus)) return fail('nothing_to_offer', `${label} is ${fold(order.workflowStatus).replace(/_/g, ' ')}, so nothing more of it ships. Say so, ${link}`)
  if (!capabilities.lifecycle?.enabled || !capabilities.reservation?.enabled) return fail('nothing_to_offer', `Confirming, reserving and shipping sales orders is switched off in this workspace. Say so, ${link}`)
  if (order.workflowStatus === 'draft') return fail('not_allowed', `${label} is a draft. This user cannot confirm it; someone in operations can. Say so, ${link}`)
  if (toPost.length) return fail('not_allowed', `A shipment of ${label} waits to be posted. This user cannot post it; someone in operations who works in its warehouse can. Say so, ${link}`)
  if (allowedTo(actor, SALES_ORDER_STEP_PERMISSIONS.reserve)) return fail('nothing_to_offer', `No stock this user may use is free for ${label}, so nothing can be reserved or shipped yet. Say so, ${link} If the user wants to buy what is short, use suggest_purchase_lines.`)
  return fail('not_allowed', `${label} is confirmed. This user cannot reserve or ship it; someone in operations can. Say so, ${link}`)
}

// The records with a card of their own, and which roles may take a step on them.
const OWN_CARDS = Object.freeze({
  rfq: { show: rfqCard, may: (actor) => mayTakeRecordSteps(actor) },
  supplier_invoice: { show: invoiceActions, may: () => true },
  customer_invoice: { show: customerInvoiceActions, may: () => true },
  sales_order: { show: salesOrderActions, may: () => true },
})

// One purchase request or order as stored, with the steps this user may take on
// it now; or why there is none, worded for the model.
async function recordOffer(ctx, ref) {
  const { actor } = ctx
  let stored
  try {
    stored = await storedActionRecord(ctx, ref)
  } catch {
    return fail('record_unavailable', `${ref.label} cannot be read just now; link it and say the user can act on its page.`)
  }
  if (!stored) return fail('record_unavailable', `${ref.label} is not a record of this workspace the user can act on. Say so; do not show a card.`)
  const { row, downstream } = stored
  const type = ref.type
  const status = fold(row.status)
  if (!isCode(status)) return fail('record_unavailable', `${ref.label} has no status the card can read; link it instead.`)
  const amountsVisible = Boolean(aiSkillVisibility(actor).amounts.purchase_order_amounts)
  const requester = type === 'purchase_request' && text(row.requester) === actorUserId(actor)
  // Approve and Reject are not offered on the user's own request or order
  // while someone else may approve it: the approval would refuse them
  // (design audit C4; self-approval.mjs).
  const holds = (permission) => allowedTo(actor, permission)
  const ownRecord = holds(RECORD_STEP_PERMISSIONS[type].approve) && !mayApprove(await approverStanding(ctx.prisma, { tenantId: ctx.tenantId, userId: actorUserId(actor) }, holds, [type]), type, approvalAuthorIds(type, row))
  // Every step the user's role permits here, whatever the status: the card
  // offers again from these after each click.
  const steps = Object.entries(RECORD_STEP_PERMISSIONS[type])
    .filter(([step, permission]) => allowedTo(actor, permission) && (step !== 'submit' || requester) && !(downstream && step === 'create_po') && !(ownRecord && (step === 'approve' || step === 'reject')))
    .map(([step]) => step)
  const lines = array(row.lines)
  const sourcing = type === 'purchase_request' && steps.includes('create_po')
  // What createPurchaseOrdersFromPurchaseRequest refuses (DIRECT_PO_NOT_ALLOWED).
  const poBlocked = sourcing && (!lines.length || lines.some((line) => ['supplierId', 'currency', 'targetWarehouseId'].some((field) => !text(metaOf(line)[field])))) ? 'lines_incomplete' : null
  const actions = recordActionsNow({ type, status, allowed: steps, poBlocked })
  if (!actions.length) return nothingToOffer(type, status, ref.label, { steps: Object.keys(RECORD_STEP_PERMISSIONS[type]).filter((step) => allowedTo(actor, RECORD_STEP_PERMISSIONS[type][step])), downstream, poBlocked, ownRecord })
  const suppliers = [...new Set([text(row.supplierName), ...lines.map((line) => text(metaOf(line).supplierSnapshot?.supplierName))].filter(Boolean))].slice(0, 3).map((name) => name.slice(0, 200))
  const amount = decimalOf(row.amount)
  const currency = currencyCode(text(row.currency).toUpperCase())
  const version = type === 'purchase_order' ? Number(row.version ?? 0) : Number(metaOf(row).version ?? 0)
  const neededBy = [row.requiredDate, ...lines.map((line) => metaOf(line).requiredDate ?? metaOf(line).requiredByDate)].map(dayOf).filter(isDay).sort()[0]
  const record = {
    ref,
    type,
    status,
    version: Number.isInteger(version) && version >= 0 ? version : 0,
    suppliers,
    lines: lines.slice(0, RECORD_LINES_SHOWN).map((line) => ({
      sku: text(line.sku).slice(0, 120) || null,
      name: text(line.itemName).slice(0, 200),
      quantity: decimalOf(type === 'purchase_order' ? line.orderedQuantity : line.quantity),
      unit: text(line.unit).slice(0, 20) || null,
    })),
    lineCount: lines.length,
    ...(amountsVisible && amount !== null && currency ? { amount: { amount, currency } } : {}),
    ...(type === 'purchase_request' && neededBy ? { neededBy } : {}),
  }
  return { record, allowed: steps, actions, ...(poBlocked ? { poBlocked } : {}) }
}

// Several records of one type in one card ("approve them all"): the step the
// user asked for, or, when the question names none, the one most of them admit,
// on every one that admits it. Those that do not are named to the model with
// why, and are not in the card. Sales orders
// keep their own cards, one below the other; an invoice or an RFQ is one at a
// time, since each holds more than a click.
// What a refusal says of the record, without what it tells the model to do.
const whyNot = ({ error }) => text(error.message).split(/(?<=\.)\s+/).filter((sentence) => !/^(?:Say|Give)\b|do not show a card/.test(sentence)).join(' ') || text(error.message)

async function severalRecords(ctx, source, refs, reason) {
  const [{ type }] = refs
  const leftOut = (failed) => (failed.length ? { note: `Not in the card, say so: ${failed.map((row) => row.why).join(' ')}` } : {})
  if (type === 'sales_order') {
    const built = []
    for (const ref of refs) built.push({ ref, made: await salesOrderActions(ctx, ref) })
    const shown = built.filter((row) => !row.made.error)
    if (!shown.length) return built[0].made
    const [first, ...more] = shown.map((row) => row.made.props)
    return { ...part('sales_order_actions', { ...first, ...(more.length ? { more } : {}) }, shown.flatMap((row) => row.made.refs)), ...leftOut(built.filter((row) => row.made.error).map((row) => ({ why: whyNot(row.made) }))) }
  }
  if (OWN_CARDS[type]) return fail('one_at_a_time', 'Each of these has a card of its own: call offer_record_actions once for each, without more.')
  const rows = []
  for (const ref of refs) rows.push({ ref, offered: await recordOffer(ctx, ref) })
  const open = rows.filter((row) => !row.offered.error)
  const admits = (action) => open.filter((row) => row.offered.actions.includes(action)).length
  const labels = refs.map((ref) => ref.label)
  // A reason the model passes answers "why?" after a rejection was asked for.
  const said = askedSteps(ctx.question, labels)
  const givesReason = Boolean(text(reason)) && !saysNotToReject(ctx.question)
  const asked = said.length || !givesReason ? said : ['reject']
  // Asked for both and not which is which: with a reason these are the ones to
  // reject, without one the approval card, where each line has its own Reject.
  const others = asked.filter((action) => action !== 'reject')
  const step = (givesReason ? ['reject', ...others] : [...others, 'reject']).find((action) => asked.includes(action) && admits(action))
    || BATCH_RECORD_ACTIONS.filter((action) => action !== 'reject' && admits(action)).sort((a, b) => admits(b) - admits(a))[0]
  if (!step) return rows[0].offered
  // Never the opposite of a rejection asked for.
  if (asked.length === 1 && asked[0] === 'reject' && step !== 'reject') return fail('cannot_reject', `${labels.join(', ')}: none of these can be rejected (${type === 'purchase_order' ? 'a purchase order has no Reject here; its author changes it or it is not issued' : 'only a request waiting for approval can'}). Say so and link them; do not show a card.`)
  // Asked for one record, another step ("approve PR-1 and reject PR-2").
  const otherwise = (row) => { const theirs = askedSteps(ctx.question, [row.ref.label]); return asked.length > 1 && theirs.length === 1 && theirs[0] !== step ? theirs[0] : null }
  // Another step than the one asked for is said, never slipped in.
  const instead = asked.length && !asked.includes(step) ? 'None of these can take the step the user asked for; the card offers the one they are at. Say so. ' : ''
  const ready = open.filter((row) => row.offered.actions.includes(step) && !otherwise(row))
  if (!ready.length) return rows[0].offered
  const failed = rows.filter((row) => !ready.includes(row)).map((row) => ({ why: row.offered.error ? whyNot(row.offered) : otherwise(row) ? `${row.ref.label} is to be ${otherwise(row) === 'reject' ? 'rejected' : 'handled by another step'}: call offer_record_actions for it too.` : `${row.ref.label} is ${row.offered.record.status.replace(/_/g, ' ')}, so its next step is another one.` }))
  const cardId = `${ctx.threadId}:${ctx.messageId}:${ctx.partId}`
  const why = step === 'reject' ? (text(reason) || saidReason(ctx.question, labels)).slice(0, 500) : ''
  const built = ready.length === 1
    ? part('record_actions', { cardId, source: source.id, ...ready[0].offered, ...(why ? { reason: why } : {}) }, [ready[0].ref])
    : part('record_batch', { cardId, source: source.id, action: step, ...(why ? { reason: why } : {}), records: ready.map((row) => row.offered.record), ...(step === 'approve' && ready.every((row) => row.offered.actions.includes('reject')) ? { rejectable: true } : {}) }, ready.map((row) => row.ref))
  if (built.error) return built
  const note = `${instead}${leftOut(failed).note || ''}`.trim()
  return { ...built, ...(note ? { note } : {}) }
}

const offerRecordActions = defineUiTool({
  name: 'offer_record_actions',
  description: 'Show a card with the steps this user may take now on a purchase request, purchase order, sales order, supplier or customer invoice, or an RFQ (its invitation to copy, quotes and order). For several ("approve them all"), one call with the others in more.',
  inputSchema: {
    type: 'object',
    properties: {
      source: { ...sourceParam, description: 'This answer\'s data result that holds it: list_purchase_requests#1.' },
      ref: refParam,
      more: { type: 'array', maxItems: RECORD_BATCH_MAX - 1, items: { type: 'string' }, description: 'Ids of the others, same type and source' },
      reason: { type: 'string', description: 'The user\'s reason to reject' },
    },
    required: ['source', 'ref'],
    additionalProperties: false,
  },
  // Offered to a role that may take at least one of the steps.
  available: (actor) => mayTakeRecordSteps(actor) || mayTakeInvoiceSteps(actor) || mayTakeCustomerInvoiceSteps(actor) || mayTakeSalesOrderSteps(actor),
  async build(input, ctx) {
    const actor = ctx?.actor
    // An invoice's and a sales order's card say themselves who may act on them.
    const card = OWN_CARDS[input.ref.type]
    if (!(card ? card.may(actor) : mayTakeRecordSteps(actor))) return fail('not_allowed', 'This user\'s role can take no step on purchase requests or purchase orders. Say that a buyer submits and orders requests and a manager approves them, and link the record; do not show a card.')
    if (!card && !RECORD_ACTION_TYPES.includes(input.ref.type)) return fail('wrong_ref_type', `offer_record_actions takes a purchase_request, purchase_order, supplier_invoice, customer_invoice, sales_order or rfq ref; ${input.ref.type} is none of them.`)
    const source = sourceOf(ctx, input.source)
    if (source.error) return source
    const found = pickRefs(source, [input.ref], input.source)
    if (found.error) return found
    const [{ ref }] = found.picked
    if (!ctx.prisma || !ctx.tenantId) return fail('record_unavailable', `${ref.label} cannot be read just now; link it and say the user can act on its page.`)
    const others = [...new Set(array(input.more).map(text))].filter((id) => id && id !== ref.id)
    if (others.length) {
      const more = pickRefs(source, others.map((id) => ({ type: ref.type, id })), input.source)
      if (more.error) return more
      return severalRecords(ctx, source, [ref, ...more.picked.map((holder) => holder.ref)], input.reason)
    }
    if (card) return card.show(ctx, ref)
    const offered = await recordOffer(ctx, ref)
    if (offered.error) return offered
    // The card opens on the rejection only when that is what was asked: a
    // reason the model passes on a request the user approves opens nothing.
    const asked = askedSteps(ctx.question, [ref.label])
    const rejects = offered.actions.includes('reject') && (asked.length ? asksToReject(ctx.question, [ref.label]) : !saysNotToReject(ctx.question))
    const reason = rejects ? (text(input.reason) || saidReason(ctx.question, [ref.label])).slice(0, 500) : ''
    return part('record_actions', { cardId: `${ctx.threadId}:${ctx.messageId}:${ctx.partId}`, source: source.id, ...offered, ...(reason ? { reason } : {}) }, [ref])
  },
})

// --------------------------------------------------------------- reorder points

// The reorder point card (suggest_reorder_points; owner 2026-12-22: the chat
// explains, then helps with the step): up to REORDER_POINT_ROWS items, each
// with a field the user may edit, saved with their own click through the item
// update command the item and Reorder list pages use. The items are named by
// SKU and read as stored (recorded value, unit, version); the suggested value
// is this answer's reorder_list row. The model passes a value only when the
// user typed it, calculate gave it, or the row suggests it; any other is
// refused, so it never picks one itself. The schema is kept short: the fixed
// prompt has little room left (ai-assistant-v2-earlier-turns.test.mjs).
const maySetReorderPoints = (actor) => allowedTo(actor, 'master_data.item.manage')
const positiveOf = (value) => { const number = decimalOf(value); return number !== null && number > 0 ? number : null }
const suggestReorderPoints = defineUiTool({
  name: 'suggest_reorder_points',
  description: 'Show a card where the user changes items\' reorder points (再订货点), prefilled with the suggested ones, and saves with their own click. For setting one or agreeing to a suggested one; call reorder_list for them first.',
  inputSchema: {
    type: 'object',
    properties: {
      items: { type: 'array', items: { type: 'object', properties: { sku: { type: 'string' }, value: { type: 'number', description: 'Only one the user typed or calculate gave' } }, required: ['sku'], additionalProperties: false } },
    },
    required: ['items'],
    additionalProperties: false,
  },
  available: maySetReorderPoints,
  async build(input, ctx) {
    if (!maySetReorderPoints(ctx?.actor)) return fail('not_allowed', 'This user\'s role cannot change items. Say that someone who may edit items sets the reorder point; do not show a card.')
    const wanted = new Map(input.items.map((item) => [fold(item.sku), item]))
    if (!wanted.size || wanted.size > REORDER_POINT_ROWS || wanted.has('')) return fail('invalid_input', `Pass 1 to ${REORDER_POINT_ROWS} items by SKU; for more, the Reorder list page sets them together.`)
    if (!ctx.prisma || !ctx.tenantId) return fail('record_unavailable', 'The items cannot be read just now; say the user can set the reorder point on the item\'s page.')
    let stored
    try {
      stored = await ctx.prisma.item.findMany({ where: { tenantId: ctx.tenantId, OR: [...wanted.values()].map((item) => ({ sku: { equals: text(item.sku), mode: 'insensitive' } })) }, take: 50 })
    } catch {
      return fail('record_unavailable', 'The items cannot be read just now; say the user can set the reorder point on the item\'s page.')
    }
    const items = new Map(array(stored).map((item) => [fold(item.sku), item]))
    const missing = [...wanted].filter(([sku]) => !items.has(sku)).map(([, item]) => text(item.sku))
    if (missing.length) return fail('record_unavailable', `${missing.join(', ')}: no item has this SKU. Take SKUs from a data tool result.`)
    const results = ctx.results instanceof Map ? [...ctx.results.values()] : []
    const listed = new Map(results.filter((entry) => entry?.tool === 'reorder_list').flatMap((entry) => [...array(entry.output?.noReorderPointItems), ...array(entry.output?.rows)]).map((row) => [fold(row?.sku), row]))
    const words = userWords(ctx.userText)
    const calculated = new Set(calculatedIn(results).map(positiveOf))
    const low = [...wanted.values()].filter(({ value }) => isNumber(value) && value <= 0)
    if (low.length) return fail('invalid_input', `${low.map((item) => text(item.sku)).join(', ')}: a reorder point set here is above 0. Say so and ask for the value; do not show a card.`)
    const made = [...wanted].filter(([sku, { value }]) => isNumber(value) && !words.number(value) && !calculated.has(value) && ![listed.get(sku)?.suggestedReorderPoint, listed.get(sku)?.forecastReorderPoint].some((suggested) => positiveOf(suggested) === value))
    if (made.length) return fail('not_typed', `${made.map(([, item]) => `${item.value} for ${item.sku}`).join(', ')}: not a value the user typed, a calculate result or a suggestion of this answer's reorder_list. Call reorder_list for the item, then leave value out: the field starts at the suggested one and the user edits it.`)
    const rows = [...wanted].map(([sku, { value }]) => {
      const item = items.get(sku)
      const suggested = positiveOf(listed.get(sku)?.suggestedReorderPoint)
      const version = Number(metaOf(item).version || 1)
      return {
        ref: { type: 'item', id: item.id, label: text(item.sku).slice(0, 200) },
        name: text(item.name).slice(0, 200),
        unit: text(itemStockUnit(item)).slice(0, 20) || null,
        version: Number.isInteger(version) && version > 0 ? version : 1,
        recorded: positiveOf(item.reorderPoint),
        suggested,
        value: positiveOf(value) ?? suggested,
        // The recorded order-up-to level: the card says when the new point reaches it.
        orderUpTo: positiveOf(item.orderUpToLevel),
      }
    })
    return part('reorder_points', { cardId: `${ctx.threadId}:${ctx.messageId}:${ctx.partId}`, rows }, rows.map((row) => row.ref))
  },
})

// --------------------------------------------------------------- order changes

// The order change card (suggest_order_change): what the user asked to change
// on an approved purchase order or a confirmed sales order, worked out by the
// rules the order's own "Change order" window saves with
// (order-change-preview.mjs), so a change those rules refuse is explained
// instead of offered. Its button opens that window filled in; the user checks,
// says why and saves there. A quantity or price must be one the user typed or
// calculate gave; removing a line needs none.
const ORDER_CHANGE_PERMISSIONS = Object.freeze({ purchase_order: 'procurement.purchase_order.revise', sales_order: 'sales_order.revise' })
const mayChangeOrder = (actor, type) => allowedTo(actor, ORDER_CHANGE_PERMISSIONS[type])
const mayChangeOrders = (actor) => Object.keys(ORDER_CHANGE_PERMISSIONS).some((type) => mayChangeOrder(actor, type))
const suggestOrderChange = defineUiTool({
  name: 'suggest_order_change',
  description: 'Show a card with a change to an approved purchase order or a confirmed sales order (改订单): new quantities, prices or lines, or a new promised date, which the user checks and saves.',
  inputSchema: {
    type: 'object',
    properties: {
      order: { type: 'string' },
      lines: { type: 'array', items: { type: 'object', properties: { sku: { type: 'string' }, quantity: { type: 'number', description: 'New total; 0 removes the line' }, unitPrice: { type: 'number' } }, required: ['sku'], additionalProperties: false } },
      promisedDate: { type: 'string', description: 'YYYY-MM-DD; on a PO only SKUs go in lines' },
      reason: { type: 'string', description: 'Only as the user gave it' },
    },
    required: ['order'],
    additionalProperties: false,
  },
  available: mayChangeOrders,
  async build(input, ctx) {
    const actor = ctx?.actor
    if (!mayChangeOrders(actor)) return fail('not_allowed', 'This user\'s role cannot change orders. Say that a buyer or manager does it on the order\'s page; do not show a card.')
    const lines = array(input.lines).map((line) => ({ ...line, sku: text(line.sku) }))
    const promisedDate = text(input.promisedDate) || undefined
    if (lines.length > ORDER_CHANGE_ROWS || lines.some((line) => !line.sku) || new Set(lines.map((line) => fold(line.sku))).size !== lines.length) return fail('invalid_input', `Pass each SKU once, up to ${ORDER_CHANGE_ROWS} of them.`)
    if (!promisedDate && lines.some((line) => !isNumber(line.quantity) && !isNumber(line.unitPrice))) return fail('invalid_input', 'Pass the new quantity or unit price of each line. If the user did not say it, ask for it; do not show a card.')
    if (lines.some((line) => line.quantity < 0 || line.unitPrice < 0)) return fail('invalid_input', 'A quantity or price is never negative. Pass the new total, from calculate when the user gave a difference.')
    if (promisedDate && !isDay(promisedDate)) return fail('invalid_input', 'promisedDate must be a real day, YYYY-MM-DD.')
    const words = userWords(ctx.userText)
    const calculated = new Set(calculatedIn(ctx.results instanceof Map ? [...ctx.results.values()] : []).map(decimalOf))
    if (!ctx.prisma || !ctx.tenantId) return fail('record_unavailable', 'The order cannot be read just now; say the user can change it on its page with "Change order" in the ⋯ menu.')
    let change
    try {
      change = await previewOrderChange(ctx.prisma, { tenantId: ctx.tenantId, order: input.order, lines, promisedDate, words: ctx.question, mayChange: (type) => mayChangeOrder(actor, type) })
    } catch (error) {
      if (error instanceof OrderChangePreviewError) return fail('cannot_change', `${error.message} Tell the user that in plain words; do not show a card.`)
      return fail('record_unavailable', 'The order cannot be read just now; say the user can change it on its page with "Change order" in the ⋯ menu.')
    }
    const pair = (value) => (value ? { from: decimalOf(value.from), to: decimalOf(value.to) } : null)
    // Only what would change is checked: a value passed as the order has it
    // (its own price beside a new quantity, 2026-12-31) changes nothing.
    const made = change.lines.flatMap((line) => [pair(line.quantity)?.to || null, pair(line.unitPrice)?.to ?? null].filter((value) => value !== null && !words.number(value) && !calculated.has(value)).map((value) => `${value} for ${text(line.sku) || text(line.name)}`))
    if (made.length) return fail('not_typed', `${made.join(', ')}: not a value the user typed or a calculate result. Use calculate for a difference ("10 more"), or ask the user; never choose one.`)
    const purchase = change.type === 'purchase_order'
    if (!purchase && !capabilityForEnvironment('sales-order-lifecycle', ctx.env || process.env)?.enabled) return fail('cannot_change', 'Changing sales orders is switched off in this workspace. Say so; do not show a card.')
    if (purchase && change.lines.some((line) => line.unitPrice) && !aiSkillVisibility(actor).amounts.purchase_order_amounts) return fail('not_allowed', 'This user\'s role cannot see purchase prices, so it cannot change them. Say so.')
    const ref = { type: change.type, id: change.order.id, label: change.number.slice(0, 200) }
    // Lines the new date leaves as they are, for the answer to say.
    const stay = array(change.promisedDate?.lines).filter((line) => !line.moves)
    const built = part('order_change', {
      cardId: `${ctx.threadId}:${ctx.messageId}:${ctx.partId}`,
      ref,
      party: text(purchase ? change.order.supplierName : change.order.customerName).slice(0, 200) || null,
      currency: currencyCode(text(change.order.currency).toUpperCase()) || ctx.workspaceCurrency,
      lines: change.lines.map((line) => ({ lineId: line.lineId, itemId: line.itemId, sku: (text(line.sku) || text(line.name)).slice(0, 120), name: text(line.name).slice(0, 200), unit: text(line.unit).slice(0, 20) || null, quantity: pair(line.quantity), unitPrice: pair(line.unitPrice) })),
      promisedDate: change.promisedDate ? { ...change.promisedDate, ...(change.promisedDate.lines ? { lines: change.promisedDate.lines.map((line) => ({ ...line, sku: line.sku.slice(0, 120), name: line.name.slice(0, 200) })) } : {}) } : null,
      approval: change.approval,
      reason: text(input.reason) && words.text(input.reason) ? text(input.reason).slice(0, 500) : null,
    }, [ref])
    if (built.error || !stay.length) return built
    return { ...built, note: `Not ticked on the card, so say they keep their date (the user may tick them there too): ${stay.slice(0, 10).map((line) => `${line.sku} (${line.from || 'no date'})`).join(', ')}${stay.length > 10 ? ` and ${stay.length - 10} more` : ''}.` }
  },
})

const FOLLOWUP_LENGTH = 90
const CJK_CHAR = /[㐀-鿿豈-﫿]/
// More Chinese than English by weight: a Chinese character against about two
// Latin letters, as the question set's scorer counts.
const mostlyChinese = (value) => {
  const cjk = (String(value).match(/[㐀-鿿豈-﫿]/g) || []).length
  const latin = (String(value).match(/[A-Za-z]/g) || []).length
  return cjk > 0 && cjk * 2 >= latin
}

const suggestFollowups = defineUiTool({
  name: 'suggest_followups',
  description: `Offer 1 to 3 short next steps the user might ask or tell you next, about their own records (an action before a question about a concept), in the answer's language, each at most ${FOLLOWUP_LENGTH} characters. A chip is sent as the user's message the moment it is clicked, so each is a complete request that makes sense as it is, never the start of a sentence for the user to finish ("Here are my suppliers:"). Never a claim that something was done.`,
  inputSchema: {
    type: 'object',
    properties: { questions: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 400 } } },
    required: ['questions'],
    additionalProperties: false,
  },
  build(input, ctx) {
    const questions = [...new Set(input.questions.map((question) => question.replace(/\s+/g, ' ').trim()))]
    if (questions.some((question) => !question)) return fail('invalid_input', 'A question is empty.')
    const long = questions.find((question) => question.length > FOLLOWUP_LENGTH)
    if (long) return fail('too_long', `Each question is at most ${FOLLOWUP_LENGTH} characters; "${long.slice(0, 40)}..." has ${long.length}.`)
    // In the answer's language (2026-11-13: a Chinese answer offered "Give me
    // a follow-up message for PO-202610-0024"). A Chinese chip may name
    // records in English but has Chinese words; an English chip is not mostly
    // Chinese.
    const foreign = questions.find((question) => (ctx?.language === 'zh-CN' ? !CJK_CHAR.test(question) : ctx?.language === 'en-US' && mostlyChinese(question)))
    if (foreign) return fail('wrong_language', `Write each question in ${ctx.language === 'zh-CN' ? 'Chinese' : 'English'}, the answer's language; "${foreign.slice(0, 40)}" is not.`)
    // A chip's figures come from the records too: a chip the user clicks is
    // sent as their own words, so a quantity in it would reach a form as one
    // the user typed (design audit 2026-11-15, L5-21).
    const sources = ctx?.results instanceof Map ? [...ctx.results.values()].map((entry) => entry.output) : []
    // A record a chip names must be one this conversation or the workspace
    // holds: an example from the instructions ("Draft a request for
    // SKU-123") is not one (2026-11-19 question set: late-table-en offered
    // SKU-123). Records read in earlier answers and the workspace's own SKUs
    // and order numbers count.
    const known = new Set([
      ...[...array(ctx?.facts?.inventory?.rows), ...array(ctx?.facts?.inventory?.masterOnly)].map((row) => row?.sku),
      ...array(ctx?.facts?.purchaseOrders?.index).flatMap((row) => [row?.orderNumber, row?.id]),
    ].map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean))
    const wider = [...sources, ...array(ctx?.earlierResults)]
    for (const question of questions) {
      try {
        const unread = checkAiModelFirstGrounding({ answer: { title: '', answer: question, records: [] }, results: sources, question: ctx?.userText || '', facts: ctx?.facts || null }).problems.filter((row) => row.kind === 'number')
        if (unread.length) return fail('ungrounded_figure', `A follow-up may use only figures the records or the user gave; "${unread[0].value}" in "${question.slice(0, 40)}" is neither. Leave the figure out.`)
        const unknown = checkAiModelFirstGrounding({ answer: { title: '', answer: question, records: [] }, results: wider, question: ctx?.userText || '', conversation: ctx?.conversation || '', facts: ctx?.facts || null }).problems
          .filter((row) => row.kind === 'record' && !known.has(String(row.value).trim().toLowerCase()))
        if (unknown.length) return fail('ungrounded_record', `A follow-up may name only records from this conversation or the workspace; "${unknown[0].value}" in "${question.slice(0, 40)}" is neither. Name a record from the results, or leave it out.`)
      } catch { /* a check that fails leaves the chips as they are */ }
    }
    return part('followups', { questions }, [])
  },
})

export const AI_ASSISTANT_V2_UI_TOOLS = Object.freeze([showTable, showRecords, showChart, showKpis, offerChoices, suggestPurchaseRequest, showSetupSteps, suggestSetupRecords, offerRecordActions, suggestFollowups, showDecisions, suggestReorderPoints, suggestOrderChange])

// The UI tools the model is offered for this user (design §4.1: the request
// form is not offered to a user who may not create requests, nor the setup
// card to one who may add neither suppliers nor items).
export function aiUiToolsFor(actor) {
  return AI_ASSISTANT_V2_UI_TOOLS.filter((entry) => entry.available(actor))
}
