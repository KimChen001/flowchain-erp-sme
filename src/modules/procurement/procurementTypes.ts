import type { EntityKind } from "../../components/business/EntityLink";

export type ProcurementFocus = { entityType: string; entityId: string; at: number } | null;
export type ProcurementNavigate = (moduleId: string, focus?: unknown) => void;
export type ProcurementDocumentType = "pr" | "rfq" | "po" | "grn" | "invoice" | "threeWayMatch";
export type ProcurementDocumentReference = { type: ProcurementDocumentType; id: string; label?: string };
export type ProcurementRfqLine = {
  id: string;
  itemId?: string | null;
  sku?: string | null;
  itemName?: string | null;
  quantity?: number | null;
  unit?: string | null;
  targetUnitPrice?: number | null;
  requiredDate?: string;
  deliveryLocation?: string | null;
};
export type ProcurementQuotationLine = {
  id: string;
  rfqLineId?: string | null;
  sourceQuotationLineId?: string | null;
  itemId?: string | null;
  sku?: string | null;
  itemName?: string | null;
  quantity?: string | null;
  unit?: string | null;
  unitPrice?: string | null;
  amount?: string | null;
  deliveryDate?: string;
};
export type ProcurementQuotationRevision = {
  id: string;
  revisionNumber: number;
  status?: string | null;
  statusRaw?: string | null;
  currency: string;
  quotedAmount?: string | null;
  submittedAt?: string;
  deliveryDate?: string;
  paymentTerms?: string | null;
  validity?: string | null;
  source?: string;
  createdByActorId?: string | null;
  createdAt?: string;
  isLatest: boolean;
  lines: ProcurementQuotationLine[];
};
export type ProcurementRfqQuotation = {
  id: string;
  authorityState: "revision_authoritative" | "revision_missing";
  supplierId?: string | null;
  supplierName?: string | null;
  status?: string | null;
  statusRaw?: string | null;
  quotedAmount?: string | null;
  currency?: string | null;
  submittedAt?: string;
  deliveryDate?: string;
  paymentTerms?: string | null;
  validity?: string | null;
  revisionNumber?: number | null;
  isLatest?: boolean | null;
  lines: ProcurementQuotationLine[];
  latestRevision?: ProcurementQuotationRevision | null;
  revisions: ProcurementQuotationRevision[];
  historicalRevisions: ProcurementQuotationRevision[];
};
export type ProcurementRfqParticipant = {
  participationId?: string | null;
  supplierId: string;
  supplierName?: string | null;
  status?: string | null;
  statusRaw?: string | null;
  participationState: string;
  responseState: "response_recorded" | "no_response" | "declined" | "withdrawn";
  invitedAt?: string;
  respondedAt?: string;
  withdrawnAt?: string;
  /** Why a supplier that will not quote said no, when that was recorded. */
  declineReason?: string | null;
  authoritySource: "participation" | "quotation";
  quotationIds: string[];
};
export type ProcurementRfqDocument = ProcurementDocument & {
  status: string | null;
  // The RFQ's version, which opening or cancelling it checks.
  version?: number;
  statusRaw?: string | null;
  description?: string | null;
  lines: ProcurementRfqLine[];
  suppliers: {
    participantCount: number;
    responseRecordedCount: number;
    noResponseCount: number;
    invitedInternalCount: number;
    knownParticipants: ProcurementRfqParticipant[];
    participationAuthority: "authoritative";
    invitationDeliveryAuthority: "unavailable";
    externalSupplierIdentityAuthority: "unavailable";
  };
  quotations: ProcurementRfqQuotation[];
  relatedEvidence: Array<{ type: string; id: string; label: string; relation: string }>;
  revisionAuthority: { available: true; immutable: true; latestRule: "maximum_revision_number" };
  limitations: string[];
};
export type RfqComparisonAvailability =
  | "no_eligible_responses"
  | "single_eligible_response"
  | "side_by_side_available"
  | "multi_currency_unconverted";
export type RfqComparisonEligibility =
  | "eligible"
  | "not_ready"
  | "historical_only"
  | "withdrawn"
  | "incomplete_coverage"
  | "authority_missing"
  | "unknown_status";
