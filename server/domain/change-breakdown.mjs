// What a change between two periods is made of
// (docs/report-collaboration-design.md §5): an amount by price, quantity and
// the items in one period only, and by supplier or customer; late deliveries
// by supplier.
// Pure functions over lines already read under the reader's permissions.
//
// Per SKU, in one currency:
//   price     (average price now - average price before) x quantity now
//   quantity  (quantity now - quantity before) x average price before
//   only_now  the whole amount of a SKU bought or sold now and not before
//   only_before  minus the whole amount of a SKU bought or sold before and
//             not now; not "stopped", which one period cannot tell
//   not_split a SKU whose lines lack a quantity, or whose units differ: its
//             change is counted whole, with no price or quantity
// and, for documents, what their totals hold beyond their lines
// (not_on_lines). The parts add up to the change. Quantities are never added
// across SKUs, and amounts never across currencies.

const text = (value) => String(value ?? '').trim()
const fold = (value) => text(value).toLowerCase()
const array = (value) => (Array.isArray(value) ? value : [])
const known = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))
const round = (value, digits = 4) => { const factor = 10 ** digits; return Math.round((value + Number.EPSILON * Math.sign(value)) * factor) / factor }
const sum = (values) => round(values.reduce((total, value) => total + value, 0))
const DAY = /^\d{4}-\d{2}-\d{2}$/
export const CHANGE_MAX_DAYS = 731

// ---------------------------------------------------------------------------
// Periods

const parts = (day) => day.split('-').map(Number)
const dayOf = (year, month, date) => new Date(Date.UTC(year, month - 1, date)).toISOString().slice(0, 10)
const lastDate = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate()
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
const daysIn = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
export const isDay = (value) => DAY.test(text(value)) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && dayOf(...parts(value)) === value
const period = (from, to) => ({ from, to, days: daysIn(from, to) })

// The two periods compared: { now, before, basis } or { error }. A period
// that runs past today ends today, so a month still running is never set
// against a whole one. Without a given earlier period:
//   from the first of a month to the end of one: as many whole months before;
//   from the first of a month to a later day: the same days, as many months
//   before (1-19 December against 1-19 November);
//   otherwise the same number of days just before.
export function comparedPeriods({ from, to, compareFrom, compareTo } = {}, today = '') {
  if (!isDay(from) || !isDay(to) || from > to || (isDay(today) && from > today)) return { error: 'invalid_period' }
  const end = isDay(today) && to > today ? today : to
  const now = period(from, end)
  let before
  let basis
  if (compareFrom || compareTo) {
    if (!isDay(compareFrom) || !isDay(compareTo) || compareFrom > compareTo || (compareFrom <= end && compareTo >= from)) return { error: 'invalid_period' }
    before = period(compareFrom, compareTo)
    basis = 'given'
  } else {
    const [fromYear, fromMonth, fromDate] = parts(from)
    const [endYear, endMonth, endDate] = parts(end)
    if (fromDate === 1) {
      const months = (endYear - fromYear) * 12 + endMonth - fromMonth + 1
      const whole = endDate === lastDate(endYear, endMonth)
      const [year, month] = parts(dayOf(endYear, endMonth - months, 1))
      before = period(dayOf(fromYear, fromMonth - months, 1), dayOf(year, month, whole ? lastDate(year, month) : Math.min(endDate, lastDate(year, month))))
      basis = whole ? 'months_before' : 'same_days_months_before'
    } else {
      before = period(addDays(from, -now.days), addDays(from, -1))
      basis = 'days_before'
    }
  }
  if (now.days > CHANGE_MAX_DAYS || before.days > CHANGE_MAX_DAYS) return { error: 'period_too_long' }
  return { now, before, basis, ...(end !== to ? { endsToday: true } : {}) }
}

// ---------------------------------------------------------------------------
// An amount

