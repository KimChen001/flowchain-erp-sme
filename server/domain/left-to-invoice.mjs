import { RELEASING_CREDIT_REASONS } from "./return-credit-rules.mjs";

// The posted receipts and shipments with something left to invoice, newest
// first, however old they are. The invoice forms listed the newest hundred
// of all of them: mostly documents already invoiced, and an older one still
// waiting was not there.
//
// What an invoice claims is its quantity less what an approved credit without
// a return released (return-quantity-ledger.mjs, lessReleasedGoods). A
// supplier invoice claims an order line, not a receipt, so it is set against
// the line's oldest receipts first. Goods sent back and not yet credited are left
// to the caller, which reads them for the documents it lists.

const ids = (rows) => rows.map((row) => row.id);

export async function receiptsLeftToInvoice(prisma, { tenantId, statuses, supplierId = "", orderId = "", take = 100 }) {
  return ids(await prisma.$queryRawUnsafe(
    `WITH released AS (
       SELECT cl."supplierInvoiceLineId" AS line, SUM(cl."quantity") AS quantity
       FROM "SupplierCreditMemoLine" cl JOIN "SupplierCreditMemo" c ON c."id" = cl."supplierCreditMemoId"
       WHERE c."tenantId" = $1 AND c."status" = 'approved' AND c."reasonCode" = ANY($3::text[])
       GROUP BY cl."supplierInvoiceLineId"
     ), claimed AS (
       SELECT il."purchaseOrderLineId" AS line, SUM(GREATEST(il."quantity" - COALESCE(r.quantity, 0), 0)) AS quantity
       FROM "SupplierInvoiceLine" il
       JOIN "SupplierInvoice" i ON i."id" = il."supplierInvoiceId"
       LEFT JOIN released r ON r.line = il."id"
       WHERE i."tenantId" = $1 AND i."status" = ANY($2::text[]) AND il."purchaseOrderLineId" IS NOT NULL
       GROUP BY il."purchaseOrderLineId"
     ), received AS (
       SELECT d."id", d."postedAt", l."purchaseOrderLineId" AS line, l."acceptedQty" AS quantity,
         SUM(l."acceptedQty") OVER (PARTITION BY COALESCE(l."purchaseOrderLineId", l."id") ORDER BY d."postedAt", d."id", l."id") AS so_far
       FROM "ReceivingDocument" d JOIN "ReceivingLine" l ON l."receivingDocumentId" = d."id"
       WHERE d."tenantId" = $1 AND d."postingStatus" = 'posted' AND d."reversedAt" IS NULL AND ($4 = '' OR d."supplierId" = $4) AND ($6 = '' OR d."poId" = $6)
     )
     SELECT r."id" FROM received r LEFT JOIN claimed c ON c.line = r.line
     WHERE r.quantity > 0 AND r.so_far > COALESCE(c.quantity, 0)
     GROUP BY r."id", r."postedAt" ORDER BY r."postedAt" DESC, r."id" LIMIT $5`,
    tenantId, [...statuses], [...RELEASING_CREDIT_REASONS.supplier], supplierId, take, orderId,
  ));
}

export async function shipmentsLeftToInvoice(prisma, { tenantId, statuses, take = 100 }) {
  return ids(await prisma.$queryRawUnsafe(
    `WITH released AS (
       SELECT cl."customerInvoiceLineId" AS line, SUM(cl."quantity") AS quantity
       FROM "CustomerCreditNoteLine" cl JOIN "CustomerCreditNote" c ON c."id" = cl."customerCreditNoteId"
       WHERE c."tenantId" = $1 AND c."status" = 'approved' AND c."reasonCode" = ANY($3::text[])
       GROUP BY cl."customerInvoiceLineId"
     ), claimed AS (
       SELECT il."shipmentLineId" AS line, SUM(GREATEST(il."quantity" - COALESCE(r.quantity, 0), 0)) AS quantity
       FROM "CustomerInvoiceLine" il
       JOIN "CustomerInvoice" i ON i."id" = il."customerInvoiceId"
       LEFT JOIN released r ON r.line = il."id"
       WHERE i."tenantId" = $1 AND i."status" = ANY($2::text[])
       GROUP BY il."shipmentLineId"
     )
     SELECT d."id" FROM "ShipmentDocument" d
     JOIN "ShipmentLine" l ON l."shipmentId" = d."id"
     LEFT JOIN claimed c ON c.line = l."id"
     WHERE d."tenantId" = $1 AND d."postingStatus" = 'posted' AND d."reversedAt" IS NULL AND l."postedQuantity" > COALESCE(c.quantity, 0)
     GROUP BY d."id", d."postedAt" ORDER BY d."postedAt" DESC, d."id" LIMIT $4`,
    tenantId, [...statuses], [...RELEASING_CREDIT_REASONS.customer], take,
  ));
}
