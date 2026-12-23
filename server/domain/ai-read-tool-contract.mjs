// The contract of the model-first assistant's read tools
// (docs/ai-model-first-design.md §3–§4, approved by the owner on 2026-10-28).
//
// A tool has a name, an English description for the model, a JSON schema for
// its arguments (no unknown fields), a check of whether the asking user may
// use it, and a run function over that user's facts (ai-skill-readers.mjs),
// which are already masked to what the user may read. It returns plain JSON:
// at most a capped number of rows, the total and how many more there are, and
// a ref ({ type, id, label }) for every record it names, so the grounding
// check and the record links can use them. A tool never writes, never calls a
// model and never reads outside the user's facts.

export const AI_TOOL_LIMITS = Object.freeze({ rows: 20, maxRows: 50, text: 200, items: 10 })

const text = (value) => String(value ?? '').trim()
const array = (value) => (Array.isArray(value) ? value : [])

// `available(facts, context)` says whether the asking user may use the tool;
// `run(args, { facts, context })` reads and returns plain JSON.
// `assistantV2Only`: offered to assistant v2 alone, never to the model-first
// loop (ai-read-tool-runner.mjs).
export function defineAiTool({ name, description, parameters = {}, required = [], available = () => true, run, assistantV2Only = false }) {
  if (!/^[a-z][a-z0-9_]{2,63}$/.test(name)) throw new Error(`Invalid tool name ${name}`)
  return Object.freeze({
    name,
    description,
    // An empty `required` is left out: a schema without one requires nothing,
    // and every request carries every tool's schema (2026-11-17: room for
    // record_history in the earlier-turn budget).
    schema: Object.freeze({ type: 'object', properties: parameters, ...(required.length ? { required } : {}), additionalProperties: false }),
    available,
    run,
    ...(assistantV2Only ? { assistantV2Only: true } : {}),
  })
}

// The arguments the model sent, checked against the tool's schema: only the
// schema's fields, of their types, within their limits. Returns
// { ok: true, args } or { ok: false, errors }.
export function validateAiToolArgs(schema, input) {
  const args = input === null || input === undefined ? {} : input
  if (typeof args !== 'object' || Array.isArray(args)) return { ok: false, errors: ['arguments must be an object'] }
  const errors = []
  for (const key of Object.keys(args)) if (!schema.properties[key]) errors.push(`unknown argument ${key}`)
  for (const key of schema.required || []) if (args[key] === undefined || args[key] === null || args[key] === '') errors.push(`missing argument ${key}`)
  for (const [key, rule] of Object.entries(schema.properties)) {
    const value = args[key]
    if (value === undefined || value === null) continue
    const problem = checkValue(value, rule)
    if (problem) errors.push(`${key} ${problem}`)
  }
  return errors.length ? { ok: false, errors } : { ok: true, args }
}

function checkValue(value, rule) {
  if (rule.enum && !rule.enum.includes(value)) return `must be one of ${rule.enum.join(', ')}`
  if (rule.type === 'string') {
    if (typeof value !== 'string') return 'must be a string'
    if (value.length > (rule.maxLength ?? AI_TOOL_LIMITS.text)) return 'is too long'
    if (rule.pattern && !new RegExp(rule.pattern).test(value)) return 'has the wrong format'
  }
  if (rule.type === 'integer' || rule.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (rule.type === 'integer' && !Number.isInteger(value))) return `must be ${rule.type === 'integer' ? 'a whole number' : 'a number'}`
    if (rule.minimum !== undefined && value < rule.minimum) return `must be at least ${rule.minimum}`
    if (rule.maximum !== undefined && value > rule.maximum) return `must be at most ${rule.maximum}`
  }
  if (rule.type === 'boolean' && typeof value !== 'boolean') return 'must be true or false'
  // A closed object (additionalProperties: false, such as a plan line
  // { sku, quantity }): known fields only, each of its type. An open one is
  // left to its tool, which reports a bad entry itself (calculate).
  if (rule.type === 'object' && rule.additionalProperties === false) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'must be an object'
    const properties = rule.properties || {}
    const unknown = Object.keys(value).find((key) => !properties[key])
    if (unknown) return `has an unknown field ${unknown}`
    const absent = array(rule.required).find((key) => value[key] === undefined || value[key] === null || value[key] === '')
    if (absent) return `is missing ${absent}`
    for (const [key, entry] of Object.entries(properties)) {
      if (value[key] === undefined || value[key] === null) continue
      const problem = checkValue(value[key], entry)
      if (problem) return `${key} ${problem}`
    }
  }
  if (rule.type === 'array') {
    if (!Array.isArray(value)) return 'must be a list'
    if (value.length > (rule.maxItems ?? AI_TOOL_LIMITS.items)) return 'has too many items'
    for (const item of value) {
      const problem = checkValue(item, rule.items || {})
      if (problem) return `item ${problem}`
    }
  }
  return null
}

// A capped list: the first `limit` rows (AI_TOOL_LIMITS.rows by default), the
// total and how many were left out.
export function aiToolList(rows, limit) {
  const all = array(rows)
  const size = Math.min(AI_TOOL_LIMITS.maxRows, Math.max(1, Number(limit) || AI_TOOL_LIMITS.rows))
  return { rows: all.slice(0, size), total: all.length, more: Math.max(0, all.length - size) }
}

