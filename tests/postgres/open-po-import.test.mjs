import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createDataImportService } from '../../server/domain/data-import-service.mjs'
import { readPriceHistoryLines } from '../../server/domain/price-history-read-service.mjs'
import { createReceivingDraftCommandService } from '../../server/domain/receiving-draft-command-service.mjs'
import { createReceivingPostingCommandService } from '../../server/domain/receiving-posting-command-service.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'

// A workspace starts with orders already out with suppliers. They come in
// from a file with their dates and what was received, move no stock, and the
// rest is received in the usual way.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/open-po-import.test.mjs

const tenantId = 'tenant-open-po'
const TYPE = 'open-purchase-orders'
const HEADER = 'PO number,Supplier code,Order date,Currency,SKU,Ordered quantity,Unit price,Promised date,Received quantity,Received date,Warehouse code'
const file = (...lines) => ({ fileName: 'orders.csv', contentBase64: Buffer.from([HEADER, ...lines].join('\r\n')).toString('base64') })

test('open purchase orders are imported once, move no stock, and the rest is received as usual', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(process.env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    await prisma.warehouse.create({ data: { id: 'OP-WH', tenantId, code: 'MAIN', name: 'Main', status: 'active' } })
    for (const [id, role] of [['op-admin', 'admin'], ['op-viewer', 'viewer']]) await prisma.user.create({ data: { id, tenantId, email: `${id}@open-po.invalid`, name: id, role } })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: 'op-admin' })
    await prisma.supplier.create({ data: { id: 'OP-SUP', tenantId, code: 'S1', name: 'Harbor Supply', status: 'active', metadata: { defaultCurrency: 'USD' } } })
    for (const [id, sku] of [['OP-A', 'A'], ['OP-B', 'B']]) await prisma.item.create({ data: { id, tenantId, sku, name: `Item ${sku}`, unit: 'EA', status: 'active' } })
    const as = (userId, role) => ({ identity: { authenticated: true, tenantId, userId, role, source: 'signed-session' } })
    const admin = as('op-admin', 'admin')
    const imports = createDataImportService({ prisma })
    const run = async (upload) => {
      const preview = await imports.preview(TYPE, upload, admin)
      const rows = preview.rows.filter((row) => row.action !== 'error').map(({ rowNumber, values }) => ({ rowNumber, values }))
      return { preview, commit: rows.length ? await imports.commit(TYPE, { fileSha256: preview.fileSha256, chunkIndex: 0, rows }, admin) : null, rows }
    }

    await assert.rejects(imports.preview(TYPE, file('4501,S1,2026-11-03,,A,10,2.5,2026-12-18,,,'), as('op-viewer', 'viewer')), { status: 403 })

    const upload = file(
      '4501,S1,2026-11-03,,A,10,2.5,2026-12-18,4,2026-12-01,MAIN',
      '4501,S1,2026-11-03,,B,3,1.3333,2027-01-08,,,MAIN',
      '4502,S1,2026-10-20,USD,A,5,2.4,,,,',
      '4503,S1,2026-10-20,USD,NONE,5,2.4,,,,',
    )
    const first = await run(upload)
    assert.deepEqual(first.preview.counts, { rows: 4, create: 3, skip_existing: 0, error: 1 })
    assert.deepEqual(first.commit.counts, { rows: 3, created: 3, skipped_existing: 0, error: 0 })
    const order = await prisma.purchaseOrder.findFirst({ where: { tenantId, importedNumber: '4501' }, include: { lines: { orderBy: { sku: 'asc' } } } })
    // Numbered in the month it was placed, issued, dated and owing what the file says.
    assert.deepEqual([order.number, order.status, order.receivingBaseStatus, order.source, order.amount.toString()], ['PO-202611-0001', 'partially_received', 'issued', 'open_po_import', '28.9999'])
    assert.deepEqual([order.orderDate, order.expectedDate].map((date) => date.toISOString().slice(0, 10)), ['2026-11-03', '2026-12-18'])
    assert.equal(order.issuedAt, null)
    assert.deepEqual(order.lines.map((line) => [line.sku, Number(line.orderedQuantity), Number(line.receivedQuantity), line.originalPromisedDate.toISOString().slice(0, 10)]), [['A', 10, 4, '2026-12-18'], ['B', 3, 0, '2027-01-08']])
    const other = await prisma.purchaseOrder.findFirst({ where: { tenantId, importedNumber: '4502' } })
    assert.deepEqual([other.number, other.status, other.expectedDate], ['PO-202610-0001', 'issued', null])
    // What was received before is on record and moved nothing.
    const receipt = await prisma.receivingDocument.findFirst({ where: { tenantId, poId: order.id }, include: { lines: true } })
    assert.deepEqual([receipt.documentNumber, receipt.postingStatus, receipt.arrivedAt.toISOString().slice(0, 10), Number(receipt.lines[0].acceptedQty)], ['GRN-202612-0001', 'posted', '2026-12-01', 4])
    assert.deepEqual([await prisma.inventoryMovement.count({ where: { tenantId } }), await prisma.inventoryBalance.count({ where: { tenantId } })], [0, 0])
    const posting = createReceivingPostingCommandService({ prisma })
    await assert.rejects(posting.reverseReceiving({ receivingDocumentId: receipt.id, reason: 'mistake', idempotencyKey: 'op-reverse' }, admin), { code: 'RECEIVING_IMPORTED_HISTORY' })

    // The same file again, sent again or in a new file, makes nothing new.
    assert.equal((await imports.commit(TYPE, { fileSha256: first.preview.fileSha256, chunkIndex: 0, rows: first.rows }, admin)).idempotentReplay, true)
    const again = await run(file('4501,S1,2026-11-03,,A,10,2.5,2026-12-18,4,2026-12-01,MAIN'))
    assert.deepEqual(again.preview.counts, { rows: 1, create: 0, skip_existing: 1, error: 0 })
    // A line that lost its order on the way is an error, never "already exists".
    const cut = await imports.commit(TYPE, { fileSha256: first.preview.fileSha256, chunkIndex: 1, rows: [{ rowNumber: 9, values: { orderNumber: '4501', supplierCode: 'S1', orderDate: '2026-11-03', sku: 'B', quantity: '1', unitPrice: '1', promisedDate: '2027-02-01' } }] }, admin)
    assert.deepEqual([cut.rows[0].outcome, cut.rows[0].issues[0].code], ['error', 'ORDER_SPLIT'])
    assert.equal(await prisma.purchaseOrder.count({ where: { tenantId } }), 2)

    // Prices are dated by the order date, not by the day of the import.
    const prices = await readPriceHistoryLines(prisma, { tenantId, itemIds: ['OP-A'] })
    assert.deepEqual(prices.map((row) => [row.orderNumber, new Date(row.createdAt).toISOString().slice(0, 10)]).sort(), [['PO-202610-0001', '2026-10-20'], ['PO-202611-0001', '2026-11-03']])

    // The remaining 6 are received as on any order and go into stock.
    const drafts = createReceivingDraftCommandService({ prisma })
    const lineId = order.lines[0].id
    const draft = await drafts.createDraft({ poId: order.id, warehouseId: 'OP-WH', idempotencyKey: 'op-grn', lines: [{ purchaseOrderLineId: lineId, acceptedQuantity: '6', location: 'A-01' }] }, admin)
    await drafts.submitDraft(draft.entityId, { expectedVersion: draft.receivingDocument.version, idempotencyKey: 'op-grn-submit' }, admin)
    await posting.postReceiving({ receivingDocumentId: draft.entityId, idempotencyKey: 'op-grn-post' }, admin)
    assert.equal(Number((await prisma.purchaseOrderLine.findUnique({ where: { id: lineId } })).receivedQuantity), 10)
    assert.equal(Number((await prisma.inventoryBalance.findFirst({ where: { tenantId, sku: 'A' } })).onHandQuantity), 6)
  } finally {
    await prisma.$disconnect()
  }
})
