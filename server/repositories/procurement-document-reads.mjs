import { ALLOCATION_READ_LIMIT } from './repository-read-scope.mjs'

// Every purchase order, receipt and supplier invoice of a workspace with its
// lines, for the reads that add them up (reports, Today, search, the
// assistant). They used to stop at the 500 changed last, so a figure over a
// longer past left records out; imported history would have pushed the current
// orders out of it altogether.
//
// Read in SQL rather than through the Prisma models: only the columns
// db-procurement-runtime-repository.mjs maps, amounts as text. 500 of each
// take less time than through the models, and 10,000 orders with their receipts
// and invoices under a second in a fraction of the memory. The rows have the
// models' field names, newest change first, lines by id.
export const PROCUREMENT_DOCUMENT_READ_LIMIT = ALLOCATION_READ_LIMIT

// The reader asks for one row more than it returns, so the caller hears
// through onTruncated that there were more.
async function readWithLines({ headers, linesOf, parent }, { limit, subject, onTruncated }) {
  const found = await headers(limit + 1)
  if (found.length > limit && typeof onTruncated === 'function') onTruncated({ subject, limit })
  const rows = found.slice(0, limit)
  const byId = new Map()
  for (const row of rows) { row.lines = []; byId.set(row.id, row) }
  if (!rows.length) return rows
  for (const line of await linesOf([...byId.keys()])) byId.get(line[parent])?.lines.push(line)
  return rows
}

// The approval timeline is left out of an order's metadata: it is the longest
// part of it, and the order's own page reads it with the order.
export const readPurchaseOrders = (client, tenantId, bounds) => readWithLines({
  parent: 'purchaseOrderId',
  headers: (take) => client.$queryRaw`
    SELECT id, number, status, "supplierId", "supplierName", "sourceRequestId", "sourceRfqId", "expectedDate",
      amount::text AS amount, currency, owner, version, "issuedAt", "orderDate", "importedNumber", "createdAt", "updatedAt",
      CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata - 'approvalTimeline' END AS metadata
    FROM "PurchaseOrder" WHERE "tenantId" = ${tenantId}
    ORDER BY "updatedAt" DESC, id ASC LIMIT ${take}`,
  linesOf: (ids) => client.$queryRaw`
    SELECT id, "purchaseOrderId", "itemId", sku, "itemName", "orderedQuantity"::text AS "orderedQuantity",
      "receivedQuantity"::text AS "receivedQuantity", unit, "unitPrice"::text AS "unitPrice", amount::text AS amount,
      "originalPromisedDate", metadata->>'promisedDate' AS "promisedDate", metadata->>'closedAt' AS "closedAt"
    FROM "PurchaseOrderLine" WHERE "purchaseOrderId" = ANY(${ids}::text[]) ORDER BY id ASC`,
}, { ...bounds, subject: 'purchase_orders' })

export const readReceipts = (client, tenantId, bounds) => readWithLines({
  parent: 'receivingDocumentId',
  headers: (take) => client.$queryRaw`
    SELECT id, "documentNumber", "poId", "supplierId", "supplierName", status, "workflowStatus", "postingStatus",
      "warehouseId", currency, "arrivedAt", "postedAt", "createdAt", "updatedAt",
      COALESCE(metadata->'historical' = 'true'::jsonb, false) AS "importedHistory"
    FROM "ReceivingDocument" WHERE "tenantId" = ${tenantId}
    ORDER BY "updatedAt" DESC, id ASC LIMIT ${take}`,
  linesOf: (ids) => client.$queryRaw`
    SELECT id, "receivingDocumentId", "purchaseOrderLineId", "itemId", sku, "itemName",
      "acceptedQty"::text AS "acceptedQty", "rejectedQty"::text AS "rejectedQty", unit, "warehouseId"
    FROM "ReceivingLine" WHERE "receivingDocumentId" = ANY(${ids}::text[]) ORDER BY id ASC`,
}, { ...bounds, subject: 'receipts' })

export const readSupplierInvoices = (client, tenantId, bounds) => readWithLines({
  parent: 'supplierInvoiceId',
  headers: (take) => client.$queryRaw`
    SELECT id, "invoiceNumber", "supplierId", "supplierName", "relatedPoId", "relatedGrnId", amount::text AS amount,
      "totalAmount"::text AS "totalAmount", currency, status, "matchStatus", "varianceAmount"::text AS "varianceAmount",
      "invoiceDate", "dueDate", "createdAt", "updatedAt"
    FROM "SupplierInvoice" WHERE "tenantId" = ${tenantId}
    ORDER BY "updatedAt" DESC, id ASC LIMIT ${take}`,
  linesOf: (ids) => client.$queryRaw`
    SELECT id, "supplierInvoiceId", "purchaseOrderLineId", "receivingLineId", "itemId", sku, "itemName",
      quantity::text AS quantity, "unitPrice"::text AS "unitPrice", amount::text AS amount, unit
    FROM "SupplierInvoiceLine" WHERE "supplierInvoiceId" = ANY(${ids}::text[]) ORDER BY id ASC`,
}, { ...bounds, subject: 'supplier_invoices' })
