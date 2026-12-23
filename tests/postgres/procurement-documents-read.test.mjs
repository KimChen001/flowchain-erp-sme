import test from 'node:test'
import assert from 'node:assert/strict'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbProcurementRuntimeRepository } from '../../server/repositories/db-procurement-runtime-repository.mjs'

// Reports, Today, search and the assistant read every purchase order, receipt
// and supplier invoice in SQL (server/repositories/procurement-document-reads.mjs).
// These tests hold that read to what the models hold, and to its limit.
const tenant = 'tenant-procurement-documents-read'
const other = `${tenant}-other`
const money = (value) => value === null ? null : value.toFixed(4)
const at = (value) => value?.toISOString() ?? null

async function seed(prisma, tenantId, prefix = '') {
  const id = (value) => `${prefix}${value}`
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId } })
  const order = (name, data, lines = []) => prisma.purchaseOrder.create({ data: { id: id(name), tenantId, ...data, lines: { create: lines.map((line) => ({ ...line, id: id(line.id) })) } } })
  await order('PO-FULL', {
    number: 'PO-202612-0001', status: 'partially_received', supplierId: 'SUP-1', supplierName: 'Acme', sourceRequestId: 'PR-1', sourceRfqId: 'RFQ-1',
    expectedDate: new Date('2026-12-30T12:00:00Z'), amount: '1234567.8901', currency: 'EUR', owner: 'Buyer', version: 7,
    issuedAt: new Date('2026-12-02T15:30:00.123Z'), createdAt: new Date('2026-12-01T01:00:00Z'), updatedAt: new Date('2026-12-05T01:00:00.456Z'),
    metadata: { orderNumber: 'OLD-1', approvalTimeline: [{ action: 'approve', actorId: 'u' }], targetWarehouseId: 'WH-1', deliveryTerms: { incoterm: 'FOB' } },
  }, [
    // Created out of order: lines come by id.
    { id: 'PO-FULL-L2', sku: 'SKU-2', orderedQuantity: '0.0001', receivedQuantity: '0', unitPrice: '0.3333', amount: '0', metadata: { closedAt: '2026-12-06T00:00:00.000Z', closeReason: 'short' } },
    { id: 'PO-FULL-L1', itemId: 'ITEM-1', sku: 'SKU-1', itemName: 'Pen', orderedQuantity: '1000', receivedQuantity: '400.5', unit: 'EA', unitPrice: '1234.5679', amount: '1234567.9', metadata: { promisedDate: '2026-12-28' }, originalPromisedDate: new Date('2026-12-20T12:00:00Z') },
  ])
  // Nothing recorded, and metadata that is no object.
  await order('PO-BARE', { updatedAt: new Date('2026-12-04T00:00:00Z') }, [{ id: 'PO-BARE-L1' }])
  await order('PO-LIST-META', { updatedAt: new Date('2026-12-03T00:00:00Z'), metadata: ['approvalTimeline'] })
  await prisma.$executeRaw`UPDATE "PurchaseOrder" SET metadata = 'null'::jsonb WHERE id = ${id('PO-BARE')}`
  await order('PO-IMPORTED', { number: 'PO-202612-0002', status: 'issued', orderDate: new Date('2026-07-01T12:00:00Z'), source: 'open_po_import', importedNumber: '4500001', updatedAt: new Date('2026-07-01T12:00:00Z') })
  await prisma.receivingDocument.create({ data: {
    id: id('GRN-1'), tenantId, documentNumber: 'GRN-1', poId: id('PO-FULL'), supplierId: 'SUP-1', supplierName: 'Acme', status: 'received', workflowStatus: 'received', postingStatus: 'posted',
    postedAt: new Date('2026-12-05T18:00:00Z'), arrivedAt: new Date('2026-12-05T17:00:00Z'), warehouseId: 'WH-1', currency: 'EUR', updatedAt: new Date('2026-12-05T18:00:00Z'),
    lines: { create: [{ id: id('GRN-1-L1'), purchaseOrderLineId: id('PO-FULL-L1'), itemId: 'ITEM-1', sku: 'SKU-1', itemName: 'Pen', acceptedQty: '400.5', rejectedQty: '2', unit: 'EA', warehouseId: 'WH-1' }] },
  } })
  await prisma.receivingDocument.create({ data: { id: id('GRN-HISTORY'), tenantId, poId: id('PO-IMPORTED'), metadata: { historical: true }, updatedAt: new Date('2026-07-02T00:00:00Z') } })
  await prisma.receivingDocument.create({ data: { id: id('GRN-NOT-HISTORY'), tenantId, metadata: { historical: 'true' }, updatedAt: new Date('2026-07-01T00:00:00Z') } })
  await prisma.supplierInvoice.create({ data: {
    id: id('INV-1'), tenantId, invoiceNumber: 'INV-1', supplierId: 'SUP-1', supplierName: 'Acme', relatedPoId: id('PO-FULL'), relatedGrnId: id('GRN-1'), invoiceDate: new Date('2026-12-06T00:00:00Z'), dueDate: new Date('2027-01-05T00:00:00Z'),
    amount: '500.1', totalAmount: '541.35', currency: 'EUR', status: 'submitted', matchStatus: 'variance', varianceAmount: '-3.25', updatedAt: new Date('2026-12-06T00:00:00Z'),
    lines: { create: [{ id: id('INV-1-L1'), lineNumber: 1, purchaseOrderLineId: id('PO-FULL-L1'), receivingLineId: id('GRN-1-L1'), itemId: 'ITEM-1', sku: 'SKU-1', itemName: 'Pen', quantity: '400.5', unit: 'EA', unitPrice: '1.2487', amount: '500.1' }] },
  } })
  await prisma.supplierInvoice.create({ data: { id: id('INV-BARE'), tenantId, updatedAt: new Date('2026-12-01T00:00:00Z') } })
}

