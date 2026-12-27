import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { permissionCodes } from '../../server/auth/permission-catalog.mjs'
import { reportReadAccessFor } from '../../server/domain/report-read-access.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDatabaseRepositoryRegistry } from '../../server/repositories/adapter-registry.mjs'
import { handleReportsAnalyticsRoute } from '../../server/routes/reports-analytics.routes.mjs'
import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'

// The inventory report's stock value and days of supply over seeded records
// (server/domain/stock-health.mjs): stock in two warehouses, a price on the
// item, a price on a supplier link and an item without one, with 13 weeks of
// shipments; then a reader without prices, one limited to a warehouse, and a
// workspace with a shorter history, who all keep the quantity figures.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/report-stock-value.test.mjs

const NOW = new Date('2026-10-05T16:00:00Z') // 2026-10-05 in New York
const QUANTITY_KPIS = ['inventory_on_hand', 'inventory_risk_sku', 'out_of_stock_sku', 'negative_atp_sku']

test('the inventory report values stock from the records, for readers who may see it', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', NODE_ENV: 'test' }
  const prisma = await createPrismaClient(env)
  try {
    const seed = async (tenantId, weeks) => {
      const id = (name) => `${tenantId}-${name}`
      await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
      for (const code of ['EAST', 'WEST']) await prisma.warehouse.create({ data: { id: id(code), tenantId, code, name: code, status: 'active' } })
      await prisma.user.create({ data: { id: id('admin'), role: 'admin', tenantId, email: `${tenantId}@stock-value.invalid`, name: 'Admin' } })
      await prisma.user.create({ data: { id: id('east'), role: 'business-specialist', tenantId, email: `${tenantId}-east@stock-value.invalid`, name: 'East' } })
      await backfillTenantAuthorization(prisma, tenantId, { actorId: id('admin') })
      await prisma.userWarehouseScope.create({ data: { id: id('scope'), tenantId, userId: id('east'), warehouseId: id('EAST'), accessLevel: 'operate' } })
      await prisma.supplier.create({ data: { id: id('S1'), tenantId, code: 'S1', name: 'One', status: 'active' } })
      await prisma.item.createMany({ data: [
        { id: id('CUP'), tenantId, sku: 'CUP', name: 'Cup', unit: 'pcs', preferredSupplierId: id('S1'), metadata: { referencePrice: 2, purchaseCurrency: 'USD' } },
        { id: id('LAMP'), tenantId, sku: 'LAMP', name: 'Lamp', unit: 'pcs' },
        { id: id('MAT'), tenantId, sku: 'MAT', name: 'Mat', unit: 'pcs' },
      ] })
      await prisma.runtimeRecord.create({ data: { id: id('link'), tenantId, namespace: 'master-data.item-suppliers', recordKey: `${id('LAMP')}::${id('S1')}`, payload: { itemId: id('LAMP'), supplierId: id('S1'), active: true, approved: true, preferred: true, referencePrice: 10, currency: 'USD' } } })
      const stock = [['CUP', 'EAST', 100], ['CUP', 'WEST', 82], ['LAMP', 'WEST', 5], ['MAT', 'EAST', 9]]
      await prisma.inventoryBalance.createMany({ data: stock.map(([sku, warehouse, onHand]) => ({
        id: id(`bal-${sku}-${warehouse}`), tenantId, itemId: id(sku), sku, itemName: sku, warehouseId: id(warehouse), warehouseKey: id(warehouse), location: 'A-01', locationKey: 'a-01',
        onHandQuantity: String(onHand), reservedQuantity: '0', availableQuantity: String(onHand), unit: 'pcs', status: 'available',
      })) })
      // 7 cups on the first day of each week: 1 a day.
      for (let week = 0; week < weeks; week += 1) {
        const postedAt = new Date(`${addCalendarDays('2026-10-04', -7 * week - 6)}T15:00:00Z`)
        await prisma.salesOrder.create({ data: { id: id(`SO-${week}`), tenantId, orderNumber: id(`SO-${week}`), customerName: 'Customer', workflowStatus: 'confirmed', currency: 'USD', lines: { create: [{ id: id(`SOL-${week}`), itemId: id('CUP'), sku: 'CUP', itemName: 'Cup', orderedQuantity: 7, fulfilledQuantity: 7, unit: 'pcs', unitPrice: 4 }] } } })
        await prisma.shipmentDocument.create({ data: { id: id(`SHIP-${week}`), tenantId, shipmentNumber: id(`SHIP-${week}`), salesOrderId: id(`SO-${week}`), workflowStatus: 'ready', postingStatus: 'posted', postedAt, lines: { create: [{ id: id(`SHIPL-${week}`), salesOrderLineId: id(`SOL-${week}`), itemId: id('CUP'), sku: 'CUP', requestedQuantity: 7, postedQuantity: 7, unit: 'pcs' }] } } })
      }
    }
    await seed('stock-value', 13)
    await seed('stock-value-new', 12)

    const repositories = createDatabaseRepositoryRegistry({ env, prisma })
    const report = async (tenantId, user = 'admin', extra = {}) => {
      let sent
      const ctx = {
        ...extra, reportsPrisma: prisma, reportNow: NOW, tenantTimezone: 'America/New_York', env, repositories, res: {}, req: { method: 'GET', headers: {} },
        url: new URL('http://local/api/reports/inventory'),
        identity: { authenticated: true, tenantId, userId: `${tenantId}-${user}`, id: `${tenantId}-${user}`, role: user === 'admin' ? 'admin' : 'business-specialist', source: 'signed-session' },
        send: (_res, status, payload) => { sent = { status, body: JSON.parse(JSON.stringify(payload ?? null)) } },
      }
      assert.equal(await handleReportsAnalyticsRoute(ctx), true)
      assert.equal(sent.status, 200, JSON.stringify(sent.body))
      return sent.body
    }

    // 182 cups at $2 last 182 days at 1 a day; 5 lamps at $10 never sold;
    // mats have no price. $414 over $2 a day.
    const full = await report('stock-value')
    assert.deepEqual(full.kpis.map((item) => [item.id, item.currentValue]), [['stock_value', 414], ['stock_cover_days', 207], ['stock_unsold_value', 50], ['inventory_risk_sku', 0]])
    assert.equal(full.kpis[0].currencyCode, 'USD')
    assert.ok(full.limitations.includes('inventory_price_missing'))
    const chart = (id) => full.charts.find((item) => item.id === id).data
    assert.deepEqual(chart('inventory_value_by_cover').map((row) => row.value), [0, 0, 0, 364, 50])
    assert.deepEqual(chart('inventory_value_beyond'), [{ name: 'CUP', value: 184 }, { name: 'LAMP', value: 50 }])

    const noPrices = reportReadAccessFor({ authenticated: true, complete: true, tenantId: 'stock-value', permissionCodes: new Set(permissionCodes.filter((code) => code !== 'procurement.prices.read')) })
    for (const other of [await report('stock-value', 'admin', { reportReadAccess: noPrices }), await report('stock-value', 'east'), await report('stock-value-new')]) {
      assert.deepEqual(other.kpis.map((item) => item.id), QUANTITY_KPIS)
      assert.ok(!other.charts.some((item) => item.id.startsWith('inventory_value_')))
    }
  } finally {
    await prisma.$disconnect()
  }
})
