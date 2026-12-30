import assert from 'node:assert/strict'
import test from 'node:test'
import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'
import { ITEM_DEMAND_REASONS } from './item-demand-forecast.mjs'
import { ABC_REASONS, DEMAND_PATTERNS, abcClasses, buildDemandOverview, demandPattern, readDemandOverview } from './item-demand-overview.mjs'

const TZ = 'America/New_York'
const TODAY = '2026-03-01'

// One line per week for the weeks given (amounts, oldest first), the last
// week ending yesterday (Feb 28), posted at noon New York time mid-week.
function weeklyLines(itemId, amounts, { unitPrice = 2, currency = 'USD', unit = 'pcs' } = {}) {
  return amounts.flatMap((quantity, index) => {
    if (!quantity) return []
    const end = addCalendarDays('2026-02-28', -7 * (amounts.length - 1 - index))
    return [{ itemId, unit, quantity, postedAt: `${addCalendarDays(end, -3)}T17:00:00.000Z`, unitPrice, currency }]
  })
}
// A first line on the first day of the oldest week, so that week counts whole.
function startLine(itemId, weeks, options = {}) {
  const start = addCalendarDays('2026-02-28', -7 * weeks + 1)
  return { itemId, unit: 'pcs', quantity: 1, postedAt: `${start}T17:00:00.000Z`, unitPrice: options.unitPrice ?? 2, currency: options.currency ?? 'USD' }
}
const item = (id, unit = 'pcs') => ({ id, sku: id.toUpperCase(), name: `Item ${id}`, unit })
const repeat = (value, n) => Array.from({ length: n }, () => value)

test('demand patterns follow how often an item sells and how much the amount varies', () => {
  assert.equal(demandPattern(repeat(10, 20)).pattern, DEMAND_PATTERNS.smooth)
  assert.deepEqual(demandPattern(repeat(10, 20)), { pattern: 'smooth', adi: 1, cv2: 0 })
  // Every week, amounts 2 and 20: CV² = (9²) / 11² ≈ 0.67.
  assert.equal(demandPattern(Array.from({ length: 20 }, (_, i) => (i % 2 ? 2 : 20))).pattern, DEMAND_PATTERNS.erratic)
  // One week in three, always 10: ADI 3.
  const sparse = Array.from({ length: 21 }, (_, i) => (i % 3 === 0 ? 10 : 0))
  assert.deepEqual(demandPattern(sparse), { pattern: 'intermittent', adi: 3, cv2: 0 })
  assert.equal(demandPattern(Array.from({ length: 21 }, (_, i) => (i % 6 === 0 ? 30 : i % 3 === 0 ? 2 : 0))).pattern, DEMAND_PATTERNS.lumpy)
  // Under 13 weeks since the first sale: new; no sale at all: no pattern.
  assert.deepEqual(demandPattern(repeat(10, 12)), { pattern: 'new', adi: null, cv2: null })
  assert.deepEqual(demandPattern(repeat(0, 20)), { pattern: null, adi: null, cv2: null })
})

test('A covers the items up to 80% of sales value, B up to 95%, C the rest', () => {
  const classes = abcClasses(new Map([['a', 70], ['b', 15], ['c', 8], ['d', 5], ['e', 2], ['z', 0]]))
  // Shares of the items above: a 0, b 0.70, c 0.85, d 0.93, e 0.98.
  assert.deepEqual(Object.fromEntries(classes), { a: 'A', b: 'A', c: 'B', d: 'B', e: 'C', z: 'C' })
  // The top item is A even when it alone is over 80%.
  assert.deepEqual(Object.fromEntries(abcClasses(new Map([['x', 99], ['y', 1]]))), { x: 'A', y: 'C' })
})

test('the overview ranks sold items by value, with recent weeks, change and class', () => {
  const items = [item('a'), item('b'), item('c'), item('idle')]
  const lines = [
    startLine('a', 30), ...weeklyLines('a', [...repeat(10, 17), ...repeat(20, 13)], { unitPrice: 5 }),
    startLine('b', 30), ...weeklyLines('b', repeat(4, 30)),
    // c sold 8 weeks ago for the first time: new.
    ...weeklyLines('c', repeat(3, 8)),
  ]
  const overview = buildDemandOverview({ items, lines, today: TODAY, timeZone: TZ })
  assert.deepEqual(overview.rows.map((row) => row.itemId), ['a', 'b', 'c'])
  const [a, b, c] = overview.rows
  assert.equal(a.recent, 260)
  assert.equal(a.previous, 130)
  assert.equal(a.change, 1)
  assert.equal(a.weeks, 30)
  assert.equal(a.abc, 'A')
  assert.equal(b.recent, 52)
  assert.equal(b.change, 0)
  assert.equal(b.pattern, 'smooth')
  // Thirteen periods of four weeks, the same days for every item.
  assert.equal(a.periods.length, 13)
  assert.equal(a.periods.at(-1), 80)
  assert.deepEqual(c.periods, [...repeat(0, 11), 12, 12])
  assert.equal(c.pattern, 'new')
  assert.equal(c.previous, null)
  assert.equal(c.change, null)
  assert.equal(overview.itemsWithoutSales, 1)
  assert.deepEqual(overview.abc, { status: 'ok', currency: 'USD', a: 1, b: 1, c: 1 })
  assert.equal(overview.patterns.new, 1)
})

