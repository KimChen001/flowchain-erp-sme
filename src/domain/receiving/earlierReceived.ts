import type { ReceivingDoc, SupplierInvoice } from "../../types/scm";

// What was received before its order was imported, on one order line or in
// all, where no supplier invoice here is for that receipt. Its invoice may be
// in the system used before, so nothing here waits for one.
export function earlierReceivedQuantity(receipts: ReceivingDoc[], invoices: SupplierInvoice[], poLineId?: string) {
  const invoiced = new Set(invoices.map((invoice) => invoice.relatedGrn).filter(Boolean));
  return receipts.filter((grn) => grn.importedHistory && !invoiced.has(grn.grn)).flatMap((grn) => grn.lines || [])
    .filter((line) => !poLineId || line.poLineId === poLineId)
    .reduce((sum, line) => sum + (Number(line.acceptedQty) || 0), 0);
}
