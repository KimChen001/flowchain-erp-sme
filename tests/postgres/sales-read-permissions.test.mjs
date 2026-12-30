import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { resolveProvisionedActor } from '../../server/domain/pilot-identity.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbSalesOrderReadRepository } from '../../server/repositories/db-sales-order-read-repository.mjs'
import { handleOutboundRoute } from '../../server/routes/outbound.routes.mjs'
import { handleSalesDemandRoute } from '../../server/routes/sales-demand.routes.mjs'
import { handleSalesOrderWorkbenchRoute } from '../../server/routes/sales-order-workbench.routes.mjs'

// The sales order and shipment read routes, called as each role against
// PostgreSQL. Orders need sales_order.read and shipments need shipment.read,
// so the Procurement Specialist and the Finance Specialist, whose roles hide
// the Sales menu, cannot read customer orders, prices or shipments by URL.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/sales-read-permissions.test.mjs

const tenantId = 'tenant-sales-read'
const users = {
  manager: { id: 'sr-manager', role: 'manager' },
  viewer: { id: 'sr-viewer', role: 'viewer' },
  buyer: { id: 'sr-buyer', role: 'buyer' },
  finance: { id: 'sr-finance', role: 'finance-specialist' },
}
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', FLOWCHAIN_ENABLE_DB_OUTBOUND_POSTING: 'true', NODE_ENV: 'test' }

async function call(prisma, key, method, path) {
  let sent
  const ctx = {
    url: new URL(`http://local${path}`), req: { method, headers: {} }, res: {}, env,
    identity: { authenticated: true, tenantId, userId: users[key].id, role: users[key].role },
    outboundPrisma: prisma, readBody: async () => ({}),
    send: (_res, status, payload) => { sent = { status, body: payload } },
  }
  const handled = (await handleSalesOrderWorkbenchRoute(ctx)) || (await handleOutboundRoute(ctx))
  assert.equal(handled, true, path)
  return sent
}

test('sales order and shipment reads need sales_order.read and shipment.read', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    for (const user of Object.values(users)) await prisma.user.create({ data: { ...user, tenantId, email: `${user.id}@sales-read.invalid`, name: user.id } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: users.manager.id })
    await prisma.item.create({ data: { id: 'SR-ITEM', tenantId, sku: 'SR-SKU', name: 'Pump', unit: 'EA' } })
    await prisma.salesOrder.create({ data: { id: 'SR-SO', tenantId, orderNumber: 'SR-SO-1', customerId: 'SR-CUST', customerName: 'Redwood Retail', workflowStatus: 'confirmed', reservationStatus: 'not_reserved', fulfillmentStatus: 'partially_fulfilled', currency: 'USD', lines: { create: { id: 'SR-SO-L1', itemId: 'SR-ITEM', sku: 'SR-SKU', itemName: 'Pump', orderedQuantity: '35.0000', fulfilledQuantity: '5.0000', unit: 'EA', unitPrice: '180.0000', amount: '6300.0000' } } } })
    await prisma.shipmentDocument.create({ data: { id: 'SR-SHIP', tenantId, shipmentNumber: 'SR-SHIP-1', salesOrderId: 'SR-SO', workflowStatus: 'ready', postingStatus: 'posted', lines: { create: { id: 'SR-SHIP-L1', salesOrderLineId: 'SR-SO-L1', itemId: 'SR-ITEM', sku: 'SR-SKU', requestedQuantity: '5.0000', postedQuantity: '5.0000', unit: 'EA' } } } })

    const orderPaths = ['/api/sales/orders', '/api/sales/order-entry-data', '/api/sales/orders/SR-SO/workbench', '/api/sales/orders/SR-SO/evidence', '/api/sales/orders/SR-SO/outbound-state']
    const shipmentPaths = ['/api/sales/shipments/SR-SHIP/workbench', '/api/sales/shipments/SR-SHIP/reconciliation', '/api/sales/shipments/SR-SHIP/posting-state']

    // The manager and the viewer hold both read permissions.
    for (const key of ['manager', 'viewer']) {
      const list = await call(prisma, key, 'GET', '/api/sales/orders')
      assert.equal(list.status, 200, key)
      assert.equal(list.body.orders[0].orderNumber, 'SR-SO-1', key)
      for (const path of [...orderPaths, ...shipmentPaths]) assert.equal((await call(prisma, key, 'GET', path)).status, 200, `${key} ${path}`)
    }

    // The buyer and the finance specialist hold neither.
    for (const key of ['buyer', 'finance']) {
      for (const path of [...orderPaths, ...shipmentPaths]) {
        const denied = await call(prisma, key, 'GET', path)
        assert.equal(denied.status, 403, `${key} ${path}`)
        assert.equal(JSON.stringify(denied.body).includes('Redwood Retail'), false, `${key} ${path}`)
      }
      // The previews read the order or shipment too.
      for (const path of ['/api/sales/orders/SR-SO/reservations/preview', '/api/sales/shipments/SR-SHIP/reverse-preview']) {
        const denied = await call(prisma, key, 'POST', path)
        assert.equal(denied.status, 403, `${key} ${path}`)
        assert.equal(JSON.stringify(denied.body).includes('SR-SO-1'), false, `${key} ${path}`)
      }
    }
  } finally {
    await prisma.$disconnect()
  }
})

