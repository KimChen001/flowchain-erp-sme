import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { ORDER_HISTORY_IMPORT_TYPE } from './open-purchase-order-import.mjs'
import { SALES_HISTORY_IMPORT_TYPE } from './sales-order-history-import.mjs'

// The files of purchase and sales order history a workspace imported (order
// changes and history import design, 3.3 and 3.5). A file can be removed as a whole within
// 30 days (HI6), while nothing entered in FlowChain points at its orders:
// removing deletes the orders, their lines and their historical receipts, and
// nothing else. The audit log keeps both the import and the removal.

export const BATCH_REMOVAL_DAYS = 30
const DAY_MS = 86_400_000
const BLOCKERS_NAMED = 5

const text = (value) => String(value ?? '').trim()
const refuse = (code, message, status, details) => Object.assign(new Error(message), { code, status, details, dataImportBatch: true })
const activeKeyOf = (type, tenantId, fileSha256) => `${tenantId}|${type}|${fileSha256}`
export const removableUntil = (batch) => new Date(new Date(batch.createdAt).getTime() + BATCH_REMOVAL_DAYS * DAY_MS)

// The file's batch, made by the first part of it that has an order to write.
// Two parts sent at once find the same one.
export async function claimHistoryBatch(prisma, { type = ORDER_HISTORY_IMPORT_TYPE, tenantId, fileSha256, fileName, actor, now = new Date(), idFactory = randomUUID }) {
  const activeKey = activeKeyOf(type, tenantId, fileSha256)
  for (;;) {
    const found = await prisma.dataImportBatch.findUnique({ where: { activeKey } })
    if (found) return found
    try {
      return await prisma.dataImportBatch.create({ data: {
        id: idFactory(), tenantId, importType: type, fileName: text(fileName).slice(0, 200) || null, fileSha256, activeKey,
        createdById: actor.user.id, createdByName: actor.user.name || null, createdAt: now,
      } })
    } catch (error) {
      if (error?.code !== 'P2002') throw error
    }
  }
}

// Counts an order into its file, in the order's own transaction. The update
// locks the batch, so an order is never added to a file being removed.
export async function countIntoBatch(tx, batchId, { lines, receipts }) {
  const { count } = await tx.dataImportBatch.updateMany({ where: { id: batchId, state: 'active' }, data: { orders: { increment: 1 }, lines: { increment: lines }, receipts: { increment: receipts } } })
  if (count !== 1) throw refuse('DATA_IMPORT_BATCH_REMOVED', 'This file was removed while it was being imported. Check the file again.', 409)
}

const publicBatch = (batch, now) => ({
  id: batch.id, type: batch.importType, fileName: batch.fileName, state: batch.state,
  orders: batch.orders, lines: batch.lines, receipts: batch.receipts,
  importedAt: batch.createdAt.toISOString(), importedBy: batch.createdByName,
  removableUntil: batch.state === 'active' ? removableUntil(batch).toISOString() : null,
  removable: batch.state === 'active' && now < removableUntil(batch),
  removedAt: batch.removedAt?.toISOString() || null, removedBy: batch.removedByName,
})

