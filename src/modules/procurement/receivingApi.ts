import type { SuggestionTrail } from "../../lib/prefill";
import { apiJson } from "../../lib/api-client";

// Desktop receiving commands. Quantities travel as decimal strings; the server
// checks permission, warehouse scope, version and over-receipt on every call.
// Where the item already has stock, most first, in the warehouses the user may receive into.
export type ReceivingStockLocation = { warehouseId: string; location: string; onHandQuantity: string };
export type ReceivableLine = { id: string; sku: string; itemName: string; orderedQuantity: string; receivedQuantity: string; remainingQuantity: string; unit?: string | null; stockLocations?: ReceivingStockLocation[] };
// number / poNumber: the purchase order's document number, when the server sends it.
export type ReceivablePurchaseOrder = { id: string; number?: string; status: string; version: number; receivable: boolean; supplierName?: string | null; currency?: string | null; defaultWarehouseId?: string | null; lines: ReceivableLine[] };
// locations: the warehouse's bins and the locations stock is recorded at.
export type ReceivingWarehouse = { id: string; code: string; name: string; locations?: string[] };
export type ReceiptLineInput = { purchaseOrderLineId: string; acceptedQuantity: string; rejectedQuantity: string; rejectionReason: string; location: string };
export type ReceiptInput = { warehouseId: string; arrivedAt: string; note?: string; lines: ReceiptLineInput[]; suggestionTrail?: SuggestionTrail | null };
export type ReceiptSummary = { id: string; documentNumber: string; poId: string; poNumber?: string; workflowStatus: string; postingStatus: string; version: number };
export type ReceiptCommandResult = { entityId: string; receivingDocument: ReceiptSummary; idempotentReplay?: boolean };
export type ReceiptListItem = ReceiptSummary & {
  supplierName?: string | null; receiver?: string | null; currency?: string | null;
  warehouse?: ReceivingWarehouse | null; arrivedAt?: string | null; postedAt?: string | null; createdAt?: string | null;
  lineCount: number; acceptedQuantity: string; rejectedQuantity: string;
  // The SKUs on the receipt with their names, for the search box to look in.
  itemText: string;
};

const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });

export const receivingApi = {
  list: (purchaseOrderId?: string) =>
    apiJson<{ items: Array<ReceiptListItem & { skus?: string[] }>; itemNames?: Record<string, string> }>(`/api/procurement/receiving${purchaseOrderId ? `?poId=${encodeURIComponent(purchaseOrderId)}` : ""}`)
      .then((payload) => (payload.items || []).map((row) => ({ ...row, itemText: (row.skus || []).map((sku) => `${sku} ${payload.itemNames?.[sku] || ""}`).join("\n") }))),
  receivableLines: (purchaseOrderId: string) =>
    apiJson<{ purchaseOrder: ReceivablePurchaseOrder; warehouses: ReceivingWarehouse[] }>(`/api/procurement/purchase-orders/${encodeURIComponent(purchaseOrderId)}/receivable-lines`),
  create: (purchaseOrderId: string, input: ReceiptInput, idempotencyKey: string) =>
    apiJson<ReceiptCommandResult>("/api/procurement/receiving", json("POST", { ...input, poId: purchaseOrderId, idempotencyKey })),
  revise: (receiptId: string, input: ReceiptInput, expectedVersion: number, idempotencyKey: string) =>
    apiJson<ReceiptCommandResult>(`/api/procurement/receiving/${encodeURIComponent(receiptId)}`, json("PATCH", { ...input, expectedVersion, idempotencyKey })),
  submit: (receiptId: string, expectedVersion: number, idempotencyKey: string) =>
    apiJson<ReceiptCommandResult>(`/api/procurement/receiving/${encodeURIComponent(receiptId)}/submit`, json("POST", { expectedVersion, idempotencyKey })),
};