export type ComparisonRfqLine = {
  rfqLineId: string;
  itemId: string | null;
  sku: string | null;
  itemName: string | null;
  requestedQuantity: string | null;
  unit: string | null;
  /** The day the buyer needs it (YYYY-MM-DD). */
  requiredDate?: string | null;
};
export type ComparisonRevisionLine = {
  revisionLineId: string;
  rfqLineId: string | null;
  lineAuthorityState: "exact_target_rfq_line" | "different_rfq_line" | "unlinked";
  itemId: string | null;
  sku: string | null;
  itemName: string | null;
  quantity: string | null;
  unit: string | null;
  unitPrice: string | null;
  amount: string | null;
  deliveryDate: string | null;
};
export type ComparisonRevision = {
  revisionId: string;
  revisionNumber: number;
  status: string | null;
  statusRaw: string | null;
  currency: string | null;
  quotedAmount: string | null;
  submittedAt: string | null;
  validUntil: string | null;
  deliveryDate: string | null;
  paymentTerms: string | null;
  source: string | null;
  createdAt: string | null;
  lines: ComparisonRevisionLine[];
};
export type ComparisonCoverage = {
  state: "complete" | "partial" | "none" | "not_applicable";
  requiredLineCount: number;
  matchedLineCount: number;
  missingRfqLineIds: string[];
  unmappedLineCount: number;
};
export type ComparisonResponse = {
  quotationId: string;
  supplierId: string;
  supplierName: string | null;
  authorityState: "revision_authoritative" | "revision_missing";
  comparisonEligibility: RfqComparisonEligibility;
  eligibilityReasons: string[];
  latestRevision: ComparisonRevision | null;
  coverage: ComparisonCoverage;
};
export type NonResponseParticipant = {
  participationId: string;
  supplierId: string;
  supplierName: string | null;
  status: string | null;
  statusRaw: string | null;
  invitedAt: string | null;
  respondedAt: string | null;
  withdrawnAt: string | null;
  version: number;
};
export type ComparisonParticipationSummary = {
  participantCount: number;
  plannedCount: number;
  invitedInternalCount: number;
  responseRecordedCount: number;
  noResponseCount: number;
  declinedCount: number;
  withdrawnCount: number;
  closedCount: number;
};
export type RfqComparisonLine = ComparisonRfqLine;
export type RfqComparisonRevisionLine = ComparisonRevisionLine;
export type RfqComparisonResponse = ComparisonResponse;
export type RfqComparisonParticipant = NonResponseParticipant;
export type RfqSupplierComparison = {
  entityType: "RfqSupplierComparison";
  rfqId: string;
  rfqNumber?: string;
  rfqTitle: string | null;
  rfqStatus: string | null;
  rfqStatusRaw: string | null;
  rfqCurrency: string | null;
  generatedAt: string;
  comparisonAvailability: RfqComparisonAvailability;
  commercialAuthority: "supplier_quotation_revision_max_revision_number";
  displayOrderAuthority: "supplier_id_ascending";
  rankingAuthority: "unavailable";
  recommendationAuthority: "unavailable";
  awardAuthority: "human_reviewed_exact_quotation_revision";
  poConversionAuthority: "unavailable";
  participationAuthority: "authoritative";
  invitationDeliveryAuthority: "unavailable";
  externalSupplierIdentityAuthority: "unavailable";
  currencies: string[];
  lines: ComparisonRfqLine[];
  responses: ComparisonResponse[];
  participationSummary: ComparisonParticipationSummary;
  nonResponseParticipants: NonResponseParticipant[];
  summary: {
    quotationCount: number;
    authoritativeResponseCount: number;
    submittedResponseCount: number;
    completeCoverageCount: number;
    eligibleResponseCount: number;
  };
  limitations: string[];
};
export type RfqResponseLineInput = {
  rfqLineId: string;
  quantity: string;
  unitPrice: string;
  deliveryDate?: string | null;
};
export type RfqSupplierResponseCommandInput = {
  supplierId: string;
  expectedVersion: number;
  submissionMode: "draft" | "submitted";
  currency: string;
  submittedAt?: string | null;
  validUntil?: string | null;
  deliveryDate?: string | null;
  paymentTerms?: string | null;
  lines: RfqResponseLineInput[];
  idempotencyKey: string;
  // Which prefilled values the user kept (codes only); not part of the command's meaning.
  suggestionTrail?: { origin: string; fields: { field: string; source: string; ref?: string; outcome: string }[] } | null;
};
export type RfqSupplierResponseCommandResult = {
  entityType: "SupplierQuotation";
  entityId: string;
  entityVersion: number;
  rfqId: string;
  supplierId: string;
  quotationId: string;
  revisionId: string;
  revisionNumber: number;
  status: string;
  currency: string;
  quotedAmount: string;
  lineCount: number;
  participationId: string;
  participationVersion: number;
  serverTime: string;
  idempotentReplay: boolean;
};
export type RfqAwardDecision = {
  entityType: "RfqAwardDecision";
  entityId: string;
  rfqId: string;
  supplierId: string;
  quotationId: string;
  quotationRevisionId: string;
  quotationRevisionNumber: number;
  currency: string;
  quotedAmount: string;
  decisionReason: string;
  decidedByActorId: string;
  decidedAt: string;
  createdAt: string;
  idempotentReplay?: boolean;
  // Kept when the award was recorded: against the last price paid per item.
  // Null for awards recorded before it was kept.
  savings?: RfqAwardSavings | null;
};
export type RfqAwardSavings = {
  basis: "last_price_paid";
  currency: string;
  // Positive saves, negative costs more; null when no line had an earlier PO price.
  amount: string | null;
  comparedLineCount: number;
  notComparedLineCount: number;
  lines: {
    rfqLineId: string | null;
    itemId: string | null;
    quantity: string | null;
    quotedUnitPrice: string | null;
    lastPaidUnitPrice: string | null;
    lastPurchaseOrderId: string | null;
    lastOrderNumber: string | null;
    lastPaidDate: string | null;
  }[];
};
export type RfqAwardDecisionInput = {
  supplierId: string;
  quotationId: string;
  quotationRevisionId: string;
  expectedQuotationRevisionNumber: number;
  decisionReason: string;
  idempotencyKey: string;
};
// GET /api/procurement/rfqs/:id/purchase-order-preview: the order an RFQ's
// award would make, read before anything is created. Amounts, prices and
// quantities are exact decimal strings; the status is the one the order
// starts in. Any issue means the order cannot be created.
export type RfqPurchaseOrderPreviewLine = {
  rfqLineId: string;
  purchaseRequestLineId: string | null;
  itemId: string | null;
  sku: string | null;
  itemName: string | null;
  unit: string | null;
  quantity: string;
  unitPrice: string;
  amount: string;
  promisedDate: string | null;
  needByDate: string | null;
};
export type RfqPurchaseOrderPreview = {
  rfqId: string;
  rfqNumber: string;
  purchaseRequestId: string | null;
  purchaseRequestNumber: string | null;
  supplierId: string | null;
  supplierName: string | null;
  currency: string | null;
  amount: string;
  status: "approved" | "draft";
  quotationRevisionNumber: number | null;
  decisionReason: string | null;
  orders: Array<{ warehouseId: string | null; lines: RfqPurchaseOrderPreviewLine[] }>;
  issues: Array<{ code: string; message: string; details?: unknown[] }>;
  /** The awarded prices that differ from the supplier's price list; none for a role that may not change it. */
  priceChanges?: RfqPriceChange[];
};
export type RfqPriceChange = {
  itemId: string;
  sku: string | null;
  itemName: string | null;
  from: { price: string; currency: string | null } | null;
  to: { price: string; currency: string | null };
};
// POST /api/procurement/rfqs/:id/purchase-order.
export type RfqPurchaseOrderResult = {
  createdPurchaseOrders: Array<{ id: string; number?: string }>;
  idempotentReplay?: boolean;
};
export type PurchaseRequestSummary = {
  id: string;
  number?: string;
  status: string;
  // The version a command on the request checks (expectedVersion).
  version?: number;
  totalAmount: number | null;
  defaultCurrency?: string;
  defaultNeedByDate?: string;
  // The latest RFQ made from the request; it stays after that RFQ is cancelled or closed.
  linkedRfq?: string;
  lines?: Array<{
    lineId?: string;
    itemId?: string | null;
    itemNameSnapshot?: string;
    sku?: string | null;
    quantity?: number | string | null;
    unitSnapshot?: string | null;
    needByDate?: string;
    supplierId?: string | null;
    supplierSnapshot?: { supplierName?: string } | null;
  }>;
};
// A purchase request as the New RFQ dialog reads it (sourcing step 3).
export type RfqSourceRequest = Pick<PurchaseRequestSummary, "id" | "number" | "status" | "version" | "defaultNeedByDate" | "linkedRfq" | "lines">;
// POST /api/procurement/requests/:id/rfqs: a draft RFQ with the request's
// lines and the invited suppliers (planned until the RFQ is opened).
export type CreateRfqFromRequestInput = {
  expectedVersion: number;
  invitedSupplierIds: string[];
  dueDate: string;
  title: string;
  idempotencyKey: string;
};
export type CreateRfqFromRequestResult = {
  rfq: { id: string; number?: string };
  purchaseRequest?: { id: string; status?: string; version?: number };
};
export type PurchaseOrderLine = { sourcePurchaseRequestLineId: string; itemNameSnapshot: string; estimatedAmount: number };
export type PurchaseOrder = { id: string; number?: string; status: string; transmissionStatus: string; totalAmount: number | null; currency?: string; supplier?: string; eta?: string; dueDay?: string | null; sourceName?: string; supplierId: string; supplierSnapshot?: { supplierName?: string }; targetWarehouseId?: string; sourcePrId?: string; sourcePurchaseRequestId?: string; lines: PurchaseOrderLine[] };
// number: the document number people read (requests, RFQs and orders; the id for
// documents made before numbering). poNumber/prNumber/rfqNumber: the numbers of
// the documents this one refers to, when the server sends them.
export type ProcurementDocument = {
  id?: string;
  number?: string;
  poNumber?: string;
  prNumber?: string;
  rfqNumber?: string;
  category?: string;
  invoiceNumber?: string;
  relatedPo?: string;
  linkedPr?: string;
  linkedPo?: string;
  // Every order of the document, when it has more than its first (linkedPo).
  linkedPurchaseOrderIds?: string[];
  po?: string;
  poId?: string;
  supplierName?: string;
  supplierId?: string;
  title?: string;
  itemName?: string;
  sku?: string;
  // An RFQ for more than one item names them all; the item and the quantity
  // beside it are its first line's.
  items?: Array<{ sku: string; itemName: string }>;
  quantity?: number;
  unit?: string;
  supplierCount?: number;
  respondedSupplierCount?: number;
  dueDate?: string;
  matchStatus?: string;
  varianceType?: string;
  varianceAmount?: number;
  status?: string;
  arrived?: string;
  createdAt?: string;
  updatedAt?: string;
  receiver?: string;
  warehouse?: string;
  receivedQuantity?: number;
  acceptedQty?: number;
  rejectedQty?: number;
  linkedInvoices?: string[];
  relatedGrn?: string;
  grnId?: string;
  invoiceId?: string;
  invoiceDate?: string;
  invoiceStatus?: string;
  // A supplier invoice's stored status code (exception, approved...).
  workflowStatus?: string;
  amount?: number;
  currency?: string;
  poAmount?: number;
  invoiceAmount?: number;
  blockingReason?: string;
  exceptionReason?: string;
  relatedDocuments?: ProcurementDocumentReference[];
  evidence?: Array<Record<string, unknown>>;
};
// signals are codes ("overdue", "match_exception", "invoice_to_approve"),
// labelled when shown. A supplier invoice held by a match exception is in the
// "issues" bucket (workQueue.ts).
export type ProcurementWorkItem = {
  id: string;
  number?: string;
  kind: EntityKind;
  status: string;
  transmissionStatus?: string;
  bucket: "approval" | "tracking" | "issues";
  amount: number | null;
  currency?: string;
  item?: string;
  moreLines?: number;
  supplier?: string;
  // A request's need-by date, an order's expected arrival or an invoice's due date.
  dueDate?: string;
  signals?: string[];
};