test('no classes when a line has no price or sales are in more than one currency', () => {
  const items = [item('a'), item('b')]
  const unpriced = buildDemandOverview({ items, lines: [...weeklyLines('a', repeat(5, 20)), ...weeklyLines('b', repeat(5, 20), { unitPrice: null })], today: TODAY, timeZone: TZ })
  assert.deepEqual(unpriced.abc, { status: 'unavailable', reason: ABC_REASONS.missingPrice })
  assert.ok(unpriced.rows.every((row) => row.abc === null && row.value === null))
  const mixed = buildDemandOverview({ items, lines: [...weeklyLines('a', repeat(5, 20)), ...weeklyLines('b', repeat(5, 20), { currency: 'EUR' })], today: TODAY, timeZone: TZ })
  assert.deepEqual(mixed.abc, { status: 'unavailable', reason: ABC_REASONS.mixedCurrency })
  assert.deepEqual(buildDemandOverview({ items, lines: [], today: TODAY, timeZone: TZ }).abc, { status: 'unavailable', reason: ABC_REASONS.noSales })
})

test('quantities in another unit are not counted, but their value is', () => {
  const overview = buildDemandOverview({ items: [item('a')], lines: [...weeklyLines('a', repeat(5, 20)), { ...weeklyLines('a', [9])[0], unit: 'box' }], today: TODAY, timeZone: TZ })
  assert.equal(overview.rows[0].recent, 65)
  assert.equal(overview.rows[0].value, 5 * 20 * 2 + 9 * 2)
})

function fakePrisma({ warehouses = [{ id: 'w1' }, { id: 'w2' }], items = [], shipmentLines = [] } = {}) {
  const calls = []
  return {
    calls,
    warehouse: { findMany: async () => warehouses },
    item: { findMany: async (args) => { calls.push(['item', args]); return items.slice(0, args.take ?? items.length) } },
    $queryRaw: async (strings, ...values) => { calls.push(['shipments', { sql: strings.join('?'), values }]); return shipmentLines },
  }
}

test('the read is scoped to the tenant, needs every warehouse, and maps the price and currency', async () => {
  const scoped = await readDemandOverview({ prisma: fakePrisma(), tenantId: 't1', warehouseIds: ['w1'], today: TODAY, timeZone: TZ })
  assert.equal(scoped.status, 'unavailable')
  assert.equal(scoped.reason, ITEM_DEMAND_REASONS.warehouseScope)
  const shipmentLines = weeklyLines('a', repeat(5, 20)).map((line) => ({
    itemId: line.itemId, unit: line.unit, quantity: String(line.quantity), postedAt: new Date(line.postedAt), unitPrice: '2.5', currency: 'GBP',
  }))
  const prisma = fakePrisma({ items: [item('a')], shipmentLines })
  const overview = await readDemandOverview({ prisma, tenantId: 't1', warehouseIds: ['w1', 'w2'], today: TODAY, timeZone: TZ })
  assert.equal(overview.status, 'ok')
  assert.equal(overview.abc.currency, 'GBP')
  assert.equal(overview.rows[0].value, 250)
  const [, query] = prisma.calls.find(([name]) => name === 'shipments')
  assert.match(query.sql, /s\."tenantId" = \? AND s\."postingStatus" = 'posted'/)
  assert.equal(query.values[0], 't1')
  assert.equal(prisma.calls.find(([model]) => model === 'item')[1].where.tenantId, 't1')
})

test('an item first sold yesterday is listed as new, in the last week', () => {
  const overview = buildDemandOverview({ items: [item('a')], lines: [{ itemId: 'a', unit: 'pcs', quantity: 7, postedAt: '2026-02-28T17:00:00.000Z', unitPrice: 1, currency: 'USD' }], today: TODAY, timeZone: TZ })
  assert.equal(overview.rows.length, 1)
  assert.deepEqual([overview.rows[0].weeks, overview.rows[0].recent, overview.rows[0].pattern], [1, 7, 'new'])
})
