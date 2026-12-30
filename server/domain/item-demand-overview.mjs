import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'
import { findManyWithinLimit, requireTenantId } from '../repositories/repository-read-scope.mjs'
import { hasImportedLines, importedShippedLines } from './imported-shipped-lines.mjs'
import { ITEM_DEMAND_REASONS, WEEK_DAYS } from './item-demand-forecast.mjs'
import { QUANTITY_SCALE, shippedUnitsPerDay } from './reorder-point-suggestion.mjs'

// The Demand & forecast page's overview (Inventory), before an item is
// chosen: every item with posted shipments in the last OVERVIEW_WEEKS weeks,
// with its A/B/C class by sales value and its demand pattern, the two
// groupings inventory planning tools show first. Read only: nothing is stored.
//
//   recent     shipped in the last RECENT_WEEKS weeks, in the stock unit
//   previous   shipped in the RECENT_WEEKS weeks before those (null with
//              less history), and change = recent / previous - 1
//   pattern    from the weeks since the item's first shipment in the period
//              (Syntetos, Boylan & Croston, 2005): how often it sells
//              (ADI = weeks / weeks with sales, cut at 1.32) and how much the
//              weekly amount varies when it sells (CV², cut at 0.49):
//                smooth        often, steady amounts
//                erratic       often, uneven amounts
//                intermittent  occasionally, steady amounts
//                lumpy         occasionally, uneven amounts
//                new           under MIN_PATTERN_WEEKS weeks since the first sale
//   abc        by posted quantity x the sales order line's unit price over
//              the period: A until 80% of the value, B until 95%, C after
//              (each item is classed by the share of the items above it).
//              Only when every line has a price in one currency.
//
// Weeks: the OVERVIEW_WEEKS whole 7-day weeks ending yesterday in the
// workspace time zone, posted shipments in the stock unit, as on the item
// page; an item's own weeks start with the week of its first sale in them.
// No overview, with a reason, when the reader sees only some warehouses
// (shipments are read for the whole workspace) or the items read were cut
// short. The database adds the shipments up by item, week and price, so a year
// of them is read whole however many there are.

export const OVERVIEW_WEEKS = 52
export const RECENT_WEEKS = 13
export const MIN_PATTERN_WEEKS = 13
// The row chart: thirteen periods of four weeks, oldest first, the same days for every item.
export const PERIOD_WEEKS = 4
export const ADI_CUTOFF = 1.32
export const CV2_CUTOFF = 0.49
export const ABC_SHARES = Object.freeze({ a: 0.8, b: 0.95 })
export const OVERVIEW_ITEM_LIMIT = 10000
export const OVERVIEW_IMPORTED_LINE_LIMIT = 200000
export const DEMAND_PATTERNS = Object.freeze({ smooth: 'smooth', erratic: 'erratic', intermittent: 'intermittent', lumpy: 'lumpy', new: 'new' })
export const ABC_REASONS = Object.freeze({ noSales: 'no_sales', missingPrice: 'missing_price', mixedCurrency: 'mixed_currency' })

const sum = (values) => values.reduce((total, value) => total + value, 0)
const round = (value, places = 2) => (value === null || !Number.isFinite(value) ? null : Math.round(value * 10 ** places) / 10 ** places)

// weeks: shipped amounts, oldest first, from the first sale on.
export function demandPattern(weeks = []) {
  const sizes = weeks.filter((value) => value > 0)
  if (!sizes.length) return { pattern: null, adi: null, cv2: null }
  if (weeks.length < MIN_PATTERN_WEEKS) return { pattern: DEMAND_PATTERNS.new, adi: null, cv2: null }
  const adi = weeks.length / sizes.length
  const mean = sum(sizes) / sizes.length
  const cv2 = sum(sizes.map((value) => (value - mean) ** 2)) / sizes.length / mean ** 2
  const often = adi < ADI_CUTOFF
  const steady = cv2 < CV2_CUTOFF
  const pattern = often ? (steady ? DEMAND_PATTERNS.smooth : DEMAND_PATTERNS.erratic) : (steady ? DEMAND_PATTERNS.intermittent : DEMAND_PATTERNS.lumpy)
  return { pattern, adi: round(adi), cv2: round(cv2) }
}

