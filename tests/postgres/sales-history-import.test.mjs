import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { recordedDemandOfSku } from '../../server/domain/ai-assistant-v2-data-tools.mjs'
import { AI_ASSISTANT_V2_HISTORY_TOOLS } from '../../server/domain/ai-assistant-v2-history-tools.mjs'
import { createDataImportService } from '../../server/domain/data-import-service.mjs'
import { readItemDemand } from '../../server/domain/item-demand-forecast.mjs'
import { readDemandOverview } from '../../server/domain/item-demand-overview.mjs'
import { CUSTOMER_NAMESPACE } from '../../server/domain/master-data-commands.mjs'
import { createOutboundPostingCommandService } from '../../server/domain/outbound-posting-command-service.mjs'
import { createOutboundWorkbenchReadService } from '../../server/domain/outbound-workbench-read-service.mjs'
import { createReorderListReadService } from '../../server/domain/reorder-list-read-service.mjs'
import { createSalesOrderReadService } from '../../server/domain/sales-order-workbench-service.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbSalesOrderReadRepository } from '../../server/repositories/db-sales-order-read-repository.mjs'
import { readSupplierReplyStockInputs } from '../../server/services/supplier-reply-stock-inputs.mjs'

// A workspace brings the sales orders it finished before FlowChain: they come
// in closed, with what was shipped and when, move no stock, count in the
// months they were placed and in demand from the days they shipped, cannot be
// changed, and a file can be taken out again as a whole.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/sales-history-import.test.mjs

const tenantId = 'tenant-so-history'
const TYPE = 'sales-order-history'
const HEADER = 'Sales order number,Customer code,Order date,Currency,SKU,Ordered quantity,Unit price,Shipped quantity,Shipped date,Promised date'
const file = (fileName, ...lines) => ({ fileName, contentBase64: Buffer.from([HEADER, ...lines].join('\r\n')).toString('base64') })
const NOW = new Date('2026-12-22T15:00:00Z')
const today = '2026-12-22', timeZone = 'America/New_York'
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', NODE_ENV: 'test', FLOWCHAIN_ENABLE_DB_OUTBOUND_POSTING: 'true' }
const day = (date) => date?.toISOString().slice(0, 10) ?? null

