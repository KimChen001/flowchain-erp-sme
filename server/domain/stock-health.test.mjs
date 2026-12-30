import test from 'node:test'
import assert from 'node:assert/strict'
import { BEYOND_LIMIT, NOT_SOLD, WITHIN_LIMIT, readStockFacts, summarizeStockHealth } from './stock-health.mjs'
import { buildRuntimeGovernedReport } from './runtime-report-read-model.mjs'
import { analyticsCopy } from '../../src/modules/reports/analyticsCopy.ts'

const facts = (items) => ({ status: 'ok', currency: 'GBP', items: new Map(Object.entries(items)) })
const FACTS = facts({
  FAST: { unitPrice: 10, perDay: 4, abc: 'A' }, // 80 on hand: 20 days, 800
  SLOW: { unitPrice: 5, perDay: 1, abc: 'B' }, // 180 on hand: 180 days, 900, half of it past 90 days
  DEAD: { unitPrice: 2, perDay: 0, abc: null }, // 50 on hand: no sales, 100
  OUT: { unitPrice: 1, perDay: 5, abc: 'C' }, // none on hand, still sold
  FREE: { unitPrice: null, perDay: 3, abc: 'C' },
})
const ROWS = [{ id: 'FAST', quantity: 80 }, { id: 'SLOW', quantity: 180 }, { id: 'DEAD', quantity: 50 }, { id: 'OUT', quantity: 0 }, { id: 'FREE', quantity: 7 }, { id: 'UNKNOWN', quantity: null }]

test('stock is valued, spread by how long it lasts, and split at 90 days of sales', () => {
  const health = summarizeStockHealth(ROWS, FACTS)
  assert.equal(health.value, 1800)
  // 1800 over 4 x 10 + 1 x 5 + 5 x 1 = 50 a day, the item that ran out included.
  assert.equal(health.coverDays, 36)
  assert.equal(health.unsoldValue, 100)
  assert.equal(health.withoutPrice, 1)
  assert.deepEqual(health.cover.map((row) => row.value), [800, 0, 0, 900, 100])
  assert.equal(health.cover.reduce((sum, row) => sum + row.value, 0), health.value)
  assert.deepEqual(health.classes, [{ name: 'A', [WITHIN_LIMIT]: 800, [BEYOND_LIMIT]: 0, filterValue: 'class_a' }, { name: 'B', [WITHIN_LIMIT]: 450, [BEYOND_LIMIT]: 450, filterValue: 'class_b' }])
  assert.deepEqual(health.beyond, [{ name: 'SLOW', value: 450 }, { name: 'DEAD', value: 100 }])
})

test('nothing is made up without facts, prices or sales', () => {
  assert.equal(summarizeStockHealth(ROWS, null), null)
  assert.equal(summarizeStockHealth(ROWS, { status: 'unavailable', reason: 'prices_hidden' }), null)
  assert.equal(summarizeStockHealth([{ id: 'FREE', quantity: 7 }], FACTS), null)
  assert.equal(summarizeStockHealth([{ id: 'OUT', quantity: 0 }], FACTS), null)
  const unsold = summarizeStockHealth([{ id: 'DEAD', quantity: 50 }], FACTS)
  assert.deepEqual([unsold.value, unsold.coverDays, unsold.unsoldValue], [100, null, 100])
})

const prisma = ({ shipments, links = [], currency = 'GBP', items }) => ({
  warehouse: { findMany: async () => [{ id: 'w1' }, { id: 'w2' }] },
  tenant: { findUnique: async () => ({ currency }) },
  supplier: { findMany: async () => [{ id: 's1', code: 'S1', name: 'One', status: 'active', metadata: {} }] },
  item: { findMany: async () => items },
  runtimeRecord: { findMany: async () => links },
  // The demand overview reads the lines, or their weekly sums (#524).
  shipmentLine: { findMany: async () => shipments },
  $queryRaw: async () => shipments.map(({ itemId, unit, postedQuantity, shipment, salesOrderLine }) => ({ itemId, unit, quantity: postedQuantity, postedAt: shipment.postedAt, unitPrice: salesOrderLine.unitPrice, currency: salesOrderLine.salesOrder.currency })),
})
const line = (id, itemId, day, quantity) => ({ id, itemId, unit: 'pcs', postedQuantity: quantity, shipment: { postedAt: new Date(`${day}T12:00:00Z`) }, salesOrderLine: { unitPrice: 20, salesOrder: { currency: 'GBP' } } })
const ITEMS = [
  { id: 'i1', sku: 'FAST', name: 'Fast', unit: 'pcs', preferredSupplierId: 's1', metadata: { referencePrice: 10, purchaseCurrency: 'GBP' } },
  { id: 'i2', sku: 'EUR', name: 'Euro', unit: 'pcs', preferredSupplierId: 's1', metadata: { referencePrice: 10, purchaseCurrency: 'EUR' } },
  { id: 'i3', sku: 'LINKED', name: 'Linked', unit: 'pcs', preferredSupplierId: null, metadata: {} },
]
const LINK = { recordKey: 'i3::s1', payload: { itemId: 'i3', supplierId: 's1', active: true, approved: true, preferred: true, referencePrice: 7, currency: 'GBP' } }
const scope = { tenantId: 't1', prices: true, today: '2026-12-23', timeZone: 'UTC' }

