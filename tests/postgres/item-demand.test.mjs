import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { buildDemandOverview, readDemandOverview } from '../../server/domain/item-demand-overview.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDatabaseRepositoryRegistry } from '../../server/repositories/adapter-registry.mjs'
import { handleInventoryRoute } from '../../server/routes/inventory.routes.mjs'
import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'

// One item's weekly shipments and forecasts over seeded records: ten posted
// weekly shipments, a reversed one, a shipment of another item, a reader
// limited to one warehouse and a reader without inventory access. Then the
// overview of every item sold (GET /api/inventory/demand).
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/item-demand.test.mjs

const tenantId = 'tenant-item-demand'
const users = {
  admin: { id: 'id-admin', role: 'admin' },
  east: { id: 'id-east', role: 'business-specialist' },
  finance: { id: 'id-finance', role: 'finance-specialist' },
}
// Noon in New York on Oct 5: the workspace day is 2026-10-05, so the last
// whole week ends on Oct 4.
const NOW = new Date('2026-10-05T16:00:00Z')
const weekEnd = (back) => addCalendarDays('2026-10-04', -7 * back)

test('the demand page reads weekly shipments and one-week-ahead forecasts for an item', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', NODE_ENV: 'test' }
  const prisma = await createPrismaClient(env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    for (const code of ['ID-EAST', 'ID-WEST']) await prisma.warehouse.create({ data: { id: code, tenantId, code, name: code, status: 'active' } })
    for (const user of Object.values(users)) await prisma.user.create({ data: { ...user, tenantId, email: `${user.id}@item-demand.invalid`, name: user.id } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: users.admin.id })
    await prisma.userWarehouseScope.create({ data: { id: 'id-east-scope', tenantId, userId: users.east.id, warehouseId: 'ID-EAST', accessLevel: 'operate' } })
    await prisma.item.createMany({ data: [
      { id: 'ID-ITEM-A', tenantId, sku: 'ID-A', name: 'Valve', unit: 'pcs' },
      { id: 'ID-ITEM-B', tenantId, sku: 'ID-B', name: 'Gasket', unit: 'pcs' },
    ] })

    const ship = async (n, day, quantity, { itemId = 'ID-ITEM-A', postingStatus = 'posted' } = {}) => {
      await prisma.salesOrder.create({ data: { id: `ID-SO-${n}`, tenantId, orderNumber: `ID-SO-${n}`, customerName: 'Customer', workflowStatus: 'confirmed', currency: 'USD', lines: { create: [{ id: `ID-SOL-${n}`, itemId, sku: itemId, itemName: itemId, orderedQuantity: quantity, fulfilledQuantity: quantity, unit: 'pcs', unitPrice: 4 }] } } })
      await prisma.shipmentDocument.create({ data: { id: `ID-SHIP-${n}`, tenantId, shipmentNumber: `ID-SHIP-${n}`, salesOrderId: `ID-SO-${n}`, workflowStatus: 'ready', postingStatus, postedAt: new Date(`${day}T15:00:00Z`), reversedAt: postingStatus === 'reversed' ? new Date(`${day}T18:00:00Z`) : null, lines: { create: [{ id: `ID-SHIPL-${n}`, salesOrderLineId: `ID-SOL-${n}`, itemId, sku: itemId, requestedQuantity: quantity, postedQuantity: quantity, unit: 'pcs' }] } } })
    }
    // 11, 12, ... 20 pcs on the first day of each of the last ten weeks.
    for (let n = 1; n <= 10; n += 1) await ship(n, addCalendarDays(weekEnd(10 - n), -6), 10 + n)
    // A reversed 500 and 99 of another item in the last week are not its demand.
    await ship(11, weekEnd(0), 500, { postingStatus: 'reversed' })
    await ship(12, weekEnd(0), 99, { itemId: 'ID-ITEM-B' })

    const repositories = createDatabaseRepositoryRegistry({ env, prisma })
    const calls = []
    // The median is the last week, the 5-in-6 level 3 more.
    const forecastClient = { quantiles: async (series, q) => { calls.push(series.map((s) => s.length)); return { values: series.map((s) => s.at(-1) + (q === 0.5 ? 0 : 3)), model: 'test-model' } } }
    const call = async (key, itemId = 'ID-ITEM-A', extra = {}, query = '') => {
      let sent
      const ctx = {
        forecastClient, ...extra,
        url: new URL(itemId === null ? 'http://local/api/inventory/demand' : `http://local/api/inventory/demand/${encodeURIComponent(itemId)}${query}`), req: { method: 'GET', headers: {} }, res: {}, env, repositories, inventoryPrisma: prisma, reorderListNow: NOW,
        identity: { authenticated: true, tenantId, userId: users[key].id, role: users[key].role, source: 'signed-session' },
        send: (_res, status, payload) => { sent = { status, body: JSON.parse(JSON.stringify(payload ?? null)) } },
      }
      assert.equal(await handleInventoryRoute(ctx), true)
      return sent
    }

    const admin = await call('admin')
    assert.equal(admin.status, 200)
    assert.equal(admin.body.today, '2026-10-05')
    assert.deepEqual(admin.body.item, { itemId: 'ID-ITEM-A', sku: 'ID-A', name: 'Valve', unit: 'pcs' })
    assert.equal(admin.body.forecastConfigured, true)
    assert.equal(admin.body.historyWeeks, 10)
    assert.deepEqual(admin.body.weeks.map((week) => week.shipped), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
    assert.deepEqual(admin.body.weeks.at(-1), { start: '2026-09-28', end: '2026-10-04', shipped: 20 })
    // Weeks 9 and 10 have 8 weeks before them; next week uses all 10.
    assert.deepEqual(calls[0], [8, 9, 10])
    const forecast = admin.body.forecast
    assert.equal(forecast.status, 'ok')
    assert.equal(forecast.model, 'test-model')
    assert.deepEqual(forecast.next, { start: '2026-10-05', end: '2026-10-11', median: 20, upper: 23 })
    assert.deepEqual(forecast.backtest.map((row) => [row.actual, row.median, row.upper, row.naive]), [[19, 18, 21, 16.5], [20, 19, 22, 17.5]])
    assert.deepEqual([forecast.summary.weeks, forecast.summary.coveredWeeks], [2, 2])

    // ?forecast=0: the weeks at once, the service not asked.
    const quick = await call('admin', 'ID-ITEM-A', {}, '?forecast=0')
    assert.equal(quick.status, 200)
    assert.equal(quick.body.weeks.length, 10)
    assert.equal(quick.body.forecast, null)
    assert.equal(quick.body.forecastConfigured, true)
    assert.equal(calls.length, 2)

    // Without a forecast service the weeks are still there, and so is the reason.
    assert.deepEqual((await call('admin', 'ID-ITEM-A', { forecastClient: null }, '?forecast=0')).body.forecast, { status: 'unavailable', reason: 'not_configured' })
    const plain = await call('admin', 'ID-ITEM-A', { forecastClient: null })
    assert.equal(plain.status, 200)
    assert.equal(plain.body.forecastConfigured, false)
    assert.equal(plain.body.weeks.length, 10)
    assert.deepEqual(plain.body.forecast, { status: 'unavailable', reason: 'not_configured' })

    // Shipments are not split by warehouse, so a reader limited to some
    // warehouses sees no history rather than the whole company's.
    const east = await call('east')
    assert.equal(east.status, 200)
    assert.deepEqual(east.body.weeks, [])
    assert.deepEqual(east.body.forecast, { status: 'unavailable', reason: 'warehouse_scope' })

    assert.equal((await call('finance')).status, 403)
    assert.equal((await call('admin', 'NO-SUCH-ITEM')).status, 404)
    // Another tenant's item is not found either.
    await prisma.tenant.create({ data: { id: 'tenant-item-demand-other', name: 'other', countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    await prisma.item.create({ data: { id: 'ID-OTHER', tenantId: 'tenant-item-demand-other', sku: 'OT-1', name: 'Other', unit: 'pcs' } })
    assert.equal((await call('admin', 'ID-OTHER')).status, 404)

    // The overview: both items, by sales value at 4 USD a piece (A 155 pcs,
    // B 99 pcs shipped yesterday), the reversed 500 left out, no service call.
    const before = calls.length
    const overview = await call('admin', null)
    assert.equal(overview.status, 200)
    assert.equal(overview.body.status, 'ok')
    assert.equal(calls.length, before)
    assert.deepEqual(overview.body.rows.map((row) => [row.itemId, row.recent, row.weeks, row.pattern, row.value, row.abc]), [
      ['ID-ITEM-A', 155, 10, 'new', 620, 'A'],
      ['ID-ITEM-B', 99, 1, 'new', 396, 'A'],
    ])
    assert.deepEqual(overview.body.abc, { status: 'ok', currency: 'USD', a: 2, b: 0, c: 0 })
    // The other tenant's item is neither listed nor counted.
    assert.equal(overview.body.itemsWithoutSales, 0)
    const eastOverview = await call('east', null)
    assert.equal(eastOverview.status, 200)
    assert.deepEqual([eastOverview.body.status, eastOverview.body.reason, eastOverview.body.rows], ['unavailable', 'warehouse_scope', []])
    assert.equal((await call('finance', null)).status, 403)

    // The database adds the shipments up by week. Counted one by one they give
    // the same figures, with sales just before and after a week ends in New
    // York (which are both the next day in UTC), today's, and those of the day
    // before the year begins.
    const moments = ['2026-09-28T03:30:00Z', '2026-09-28T04:30:00Z', '2026-10-05T03:59:00Z', '2026-10-05T04:01:00Z', '2025-10-06T03:59:00Z', '2025-10-06T04:01:00Z', '2026-03-08T06:59:00Z', '2026-03-08T07:01:00Z']
    for (const [index, moment] of moments.entries()) {
      await ship(20 + index, '2026-09-01', 1 + index, { itemId: 'ID-ITEM-B' })
      await prisma.shipmentDocument.update({ where: { id: `ID-SHIP-${20 + index}` }, data: { postedAt: new Date(moment) } })
    }
    const scope = { today: '2026-10-05', timeZone: 'America/New_York' }
    const { status, ...summed } = await readDemandOverview({ prisma, tenantId, ...scope })
    assert.equal(status, 'ok')
    const lines = await prisma.shipmentLine.findMany({ where: { shipment: { tenantId, postingStatus: 'posted', postedAt: { gte: new Date('2025-10-05T00:00:00Z'), lt: new Date('2026-10-06T12:00:00Z') } } }, include: { shipment: true, salesOrderLine: { include: { salesOrder: true } } } })
    const items = await prisma.item.findMany({ where: { tenantId }, select: { id: true, sku: true, name: true, unit: true }, orderBy: { sku: 'asc' } })
    assert.deepEqual(summed, buildDemandOverview({ items, ...scope, lines: lines.map((line) => ({ itemId: line.itemId, unit: line.unit, quantity: Number(line.postedQuantity), postedAt: line.shipment.postedAt.toISOString(), unitPrice: line.salesOrderLine.unitPrice, currency: line.salesOrderLine.salesOrder.currency })) }))
  } finally {
    await prisma.$disconnect()
  }
})