// The sources a result rests on whose read stopped at the repository's limit
// (facts.limitations: truncated), so the result says its rows and counts
// cover only the latest ones (design audit 2026-11-15, L5-05: a count over a
// cut read was answered as complete). Spread into a result: { partial } or {}.
export const PARTIAL_NOTE = 'Only the latest records were read: say a count from this covers those.'
export function aiToolPartial(facts, sources) {
  const cut = array(facts?.limitations).filter((row) => row?.code === 'truncated' && sources.includes(row.source))
  if (!cut.length) return {}
  const limits = cut.map((row) => Number(row.limit)).filter((value) => Number.isFinite(value) && value > 0)
  return { partial: { sources: [...new Set(cut.map((row) => row.source))], ...(limits.length ? { limit: Math.min(...limits) } : {}), note: PARTIAL_NOTE } }
}

// The record a row names: its type, id and label, for links and grounding.
export const aiToolRef = (type, id, label) => ({ type, id: text(id), label: text(label) || text(id) })

const fold = (value) => text(value).toLowerCase().replace(/\s+/g, ' ')

// A supplier the model named, among the suppliers the user may read: by id or
// code, then by name, then by a name containing the words. Returns
// { supplier } or { error, candidates } (at most 5 names).
export function aiToolSupplier(facts, query) {
  const suppliers = array(facts?.suppliers)
  const wanted = fold(query)
  if (!wanted) return { error: 'supplier_missing' }
  const exact = suppliers.find((row) => [row.id, row.code].some((value) => fold(value) === wanted)) || suppliers.find((row) => fold(row.name) === wanted)
  if (exact) return { supplier: exact }
  const partial = suppliers.filter((row) => fold(row.name).includes(wanted))
  if (partial.length === 1) return { supplier: partial[0] }
  return { error: partial.length ? 'supplier_ambiguous' : 'supplier_not_found', candidates: partial.slice(0, 5).map((row) => row.name) }
}

// A purchase order the model named, by id or order number, or by the number's
// end ("PO-020" for ACME-PO-020) when only one order ends that way. Failing
// those, by its number without zero padding or separators ("PO-12", "po 12"
// or "PO12" for ACME-PO-012), again only when one order matches.
export function aiToolPurchaseOrder(facts, query) {
  const index = array(facts?.purchaseOrders?.index)
  const wanted = fold(query)
  if (!wanted) return null
  const exact = index.find((row) => fold(row.id) === wanted || fold(row.orderNumber) === wanted)
  if (exact) return exact
  // The number an imported order had in the system used before.
  const earlier = index.find((row) => row.earlierNumber && fold(row.earlierNumber) === wanted)
  if (earlier) return earlier
  const ending = index.filter((row) => fold(row.orderNumber).endsWith(`-${wanted}`) || fold(row.orderNumber).endsWith(wanted))
  if (ending.length) return ending.length === 1 ? ending[0] : null
  const asked = numbered(wanted)
  if (!asked) return null
  const same = index.filter((row) => {
    const own = numbered(row.orderNumber)
    return own && own.number === asked.number && own.prefix.endsWith(asked.prefix)
  })
  return same.length === 1 ? same[0] : null
}

// A record number's letters before its trailing digits, without separators,
// and the digits as a number: "LOCAL-ACME-PO-012" is localacmepo and 12.
function numbered(value) {
  const match = fold(value).match(/^(.*?)(\d+)$/)
  return match ? { prefix: match[1].replace(/[\s_-]+/g, ''), number: Number(match[2]) } : null
}

// An item named by its SKU or by its name, as the user or a draft wrote it
// (2026-11-08: a lookup of "White Hanging Heart T-Light Holder" in the SKU
// field found nothing, and the answer would not state the stock). Case,
// quotes, dashes and spaces do not matter; one item whose name holds the
// words is that item; several are offered back to choose from.
const nameKey = (value) => text(value).normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u201c\u201d"'`]/g, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim()
export function aiStockSku(facts, value) {
  const wanted = text(value)
  if (!wanted) return { error: 'not_found' }
  const items = [...array(facts.inventory?.rows), ...array(facts.inventory?.masterOnly)]
  const bySku = items.find((row) => text(row.sku).toLowerCase() === wanted.toLowerCase())
  if (bySku) return { sku: bySku.sku }
  const key = nameKey(wanted)
  const exact = items.filter((row) => row.itemName && nameKey(row.itemName) === key)
  // Spaces and dashes do not matter either ("Cake Stand" for Regency
  // Cakestand 3 Tier, 2026-11-08).
  const compact = (value) => nameKey(value).replace(/[\s-]+/g, '')
  const contains = (row) => row.itemName && key.length >= 3 && (nameKey(row.itemName).includes(key) || compact(row.itemName).includes(compact(key)))
  const matches = exact.length ? exact : items.filter(contains)
  if (matches.length === 1) return { sku: matches[0].sku }
  if (matches.length > 1) return { error: 'ambiguous', candidates: matches.slice(0, 10).map((row) => ({ sku: row.sku, itemName: row.itemName || null })) }
  return { error: 'not_found' }
}