test('an item has its preferred supplier\'s price in the workspace currency and its pace of the last 13 weeks', async () => {
  const shipments = [line('a', 'i1', '2026-06-01', 500), line('b', 'i1', '2026-12-01', 182), line('c', 'i2', '2026-12-01', 5)]
  const read = await readStockFacts({ ...scope, prisma: prisma({ shipments, items: ITEMS, links: [LINK] }) })
  assert.equal(read.status, 'ok')
  assert.equal(read.currency, 'GBP')
  assert.deepEqual([read.items.get('FAST').unitPrice, read.items.get('FAST').perDay, read.items.get('FAST').abc], [10, 2, 'A'])
  assert.equal(read.items.get('EUR').unitPrice, null)
  assert.deepEqual(read.items.get('LINKED'), { unitPrice: 7, perDay: 0, abc: null })
})

test('no figures for a reader without prices or all warehouses, or with under 13 weeks of sales', async () => {
  const shipments = [line('b', 'i1', '2026-12-01', 182)]
  const db = prisma({ shipments, items: ITEMS })
  assert.equal((await readStockFacts({ ...scope, prisma: db, prices: false })).reason, 'prices_hidden')
  assert.equal((await readStockFacts({ ...scope, prisma: db, warehouseIds: ['w1'] })).status, 'unavailable')
  assert.equal((await readStockFacts({ ...scope, prisma: db })).reason, 'short_history')
})

const CONTEXT = { purchaseOrders: [], salesOrders: [], supplierInvoices: [], receipts: [], suppliers: [], items: [], inventoryItems: ROWS.map((row) => ({ sku: row.id, itemName: row.id, unit: 'pcs', currentStock: row.quantity, onHand: row.quantity, safetyStock: 0 })) }

test('the inventory report leads with the money in stock, and keeps its quantities when stock has no price', () => {
  const report = buildRuntimeGovernedReport(CONTEXT, { subject: 'inventory' }, { stockFacts: FACTS })
  assert.deepEqual(report.kpis.map((item) => item.id), ['stock_value', 'stock_cover_days', 'stock_unsold_value', 'inventory_risk_sku'])
  const [value, days] = report.kpis
  assert.deepEqual([value.currentValue, value.currencyCode, value.dataStatus], [1800, 'GBP', 'complete'])
  assert.equal(report.dataScope.currencyCode, 'GBP')
  assert.deepEqual([days.currentValue, days.quantityUnit, days.dataStatus], [36, 'days', 'complete'])
  assert.deepEqual(report.charts.map((item) => item.id), ['inventory_value_by_cover', 'inventory_value_by_class', 'inventory_value_beyond', 'inventory_stock_status', 'inventory_stock_position', 'inventory_available_to_promise'])
  assert.ok(report.limitations.includes('inventory_price_missing'))
  const plain = buildRuntimeGovernedReport(CONTEXT, { subject: 'inventory' })
  assert.deepEqual(plain.kpis.map((item) => item.id), ['inventory_on_hand', 'inventory_risk_sku', 'out_of_stock_sku', 'negative_atp_sku'])
  assert.ok(!plain.charts.some((item) => item.id.startsWith('inventory_value_')))
})

test('a stock filter narrows the figures and the charts to the same items', () => {
  const context = { ...CONTEXT, inventoryItems: CONTEXT.inventoryItems.map((item) => ({ ...item, reservedQuantity: 0 })) }
  const stock = (filters) => buildRuntimeGovernedReport(context, { subject: 'inventory', filters }, { stockFacts: FACTS })
  assert.equal(stock({}).kpis[0].currentValue, 1800)
  const report = stock({ stock: 'out_of_stock' })
  assert.deepEqual(report.details.map((row) => row.id), ['OUT'])
  assert.deepEqual(report.kpis.map((item) => item.id), ['stock_value', 'stock_cover_days', 'stock_unsold_value', 'inventory_risk_sku'])
  assert.deepEqual(report.kpis.slice(0, 3).map((item) => item.currentValue), [0, 0, 0], 'nothing on hand, of an item that sells')
  assert.ok(!report.charts.some((item) => item.id === 'inventory_value_beyond' && item.data.length))
})

test('chosen items on hand without a price have no known value, not a value of zero', () => {
  assert.equal(summarizeStockHealth([], FACTS, { chosen: true }).coverDays, 0)
  const health = summarizeStockHealth([{ id: 'FREE', quantity: 7 }], FACTS, { chosen: true })
  assert.deepEqual([health.value, health.unsoldValue, health.coverDays, health.withoutPrice], [null, null, null, 1])
})

test('every new word of the report has its Chinese', () => {
  const report = buildRuntimeGovernedReport(CONTEXT, { subject: 'inventory' }, { stockFacts: FACTS })
  const words = [...report.kpis.slice(0, 3).flatMap((item) => [item.label, item.description]), ...report.charts.slice(0, 3).flatMap((chart) => [chart.title, chart.description, ...(chart.seriesKeys || [])]), NOT_SOLD]
  for (const word of words) assert.match(analyticsCopy(word, 'zh-CN'), /[\u4e00-\u9fff]/, word)
})
