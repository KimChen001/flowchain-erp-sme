import { ITEM_SUPPLIER_LINK_READ_CAP } from './item-supplier-links.mjs'
import { itemPrices } from './ai-item-prices.mjs'
import { MIN_PATTERN_WEEKS, OVERVIEW_ITEM_LIMIT, RECENT_WEEKS, readDemandOverview } from './item-demand-overview.mjs'
import { findManyWithinLimit } from '../repositories/repository-read-scope.mjs'

// What the stock on hand is worth and how long it lasts, for the inventory
// report: one price and one selling pace per item, then totals over the rows
// the report shows. Read only: nothing is stored.
//
//   value    on hand x the item's price per stock unit: its preferred approved
//            supplier's reference price, as the assistant's inventory_value
//   pace     shipped in the last RECENT_WEEKS weeks / 7 a day (the weeks since
//            the first sale for a newer item), from the Demand & forecast
//            page's overview, which also gives the A/B/C class
//   days     on hand / pace. Over all items: value / cost shipped a day
//   beyond   the part of an item's value past COVER_LIMIT_DAYS of sales; all
//            of it for an item with no sales in those weeks
//
// Only prices in the workspace currency count; items without one are left out
// of every figure and counted. No figures (status 'unavailable') when the
// reader may not see prices or sees only some warehouses (sales are read for
// the whole workspace), when the reads were cut short, or when the workspace
// has under RECENT_WEEKS weeks of sales: a pace from less would mislead.

export const COVER_LIMIT_DAYS = 90
export const STOCK_LINK_LIMIT = 10 * ITEM_SUPPLIER_LINK_READ_CAP
const DAYS_PER_WEEK = 7
// Days, short enough for every bar to keep its label on a phone.
const COVER_BUCKETS = Object.freeze([['0–30', 30], ['30–90', COVER_LIMIT_DAYS], ['90–180', 180], ['180+', Infinity]])
export const NOT_SOLD = 'No sales'
export const WITHIN_LIMIT = 'Up to 90 days of sales'
export const BEYOND_LIMIT = 'Beyond 90 days of sales'
const CLASSES = Object.freeze(['A', 'B', 'C'])

const text = (value) => String(value ?? '').trim()
const cents = (value) => Math.round(value * 100) / 100
const unavailable = (reason) => ({ status: 'unavailable', reason })

// prices: whether the reader may see purchase prices.
export async function readStockFacts({ prisma, tenantId, prices = false, warehouseIds = null, today, timeZone }) {
  if (!prices) return unavailable('prices_hidden')
  const overview = await readDemandOverview({ prisma, tenantId, warehouseIds, today, timeZone })
  if (overview.status !== 'ok') return unavailable(overview.reason)
  if (Math.max(0, ...overview.rows.map((row) => row.weeks)) < Math.max(RECENT_WEEKS, MIN_PATTERN_WEEKS)) return unavailable('short_history')
  const truncated = new Set()
  const [tenant, items] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { currency: true } }),
    findManyWithinLimit(prisma.item, {
      where: { tenantId }, select: { id: true, sku: true, unit: true, preferredSupplierId: true, metadata: true }, orderBy: [{ sku: 'asc' }],
    }, { limit: OVERVIEW_ITEM_LIMIT, subject: 'items', onTruncated: (entry) => truncated.add(entry.subject) }),
  ])
  const currency = text(tenant?.currency).toUpperCase()
  const priced = await itemPrices({ prisma, tenantId }, items, { currency, linkLimit: STOCK_LINK_LIMIT })
  if (truncated.size || priced.truncated) return unavailable('truncated')
  const demand = new Map(overview.rows.map((row) => [row.itemId, row]))
  return {
    status: 'ok',
    currency,
    items: new Map(items.map((item) => {
      const sales = demand.get(item.id)
      return [text(item.sku), {
        unitPrice: priced.byItem.get(item.id) ?? null,
        perDay: sales ? sales.recent / (Math.min(RECENT_WEEKS, sales.weeks) * DAYS_PER_WEEK) : 0,
        abc: sales?.abc || null,
      }]
    })),
  }
}

// rows: the report's stock rows ({ id: SKU, quantity: on hand or null }).
// Null without facts, or when no stocked item has a price.
export function summarizeStockHealth(rows = [], facts = null, { chosen = false } = {}) {
  if (facts?.status !== 'ok') return null
  const items = []
  let withoutPrice = 0
  let costPerDay = 0
  for (const row of rows) {
    const fact = facts.items.get(text(row.id))
    const onHand = Number(row.quantity) || 0
    if (!fact || fact.unitPrice === null) {
      if (onHand > 0) withoutPrice += 1
      continue
    }
    costPerDay += fact.perDay * fact.unitPrice
    if (!(onHand > 0)) continue
    const value = onHand * fact.unitPrice
    const days = fact.perDay > 0 ? onHand / fact.perDay : null
    items.push({ sku: text(row.id), value, days, beyond: days === null ? value : value * Math.max(0, 1 - COVER_LIMIT_DAYS / days), abc: fact.abc })
  }
  if (!items.length && !chosen) return null
  const total = (list, key = 'value') => cents(list.reduce((sum, item) => sum + item[key], 0))
  // Chosen items that are all out of stock are worth nothing; ones on hand
  // without a price have no known value.
  const value = items.length || !withoutPrice ? total(items) : null
  const unsold = items.filter((item) => item.days === null)
  let from = 0
  const cover = COVER_BUCKETS.map(([name, to]) => {
    const list = items.filter((item) => item.days !== null && item.days >= from && item.days < to)
    from = to
    return { name, value: total(list) }
  })
  return {
    currency: facts.currency,
    value,
    withoutPrice,
    // Nothing on hand lasts no days, whether or not the items sell.
    coverDays: value === 0 ? 0 : value !== null && costPerDay > 0 ? Math.round(value / costPerDay) : null,
    unsoldValue: value === null ? null : total(unsold),
    cover: [...cover, { name: NOT_SOLD, value: total(unsold) }],
    classes: CLASSES.map((abc) => {
      const list = items.filter((item) => item.abc === abc)
      const beyond = total(list, 'beyond')
      return { name: abc, [WITHIN_LIMIT]: cents(total(list) - beyond), [BEYOND_LIMIT]: beyond, items: list.length }
    }).filter((row) => row.items).map(({ items: _items, ...row }) => row),
    beyond: items.filter((item) => cents(item.beyond) > 0).map((item) => ({ name: item.sku, value: cents(item.beyond) })),
  }
}