function bySku(lines) {
  const groups = new Map()
  for (const line of array(lines)) {
    const amount = known(line.amount)
    if (amount === null) continue
    const key = fold(line.sku) || fold(line.itemId)
    const entry = groups.get(key) || { sku: text(line.sku) || null, itemId: text(line.itemId) || null, itemName: text(line.itemName) || null, amount: 0, quantity: 0, units: new Set(), unit: null, parties: new Map() }
    entry.amount = round(entry.amount + amount)
    const quantity = known(line.quantity)
    entry.quantity = quantity === null || entry.quantity === null ? null : round(entry.quantity + quantity)
    entry.units.add(fold(line.unit))
    entry.unit ||= text(line.unit) || null
    entry.itemName ||= text(line.itemName) || null
    if (text(line.party)) entry.parties.set(text(line.party), round((entry.parties.get(text(line.party)) || 0) + amount))
    groups.set(key, entry)
  }
  return groups
}

const mainParties = (entry) => [...(entry?.parties || new Map())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2).map(([name]) => name)
const largestChange = (a, b) => Math.abs(b.amountChange) - Math.abs(a.amountChange) || text(a.sku).localeCompare(text(b.sku))

// One SKU's change and how it splits: a row of the breakdown.
function skuChange(key, now, before) {
  const amountNow = now?.amount ?? 0
  const amountBefore = before?.amount ?? 0
  const amountChange = round(amountNow - amountBefore)
  const units = new Set([...(now?.units || []), ...(before?.units || [])])
  const row = {
    sku: now?.sku || before?.sku || null, itemId: now?.itemId || before?.itemId || null, itemName: now?.itemName || before?.itemName || null,
    unit: units.size === 1 ? now?.unit || before?.unit || null : null,
    amountNow, amountBefore, amountChange,
    parties: mainParties(now || before),
  }
  if (!key) return { ...row, part: 'not_split' }
  if (!before) return { ...row, part: 'only_now' }
  if (!now) return { ...row, part: 'only_before' }
  const comparable = units.size === 1 && now.quantity > 0 && before.quantity > 0
  if (!comparable) return { ...row, part: 'not_split' }
  const priceNow = amountNow / now.quantity
  const priceBefore = amountBefore / before.quantity
  const priceEffect = round((priceNow - priceBefore) * now.quantity, 2)
  return {
    ...row, part: 'in_both', quantityNow: now.quantity, quantityBefore: before.quantity, unitPriceNow: round(priceNow), unitPriceBefore: round(priceBefore),
    // The quantity part is what is left, so the two add up to the change.
    priceEffect, quantityEffect: round(amountChange - priceEffect),
  }
}

// { amountNow, amountBefore, amountChange, changePercent, parts, items } of
// one currency. now and before: { lines: [{ sku, itemId, itemName, unit,
// quantity, amount, party }], total }, total being the documents' own totals
// (null: the sum of the lines).
export function explainAmountChange({ now = {}, before = {} } = {}) {
  const linesNow = bySku(now.lines)
  const linesBefore = bySku(before.lines)
  const items = [...new Set([...linesNow.keys(), ...linesBefore.keys()])].map((key) => skuChange(key, linesNow.get(key), linesBefore.get(key))).filter((row) => row.amountNow || row.amountBefore).sort(largestChange)
  const linesTotal = (groups) => sum([...groups.values()].map((entry) => entry.amount))
  const amountNow = round(known(now.total) ?? linesTotal(linesNow))
  const amountBefore = round(known(before.total) ?? linesTotal(linesBefore))
  const amountChange = round(amountNow - amountBefore)
  const of = (part) => items.filter((row) => row.part === part)
  const compared = of('in_both')
  const whole = (part) => ({ part, amountChange: sum(of(part).map((row) => row.amountChange)), itemCount: of(part).length })
  const split = [
    { part: 'price', amountChange: sum(compared.map((row) => row.priceEffect)), itemCount: compared.filter((row) => row.priceEffect).length },
    { part: 'quantity', amountChange: sum(compared.map((row) => row.quantityEffect)), itemCount: compared.filter((row) => row.quantityEffect).length },
    whole('only_now'), whole('only_before'), whole('not_split'),
  ]
  // What the documents' totals hold beyond their lines: tax and charges, or
  // documents without lines.
  split.push({ part: 'not_on_lines', amountChange: round(amountChange - sum(split.map((row) => row.amountChange))), itemCount: null })
  return {
    amountNow, amountBefore, amountChange,
    changePercent: amountBefore > 0 ? round((amountChange / amountBefore) * 100, 1) : null,
    parts: split.filter((row) => row.amountChange || row.itemCount),
    items,
  }
}

