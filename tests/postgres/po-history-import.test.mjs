import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createDataImportService } from '../../server/domain/data-import-service.mjs'
import { readPriceHistoryLines } from '../../server/domain/price-history-read-service.mjs'
import { buildRuntimeGovernedReport } from '../../server/domain/runtime-report-read-model.mjs'
import { createSupplierScorecardReadService } from '../../server/domain/supplier-scorecard.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbProcurementRuntimeRepository } from '../../server/repositories/db-procurement-runtime-repository.mjs'
import { buildHomeOverview, createBusinessReadContextService } from '../../server/services/business-read-context-service.mjs'

// A workspace brings the finished orders of the system used before: they come
// in with what was received and when, move no stock, never look like work of
// today, and a file can be taken out again as a whole while nothing uses it.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/po-history-import.test.mjs

const tenantId = 'tenant-po-history'
const TYPE = 'purchase-order-history'
const HEADER = 'PO number,Supplier code,Order date,Currency,SKU,Ordered quantity,Unit price,Promised date,Received quantity,Received date,Warehouse code'
const file = (fileName, ...lines) => ({ fileName, contentBase64: Buffer.from([HEADER, ...lines].join('\r\n')).toString('base64') })
const NOW = new Date('2026-12-22T15:00:00Z')
const day = (date) => date?.toISOString().slice(0, 10) ?? null