// values: Map itemId -> sales value. Returns Map itemId -> 'A' | 'B' | 'C'.
export function abcClasses(values) {
  const entries = [...values.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
  const total = sum(entries.map(([, value]) => value))
  const classes = new Map()
  let before = 0
  for (const [itemId, value] of entries) {
    const share = total > 0 ? before / total : 1
    classes.set(itemId, value > 0 && share < ABC_SHARES.a ? 'A' : value > 0 && share < ABC_SHARES.b ? 'B' : 'C')
    before += value
  }
  return classes
}

// items: { id, sku, name, unit }; lines: { itemId, unit, quantity, postedAt,
// unitPrice, currency }, each a shipment line or several of one item, week,
// price and currency added together (postedAt is any moment of that week).
// Pure, for the read below and its tests.
export function buildDemandOverview({ items = [], lines = [], today, timeZone }) {
  const days = OVERVIEW_WEEKS * WEEK_DAYS
  const byItem = new Map()
  for (const line of lines) {
    if (!byItem.has(line.itemId)) byItem.set(line.itemId, [])
    byItem.get(line.itemId).push(line)
  }
  const currencies = new Set()
  let unpriced = false
  const values = new Map()
  const rows = []
  for (const item of items) {
    const itemLines = byItem.get(item.id) || []
    const perDay = shippedUnitsPerDay({ lines: itemLines, stockUnit: item.unit, today, timeZone, days })
    const grid = Array.from({ length: OVERVIEW_WEEKS }, (_, week) => sum(perDay.slice(week * WEEK_DAYS, (week + 1) * WEEK_DAYS)) / QUANTITY_SCALE)
    const first = grid.findIndex((value) => value > 0)
    if (first < 0) continue
    const weeks = grid.slice(first)
    let value = 0
    for (const line of itemLines) {
      const quantity = Number(line.quantity)
      if (!(quantity > 0)) continue
      const price = line.unitPrice === null || line.unitPrice === undefined ? NaN : Number(line.unitPrice)
      if (!Number.isFinite(price) || !line.currency) unpriced = true
      else {
        currencies.add(line.currency)
        value += quantity * price
      }
    }
    values.set(item.id, value)
    const recent = sum(weeks.slice(-RECENT_WEEKS))
    const previous = weeks.length >= 2 * RECENT_WEEKS ? sum(weeks.slice(-2 * RECENT_WEEKS, -RECENT_WEEKS)) : null
    rows.push({
      itemId: item.id,
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      recent: round(recent),
      previous: round(previous),
      change: previous > 0 ? round(recent / previous - 1, 4) : null,
      weeks: weeks.length,
      weeksWithSales: weeks.filter((value) => value > 0).length,
      periods: Array.from({ length: OVERVIEW_WEEKS / PERIOD_WEEKS }, (_, index) => round(sum(grid.slice(index * PERIOD_WEEKS, (index + 1) * PERIOD_WEEKS)))),
      ...demandPattern(weeks),
      value: round(value),
    })
  }
  const abc = !rows.length
    ? { status: 'unavailable', reason: ABC_REASONS.noSales }
    : unpriced
      ? { status: 'unavailable', reason: ABC_REASONS.missingPrice }
      : currencies.size > 1
        ? { status: 'unavailable', reason: ABC_REASONS.mixedCurrency }
        : { status: 'ok', currency: [...currencies][0] || null }
  const classes = abc.status === 'ok' ? abcClasses(values) : new Map()
  for (const row of rows) {
    row.abc = classes.get(row.itemId) || null
    if (abc.status !== 'ok') row.value = null
  }
  rows.sort(abc.status === 'ok'
    ? (a, b) => b.value - a.value || a.sku.localeCompare(b.sku)
    : (a, b) => b.weeksWithSales - a.weeksWithSales || a.sku.localeCompare(b.sku))
  const count = (key, value) => rows.filter((row) => row[key] === value).length
  return {
    today,
    timeZone,
    weeks: OVERVIEW_WEEKS,
    recentWeeks: RECENT_WEEKS,
    abc: abc.status === 'ok' ? { ...abc, a: count('abc', 'A'), b: count('abc', 'B'), c: count('abc', 'C') } : abc,
    patterns: Object.fromEntries(Object.values(DEMAND_PATTERNS).map((pattern) => [pattern, count('pattern', pattern)])),
    itemsWithoutSales: items.length - rows.length,
    rows,
  }
}

export async function readDemandOverview({ prisma, tenantId, warehouseIds = null, today, timeZone }) {
  const scopedTenantId = requireTenantId({ tenantId })
  const base = { status: 'unavailable', today, timeZone, weeks: OVERVIEW_WEEKS, recentWeeks: RECENT_WEEKS, rows: [] }
  const warehouses = await prisma.warehouse.findMany({ where: { tenantId: scopedTenantId }, select: { id: true } })
  const limited = Array.isArray(warehouseIds) && !(warehouses.length && warehouses.every((row) => warehouseIds.includes(row.id)))
  if (limited) return { ...base, reason: ITEM_DEMAND_REASONS.warehouseScope }
  const truncated = new Set()
  const onTruncated = (entry) => truncated.add(entry.subject)
  const firstDay = addCalendarDays(today, -OVERVIEW_WEEKS * WEEK_DAYS - 1)
  const lastDay = addCalendarDays(today, 1)
  const from = `${firstDay} 00:00:00`
  const to = `${lastDay} 12:00:00`
  const [items, rows, importedLines] = await Promise.all([
    findManyWithinLimit(prisma.item, {
      where: { tenantId: scopedTenantId },
      select: { id: true, sku: true, name: true, unit: true },
      orderBy: [{ sku: 'asc' }],
    }, { limit: OVERVIEW_ITEM_LIMIT, subject: 'items', onTruncated }),
    // Weeks are counted back from yesterday in the workspace time zone, as
    // buildDemandOverview counts them; today is a week of its own.
    prisma.$queryRaw`
      SELECT l."itemId" AS "itemId", l.unit, o."unitPrice" AS "unitPrice", so.currency,
        sum(l."postedQuantity") AS quantity,
        min(s."postedAt") AS "postedAt"
      FROM "ShipmentDocument" s
      JOIN "ShipmentLine" l ON l."shipmentId" = s.id
      JOIN "SalesOrderLine" o ON o.id = l."salesOrderLineId"
      JOIN "SalesOrder" so ON so.id = o."salesOrderId"
      WHERE s."tenantId" = ${scopedTenantId} AND s."postingStatus" = 'posted'
        AND s."postedAt" >= CAST(${from} AS timestamp) AND s."postedAt" < CAST(${to} AS timestamp)
      GROUP BY l."itemId", l.unit, o."unitPrice", so.currency,
        floor((CAST(${today} AS date) - CAST((s."postedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone} AS date) - 1) / 7.0)`,
    importedShippedLines(prisma, { tenantId: scopedTenantId, from: new Date(`${firstDay}T00:00:00Z`), to: new Date(`${lastDay}T12:00:00Z`), limit: OVERVIEW_IMPORTED_LINE_LIMIT, onTruncated }),
  ])
  if (truncated.size) return { ...base, reason: ITEM_DEMAND_REASONS.truncated, truncated: [...truncated] }
  const lines = rows.map((line) => ({
    itemId: line.itemId,
    unit: line.unit,
    quantity: Number(line.quantity),
    postedAt: line.postedAt?.toISOString?.() || null,
    unitPrice: line.unitPrice ?? null,
    currency: line.currency || null,
  })).concat(importedLines)
  return { status: 'ok', ...buildDemandOverview({ items, lines, today, timeZone }), ...(hasImportedLines(importedLines) ? { includesImportedHistory: true } : {}) }
}