const byId = (rows) => [...rows].sort((a, b) => a.id < b.id ? -1 : 1)

test('every purchase order, receipt and supplier invoice is read as the models hold it', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run with scripts/run-postgres-test-files.mjs')
  const prisma = await createPrismaClient(process.env)
  try {
    await seed(prisma, tenant)
    await seed(prisma, other, 'OTHER-')
    const repository = createDbProcurementRuntimeRepository({ prisma })
    const cut = []
    const read = await repository.snapshot({ tenantId: tenant, onTruncated: (entry) => cut.push(entry) })
    assert.deepEqual(cut, [])

    // The open purchase orders report reads the same orders through the models.
    const throughModels = (await repository.listForReport({ tenantId: tenant })).map(({ currentSupplierName, auditTrailIds, metadata, ...row }) => {
      const { approvalTimeline, ...rest } = Array.isArray(metadata) ? {} : metadata
      return { ...row, auditTrailIds: [], metadata: rest }
    })
    assert.equal(throughModels.length, 4)
    assert.deepEqual(byId(read.purchaseOrders), byId(throughModels))
    // Newest change first, lines by id.
    assert.deepEqual(read.purchaseOrders.map((row) => row.id), ['PO-FULL', 'PO-BARE', 'PO-LIST-META', 'PO-IMPORTED'])
    const [full] = read.purchaseOrders
    assert.deepEqual(full.lines.map((line) => line.id), ['PO-FULL-L1', 'PO-FULL-L2'])
    assert.deepEqual([full.totalAmount, full.lines[0].unitPrice, full.lines[1].quantity, full.lines[0].promisedDate, full.lines[0].originalPromisedDate, full.lines[1].closedAt, full.issuedAt],
      ['1234567.8901', '1234.5679', '0.0001', '2026-12-28', '2026-12-20', '2026-12-06T00:00:00.000Z', '2026-12-02T15:30:00.123Z'])
    assert.deepEqual(full.metadata, { orderNumber: 'OLD-1', targetWarehouseId: 'WH-1', deliveryTerms: { incoterm: 'FOB' } })
    assert.deepEqual([read.purchaseOrders[3].importedNumber, read.purchaseOrders[3].orderDate], ['4500001', '2026-07-01T12:00:00.000Z'])

    const receipts = await prisma.receivingDocument.findMany({ where: { tenantId: tenant }, include: { lines: true }, orderBy: { updatedAt: 'desc' } })
    const poNumber = { 'PO-FULL': 'PO-202612-0001', 'PO-IMPORTED': 'PO-202612-0002' }
    const receiptsRead = receipts.map((row) => ({
      id: row.id, documentNumber: row.documentNumber, poId: row.poId, ...(row.poId ? { poNumber: poNumber[row.poId] } : {}), supplierId: row.supplierId, supplierName: row.supplierName,
      status: row.status, workflowStatus: row.workflowStatus, postingStatus: row.postingStatus, ...(row.id === 'GRN-HISTORY' ? { importedHistory: true } : {}), warehouseId: row.warehouseId, currency: row.currency,
      arrivedAt: at(row.arrivedAt), postedAt: at(row.postedAt), createdAt: at(row.createdAt), updatedAt: at(row.updatedAt),
      lines: row.lines.map((line) => ({ id: line.id, purchaseOrderLineId: line.purchaseOrderLineId, itemId: line.itemId, sku: line.sku, itemName: line.itemName, acceptedQty: money(line.acceptedQty), rejectedQty: money(line.rejectedQty), unit: line.unit, warehouseId: line.warehouseId })),
    }))
    assert.equal(receiptsRead.length, 3)
    assert.deepEqual(read.receipts, receiptsRead)

    const invoices = await prisma.supplierInvoice.findMany({ where: { tenantId: tenant }, include: { lines: true }, orderBy: { updatedAt: 'desc' } })
    const invoicesRead = invoices.map((row) => ({
      id: row.id, invoiceNumber: row.invoiceNumber, supplierId: row.supplierId, supplierName: row.supplierName, poId: row.relatedPoId, ...(row.relatedPoId ? { poNumber: poNumber[row.relatedPoId] } : {}), receiptId: row.relatedGrnId, relatedPo: row.relatedPoId, relatedGrn: row.relatedGrnId,
      amount: money(row.amount), totalAmount: money(row.totalAmount), currency: row.currency, status: row.status, matchStatus: row.matchStatus, varianceAmount: money(row.varianceAmount),
      invoiceDate: at(row.invoiceDate), dueDate: at(row.dueDate), createdAt: at(row.createdAt), updatedAt: at(row.updatedAt),
      lines: row.lines.map((line) => ({ id: line.id, purchaseOrderLineId: line.purchaseOrderLineId, receivingLineId: line.receivingLineId, itemId: line.itemId, sku: line.sku, itemName: line.itemName, quantity: money(line.quantity), unitPrice: money(line.unitPrice), amount: money(line.amount), unit: line.unit })),
    }))
    assert.equal(invoicesRead.length, 2)
    assert.deepEqual(read.supplierInvoices, invoicesRead)

    // The supplier signals read the same receipts and invoices alone.
    const alone = await repository.listReceiptsAndInvoices({ tenantId: tenant })
    const withoutNumber = (rows) => rows.map(({ poNumber: _number, ...row }) => row)
    assert.deepEqual(alone, { receipts: withoutNumber(read.receipts), supplierInvoices: withoutNumber(read.supplierInvoices) })
  } finally {
    await prisma.$disconnect()
  }
})

test('past the limit the newest changes are read, and each kind cut is named', async () => {
  const prisma = await createPrismaClient(process.env)
  try {
    const repository = createDbProcurementRuntimeRepository({ prisma })
    const cut = []
    const read = await repository.snapshot({ tenantId: tenant, limit: 2, onTruncated: (entry) => cut.push(entry) })
    assert.deepEqual(read.purchaseOrders.map((row) => [row.id, row.lines.length]), [['PO-FULL', 2], ['PO-BARE', 1]])
    assert.deepEqual(read.receipts.map((row) => row.id), ['GRN-1', 'GRN-HISTORY'])
    assert.equal(read.supplierInvoices.length, 2)
    assert.deepEqual(cut.sort((a, b) => a.subject < b.subject ? -1 : 1), [{ subject: 'purchase_orders', limit: 2 }, { subject: 'receipts', limit: 2 }])
  } finally {
    await prisma.$disconnect()
  }
})
