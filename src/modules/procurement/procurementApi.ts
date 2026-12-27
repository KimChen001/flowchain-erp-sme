import { apiJson } from "../../lib/api-client";
import type { PriceHistory } from "../../../shared/price-history.mjs";
import type { CreateRfqFromRequestInput, CreateRfqFromRequestResult, ProcurementDocument, ProcurementDocumentType, ProcurementRfqDocument, PurchaseOrder, PurchaseRequestSummary, RfqAwardDecision, RfqAwardDecisionInput, RfqPurchaseOrderPreview, RfqPurchaseOrderResult, RfqSupplierComparison, RfqSupplierResponseCommandInput, RfqSupplierResponseCommandResult } from "./procurementTypes";

// The price history of items on the workspace's own issued purchase orders:
// one request for every item, unit and currency a page shows.
export type PriceHistoryResponse = { histories: PriceHistory[]; timeZone: string; priceLabel: "purchase_order_price"; restrictedFields?: string[] };

export const procurementApi = {
  priceHistory: (keys: string[], excludePurchaseOrderId?: string | null) =>
    apiJson<PriceHistoryResponse>(`/api/procurement/price-history?${[...keys.map((key) => `key=${encodeURIComponent(key)}`), ...(excludePurchaseOrderId ? [`excludePurchaseOrder=${encodeURIComponent(excludePurchaseOrderId)}`] : [])].join("&")}`),
  listRequests: () => apiJson<PurchaseRequestSummary[]>("/api/procurement/requests"),
  // An approved purchase request becomes a draft RFQ with its lines and the
  // invited suppliers (sourcing step 3); nothing is sent to the suppliers.
  createRfqFromRequest: (requestId: string, input: CreateRfqFromRequestInput) =>
    apiJson<CreateRfqFromRequestResult>(
      `/api/procurement/requests/${encodeURIComponent(requestId)}/rfqs`,
      {
        method: "POST",
        headers: { "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify(input),
      },
    ),
  listOrders: () => apiJson<PurchaseOrder[]>("/api/procurement/orders"),
  listDocuments: (type: string) => apiJson<{ documents: ProcurementDocument[] }>(`/api/procurement/documents?type=${encodeURIComponent(type)}`).then((payload) => payload.documents || []),
  getDocument: (type: ProcurementDocumentType, id: string) =>
    apiJson<{ document: ProcurementDocument }>(
      `/api/procurement/documents/${encodeURIComponent(type)}/${encodeURIComponent(id)}`,
    ).then((payload) => payload.document),
  getRfqDocument: (id: string) =>
    apiJson<{ document: ProcurementRfqDocument }>(
      `/api/procurement/documents/rfq/${encodeURIComponent(id)}`,
    ).then((payload) => payload.document),
  getRfqSupplierComparison: (id: string) =>
    apiJson<RfqSupplierComparison>(
      `/api/procurement/rfqs/${encodeURIComponent(id)}/comparison`,
    ),
  getRfqAwardDecision: (id: string) =>
    apiJson<{ awardDecision: RfqAwardDecision | null }>(
      `/api/procurement/rfqs/${encodeURIComponent(id)}/award-decision`,
    ).then((payload) => payload.awardDecision),
  createRfqAwardDecision: (rfqId: string, input: RfqAwardDecisionInput) =>
    apiJson<RfqAwardDecision>(
      `/api/procurement/rfqs/${encodeURIComponent(rfqId)}/award-decisions`,
      {
        method: "POST",
        headers: { "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify(input),
      },
    ),
  // The purchase order an RFQ's recorded award would make (nothing is
  // created), then the order itself once the buyer confirms it.
  previewRfqPurchaseOrder: (rfqId: string) =>
    apiJson<RfqPurchaseOrderPreview>(`/api/procurement/rfqs/${encodeURIComponent(rfqId)}/purchase-order-preview`),
  createRfqPurchaseOrder: (rfqId: string, input: { idempotencyKey: string; savePrices?: boolean }) =>
    apiJson<RfqPurchaseOrderResult>(
      `/api/procurement/rfqs/${encodeURIComponent(rfqId)}/purchase-order`,
      {
        method: "POST",
        headers: { "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify(input),
      },
    ),
  recordRfqSupplierResponse: (rfqId: string, input: RfqSupplierResponseCommandInput) =>
    apiJson<RfqSupplierResponseCommandResult>(
      `/api/procurement/rfqs/${encodeURIComponent(rfqId)}/supplier-responses`,
      {
        method: "POST",
        headers: { "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify(input),
      },
    ),
  // Opens a draft RFQ (its planned suppliers are marked invited inside
  // FlowChain; nothing is sent) or cancels one, so its purchase request can be
  // turned into a purchase order (design audit A7).
  transitionRfq: (rfqId: string, action: "open" | "cancel", input: { expectedVersion: number; idempotencyKey: string; reason?: string }) =>
    apiJson<unknown>(
      `/api/procurement/rfqs/${encodeURIComponent(rfqId)}/${action}`,
      {
        method: "POST",
        headers: { "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify(input),
      },
    ),
  // Changes an RFQ that still takes quotes: its due date, or one more supplier.
  changeRfq: (rfqId: string, input: { expectedVersion: number; idempotencyKey: string; dueDate?: string; addSupplierIds?: string[] }) =>
    apiJson<unknown>(`/api/procurement/rfqs/${encodeURIComponent(rfqId)}/change`, {
      method: "POST",
      headers: { "Idempotency-Key": input.idempotencyKey },
      body: JSON.stringify(input),
    }),
  // Records that an invited supplier will not quote, or asks it again.
  recordRfqSupplierAnswer: (rfqId: string, supplierId: string, answer: "decline" | "reopen", input: { expectedVersion: number; idempotencyKey: string; reason?: string }) =>
    apiJson<unknown>(`/api/procurement/rfqs/${encodeURIComponent(rfqId)}/suppliers/${encodeURIComponent(supplierId)}/${answer}`, {
      method: "POST",
      headers: { "Idempotency-Key": input.idempotencyKey },
      body: JSON.stringify(input),
    }),
  appendRfqSupplierResponseRevision: (rfqId: string, supplierId: string, input: RfqSupplierResponseCommandInput) =>
    apiJson<RfqSupplierResponseCommandResult>(
      `/api/procurement/rfqs/${encodeURIComponent(rfqId)}/supplier-responses/${encodeURIComponent(supplierId)}/revisions`,
      {
        method: "POST",
        headers: { "Idempotency-Key": input.idempotencyKey },
        body: JSON.stringify(input),
      },
    ),
};
