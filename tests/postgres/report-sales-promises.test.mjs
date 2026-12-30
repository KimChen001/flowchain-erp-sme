import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createSalesOrderReadService } from '../../server/domain/sales-order-workbench-service.mjs'
import { readSalesPromises } from '../../server/domain/sales-promises.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDatabaseRepositoryRegistry } from '../../server/repositories/adapter-registry.mjs'
import { handleReportsAnalyticsRoute } from '../../server/routes/reports-analytics.routes.mjs'

// How sales orders met their promised dates, over seeded records
// (server/domain/sales-promises.mjs), and the order list the overdue count
// opens. Run with:
//   node scripts/run-postgres-test-files.mjs tests/postgres/report-sales-promises.test.mjs

const NOW = new Date('2026-10-06T02:00:00Z') // still 2026-10-05 in New York
const TENANT = 'sales-promises'
const id = (name) => `${TENANT}-${name}`

test('each order is judged by what had shipped on its promised day', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', NODE_ENV: 'test' }
  const prisma = await createPrismaClient(env)
  try {
    for (const tenantId of [TENANT, 'sales-promises-other']) await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    await prisma.user.create({ data: { id: id('admin'), role: 'admin', tenantId: TENANT, email: 'admin@sales-promises.invalid', name: 'Admin' } })
    await backfillTenantAuthorization(prisma, TENANT, { actorId: id('admin') })
    await prisma.item.create({ data: { id: id('CUP'), tenantId: TENANT, sku: 'CUP', name: 'Cup', unit: 'pcs' } })
    await prisma.item.create({ data: { id: id('MAT'), tenantId: TENANT, sku: 'MAT', name: 'Mat', unit: 'pcs' } })

    // lines: [sku, ordered, shipped]; shipments: [posted at, { sku: quantity }, status].
    const order = async (name, promised, lines, shipments = [], extra = {}) => {
      const shipped = lines.reduce((sum, [, , quantity]) => sum + quantity, 0)
      const full = lines.every(([, ordered, quantity]) => quantity >= ordered)
      await prisma.salesOrder.create({ data: {
        id: id(name), tenantId: TENANT, orderNumber: name, customerName: 'Harbor Homes', workflowStatus: 'confirmed', currency: 'USD', promisedDate: promised ? new Date(`${promised}T00:00:00Z`) : null,
        fulfillmentStatus: full ? 'fully_fulfilled' : shipped ? 'partially_fulfilled' : 'not_fulfilled',
        lines: { create: lines.map(([sku, ordered, quantity]) => ({ id: id(`${name}-${sku}`), itemId: id(sku), sku, itemName: sku, orderedQuantity: ordered, fulfilledQuantity: quantity, unit: 'pcs', unitPrice: 4, amount: ordered * 4 })) }, ...extra,
      } })
      for (const [index, [postedAt, quantities, postingStatus = 'posted']] of shipments.entries()) await prisma.shipmentDocument.create({ data: {
        id: id(`${name}-S${index}`), tenantId: TENANT, shipmentNumber: `${name}-S${index}`, salesOrderId: id(name), workflowStatus: 'ready', postingStatus, postedAt: new Date(postedAt),
        lines: { create: Object.entries(quantities).map(([sku, quantity]) => ({ id: id(`${name}-S${index}-${sku}`), salesOrderLineId: id(`${name}-${sku}`), itemId: id(sku), sku, requestedQuantity: quantity, postedQuantity: quantity, unit: 'pcs' })) },
      } })
    }
    // 23:30 on the promised day in New York is the next day in UTC.
    await order('EVENING', '2026-09-10', [['CUP', 5, 5]], [['2026-09-11T03:30:00Z', { CUP: 5 }]])
    await order('TWO-PARTS', '2026-09-10', [['CUP', 5, 5], ['MAT', 2, 2]], [['2026-09-08T15:00:00Z', { CUP: 3 }], ['2026-09-10T15:00:00Z', { CUP: 2, MAT: 2 }]])
    await order('EARLY', '2026-10-20', [['CUP', 1, 1]], [['2026-10-01T15:00:00Z', { CUP: 1 }]])
    await order('LAST-LINE-LATE', '2026-09-10', [['CUP', 5, 5], ['MAT', 2, 2]], [['2026-09-10T15:00:00Z', { CUP: 5 }], ['2026-09-14T15:00:00Z', { MAT: 2 }]])
    await order('TAKEN-BACK', '2026-09-12', [['CUP', 5, 5]], [['2026-09-11T15:00:00Z', { CUP: 5 }, 'reversed'], ['2026-09-20T15:00:00Z', { CUP: 5 }]])
    await order('PART-OPEN', '2026-10-04', [['CUP', 5, 3]], [['2026-10-01T15:00:00Z', { CUP: 3 }]])
    await order('DUE-TODAY', '2026-10-05', [['CUP', 5, 0]])
    await order('CLOSED', '2026-09-15', [['CUP', 5, 3]], [['2026-09-15T15:00:00Z', { CUP: 3 }]], { workflowStatus: 'closed' })
    await order('BROUGHT-IN', '2026-09-15', [['CUP', 5, 5]])
    // Finished orders imported from the system used before: no shipments, but
    // the day each line left.
    const imported = async (name, lines) => {
      await order(name, '2026-08-10', lines.map(([sku, ordered, quantity]) => [sku, ordered, quantity]), [], { workflowStatus: 'closed', source: 'history_import', importedNumber: name })
      for (const [sku, , , day] of lines) await prisma.salesOrderLine.update({ where: { id: id(`${name}-${sku}`) }, data: { importedShippedOn: new Date(`${day}T12:00:00Z`) } })
    }
    await imported('OLD-ON-TIME', [['CUP', 5, 5, '2026-08-07'], ['MAT', 2, 2, '2026-08-10']])
    await imported('OLD-LATE', [['CUP', 5, 5, '2026-08-07'], ['MAT', 2, 2, '2026-08-11']])
    await imported('OLD-SHORT', [['CUP', 5, 3, '2026-08-07']])
    await order('NO-DATE', null, [['CUP', 5, 0]])
    await order('DRAFT', '2026-09-15', [['CUP', 5, 0]], [], { workflowStatus: 'draft' })
    await order('CANCELLED', '2026-09-15', [['CUP', 5, 0]], [], { workflowStatus: 'cancelled' })

    const groups = await readSalesPromises({ prisma, tenantId: TENANT, today: '2026-10-05', timeZone: 'America/New_York' })
    const counts = {}
    for (const row of groups) counts[row.outcome] = (counts[row.outcome] || 0) + row.count
    assert.deepEqual(counts, { on_time: 3, late: 3, overdue: 1, waiting: 2, short: 2, undated: 1 })
    assert.ok(groups.every((row) => row.orderIds.length === row.count), 'each group names its orders')
    assert.deepEqual(await readSalesPromises({ prisma, tenantId: 'sales-promises-other', today: '2026-10-05', timeZone: 'America/New_York' }), [])

    let sent
    const identity = { authenticated: true, tenantId: TENANT, userId: id('admin'), id: id('admin'), role: 'admin', source: 'signed-session' }
    await handleReportsAnalyticsRoute({
      reportsPrisma: prisma, reportNow: NOW, tenantTimezone: 'America/New_York', env, repositories: createDatabaseRepositoryRegistry({ env, prisma }), res: {}, req: { method: 'GET', headers: {} },
      url: new URL('http://local/api/reports/sales'), identity, send: (_res, status, payload) => { sent = { status, body: JSON.parse(JSON.stringify(payload ?? null)) } },
    })
    assert.equal(sent.status, 200, JSON.stringify(sent.body))
    const figure = (name) => sent.body.kpis.find((item) => item.id === name)
    // 3 of the 9 orders due: 3 on time, 3 late, 1 overdue, 2 closed short.
    assert.equal(figure('shipped_on_time_rate').currentValue, 33.3)
    assert.equal(figure('overdue_sales_order_count').currentValue, 1)

    const list = await createSalesOrderReadService({ prisma, now: () => NOW }).listOrders({ overdue: 'true', sort: 'promisedDate', direction: 'asc' }, { identity })
    assert.deepEqual(list.orders.map((row) => row.orderNumber), ['PART-OPEN'], 'the count opens the same orders')
  } finally {
    await prisma.$disconnect()
  }
})