// Each supplier's or customer's amount in both periods, largest change first.
// now and before: [{ name, amount, documents }].
export function partyChanges(now, before) {
  const rows = new Map()
  const add = (list, side) => {
    for (const row of array(list)) {
      const name = text(row.name)
      const entry = rows.get(name) || { name: name || null, amountNow: 0, amountBefore: 0, documentsNow: 0, documentsBefore: 0 }
      entry[`amount${side}`] = round(entry[`amount${side}`] + (known(row.amount) ?? 0))
      entry[`documents${side}`] += known(row.documents) ?? 0
      rows.set(name, entry)
    }
  }
  add(now, 'Now')
  add(before, 'Before')
  return [...rows.values()].map((row) => ({ ...row, amountChange: round(row.amountNow - row.amountBefore) }))
    .sort((a, b) => Math.abs(b.amountChange) - Math.abs(a.amountChange) || text(a.name).localeCompare(text(b.name)))
}

// The first rows, and what the rest add up to, so a shortened list still
// accounts for the whole change.
export function shortened(rows, limit) {
  const rest = array(rows).slice(limit)
  return { rows: array(rows).slice(0, limit), rest: rest.length ? { count: rest.length, amountChange: sum(rest.map((row) => row.amountChange)) } : null }
}

// ---------------------------------------------------------------------------
// Late deliveries

// Deliveries promised in each period, and how many were late, in all and by
// supplier, from the supplier scorecard over both periods: the scorecard's own
// deliveries, original promise, grace days and minimum sample.
export function explainLateDeliveries({ suppliers = [], now, before, minimumSample = 5 } = {}) {
  const within = (range) => (delivery) => delivery.originalPromisedDate >= range.from && delivery.originalPromisedDate <= range.to
  const count = (deliveries) => {
    const late = deliveries.filter((delivery) => !delivery.onTime)
    return { deliveries: deliveries.length, late: late.length, daysLate: late.length ? round(late.reduce((total, delivery) => total + (Number(delivery.daysLate) || 0), 0) / late.length, 1) : null }
  }
  // A rate needs the scorecard's minimum number of deliveries.
  const onTimePercent = (side) => (side.deliveries >= minimumSample ? round(((side.deliveries - side.late) / side.deliveries) * 100, 1) : null)
  const row = (one, two) => ({
    lateNow: one.late, lateBefore: two.late, lateChange: one.late - two.late, deliveriesNow: one.deliveries, deliveriesBefore: two.deliveries,
    onTimeNowPercent: onTimePercent(one), onTimeBeforePercent: onTimePercent(two), averageDelayNowDays: one.daysLate, averageDelayBeforeDays: two.daysLate,
  })
  const all = array(suppliers).flatMap((supplier) => array(supplier.obligations))
  return {
    ...row(count(all.filter(within(now))), count(all.filter(within(before)))),
    suppliers: array(suppliers)
      .map((supplier) => ({ supplierId: supplier.supplierId, name: supplier.supplierName, ...row(count(array(supplier.obligations).filter(within(now))), count(array(supplier.obligations).filter(within(before)))) }))
      .filter((entry) => entry.deliveriesNow || entry.deliveriesBefore)
      .sort((a, b) => Math.abs(b.lateChange) - Math.abs(a.lateChange) || b.lateNow - a.lateNow || text(a.name).localeCompare(text(b.name))),
  }
}