// GET /api/sales-demand/orders/:id/cover (server/domain/sales-order-cover.mjs):
// the stock and the purchase orders that can fill an order's short lines, each
// only for a reader who may see it, and never a price.
test('what fills a short order: stock of the reader\'s warehouses, purchase orders for their readers', async () => {
  const prisma = await createPrismaClient(env)
  const tenant = 'tenant-sales-cover'
  try {
    await prisma.tenant.create({ data: { id: tenant, name: tenant, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    for (const role of ['manager', 'buyer']) await prisma.user.create({ data: { id: `sc-${role}`, role, tenantId: tenant, email: `sc-${role}@sales-cover.invalid`, name: role } })
    for (const id of ['SC-EAST', 'SC-WEST']) await prisma.warehouse.create({ data: { id, tenantId: tenant, code: id, name: id } })
    await backfillTenantAuthorization(prisma, tenant, { actorId: 'sc-manager' })
    for (const id of ['SC-EAST', 'SC-WEST']) await prisma.userWarehouseScope.create({ data: { id: `sc-scope-${id}`, tenantId: tenant, userId: 'sc-manager', warehouseId: id, accessLevel: 'operate' } })
    for (const [id, name] of [['SC-PUMP', 'Pump'], ['SC-SEAL', 'Seal'], ['SC-HOSE', 'Hose']]) await prisma.item.create({ data: { id, tenantId: tenant, sku: `${id}-SKU`, name, unit: 'EA' } })
    const balance = (warehouseId, onHand, reserved) => prisma.inventoryBalance.create({ data: { id: `SC-BAL-${warehouseId}`, tenantId: tenant, itemId: 'SC-PUMP', sku: 'SC-PUMP-SKU', itemName: 'Pump', warehouseId, warehouseKey: warehouseId, onHandQuantity: String(onHand), reservedQuantity: String(reserved), availableQuantity: String(onHand - reserved), unit: 'EA' } })
    await balance('SC-EAST', 10, 6)
    await balance('SC-WEST', 3, 0)
    const purchaseOrder = (id, status, expectedDate, lines) => prisma.purchaseOrder.create({ data: { id, number: `${id}-NO`, tenantId: tenant, status, supplierName: 'Harbor Pumps', currency: 'USD', amount: '987654.0000', expectedDate: expectedDate ? new Date(`${expectedDate}T12:00:00Z`) : null, lines: { create: lines.map((line, index) => ({ id: `${id}-L${index}`, unit: 'EA', unitPrice: '4321.0000', ...line })) } } })
    await purchaseOrder('SC-PO-LATE', 'issued', '2020-01-06', [{ itemId: 'SC-PUMP', sku: 'SC-PUMP-SKU', orderedQuantity: '10', receivedQuantity: '5' }])
    // The line's own promised day comes before the order's.
    await purchaseOrder('SC-PO-NEXT', 'approved', '2098-01-05', [{ itemId: 'SC-PUMP', sku: 'SC-PUMP-SKU', orderedQuantity: '50', receivedQuantity: '0', metadata: { promisedDate: '2099-02-03' } }])
    await purchaseOrder('SC-PO-DRAFT', 'draft', null, [{ itemId: null, sku: 'SC-SEAL-SKU', orderedQuantity: '3', receivedQuantity: '0' }])
    // Not on order: received in full, cancelled, closed for the rest, another unit.
    await purchaseOrder('SC-PO-DONE', 'fully_received', '2099-01-01', [{ itemId: 'SC-SEAL', sku: 'SC-SEAL-SKU', orderedQuantity: '9', receivedQuantity: '0' }])
    await purchaseOrder('SC-PO-REST', 'issued', '2099-01-01', [
      { itemId: 'SC-HOSE', sku: 'SC-HOSE-SKU', orderedQuantity: '9', receivedQuantity: '1', metadata: { closedAt: '2026-01-01' } },
      { itemId: 'SC-HOSE', sku: 'SC-HOSE-SKU', orderedQuantity: '9', receivedQuantity: '0', unit: 'CASE' },
    ])
    await prisma.salesOrder.create({ data: { id: 'SC-SO', tenantId: tenant, orderNumber: 'SC-SO-1', customerId: 'SC-CUST', customerName: 'Redwood Retail', workflowStatus: 'confirmed', reservationStatus: 'partially_reserved', fulfillmentStatus: 'not_fulfilled', currency: 'USD', lines: { create: [
      { id: 'SC-SO-L1', itemId: 'SC-PUMP', sku: 'SC-PUMP-SKU', itemName: 'Pump', orderedQuantity: '30', reservedQuantity: '6', unit: 'EA' },
      { id: 'SC-SO-L2', itemId: 'SC-SEAL', sku: 'SC-SEAL-SKU', itemName: 'Seal', orderedQuantity: '4', unit: 'EA' },
      { id: 'SC-SO-L3', itemId: 'SC-HOSE', sku: 'SC-HOSE-SKU', itemName: 'Hose', orderedQuantity: '2', unit: 'EA' },
    ] } } })

    const actorOf = (role) => resolveProvisionedActor(prisma, { authenticated: true, tenantId: tenant, userId: `sc-${role}`, role })
    const read = async (actor, id = 'SC-SO') => {
      let sent
      await handleSalesDemandRoute({
        url: new URL(`http://local/api/sales-demand/orders/${id}/cover`), req: { method: 'GET', headers: {} }, res: {}, env, tenantTimezone: 'America/New_York',
        identity: { authenticated: true, tenantId: tenant, userId: actor.user?.id, role: actor.role }, salesDemandActor: actor, outboundPrisma: prisma,
        repositories: { salesOrders: createDbSalesOrderReadRepository({ prisma }) },
        send: (_res, status, body) => { sent = { status, body } },
      })
      return sent
    }
    const manager = await actorOf('manager')
    const full = await read(manager)
    assert.equal(full.status, 200)
    const [pump, seal, hose] = full.body.lines
    // 24 short: 7 in stock, 5 on the late order, 12 on the next one.
    assert.deepEqual([pump.short, pump.stock, pump.uncovered], [24, 7, 0])
    assert.deepEqual(pump.orders.map(({ number, quantity, dueDay, late }) => [number, quantity, dueDay, late]), [['SC-PO-LATE-NO', 5, '2020-01-06', true], ['SC-PO-NEXT-NO', 12, '2099-02-03', false]])
    assert.deepEqual([seal.stock, seal.orders.map(({ number, approved }) => [number, approved]), seal.uncovered], [0, [['SC-PO-DRAFT-NO', false]], 1])
    assert.deepEqual([hose.stock, hose.orders, hose.uncovered], [0, [], 2])
    assert.equal(full.body.stockScope, 'all')
    assert.equal(full.body.canReserve, true)
    assert.doesNotMatch(JSON.stringify(full.body), /4321|987654|Harbor/)
    // The order's number opens it too; an unknown one is not found.
    assert.equal((await read(manager, 'SC-SO-1')).body.orderId, 'SC-SO')
    assert.equal((await read(manager, 'SC-NONE')).status, 404)
    assert.equal((await read(manager, '%E0%A4%A')).status, 404)

    // A reader of one warehouse: its stock only, and Reserve only where they work.
    const east = { ...manager, readWarehouseIds: new Set(['SC-EAST']), operateWarehouseIds: new Set() }
    const scoped = await read(east)
    assert.deepEqual([scoped.body.lines[0].stock, scoped.body.stockScope, scoped.body.canReserve], [4, 'reader', false])
    // Without the right to read stock or purchase orders, neither is named.
    const without = (...codes) => ({ ...manager, permissionCodes: new Set([...manager.permissionCodes].filter((code) => !codes.includes(code))) })
    const noOrders = await read(without('procurement.purchase_order.read'))
    assert.deepEqual([noOrders.body.lines[0].stock, noOrders.body.lines[0].orders, noOrders.body.lines[0].uncovered], [7, null, null])
    assert.doesNotMatch(JSON.stringify(noOrders.body), /SC-PO/)
    const noStock = await read(without('inventory.balance.read'))
    assert.deepEqual([noStock.body.lines[0].stock, noStock.body.lines[0].uncovered, noStock.body.canReserve], [null, null, false])
    // The buyer cannot read sales orders at all.
    assert.equal((await read(await actorOf('buyer'))).status, 403)
    // Nothing more ships on a cancelled order.
    await prisma.salesOrder.update({ where: { id: 'SC-SO' }, data: { workflowStatus: 'cancelled' } })
    assert.deepEqual((await read(manager)).body.lines, [])
  } finally {
    await prisma.$disconnect()
  }
})