test('purchase order history is imported with its receipts and removed as a whole file', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(process.env)
  try {
    for (const id of [tenantId, 'tenant-po-history-2']) await prisma.tenant.create({ data: { id, name: id, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    await prisma.warehouse.create({ data: { id: 'PH-WH', tenantId, code: 'MAIN', name: 'Main', status: 'active' } })
    for (const [id, role, tenant] of [['ph-admin', 'admin', tenantId], ['ph-viewer', 'viewer', tenantId], ['ph-other', 'admin', 'tenant-po-history-2']]) await prisma.user.create({ data: { id, tenantId: tenant, email: `${id}@po-history.invalid`, name: id, role } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: 'ph-admin' })
    await backfillTenantAuthorization(prisma, 'tenant-po-history-2', { actorId: 'ph-other' })
    // The supplier was retired since; its orders still count.
    await prisma.supplier.create({ data: { id: 'PH-SUP', tenantId, code: 'S1', name: 'Harbor Supply', status: 'inactive', metadata: { defaultCurrency: 'USD' } } })
    for (const [id, sku] of [['PH-A', 'A'], ['PH-B', 'B']]) await prisma.item.create({ data: { id, tenantId, sku, name: `Item ${sku}`, unit: 'EA', status: 'active' } })
    const as = (userId, role, tenant = tenantId) => ({ identity: { authenticated: true, tenantId: tenant, userId, role, source: 'signed-session' } })
    const admin = as('ph-admin', 'admin')
    const at = (date) => createDataImportService({ prisma, now: () => date })
    const imports = at(NOW)
    const run = async (upload, service = imports) => {
      const preview = await service.preview(TYPE, upload, admin)
      const rows = preview.rows.filter((row) => row.action !== 'error').map(({ rowNumber, values }) => ({ rowNumber, values }))
      const send = () => service.commit(TYPE, { fileSha256: preview.fileSha256, fileName: upload.fileName, chunkIndex: 0, rows }, admin)
      return { preview, commit: rows.length ? await send() : null, send }
    }
    const counts = async () => Object.fromEntries(await Promise.all(['purchaseOrder', 'purchaseOrderLine', 'receivingDocument', 'receivingLine', 'inventoryMovement', 'inventoryBalance'].map(async (model) => [model, await prisma[model].count()])))
    const empty = await counts()

    // Only someone who may approve orders brings them in, sees them or takes them out.
    await assert.rejects(imports.batches(as('ph-viewer', 'viewer')), { status: 403 })
    await assert.rejects(imports.removeBatch('any', as('ph-viewer', 'viewer')), { status: 403 })

    const upload = file('erp-2025.csv',
      '3901,S1,2025-03-04,,A,10,2.5,2025-03-20,10,2025-03-18,MAIN',
      '3901,S1,2025-03-04,,B,3,1.3333,2025-03-20,3,2025-03-25,MAIN',
      '3902,S1,2025-04-02,USD,A,8,2.6,2025-04-20,5,2025-04-19,',
      '3903,S1,2024-12-21,USD,A,8,2.6,,8,2025-01-05,',
      '3904,S1,2026-12-01,USD,A,8,2.6,2027-01-10,5,2026-12-10,',
    )
    const first = await run(upload)
    assert.deepEqual(first.preview.counts, { rows: 5, create: 3, skip_existing: 0, error: 2 })
    assert.deepEqual(first.preview.rows.slice(3).map((row) => row.issues.map((issue) => issue.code)), [['DATE_TOO_OLD'], ['ORDER_STILL_OPEN']])
    assert.deepEqual(first.commit.counts, { rows: 3, created: 3, skipped_existing: 0, error: 0 })
    assert.deepEqual(first.commit.documents.map((row) => Object.keys(row)), [['type', 'id', 'number'], ['type', 'id', 'number']])

    const full = await prisma.purchaseOrder.findFirst({ where: { tenantId, importedNumber: '3901' }, include: { lines: { orderBy: { sku: 'asc' } } } })
    assert.deepEqual([full.number, full.status, full.source, full.amount.toString(), day(full.orderDate), day(full.updatedAt), full.metadata.closedAt], ['PO-202503-0001', 'fully_received', 'history_import', '28.9999', '2025-03-04', '2025-03-25', undefined])
    // Less came than was ordered and nothing more is due: closed on the last receipt.
    const short = await prisma.purchaseOrder.findFirst({ where: { tenantId, importedNumber: '3902' }, include: { lines: true } })
    assert.deepEqual([short.status, day(new Date(short.metadata.closedAt)), short.metadata.closedOpenQuantities.map((row) => [row.sku, row.openQuantity]), Boolean(short.lines[0].metadata.closedAt)], ['closed', '2025-04-19', [['A', '3.0000']], true])
    const receipts = await prisma.receivingDocument.findMany({ where: { tenantId, poId: full.id }, orderBy: { arrivedAt: 'asc' } })
    assert.deepEqual(receipts.map((row) => [day(row.arrivedAt), row.postingStatus, row.metadata.historical, day(row.updatedAt)]), [['2025-03-18', 'posted', true, '2025-03-18'], ['2025-03-25', 'posted', true, '2025-03-25']])
    const imported = await counts()
    assert.deepEqual([imported.inventoryMovement, imported.inventoryBalance], [empty.inventoryMovement, empty.inventoryBalance])
    assert.deepEqual((await readPriceHistoryLines(prisma, { tenantId, itemIds: ['PH-A'] })).map((row) => day(new Date(row.createdAt))).sort(), ['2025-03-04', '2025-04-02'])

    // Counted in its own months by the reports and the supplier's on-time
    // record, and no work, change or approval of today.
    const context = await createBusinessReadContextService({ repositories: { procurementRuntime: createDbProcurementRuntimeRepository({ prisma }) } }).read({ tenantId })
    const spend = (from, to) => buildRuntimeGovernedReport(context, { subject: 'procurement', filters: { from, to } }, { now: NOW })
    const figure = (report, id) => report.kpis.find((row) => row.id === id).currentValue
    // 28.9999, and 13 for the 5 of 8 that came.
    assert.equal(figure(spend('2025-03-01', '2025-04-30'), 'purchase_order_amount'), 41.9999)
    assert.ok(spend('2025-03-01', '2025-04-30').warnings.includes('order_history_included'))
    assert.equal(spend('2026-12-01', '2026-12-31').totalRecords, 0)
    const home = buildHomeOverview(context, { now: NOW })
    assert.deepEqual([home.workTotal, home.overdue, home.todayChanges], [0, 0, 0])
    const scorecard = await createSupplierScorecardReadService({ prisma, now: () => NOW }).read({ from: '2025-03-01', to: '2025-04-30' }, admin)
    const [{ metrics, lineCount, waitingCount }] = scorecard.suppliers
    assert.deepEqual([lineCount, waitingCount, [metrics.onTime.count, metrics.onTime.of], [metrics.inFull.count, metrics.inFull.of]], [3, 0, [1, 2], [1, 2]])

    // One file, once: counted, listed for its workspace only, and replayed when sent again.
    const listed = (await imports.batches(admin)).batches
    assert.deepEqual(listed.map((row) => [row.fileName, row.orders, row.lines, row.receipts, row.importedBy, row.removable, row.removableUntil]), [['erp-2025.csv', 2, 3, 3, 'ph-admin', true, '2027-01-21T15:00:00.000Z']])
    assert.deepEqual((await imports.batches(as('ph-other', 'admin', 'tenant-po-history-2'))).batches, [])
    assert.equal((await first.send()).idempotentReplay, true)
    const batchId = listed[0].id
    await assert.rejects(imports.removeBatch(batchId, as('ph-other', 'admin', 'tenant-po-history-2')), { code: 'DATA_IMPORT_BATCH_NOT_FOUND', status: 404 })

    // An invoice recorded here holds the whole file.
    const invoice = await prisma.supplierInvoice.create({ data: { id: 'PH-INV', tenantId, invoiceNumber: 'S-1', supplierId: 'PH-SUP', supplierName: 'Harbor Supply', relatedPoId: full.id, status: 'draft', currency: 'USD' } })
    await assert.rejects(imports.removeBatch(batchId, admin), (error) => {
      assert.deepEqual([error.code, error.status, error.details], ['DATA_IMPORT_BATCH_IN_USE', 409, { total: 1, orders: [{ id: full.id, number: 'PO-202503-0001', kinds: ['supplier_invoice'] }] }])
      return true
    })
    await prisma.supplierInvoice.delete({ where: { id: invoice.id } })
    // So does the time that has passed.
    await assert.rejects(at(new Date('2027-01-21T15:00:00Z')).removeBatch(batchId, admin), { code: 'DATA_IMPORT_BATCH_TOO_OLD', status: 409 })
    assert.deepEqual(await counts(), imported)

    // Another file's orders stay when this one goes.
    const second = await run(file('erp-2026.csv', '4001,S1,2026-02-03,USD,B,4,1.5,2026-02-20,4,2026-02-19,MAIN'))
    assert.equal(second.commit.counts.created, 1)
    const removed = await imports.removeBatch(batchId, admin)
    assert.deepEqual([removed.alreadyRemoved, removed.batch.state, removed.batch.removable, removed.batch.orders], [false, 'removed', false, 2])
    assert.deepEqual((await prisma.purchaseOrder.findMany({ where: { tenantId }, select: { importedNumber: true } })).map((row) => row.importedNumber), ['4001'])
    const left = await counts()
    assert.deepEqual([left.receivingDocument - empty.receivingDocument, left.receivingLine - empty.receivingLine, left.purchaseOrderLine - empty.purchaseOrderLine], [1, 1, 1])
    assert.equal(await prisma.auditLog.count({ where: { tenantId, action: 'purchase_order_history_removed', actorId: 'ph-admin' } }), 1)
    assert.equal(await prisma.domainChangeFeed.count({ where: { tenantId, entityType: 'PurchaseOrder', operation: 'tombstone' } }), 2)
    // Removing it twice does nothing more, even at the same moment.
    assert.equal((await imports.removeBatch(batchId, admin)).alreadyRemoved, true)
    assert.equal(await prisma.auditLog.count({ where: { tenantId, action: 'purchase_order_history_removed' } }), 1)

    // The same file can come back, as a new import.
    const back = await run(upload)
    assert.deepEqual([back.commit.idempotentReplay, back.commit.counts.created], [false, 3])
    assert.deepEqual((await imports.batches(admin)).batches.map((row) => [row.state, row.orders]).sort(), [['active', 1], ['active', 2], ['removed', 2]])
  } finally {
    await prisma.$disconnect()
  }
})