test('sales order history is imported closed, counts as demand, and is removed as a whole file', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(process.env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: timeZone } })
    for (const code of ['EAST', 'WEST']) await prisma.warehouse.create({ data: { id: `SH-${code}`, tenantId, code, name: code, status: 'active' } })
    for (const [id, role] of [['sh-admin', 'admin'], ['sh-viewer', 'viewer'], ['sh-east', 'business-specialist']]) await prisma.user.create({ data: { id, tenantId, email: `${id}@so-history.invalid`, name: id, role } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: 'sh-admin' })
    await prisma.userWarehouseScope.create({ data: { id: 'sh-east-scope', tenantId, userId: 'sh-east', warehouseId: 'SH-EAST', accessLevel: 'operate' } })
    // The customer left since; its orders still count.
    await prisma.runtimeRecord.create({ data: { id: 'sh-customer', tenantId, namespace: CUSTOMER_NAMESPACE, recordKey: 'C1', payload: { id: 'cust-1', code: 'C1', name: 'Redwood Retail', currency: 'USD', status: 'inactive' } } })
    for (const sku of ['A', 'B']) await prisma.item.create({ data: { id: `SH-${sku}`, tenantId, sku, name: `Item ${sku}`, unit: 'EA', status: 'active', reorderPoint: sku === 'A' ? 20 : null } })
    await prisma.inventoryBalance.create({ data: { id: 'sh-balance', tenantId, itemId: 'SH-A', sku: 'A', itemName: 'Item A', warehouseId: 'SH-EAST', warehouseKey: 'SH-EAST', location: 'A-01', locationKey: 'a-01', onHandQuantity: '60', availableQuantity: '60', reservedQuantity: '0' } })
    const as = (userId, role) => ({ identity: { authenticated: true, tenantId, userId, role, source: 'signed-session' } })
    const admin = as('sh-admin', 'admin')
    const imports = createDataImportService({ prisma, now: () => NOW })
    const run = async (upload) => {
      const preview = await imports.preview(TYPE, upload, admin)
      const rows = preview.rows.filter((row) => row.action !== 'error').map(({ rowNumber, values }) => ({ rowNumber, values }))
      const send = () => imports.commit(TYPE, { fileSha256: preview.fileSha256, fileName: upload.fileName, chunkIndex: 0, rows }, admin)
      return { preview, commit: rows.length ? await send() : null, send }
    }
    const counts = async () => Object.fromEntries(await Promise.all(['salesOrder', 'salesOrderLine', 'shipmentDocument', 'inventoryMovement', 'inventoryReservation', 'customerInvoice', 'inventoryBalance'].map(async (model) => [model, await prisma[model].count()])))
    const empty = await counts()
    const balance = () => prisma.inventoryBalance.findUnique({ where: { id: 'sh-balance' } })
    const balanceBefore = await balance()

    await assert.rejects(imports.preview(TYPE, file('x.csv', '1,C1,2026-10-01,,A,1,1,1,2026-10-02,'), as('sh-viewer', 'viewer')), { status: 403 })
    await assert.rejects(imports.batches(as('sh-viewer', 'viewer'), TYPE), { status: 403 })

    const upload = file('sales-2026.csv',
      '7701,C1,2026-10-01,,A,90,2.5,90,2026-10-05,2026-10-10',
      '7701,C1,2026-10-01,,B,4,1.3333,4,2026-10-07,2026-10-10',
      '7702,C1,2026-11-02,USD,A,100,2.6,90,2026-11-10,2026-11-20',
      '7703,C1,2024-12-21,USD,A,8,2.6,8,2025-01-05,',
      '7704,C1,2026-11-20,USD,A,5,2.6,,,',
      '7705,C9,2026-11-20,USD,A,5,2.6,5,2026-11-21,',
      // One order whose item left over eight days, a row for each.
      ...Array.from({ length: 8 }, (_, index) => `7706,C1,2026-11-11,USD,A,11.25,2,11.25,2026-11-${12 + index},`),
    )
    const first = await run(upload)
    assert.deepEqual(first.preview.counts, { rows: 14, create: 11, skip_existing: 0, error: 3 })
    assert.deepEqual(first.preview.rows.slice(3, 6).map((row) => row.issues.map((issue) => issue.code)), [['DATE_TOO_OLD'], ['SALES_ORDER_NOT_SHIPPED'], ['CUSTOMER_NOT_FOUND']])
    assert.deepEqual(first.commit.counts, { rows: 11, created: 11, skipped_existing: 0, error: 0 })

    const stored = await prisma.salesOrder.findMany({ where: { tenantId }, include: { lines: { orderBy: { sku: 'asc' } } }, orderBy: { importedNumber: 'asc' } })
    const [full, short] = stored
    assert.deepEqual(stored.map((row) => [row.orderNumber, row.importedNumber, row.workflowStatus, row.fulfillmentStatus, row.reservationStatus, row.source, day(row.orderDate), day(row.updatedAt), row.metadata.closeKind]), [
      ['SO-202610-0001', '7701', 'closed', 'fully_fulfilled', 'not_reserved', 'history_import', '2026-10-01', '2026-10-07', 'shipped'],
      ['SO-202611-0001', '7702', 'closed', 'partially_fulfilled', 'not_reserved', 'history_import', '2026-11-02', '2026-11-10', 'remainder'],
      ['SO-202611-0002', '7706', 'closed', 'fully_fulfilled', 'not_reserved', 'history_import', '2026-11-11', '2026-11-19', 'shipped'],
    ])
    assert.deepEqual(full.lines.map((line) => [line.sku, String(line.fulfilledQuantity), String(line.amount), day(line.importedShippedOn)]), [['A', '90', '225', '2026-10-05'], ['B', '4', '5.3332', '2026-10-07']])
    assert.equal(short.lines[0].metadata.closedQuantity, '10.0000')
    // Three orders and their lines, and nothing else: no shipment, stock or invoice.
    const imported = await counts()
    assert.deepEqual(imported, { ...empty, salesOrder: empty.salesOrder + 3, salesOrderLine: empty.salesOrderLine + 11 })
    assert.deepEqual(await balance(), balanceBefore)

    // Reports: in the month placed, on the day the file gave, worth what shipped.
    const repository = createDbSalesOrderReadRepository({ env, prisma })
    assert.deepEqual((await repository.summarizeOrdersForReport({ tenantId, timeZone })).map((row) => [row.date, row.status, row.count, row.amount]).sort(), [['2026-10-01', 'fulfilled', 1, 230.3332], ['2026-11-02', 'closed', 1, 234], ['2026-11-11', 'fulfilled', 1, 180]])
    assert.equal(await repository.countOrdersWithOpenDemand({ tenantId }), 0)
    assert.deepEqual((await repository.listOrders({ tenantId, q: '7702' })).map((row) => [row.orderNumber, row.importedNumber, row.orderDate, row.importedHistory]), [['SO-202611-0001', '7702', '2026-11-02', true]])

    // Demand: 270 of A in the last 90 days, by the days it shipped.
    const allocationRows = [{ sku: 'A', itemId: 'SH-A', onHand: 60, reserved: 0, incomingLines: [], incomingExcluded: [], dataLimitations: [] }]
    const reorder = (warehouseIds = null) => createReorderListReadService({ prisma }).read({ tenantId, warehouseIds, today, timeZone, allocationRows })
    const demandOf = async () => {
      const list = await reorder()
      const item = await readItemDemand({ prisma, tenantId, itemId: 'SH-A', today, timeZone, withForecast: false })
      const overview = await readDemandOverview({ prisma, tenantId, today, timeZone })
      const reply = await readSupplierReplyStockInputs({ prisma, tenantId, today, timeZone, skus: ['A'], warehouseIds: null, salesOrdersVisible: false })
      return {
        shipped: list.rows.find((row) => row.sku === 'A')?.demand?.shippedQuantity ?? 0,
        listed: list.includesImportedHistory === true,
        history: item.historyWeeks,
        weeks: item.weeks.filter((week) => week.shipped).map((week) => [week.start, week.end, week.shipped]),
        weeksSaid: item.includesImportedHistory === true,
        overview: overview.rows.map((row) => [row.sku, row.recent, row.value]),
        overviewSaid: overview.includesImportedHistory === true,
        reply: reply.rates.get('A') ?? null,
      }
    }
    assert.deepEqual(await demandOf(), {
      shipped: 270, listed: true,
      // Whole weeks from the first shipment, 2026-10-05, on.
      history: 11, weeks: [['2026-11-10', '2026-11-16', 146.25], ['2026-11-17', '2026-11-23', 33.75]], weeksSaid: true,
      overview: [['A', 270, 639], ['B', 4, 5.33]], overviewSaid: true,
      reply: 3,
    })
    // The history names no warehouse, so a reader of one is not given it.
    const east = await reorder(['SH-EAST'])
    assert.equal(east.includesImportedHistory, undefined)
    assert.equal((await readItemDemand({ prisma, tenantId, itemId: 'SH-A', warehouseIds: ['SH-EAST'], today, timeZone, withForecast: false })).weeks.length, 0)
    // The assistant's own read, and the shipments it is asked about.
    const context = { prisma, tenantId, actor: { tenantId, permissionCodes: new Set(['shipment.read', 'inventory.balance.read']) }, routeContext: { reportReadAccess: { warehouseIds: null } } }
    const recorded = await recordedDemandOfSku(context, { today, timezone: timeZone, inventory: { rows: [{ sku: 'A', itemId: 'SH-A' }] } }, 'A')
    assert.deepEqual([recorded.averageDailyDemand, recorded.shipmentDays, /imported sales history/.test(recorded.importedHistory)], [3, 10, true])
    const shipments = await AI_ASSISTANT_V2_HISTORY_TOOLS.find((entry) => entry.name === 'list_shipments').run({ order: '7701' }, { facts: { today }, context })
    assert.deepEqual([shipments.order, shipments.rows.map((row) => [row.sku, row.quantity, row.shipped]).sort(), /system used before/.test(shipments.importedHistory)], ['SO-202610-0001', [['A', 90, '2026-10-05'], ['B', 4, '2026-10-07']], true])

    // The order's page: its day, its earlier number, nothing to do on it, and
    // no word about invoices, which are in the other system.
    const lifecycle = { enabled: true }
    const page = await createOutboundWorkbenchReadService({ prisma, capabilities: { lifecycle, reservation: lifecycle, shipmentDraft: lifecycle } }).orderWorkbench(short.id, admin)
    assert.deepEqual([page.order.importedHistory, page.order.importedNumber, page.order.orderDate, page.order.remainderClose, page.invoices, page.lines[0].closedQuantity, page.lines[0].fulfilledQuantity], [true, '7702', '2026-11-02', null, null, '10.0000', '90.0000'])
    // A copy makes a new order and leaves this one as it was; nothing else is offered.
    assert.deepEqual(Object.entries(page.availableActions).filter(([key, value]) => key.startsWith('can') && value).map(([key]) => key), ['canCopy'])
    assert.deepEqual([page.reconciliation.status, page.evidence.map((row) => row.title)], ['matched', ['已作为历史订单导入']])
    const eastPage = await createOutboundWorkbenchReadService({ prisma, capabilities: { lifecycle } }).orderWorkbench(short.id, as('sh-east', 'business-specialist'))
    assert.equal(eastPage.lines[0].fulfilledQuantity, '90.0000')
    const listed = await createSalesOrderReadService({ prisma, lifecycleCapability: lifecycle }).listOrders({ search: '7701' }, admin)
    assert.deepEqual(listed.orders.map((row) => [row.orderNumber, row.importedNumber, row.orderDate, row.invoicedQuantity]), [['SO-202610-0001', '7701', '2026-10-01', null]])
    const commands = createOutboundPostingCommandService({ prisma, env })
    await assert.rejects(commands.reopenSalesOrder({ salesOrderId: short.id, expectedOrderVersion: 0, idempotencyKey: 'sh-reopen' }, admin), { code: 'SALES_ORDER_IMPORTED_HISTORY', status: 409 })
    await assert.rejects(commands.changeSalesOrder({ salesOrderId: short.id, expectedOrderVersion: 0, idempotencyKey: 'sh-change', reason: 'More', lines: [{ salesOrderLineId: short.lines[0].id, quantity: '120' }] }, admin), { code: 'SALES_ORDER_IMPORTED_HISTORY', status: 409 })
    await assert.rejects(commands.cancelSalesOrder({ salesOrderId: short.id, expectedOrderVersion: 0, idempotencyKey: 'sh-cancel', reason: 'x' }, admin), { status: 409 })

    // One file, once, listed apart from purchase history.
    const [batch] = (await imports.batches(admin, TYPE)).batches
    assert.deepEqual([batch.fileName, batch.orders, batch.lines, batch.receipts, batch.removable], ['sales-2026.csv', 3, 11, 0, true])
    assert.deepEqual((await imports.batches(admin)).batches, [])
    await assert.rejects(imports.removeBatch(batch.id, admin), { code: 'DATA_IMPORT_BATCH_NOT_FOUND', status: 404 })
    assert.equal((await first.send()).idempotentReplay, true)
    // The same orders in another file are already here.
    const again = await run(file('sales-again.csv', '7702,C1,2026-11-02,USD,A,100,2.6,90,2026-11-10,2026-11-20'))
    assert.deepEqual([again.preview.counts, again.preview.rows[0].existing.document], [{ rows: 1, create: 0, skip_existing: 1, error: 0 }, { type: 'sales_order', id: short.id, number: 'SO-202611-0001' }])
    assert.deepEqual((await imports.batches(admin, TYPE)).batches.length, 1)

    // A customer invoice recorded here holds the whole file.
    await prisma.shipmentDocument.create({ data: { id: 'SH-SHIP', tenantId, shipmentNumber: 'SH-SHIP', salesOrderId: full.id, workflowStatus: 'draft', postingStatus: 'unposted' } })
    await prisma.customerInvoice.create({ data: { id: 'SH-INV', tenantId, invoiceNumber: 'INV-1', salesOrderId: full.id, shipmentId: 'SH-SHIP', customerNameSnapshot: 'Redwood Retail', invoiceDate: NOW, dueDate: NOW, subtotalAmount: '1', totalAmount: '1', currency: 'USD', status: 'draft' } })
    await assert.rejects(imports.removeBatch(batch.id, admin, TYPE), (error) => {
      assert.deepEqual([error.code, error.status, error.details], ['DATA_IMPORT_BATCH_IN_USE', 409, { total: 1, orders: [{ id: full.id, number: 'SO-202610-0001', kinds: ['customer_invoice', 'shipment'] }] }])
      return true
    })
    await prisma.customerInvoice.delete({ where: { id: 'SH-INV' } })
    await prisma.shipmentDocument.delete({ where: { id: 'SH-SHIP' } })
    assert.deepEqual(await counts(), imported)

    // Taken out, its orders and their demand are gone; the file can come back.
    const removed = await imports.removeBatch(batch.id, admin, TYPE)
    assert.deepEqual([removed.alreadyRemoved, removed.batch.state], [false, 'removed'])
    assert.deepEqual(await counts(), empty)
    assert.deepEqual(await demandOf(), { shipped: 0, listed: false, history: 0, weeks: [], weeksSaid: false, overview: [], overviewSaid: false, reply: null })
    assert.equal(await prisma.auditLog.count({ where: { tenantId, action: 'sales_order_history_removed', actorId: 'sh-admin' } }), 1)
    assert.equal((await imports.removeBatch(batch.id, admin, TYPE)).alreadyRemoved, true)
    const back = await run(upload)
    assert.deepEqual([back.commit.idempotentReplay, back.commit.counts.created], [false, 11])
  } finally {
    await prisma.$disconnect()
  }
})