export async function listHistoryBatches(prisma, { type = ORDER_HISTORY_IMPORT_TYPE, tenantId, now = new Date(), limit = 50 }) {
  // A file none of whose orders could be written left an empty batch.
  const rows = await prisma.dataImportBatch.findMany({ where: { tenantId, importType: type, orders: { gt: 0 } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: limit })
  return { batches: rows.map((row) => publicBatch(row, now)) }
}

// The purchase orders of a file that something entered in FlowChain points at,
// by what points at them: invoices, receipts, replies, files, promised date changes,
// stock movements and returns.
const blockingOrders = (tx, tenantId, batchId) => tx.$queryRaw(Prisma.sql`
  WITH orders AS (SELECT id, number FROM "PurchaseOrder" WHERE "tenantId" = ${tenantId} AND "importBatchId" = ${batchId}),
  order_lines AS (SELECT l.id, l."purchaseOrderId" AS "orderId" FROM "PurchaseOrderLine" l JOIN orders o ON o.id = l."purchaseOrderId"),
  receipts AS (SELECT r.id, r."poId" AS "orderId", COALESCE(r.metadata->'historical' = 'true'::jsonb, false) AS historical FROM "ReceivingDocument" r JOIN orders o ON o.id = r."poId" WHERE r."tenantId" = ${tenantId}),
  receipt_lines AS (SELECT l.id, r."orderId" FROM "ReceivingLine" l JOIN receipts r ON r.id = l."receivingDocumentId"),
  blockers AS (
    SELECT 'supplier_invoice' AS kind, i."relatedPoId" AS "orderId" FROM "SupplierInvoice" i JOIN orders o ON o.id = i."relatedPoId" WHERE i."tenantId" = ${tenantId}
    UNION ALL SELECT 'supplier_invoice', r."orderId" FROM "SupplierInvoice" i JOIN receipts r ON r.id = i."relatedGrnId" WHERE i."tenantId" = ${tenantId}
    UNION ALL SELECT 'supplier_invoice', l."orderId" FROM "SupplierInvoiceLine" i JOIN order_lines l ON l.id = i."purchaseOrderLineId"
    UNION ALL SELECT 'supplier_invoice', l."orderId" FROM "SupplierInvoiceLine" i JOIN receipt_lines l ON l.id = i."receivingLineId"
    UNION ALL SELECT 'receipt', "orderId" FROM receipts WHERE NOT historical
    UNION ALL SELECT 'receipt', l."orderId" FROM "ReceivingLine" x JOIN order_lines l ON l.id = x."purchaseOrderLineId" WHERE NOT EXISTS (SELECT 1 FROM receipt_lines m WHERE m.id = x.id)
    UNION ALL SELECT 'supplier_reply', s."purchaseOrderId" FROM "SupplierReply" s JOIN orders o ON o.id = s."purchaseOrderId"
    UNION ALL SELECT 'attachment', r."orderId" FROM "ReceivingAttachment" a JOIN receipts r ON r.id = a."receivingDocumentId"
    UNION ALL SELECT 'promised_date', p."purchaseOrderId" FROM "PurchaseOrderPromiseRevision" p JOIN orders o ON o.id = p."purchaseOrderId"
    UNION ALL SELECT 'stock_movement', o.id FROM "InventoryMovement" m JOIN orders o ON o.id = m."relatedPoId" WHERE m."tenantId" = ${tenantId}
    UNION ALL SELECT 'stock_movement', o.id FROM "InventoryMovement" m JOIN orders o ON o.id = m."sourceDocumentId" WHERE m."tenantId" = ${tenantId}
    UNION ALL SELECT 'stock_movement', r."orderId" FROM "InventoryMovement" m JOIN receipts r ON r.id = m."relatedGrnId" WHERE m."tenantId" = ${tenantId}
    UNION ALL SELECT 'stock_movement', r."orderId" FROM "InventoryMovement" m JOIN receipts r ON r.id = m."sourceDocumentId" WHERE m."tenantId" = ${tenantId}
    UNION ALL SELECT 'return', r."orderId" FROM "ReturnRequest" q JOIN receipts r ON r.id = q."sourceDocumentId" WHERE q."tenantId" = ${tenantId}
    UNION ALL SELECT 'return', r."orderId" FROM "ReturnRequestLine" q JOIN receipts r ON r.id = q."sourceDocumentId"
  )
  SELECT o.id, o.number, array_agg(DISTINCT b.kind ORDER BY b.kind) AS kinds FROM blockers b JOIN orders o ON o.id = b."orderId"
  GROUP BY o.id, o.number ORDER BY o.number, o.id`)

// The same for sales orders: customer invoices, shipments, reservations, stock
// movements and returns.
const blockingSalesOrders = (tx, tenantId, batchId) => tx.$queryRaw(Prisma.sql`
  WITH orders AS (SELECT id, "orderNumber" AS number FROM "SalesOrder" WHERE "tenantId" = ${tenantId} AND "importBatchId" = ${batchId}),
  order_lines AS (SELECT l.id, l."salesOrderId" AS "orderId" FROM "SalesOrderLine" l JOIN orders o ON o.id = l."salesOrderId"),
  blockers AS (
    SELECT 'customer_invoice' AS kind, i."salesOrderId" AS "orderId" FROM "CustomerInvoice" i JOIN orders o ON o.id = i."salesOrderId"
    UNION ALL SELECT 'customer_invoice', l."orderId" FROM "CustomerInvoiceLine" i JOIN order_lines l ON l.id = i."salesOrderLineId"
    UNION ALL SELECT 'shipment', s."salesOrderId" FROM "ShipmentDocument" s JOIN orders o ON o.id = s."salesOrderId"
    UNION ALL SELECT 'reservation', r."salesOrderId" FROM "InventoryReservation" r JOIN orders o ON o.id = r."salesOrderId"
    UNION ALL SELECT 'stock_movement', o.id FROM "InventoryMovement" m JOIN orders o ON o.id = m."sourceDocumentId" WHERE m."tenantId" = ${tenantId}
    UNION ALL SELECT 'return', o.id FROM "ReturnRequest" q JOIN orders o ON o.id = q."sourceDocumentId" WHERE q."tenantId" = ${tenantId}
  )
  SELECT o.id, o.number, array_agg(DISTINCT b.kind ORDER BY b.kind) AS kinds FROM blockers b JOIN orders o ON o.id = b."orderId"
  GROUP BY o.id, o.number ORDER BY o.number, o.id`)

export async function removeHistoryBatch(prisma, batchId, { type = ORDER_HISTORY_IMPORT_TYPE, tenantId, actor, now = new Date(), idFactory = randomUUID }) {
  return prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw(Prisma.sql`SELECT id FROM "DataImportBatch" WHERE id = ${text(batchId)} AND "tenantId" = ${tenantId} AND "importType" = ${type} FOR UPDATE`)
    if (!locked) throw refuse('DATA_IMPORT_BATCH_NOT_FOUND', 'This imported file was not found.', 404)
    const batch = await tx.dataImportBatch.findUnique({ where: { id: locked.id } })
    if (batch.state !== 'active') return { batch: publicBatch(batch, now), alreadyRemoved: true }
    if (now >= removableUntil(batch)) throw refuse('DATA_IMPORT_BATCH_TOO_OLD', `An imported file can be removed for ${BATCH_REMOVAL_DAYS} days after its import.`, 409, { days: BATCH_REMOVAL_DAYS })
    // Held while they are checked, so nothing starts using one meanwhile.
    const sales = type === SALES_HISTORY_IMPORT_TYPE
    const table = Prisma.raw(sales ? '"SalesOrder"' : '"PurchaseOrder"')
    const ids = (await tx.$queryRaw(Prisma.sql`SELECT id FROM ${table} WHERE "tenantId" = ${tenantId} AND "importBatchId" = ${batch.id} ORDER BY id FOR UPDATE`)).map((row) => row.id)
    const blocking = await (sales ? blockingSalesOrders : blockingOrders)(tx, tenantId, batch.id)
    if (blocking.length) {
      const orders = blocking.slice(0, BLOCKERS_NAMED).map((row) => ({ id: row.id, number: row.number || row.id, kinds: row.kinds }))
      throw refuse('DATA_IMPORT_BATCH_IN_USE', `Other records use ${blocking.length === 1 ? 'an order' : `${blocking.length} orders`} from this file: ${orders.map((row) => row.number).join(', ')}.`, 409, { total: blocking.length, orders })
    }
    // A purchase order's and a receipt's lines go with them; a sales order's
    // are deleted first.
    if (sales) await tx.$executeRaw(Prisma.sql`DELETE FROM "SalesOrderLine" WHERE "salesOrderId" = ANY(${ids})`)
    else await tx.$executeRaw(Prisma.sql`DELETE FROM "ReceivingDocument" WHERE "tenantId" = ${tenantId} AND "poId" = ANY(${ids})`)
    await tx.$executeRaw(Prisma.sql`DELETE FROM ${table} WHERE "tenantId" = ${tenantId} AND id = ANY(${ids})`)
    const removed = await tx.dataImportBatch.update({ where: { id: batch.id }, data: { state: 'removed', activeKey: null, removedAt: now, removedById: actor.user.id, removedByName: actor.user.name || null } })
    await tx.auditLog.create({ data: {
      id: idFactory(), tenantId, actorId: actor.user.id, source: 'data-import', module: sales ? 'sales_outbound' : 'procurement', action: sales ? 'sales_order_history_removed' : 'purchase_order_history_removed', entityType: 'data_import', entityId: batch.fileSha256,
      summary: `Imported order history removed: ${batch.orders} ${sales ? 'sales orders' : `orders and ${batch.receipts} receipts`}${batch.fileName ? ` from ${batch.fileName}` : ''}.`,
      metadata: { batchId: batch.id, fileName: batch.fileName, orders: batch.orders, lines: batch.lines, receipts: batch.receipts, ...(sales ? { salesOrderIds: ids } : { purchaseOrderIds: ids }) },
    } })
    // Sales orders are not in the change feed.
    if (ids.length && !sales) await tx.domainChangeFeed.createMany({ data: ids.map((id) => ({
      tenantId, entityType: 'PurchaseOrder', entityId: id, operation: 'tombstone', actorId: actor.user.id, source: 'data-import', requestId: batch.id,
      payloadHash: createHash('sha256').update(`${id}:deleted`).digest('hex'), sensitivityGroups: ['procurement_prices', 'finance_partner_snapshot'], moduleKey: 'procurement', authorizationClass: 'procurement.purchase_order.read', resourceTenantId: tenantId,
    })) })
    return { batch: publicBatch(removed, now), alreadyRemoved: false }
  }, { timeout: 60_000 })
}
