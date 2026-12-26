import { createHash, randomUUID } from "node:crypto";
import { assertAuthorized, can } from "../auth/authorization-service.mjs";
import { resolveProvisionedActor } from "./pilot-identity.mjs";
import { isPrismaConcurrencyError } from "./prisma-concurrency-error.mjs";
import {
  approvalReversalFacts,
  approvalReversalIssues,
  awaitingReceipt,
  buildSupplierCreditMemoPlan,
  buildSupplierInvoicePlan,
  buildSupplierMatchPlan,
  financeFixed,
  financeTimes,
  financeUnits,
  matchRuleOf,
  quantityApprovalRefused,
  statusBeforeApproval,
  supplierCreditMemoNumberDuplicate,
  THREE_WAY_MATCH_RULE,
} from "./operational-finance-policy.mjs";
import { RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES } from "./procurement-status-authority.mjs";
import { derivePayableSettlementStatus } from "./obligation-status-policy.mjs";
import { buildInvoiceCreditPlan, creditPlanView } from "./invoice-credit-plan.mjs";
import { CREDIT_HOLDING_STATUSES, proportionalTaxCap } from "./return-credit-rules.mjs";
import { lessReleasedGoods } from "./return-quantity-ledger.mjs";
import {
  DUPLICATE_KINDS,
  duplicateFlagView,
  duplicateReviewIssues,
  isDuplicateReviewClosed,
  loadDuplicateChecks,
  workspaceTimezone,
} from "./supplier-invoice-duplicates.mjs";
import { approvalAuthorIds, selfApprovalCheck, selfApprovalRefusal } from "./self-approval.mjs";

export class OperationalFinanceError extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.name = "OperationalFinanceError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details) => {
  throw new OperationalFinanceError(code, message, status, details);
};
const text = (value) => String(value ?? "").trim();

// A match whose every line exception was approved: the variance is accepted
// and no longer open. Stored on the match run (ThreeWayMatch.status) and on
// the invoice (SupplierInvoice.matchStatus); the invoice's own status stays
// as it was until the invoice is approved.
export const MATCH_VARIANCE_APPROVED = "variance_approved";
const MATCH_EXCEPTION_RESOLUTION_REQUIRED = "MATCH_EXCEPTION_RESOLUTION_REQUIRED";
const MATCH_EXCEPTION_RESOLUTION_MESSAGE =
  "Enter why you accept or reject this difference.";

// The match status after a review, from the statuses of all of the match's
// exceptions: "variance_approved" when there is at least one and all are
// approved, otherwise null (the match keeps its status).
export function matchStatusAfterReview(statuses) {
  const list = Array.isArray(statuses) ? statuses : [];
  return list.length && list.every((status) => status === "approved")
    ? MATCH_VARIANCE_APPROVED
    : null;
}

// A quantity difference of a match made under THREE_WAY_MATCH_RULE is not
// approved for payment (owner decision 2026-11-17, design audit L2-05): it is
// rejected, or waits for the receipt and the invoice is matched again, or it
// is accepted at the received quantity (accept_received), which approves it
// and leaves what was not received out of the payable. A match made before
// the rule keeps approve as it was.
export const ACCEPT_RECEIVED = "accept_received";
export const RECEIVED_QUANTITY = "received_quantity";
const MATCH_EXCEPTION_DECISIONS = ["approved", "rejected", ACCEPT_RECEIVED];
export function exceptionDecisionIssues(match, exception, decision) {
  if (decision === "approved" && quantityApprovalRefused(match, exception?.exceptionType))
    return [{
      code: "MATCH_EXCEPTION_QUANTITY_NOT_APPROVABLE",
      message: "A quantity difference cannot be approved for payment. Reject it, wait for the receipt and match the invoice again, or accept the invoice at the received quantity.",
      status: 409,
    }];
  if (decision === ACCEPT_RECEIVED && !quantityApprovalRefused(match, exception?.exceptionType))
    return [{
      code: "MATCH_EXCEPTION_DECISION_INVALID",
      message: "Only a quantity difference of a match made under the current rule is accepted at the received quantity.",
      status: 422,
    }];
  return [];
}

// What the payable leaves out for the quantity differences accepted at the
// received quantity on the invoice's current match: per line, the quantity
// not received at the invoice's unit price, and its share of the line's tax.
async function notReceivedPart(db, invoice) {
  const latest = await db.threeWayMatch.findFirst({
    where: { tenantId: invoice.tenantId, invoiceId: invoice.id, status: { not: "superseded" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, metadata: true },
  });
  if (matchRuleOf(latest) !== THREE_WAY_MATCH_RULE) return { amount: 0n, lines: [] };
  const accepted = (await db.financeMatchException.findMany({
    where: { matchId: latest.id, exceptionType: "quantity", status: "approved" },
    select: { id: true, matchLineId: true, varianceValue: true, metadata: true },
  })).filter((row) => row.metadata?.acceptedAt === RECEIVED_QUANTITY);
  if (!accepted.length) return { amount: 0n, lines: [] };
  const matchLines = await db.threeWayMatchLine.findMany({
    where: { id: { in: accepted.map((row) => row.matchLineId).filter(Boolean) } },
    select: { id: true, supplierInvoiceLineId: true },
  });
  const invoiceLineOf = new Map(matchLines.map((row) => [row.id, row.supplierInvoiceLineId]));
  const invoiceLines = await db.supplierInvoiceLine.findMany({
    where: { supplierInvoiceId: invoice.id },
    select: { id: true, lineNumber: true, sku: true, quantity: true, unitPrice: true, enteredTaxAmount: true },
  });
  const lineById = new Map(invoiceLines.map((row) => [row.id, row]));
  const lines = [];
  let amount = 0n;
  for (const row of accepted) {
    const line = lineById.get(invoiceLineOf.get(row.matchLineId));
    if (!line) continue;
    const invoiced = financeUnits(line.quantity || 0);
    let missing = financeUnits(row.varianceValue || 0);
    if (missing < 0n) missing = 0n;
    if (missing > invoiced) missing = invoiced;
    const goods = financeTimes(missing, financeUnits(line.unitPrice || 0));
    const tax = proportionalTaxCap(financeUnits(line.enteredTaxAmount || 0), missing, invoiced);
    amount += goods + tax;
    lines.push({
      supplierInvoiceLineId: line.id,
      lineNumber: line.lineNumber,
      sku: line.sku,
      invoicedQuantity: financeFixed(invoiced),
      payableQuantity: financeFixed(invoiced - missing),
      notReceivedQuantity: financeFixed(missing),
      notReceivedAmount: financeFixed(goods + tax),
    });
  }
  return { amount, lines };
}

const commandPermission = (commandType) => ({
  create_supplier_invoice: "finance.supplier_invoice.create",
  revise_supplier_invoice: "finance.supplier_invoice.revise",
  cancel_supplier_invoice: "finance.supplier_invoice.revise",
  link_supplier_invoice_receipt: "finance.supplier_invoice.revise",
  submit_supplier_invoice: "finance.supplier_invoice.submit",
  match_supplier_invoice: "finance.three_way_match.execute",
  review_match_exception: "finance.match_exception.review",
  approve_supplier_invoice: "finance.supplier_invoice.approve",
  // Whoever may approve a supplier invoice may take an approval back.
  reverse_supplier_invoice_approval: "finance.supplier_invoice.approve",
  dismiss_supplier_invoice_duplicate: "finance.supplier_invoice.approve",
  hold_payable_obligation: "finance.payable.hold",
  release_payable_obligation: "finance.payable.release",
  mark_export_ready_payable_obligation: "finance.payable.mark_export_ready",
  create_supplier_credit_memo: "finance.supplier_credit.create",
  // Whoever may raise a draft credit memo may withdraw one.
  cancel_supplier_credit_memo: "finance.supplier_credit.create",
  approve_supplier_credit_memo: "finance.supplier_credit.approve",
})[commandType];
const executionWhere = (tenantId, commandType, idempotencyKey) => ({
  tenantId_commandType_idempotencyKey: {
    tenantId,
    commandType,
    idempotencyKey,
  },
});

function stable(value, parent = "") {
  if (Array.isArray(value)) {
    const rows = value.map((entry) => stable(entry, parent));
    return parent === "lines"
      ? rows.sort((left, right) =>
          JSON.stringify(left).localeCompare(JSON.stringify(right)),
        )
      : rows;
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key], key)]),
    );
  return value;
}

export const operationalFinanceRequestHash = (value) =>
  createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");

function required(value, label, code = "FINANCE_VALIDATION_FAILED") {
  const normalized = text(value);
  if (!normalized) fail(code, `${label} is required.`, 422);
  return normalized;
}

function expectedVersion(value, label = "expectedVersion") {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0)
    fail(
      "FINANCE_VERSION_INVALID",
      `${label} must be a non-negative integer.`,
      422,
    );
  return parsed;
}

function normalizedInvoiceInput(input = {}) {
  return {
    invoiceNumber: text(input.invoiceNumber),
    supplierId: text(input.supplierId),
    currency: text(input.currency).toUpperCase(),
    invoiceDate: text(input.invoiceDate),
    dueDate: text(input.dueDate),
    totalAmount: text(input.totalAmount),
    lines: (Array.isArray(input.lines) ? input.lines : []).map((line) => ({
      purchaseOrderLineId: text(line.purchaseOrderLineId),
      receivingLineId: text(line.receivingLineId),
      quantity: text(line.quantity),
      unitPrice: text(line.unitPrice),
      lineAmount: text(line.lineAmount ?? line.amount),
      enteredTaxAmount: text(line.enteredTaxAmount || "0"),
    })),
  };
}

function normalizedCreditMemoInput(input = {}) {
  return {
    creditMemoNumber: text(input.creditMemoNumber),
    supplierInvoiceId: text(input.supplierInvoiceId),
    returnPostingId: text(input.returnPostingId),
    currency: text(input.currency).toUpperCase(),
    // Why it is given, on a credit without a return (decision RV2).
    ...(text(input.reasonCode) ? { reasonCode: text(input.reasonCode), reasonNote: text(input.reasonNote) } : {}),
    lines: (Array.isArray(input.lines) ? input.lines : []).map((line) => ({
      supplierInvoiceLineId: text(line.supplierInvoiceLineId),
      returnPostingLineId: text(line.returnPostingLineId),
      quantity: text(line.quantity),
      pricingSource: text(line.pricingSource) || "original_invoice",
      unitPrice: text(line.unitPrice),
      enteredTaxAmount: text(line.enteredTaxAmount || "0"),
      // Only when the tax follows the bill's, so a request without it keeps
      // the fingerprint it had.
      ...(text(line.taxSource) ? { taxSource: text(line.taxSource) } : {}),
      // An amount taken off the line, on a credit without a return.
      ...(text(line.amount) ? { amount: text(line.amount) } : {}),
    })),
  };
}

function assertEnabled(env) {
  if (
    text(env.FLOWCHAIN_ENABLE_DB_OPERATIONAL_FINANCE).toLowerCase() !== "true"
  )
    fail(
      "OPERATIONAL_FINANCE_CAPABILITY_NOT_AVAILABLE",
      "Operational finance requires database persistence and explicit enablement.",
      409,
    );
}

function assertIdentity(context) {
  const identity = context?.identity || context;
  if (!identity?.authenticated || !text(identity.tenantId))
    fail("AUTHENTICATION_REQUIRED", "Authentication is required.", 401);
  return identity;
}

function enforce(plan) {
  if (!plan.allowed) {
    const first = plan.blockingIssues[0];
    fail(first.code, first.message, first.status, first.details);
  }
  return plan;
}

function replay(execution, requestHash) {
  if (!execution) return null;
  if (execution.requestHash !== requestHash)
    fail(
      "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
      "The idempotency key was already used with a different payload.",
      409,
    );
  if (execution.status !== "completed" || !execution.resultPayload)
    fail(
      "COMMAND_EXECUTION_IN_PROGRESS",
      "The command is already in progress.",
      409,
    );
  return { ...execution.resultPayload, idempotentReplay: true };
}

async function lockTenantRow(tx, table, tenantId, id, notFoundCode) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT "id" FROM "${table}" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE`,
    tenantId,
    id,
  );
  if (!rows.length)
    fail(notFoundCode, "Operational finance document was not found.", 404);
}

async function lockChildRows(tx, table, ids) {
  for (const id of [...new Set(ids.map(text).filter(Boolean))].sort())
    await tx.$queryRawUnsafe(
      `SELECT "id" FROM "${table}" WHERE "id" = $1 FOR UPDATE`,
      id,
    );
}

function audit({
  idFactory,
  actor,
  action,
  entityType,
  entityId,
  summary,
  commandType,
  idempotencyKey,
  before,
  after,
  evidence,
}) {
  return {
    id: idFactory(),
    tenantId: actor.tenantId,
    actorId: actor.user.id,
    source: "operational_finance_command_service",
    module: "finance",
    action,
    entityType,
    entityId,
    summary,
    metadata: {
      commandType,
      idempotencyKey,
      before,
      after,
      evidence,
      paymentExecution: false,
      ledgerMutation: false,
    },
  };
}

function invoiceResult(invoice) {
  return {
    entityType: "SupplierInvoice",
    entityId: invoice.id,
    invoice: {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      matchStatus: invoice.matchStatus,
      currency: invoice.currency,
      totalAmount: String(invoice.totalAmount ?? invoice.amount ?? "0"),
      version: invoice.version,
    },
  };
}

function payableResult(payable) {
  return {
    entityType: "PayableObligation",
    entityId: payable.id,
    payable: {
      id: payable.id,
      obligationNumber: payable.obligationNumber,
      supplierInvoiceId: payable.supplierInvoiceId,
      status: payable.status,
      originalAmount: String(payable.originalAmount),
      outstandingAmount: String(payable.outstandingAmount),
      currency: payable.currency,
      version: payable.version,
    },
  };
}

function creditMemoResult(memo) {
  return {
    entityType: "SupplierCreditMemo",
    entityId: memo.id,
    creditMemo: {
      id: memo.id,
      creditMemoNumber: memo.creditMemoNumber,
      supplierInvoiceId: memo.supplierInvoiceId,
      returnPostingId: memo.returnPostingId,
      status: memo.status,
      totalAmount: String(memo.totalAmount),
      currency: memo.currency,
      version: memo.version,
    },
  };
}

function supplierInvoiceLineData(line, idFactory) {
  return {
    id: idFactory(),
    lineNumber: line.lineNumber,
    purchaseOrderLineId: line.purchaseOrderLineId,
    receivingLineId: line.receivingLineId,
    itemId: line.itemId,
    sku: line.sku,
    itemName: line.itemName,
    unit: line.unit,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    lineAmount: line.lineAmount,
    enteredTaxAmount: line.enteredTaxAmount,
    amount: financeFixed(
      financeUnits(line.lineAmount) + financeUnits(line.enteredTaxAmount),
    ),
  };
}

// A serializable conflict raised by a raw row lock arrives as P2010 carrying
// SQLSTATE 40001 rather than as P2034, for example when two approvals race
// for the same payable number; the shared helper reads both shapes.
const isConcurrency = (error) =>
  isPrismaConcurrencyError(error) ||
  /serialization|deadlock|write conflict/i.test(text(error?.message));

// An approval reads its idempotency key and the payable numbers it might
// assign, and Postgres guards those reads with index page locks that other
// approvals write to. So approvals running at the same time trip serializable
// conflicts even when their numbers differ, and even in different workspaces:
// usually only one of them commits and the rest abort, round after round. One
// that loses a race for a number fails with the retryable
// PAYABLE_OBLIGATION_NUMBER_CONFLICT instead. Either way the whole transaction
// has rolled back, so approval runs again, seeing what the others committed,
// before a 409 reaches the user. With n approvals at once the last one can
// need n - 1 retries, so the budget leaves room for several. Only approval
// assigns numbers this way, so the other P2P commands still return the 409 at
// once, as they did before.
const isRetryableConflict = (error) =>
  error instanceof OperationalFinanceError
    ? error.details?.retryable === true
    : isConcurrency(error);
const APPROVAL_RETRIES = 5;

// Each retry waits about twice as long as the one before (25-50 ms, then
// 50-100 ms, up to 400-800 ms), and the random part keeps approvals that
// aborted together from running again in step and colliding once more.
const retryPause = (retried) => {
  const step = 25 * 2 ** retried;
  return new Promise((resolve) =>
    setTimeout(resolve, step + Math.floor(Math.random() * step)),
  );
};

// Reads which unique fields a P2002 violated. The driver adapter reports them
// on the constraint, while older engines put them in meta.target.
function isUniqueConflictOn(error, modelName, field) {
  const fields =
    error?.meta?.driverAdapterError?.cause?.constraint?.fields ??
    error?.meta?.target ??
    [];
  return (
    error?.code === "P2002" &&
    error?.meta?.modelName === modelName &&
    (Array.isArray(fields) ? fields : [fields]).some(
      (entry) => text(entry).replaceAll('"', "") === field,
    )
  );
}

// Supplier invoice numbers are unique per tenant and supplier through the
// hand-written partial index SupplierInvoice_tenant_supplier_number_key, which
// schema.prisma cannot declare, so read the violated fields from the driver.
const isSupplierInvoiceNumberConflict = (error) =>
  isUniqueConflictOn(error, "SupplierInvoice", "invoiceNumber");

// Payable numbers are unique per workspace, but a supplier invoice number is
// only unique per supplier, so two suppliers can both send invoice 1001. Keep
// the short AP-{invoice} number while it is free, qualify it with the
// supplier code once another supplier holds it, and count up from -2 when
// even that is taken (for example by a number someone typed in by hand).
// The preview and the approval both call this, the approval inside its
// transaction; the unique index stays the final guard against a race.
//
// Candidates are probed by exact number, a batch at a time, so the lookup
// stays on the (tenantId, obligationNumber) unique index. A prefix search
// cannot use that index under the database collation, so inside the
// serializable approval it read every payable and made unrelated approvals
// conflict. Prisma also leaves a backslash unescaped in such a pattern, which
// hid a taken number whose supplier code contains one.
const PAYABLE_NUMBER_BATCH = 10;

async function nextPayableNumber(db, tenantId, invoice) {
  const invoiceNumber = text(invoice.invoiceNumber) || invoice.id;
  const supplier = text(invoice.supplierId)
    ? await db.supplier.findFirst({
        where: { tenantId, id: invoice.supplierId },
        select: { code: true },
      })
    : null;
  const supplierCode =
    text(supplier?.code) ||
    text(invoice.supplierSnapshot?.code) ||
    text(invoice.supplierId);
  const short = `AP-${invoiceNumber}`;
  const qualified = supplierCode ? `AP-${supplierCode}-${invoiceNumber}` : short;
  const candidate = (index) =>
    index === 0 ? short : index === 1 ? qualified : `${qualified}-${index}`;
  for (let start = 0; ; start += PAYABLE_NUMBER_BATCH) {
    // Without a supplier code the short and qualified forms are the same.
    const batch = [
      ...new Set(
        Array.from({ length: PAYABLE_NUMBER_BATCH }, (_, offset) =>
          candidate(start + offset),
        ),
      ),
    ];
    const rows = await db.payableObligation.findMany({
      where: { tenantId, obligationNumber: { in: batch } },
      select: { obligationNumber: true },
    });
    const taken = new Set(rows.map((row) => row.obligationNumber));
    const free = batch.find((number) => !taken.has(number));
    if (free) return free;
  }
}

async function payableNumberTaken(db, tenantId, obligationNumber) {
  return Boolean(
    await db.payableObligation.findUnique({
      where: { tenantId_obligationNumber: { tenantId, obligationNumber } },
      select: { id: true },
    }),
  );
}

const payableNumberDuplicate = (obligationNumber) => ({
  code: "PAYABLE_OBLIGATION_NUMBER_DUPLICATE",
  message: `Payable number ${obligationNumber} is already used in this workspace. Enter a different number, or leave it blank to have one assigned.`,
  status: 409,
  details: { obligationNumber },
});

// Credit memo numbers are entered, not derived, and stay unique per workspace.
const isSupplierCreditMemoNumberConflict = (error) =>
  isUniqueConflictOn(error, "SupplierCreditMemo", "creditMemoNumber");

// Locks a row when it exists and leaves a missing one to the plan, which
// names it in its own words.
async function lockTenantRowIfPresent(tx, table, tenantId, id) {
  if (text(id))
    await tx.$queryRawUnsafe(
      `SELECT "id" FROM "${table}" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE`,
      tenantId,
      text(id),
    );
}

// The approved credit memos of a bill, summed. A credit approved before the
// bill is taken off the payable when the bill is approved.
async function approvedCreditTotal(db, supplierInvoiceId) {
  const rows = await db.supplierCreditMemo.findMany({
    where: { supplierInvoiceId, status: "approved" },
    select: { totalAmount: true },
  });
  return rows.reduce((sum, row) => sum + financeUnits(row.totalAmount), 0n);
}

// The payable a bill opens with: its total, less what was accepted at the
// received quantity and not received (notReceived), less the credits already
// approved against it, with the status those amounts give.
function openingPayable(invoice, credited, notReceived = 0n) {
  const total = financeUnits(invoice.totalAmount ?? invoice.amount) - notReceived;
  const amounts = {
    originalAmount: financeFixed(total),
    approvedCreditAmount: financeFixed(credited),
    outstandingAmount: financeFixed(total - credited),
  };
  return {
    ...amounts,
    status: derivePayableSettlementStatus(amounts),
    issues:
      credited > total
        ? [{
            code: "SUPPLIER_CREDIT_AMOUNT_EXCEEDED",
            message: "The credit memos approved against this bill are more than its total.",
            status: 409,
          }]
        : [],
  };
}

// A bill a credit memo names is not cancelled. A draft credit is cancelled
// first; an approved one stays with the bill, which is approved net of it.
async function billCreditIssues(db, supplierInvoiceId) {
  const credits = await db.supplierCreditMemo.findMany({
    where: { supplierInvoiceId, status: { in: [...CREDIT_HOLDING_STATUSES] } },
    select: { creditMemoNumber: true, status: true },
  });
  if (!credits.length) return [];
  const named = (status) =>
    credits.filter((row) => row.status === status).map((row) => row.creditMemoNumber).join(", ");
  const approved = named("approved");
  return [{
    code: "SUPPLIER_INVOICE_HAS_CREDITS",
    message: approved
      ? `Approved credit memo ${approved} is recorded against this bill, so the bill cannot be cancelled. Approve the bill instead; its payable is the total less the credit.`
      : `Draft credit memo ${named("draft")} is recorded against this bill. Cancel the draft before cancelling the bill.`,
    status: 409,
    details: { credits: credits.map((row) => ({ number: row.creditMemoNumber, status: row.status })) },
  }];
}

// A payable a credit may lower: one still owed and not on hold. A credit
// changes the amount, so a payable marked export-ready goes back to approved
// (or partly or fully settled) and is marked again, as after a payment.
const CREDITABLE_PAYABLE_STATUSES = ["approved", "export_ready", "partially_settled"];

// Why a draft credit memo cannot be approved now. Checked again at approval,
// not only when the draft was made: the return may have been reversed or the
// bill cancelled since, and the payable may be on hold or paid.
// The bill to pay of an approval that was reversed is cancelled: a credit then
// waits for the invoice to be approved again, as if there were none yet.
const livePayable = (row) => (row?.status === "cancelled" ? null : row);

function supplierCreditApprovalIssues({ memo, invoice, posting, payable }) {
  const issues = [];
  // Given for a reason, it is taken off a payable that stands.
  if (!memo.returnPostingId) {
    if (!payable && RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES.includes(invoice?.status))
      issues.push({
        code: "CREDIT_INVOICE_NOT_OPEN",
        message: "The approval of this supplier invoice was reversed. Approve the invoice again, or cancel the draft credit memo.",
        status: 409,
      });
  } else if (
    !posting ||
    posting.postingType !== "supplier_return_dispatch" ||
    posting.postingStatus !== "posted" ||
    posting.reversedAt
  )
    issues.push({
      code: "SUPPLIER_RETURN_POSTING_REQUIRED",
      message: "The supplier return this credit memo is based on is no longer posted. Cancel the draft credit memo.",
      status: 409,
    });
  if (!invoice || !RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES.includes(invoice.status))
    issues.push({
      code: "SUPPLIER_CREDIT_INVOICE_STATUS_INVALID",
      message: "The bill this credit memo names is cancelled or was never submitted. Cancel the draft credit memo.",
      status: 409,
      details: { invoiceStatus: invoice?.status ?? null },
    });
  if (!payable) return issues;
  const total = financeUnits(memo.totalAmount);
  const outstanding = financeUnits(payable.outstandingAmount);
  if (payable.status === "held")
    issues.push({
      code: "SUPPLIER_CREDIT_PAYABLE_HELD",
      message: "This bill to pay is on hold. Release the hold before approving a credit memo against it.",
      status: 409,
    });
  else if (payable.status !== "settled" && !CREDITABLE_PAYABLE_STATUSES.includes(payable.status))
    issues.push({
      code: "PAYABLE_STATUS_INVALID",
      message: `A credit memo cannot be approved while the bill to pay is ${payable.status}.`,
      status: 409,
      details: { payableStatus: payable.status },
    });
  else if (total > outstanding)
    issues.push({
      code: "SUPPLIER_CREDIT_AMOUNT_EXCEEDED",
      message: `This credit of ${financeFixed(total)} ${memo.currency} is more than the ${financeFixed(outstanding)} ${payable.currency} still owed on the bill. Record the refund in your accounting system.`,
      status: 409,
      details: { creditAmount: financeFixed(total), outstandingAmount: financeFixed(outstanding) },
    });
  return issues;
}

// The payable after a credit is approved: lower outstanding, more credit,
// and the status those amounts give (approved, partly or fully settled).
function payableAfterCredit(payable, memo) {
  const amounts = {
    originalAmount: payable.originalAmount,
    approvedCreditAmount: financeFixed(
      financeUnits(payable.approvedCreditAmount) + financeUnits(memo.totalAmount),
    ),
    outstandingAmount: financeFixed(
      financeUnits(payable.outstandingAmount) - financeUnits(memo.totalAmount),
    ),
  };
  return {
    approvedCreditAmount: amounts.approvedCreditAmount,
    outstandingAmount: amounts.outstandingAmount,
    status: derivePayableSettlementStatus(amounts),
  };
}

function creditCancelIssues(memo, version, reason) {
  const issues = [];
  if (memo.status !== "draft")
    issues.push({
      code: "SUPPLIER_CREDIT_STATUS_INVALID",
      message: "Only a draft supplier credit memo can be cancelled.",
      status: 409,
    });
  if (memo.version !== version)
    issues.push({
      code: "FINANCE_VERSION_CONFLICT",
      message: "Supplier credit memo changed concurrently.",
      status: 409,
    });
  if (!text(reason))
    issues.push({
      code: "SUPPLIER_CREDIT_CANCEL_REASON_REQUIRED",
      message: "Enter why the credit memo is cancelled.",
      status: 422,
    });
  return issues;
}

// Duplicate supplier invoice flags (plan item C1, supplier-invoice-duplicates.mjs).
// An open flag asks the approver to dismiss it with a reason, or to cancel the
// bill, before approval; nothing is held on its own and payments are not
// touched. duplicateReviewIssues lists what approval waits for.
const DUPLICATE_REASON_MAX = 500;

const duplicateFlagNotFound = () => ({
  code: "DUPLICATE_FLAG_NOT_FOUND",
  message: "This supplier invoice has no open duplicate flag of that kind against that invoice. Reload the supplier invoice to see its current flags.",
  status: 409,
});

const duplicateFlagChanged = () => ({
  code: "DUPLICATE_FLAG_CHANGED",
  message: "The other supplier invoice changed after this flag was shown. Reload the supplier invoice and review the flag again.",
  status: 409,
});

function dismissDuplicateIssues(invoice, version, input) {
  const issues = [];
  if (isDuplicateReviewClosed(invoice.status))
    issues.push({
      code: "SUPPLIER_INVOICE_STATUS_INVALID",
      message: "Duplicate flags are dismissed before approval; this supplier invoice is already approved, held or cancelled.",
      status: 409,
    });
  if (invoice.version !== version)
    issues.push({
      code: "FINANCE_VERSION_CONFLICT",
      message: "Supplier invoice changed concurrently.",
      status: 409,
    });
  if (!DUPLICATE_KINDS.includes(text(input.kind)) || !text(input.otherInvoiceId))
    issues.push({
      code: "FINANCE_VALIDATION_FAILED",
      message: "Name the flag to dismiss: the other supplier invoice and the kind (likely or possible).",
      status: 422,
    });
  const reason = text(input.reason);
  if (!reason)
    issues.push({
      code: "DUPLICATE_DISMISS_REASON_REQUIRED",
      message: "Enter why this supplier invoice is not a duplicate.",
      status: 422,
    });
  else if (reason.length > DUPLICATE_REASON_MAX)
    issues.push({
      code: "DUPLICATE_DISMISS_REASON_TOO_LONG",
      message: `Keep the reason to ${DUPLICATE_REASON_MAX} characters.`,
      status: 422,
    });
  return issues;
}

export function createOperationalFinanceCommandService({
  prisma,
  env = process.env,
  idFactory = randomUUID,
  now = () => new Date(),
} = {}) {
  if (!prisma) throw new Error("prisma is required");

  async function execute(
    commandType,
    input,
    context,
    payload,
    work,
    { retries = 0, retried = 0 } = {},
  ) {
    assertEnabled(env);
    const identity = assertIdentity(context);
    const idempotencyKey = required(
      input.idempotencyKey,
      "idempotencyKey",
      "IDEMPOTENCY_KEY_REQUIRED",
    );
    const requestHash = operationalFinanceRequestHash(payload);
    const where = executionWhere(
      identity.tenantId,
      commandType,
      idempotencyKey,
    );
    const outside = replay(
      await prisma.businessCommandExecution.findUnique({ where }),
      requestHash,
    );
    if (outside) return outside;
    try {
      return await prisma.$transaction(
        async (tx) => {
          const actor = await resolveProvisionedActor(tx, identity);
          assertAuthorized({ actor, permission: commandPermission(commandType), tenantId: actor.tenantId });
          const inside = replay(
            await tx.businessCommandExecution.findUnique({ where }),
            requestHash,
          );
          if (inside) return inside;
          const execution = await tx.businessCommandExecution.create({
            data: {
              id: idFactory(),
              tenantId: actor.tenantId,
              commandType,
              idempotencyKey,
              requestHash,
              status: "pending",
            },
          });
          const result = await work(tx, actor, payload, {
            commandType,
            idempotencyKey,
          });
          await tx.businessCommandExecution.update({
            where: { id: execution.id },
            data: {
              status: "completed",
              entityType: result.entityType,
              entityId: result.entityId,
              resultPayload: result,
              completedAt: now(),
            },
          });
          return { ...result, idempotentReplay: false };
        },
        { isolationLevel: "Serializable", maxWait: 10_000, timeout: 30_000 },
      );
    } catch (error) {
      if (retried < retries && isRetryableConflict(error)) {
        await retryPause(retried);
        return execute(commandType, input, context, payload, work, {
          retries,
          retried: retried + 1,
        });
      }
      if (error instanceof OperationalFinanceError) throw error;
      if (isSupplierInvoiceNumberConflict(error))
        fail(
          "SUPPLIER_INVOICE_NUMBER_DUPLICATE",
          `Invoice number ${payload.invoiceNumber} is already recorded for this supplier.`,
          409,
          { invoiceNumber: payload.invoiceNumber },
        );
      if (isSupplierCreditMemoNumberConflict(error)) {
        const duplicate = supplierCreditMemoNumberDuplicate(payload.creditMemoNumber);
        fail(duplicate.code, duplicate.message, duplicate.status, duplicate.details);
      }
      if (error?.code === "P2002")
        fail(
          "FINANCE_UNIQUE_CONFLICT",
          "A finance document with the same governed identifier already exists.",
          409,
        );
      if (isConcurrency(error))
        fail(
          "FINANCE_CONCURRENCY_CONFLICT",
          "Operational finance facts changed concurrently. Reload and retry.",
          409,
        );
      throw error;
    }
  }

  const amountsVisible = (actor) =>
    can({ actor, permission: "finance.amounts.read", tenantId: actor.tenantId });

  async function duplicateChecks(db, tenantId, invoice) {
    const timezone = await workspaceTimezone(db, tenantId);
    return loadDuplicateChecks(db, { tenantId, invoice, timezone });
  }

  // The open flags this approver can see, and the one they name if it still
  // holds. A same-amount flag is only dismissed by someone who can see the
  // amounts.
  const visibleOpenFlags = (checks, actor) =>
    checks.openFlags.filter((entry) => entry.kind !== "possible" || amountsVisible(actor));
  const openFlagNamed = (checks, actor, otherInvoiceId, kind) =>
    visibleOpenFlags(checks, actor).find(
      (entry) => entry.otherInvoiceId === otherInvoiceId && entry.kind === kind,
    );

  async function previewSupplierInvoice(input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_invoice.create", tenantId: actor.tenantId });
    return buildSupplierInvoicePlan({
      prisma,
      tenantId: actor.tenantId,
      input: normalizedInvoiceInput(input),
      countCommittedOnly: true,
    });
  }

  async function createSupplierInvoice(input, context) {
    const payload = normalizedInvoiceInput(input);
    return execute(
      "create_supplier_invoice",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        const plan = enforce(
          await buildSupplierInvoicePlan({
            prisma: tx,
            tenantId: actor.tenantId,
            input: normalized,
            countCommittedOnly: true,
          }),
        );
        const invoice = await tx.supplierInvoice.create({
          data: {
            id: idFactory(),
            tenantId: actor.tenantId,
            invoiceNumber: plan.invoice.invoiceNumber,
            supplierId: plan.source.supplier.id,
            supplierName: plan.source.supplier.name,
            supplierSnapshot: plan.source.supplier,
            relatedPoId: plan.source.purchaseOrderId,
            relatedGrnId: plan.source.receivingDocumentId,
            invoiceDate: new Date(plan.invoice.invoiceDate),
            dueDate: new Date(plan.invoice.dueDate),
            subtotalAmount: plan.invoice.subtotalAmount,
            enteredTaxAmount: plan.invoice.enteredTaxAmount,
            totalAmount: plan.invoice.totalAmount,
            amount: plan.invoice.totalAmount,
            currency: plan.invoice.currency,
            status: "draft",
            matchStatus: "not_matched",
            varianceAmount: "0.0000",
            lines: {
              create: plan.lines.map((line) =>
                supplierInvoiceLineData(line, idFactory),
              ),
            },
          },
          include: { lines: true },
        });
        const result = invoiceResult(invoice);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_created",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: plan.waitingForReceipt
              ? "Supplier invoice draft recorded against its purchase order; it waits for the receipt before matching."
              : "Supplier invoice draft created from authoritative PO and receiving facts.",
            ...command,
            before: null,
            after: result.invoice,
            evidence: {
              purchaseOrderId: plan.source.purchaseOrderId,
              receivingDocumentId: plan.source.receivingDocumentId,
              lineIds: plan.lines.map((line) => line.receivingLineId),
            },
          }),
        });
        return result;
      },
    );
  }

  async function reviseSupplierInvoice(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      ...normalizedInvoiceInput(input),
    };
    return execute(
      "revise_supplier_invoice",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierInvoice",
          actor.tenantId,
          normalized.invoiceId,
          "SUPPLIER_INVOICE_NOT_FOUND",
        );
        const current = await tx.supplierInvoice.findUnique({
          where: { id: normalized.invoiceId },
          include: { lines: true },
        });
        if (current.status !== "draft")
          fail(
            "SUPPLIER_INVOICE_FROZEN",
            "Only a draft supplier invoice can be revised.",
            409,
          );
        if (current.version !== normalized.expectedVersion)
          fail(
            "FINANCE_VERSION_CONFLICT",
            "Supplier invoice changed concurrently.",
            409,
          );
        const plan = enforce(
          await buildSupplierInvoicePlan({
            prisma: tx,
            tenantId: actor.tenantId,
            currentInvoiceId: current.id,
            input: normalized,
            countCommittedOnly: true,
          }),
        );
        await tx.supplierInvoiceLine.deleteMany({
          where: { supplierInvoiceId: current.id },
        });
        const invoice = await tx.supplierInvoice.update({
          where: { id: current.id },
          data: {
            invoiceNumber: plan.invoice.invoiceNumber,
            supplierId: plan.source.supplier.id,
            supplierName: plan.source.supplier.name,
            supplierSnapshot: plan.source.supplier,
            relatedPoId: plan.source.purchaseOrderId,
            relatedGrnId: plan.source.receivingDocumentId,
            invoiceDate: new Date(plan.invoice.invoiceDate),
            dueDate: new Date(plan.invoice.dueDate),
            subtotalAmount: plan.invoice.subtotalAmount,
            enteredTaxAmount: plan.invoice.enteredTaxAmount,
            totalAmount: plan.invoice.totalAmount,
            amount: plan.invoice.totalAmount,
            currency: plan.invoice.currency,
            version: { increment: 1 },
            lines: {
              create: plan.lines.map((line) =>
                supplierInvoiceLineData(line, idFactory),
              ),
            },
          },
          include: { lines: true },
        });
        const result = invoiceResult(invoice);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_revised",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Supplier invoice draft revised.",
            ...command,
            before: invoiceResult(current).invoice,
            after: result.invoice,
            evidence: {
              purchaseOrderId: plan.source.purchaseOrderId,
              receivingDocumentId: plan.source.receivingDocumentId,
            },
          }),
        });
        return result;
      },
    );
  }

  async function invoiceInput(tx, invoice) {
    const lines = invoice.lines || (await tx.supplierInvoiceLine.findMany({
      where: { supplierInvoiceId: invoice.id },
      orderBy: { lineNumber: "asc" },
    }));
    return {
      invoiceNumber: invoice.invoiceNumber,
      supplierId: invoice.supplierId,
      currency: invoice.currency,
      invoiceDate: invoice.invoiceDate?.toISOString(),
      dueDate: invoice.dueDate?.toISOString(),
      totalAmount: String(invoice.totalAmount ?? invoice.amount),
      lines: lines.map((line) => ({
        purchaseOrderLineId: line.purchaseOrderLineId,
        receivingLineId: line.receivingLineId,
        quantity: String(line.quantity),
        unitPrice: String(line.unitPrice),
        lineAmount: String(line.lineAmount ?? line.amount),
        enteredTaxAmount: String(line.enteredTaxAmount || "0"),
      })),
    };
  }

  async function previewSubmitSupplierInvoice(invoiceId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_invoice.submit", tenantId: actor.tenantId });
    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, tenantId: actor.tenantId },
      include: { lines: true },
    });
    if (!invoice)
      fail("SUPPLIER_INVOICE_NOT_FOUND", "Supplier invoice was not found.", 404);
    const plan = await buildSupplierInvoicePlan({
      prisma,
      tenantId: actor.tenantId,
      currentInvoiceId: invoice.id,
      input: await invoiceInput(prisma, invoice),
      countCommittedOnly: false,
    });
    const version = expectedVersion(input.expectedVersion);
    const blockingIssues = [...plan.blockingIssues];
    if (invoice.status !== "draft")
      blockingIssues.push({
        code: "SUPPLIER_INVOICE_STATUS_INVALID",
        message: "Only a draft supplier invoice can be submitted.",
        status: 409,
      });
    if (invoice.version !== version)
      blockingIssues.push({
        code: "FINANCE_VERSION_CONFLICT",
        message: "Supplier invoice changed concurrently.",
        status: 409,
      });
    return {
      ...plan,
      operation: "submit_supplier_invoice",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      expectedVersion: version,
      currentStatus: invoice.status,
      nextStatus: "submitted",
    };
  }

  async function submitSupplierInvoice(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
    };
    return execute(
      "submit_supplier_invoice",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierInvoice",
          actor.tenantId,
          normalized.invoiceId,
          "SUPPLIER_INVOICE_NOT_FOUND",
        );
        const current = await tx.supplierInvoice.findUnique({
          where: { id: normalized.invoiceId },
          include: { lines: true },
        });
        if (current.status !== "draft")
          fail(
            "SUPPLIER_INVOICE_STATUS_INVALID",
            "Only a draft supplier invoice can be submitted.",
            409,
          );
        if (current.version !== normalized.expectedVersion)
          fail(
            "FINANCE_VERSION_CONFLICT",
            "Supplier invoice changed concurrently.",
            409,
          );
        await lockChildRows(
          tx,
          "ReceivingLine",
          current.lines.map((line) => line.receivingLineId),
        );
        await lockChildRows(
          tx,
          "PurchaseOrderLine",
          current.lines.map((line) => line.purchaseOrderLineId),
        );
        enforce(
          await buildSupplierInvoicePlan({
            prisma: tx,
            tenantId: actor.tenantId,
            currentInvoiceId: current.id,
            input: await invoiceInput(tx, current),
            countCommittedOnly: false,
          }),
        );
        const invoice = await tx.supplierInvoice.update({
          where: { id: current.id },
          data: {
            status: "submitted",
            submittedAt: now(),
            submittedById: actor.user.id,
            version: { increment: 1 },
          },
        });
        const result = invoiceResult(invoice);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_submitted",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Supplier invoice submitted for three-way matching.",
            ...command,
            before: invoiceResult(current).invoice,
            after: result.invoice,
            evidence: {
              purchaseOrderId: current.relatedPoId,
              receivingDocumentId: current.relatedGrnId,
            },
          }),
        });
        return result;
      },
    );
  }

  // Cancelling takes an invoice out of matching and payment: it is kept on
  // record with its reason, releases the receipt it held (a cancelled
  // invoice is not a receipt-holding status), and resolves its open match
  // exceptions; rejected ones keep the reviewer's decision. An approved
  // invoice already has a payable obligation and is not cancelled here.
  const CANCELLABLE_INVOICE_STATUSES = ["draft", "submitted", "matched", "exception"];
  function cancelIssues(invoice, version, reason) {
    const issues = [];
    if (!CANCELLABLE_INVOICE_STATUSES.includes(invoice.status))
      issues.push({
        code: "SUPPLIER_INVOICE_STATUS_INVALID",
        message: "Only a draft, submitted, matched or exception invoice can be cancelled.",
        status: 409,
      });
    if (invoice.version !== version)
      issues.push({
        code: "FINANCE_VERSION_CONFLICT",
        message: "Supplier invoice changed concurrently.",
        status: 409,
      });
    if (!text(reason))
      issues.push({
        code: "SUPPLIER_INVOICE_CANCEL_REASON_REQUIRED",
        message: "Enter why the invoice is cancelled.",
        status: 422,
      });
    return issues;
  }

  async function previewCancelSupplierInvoice(invoiceId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_invoice.revise", tenantId: actor.tenantId });
    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, tenantId: actor.tenantId },
    });
    if (!invoice)
      fail("SUPPLIER_INVOICE_NOT_FOUND", "Supplier invoice was not found.", 404);
    const version = expectedVersion(input.expectedVersion);
    const blockingIssues = [
      ...cancelIssues(invoice, version, input.reason),
      ...(await billCreditIssues(prisma, invoice.id)),
    ];
    const exceptions = await prisma.financeMatchException.count({
      where: { supplierInvoiceId: invoice.id, status: "open" },
    });
    return {
      operation: "cancel_supplier_invoice",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      expectedVersion: version,
      currentStatus: invoice.status,
      nextStatus: "cancelled",
      releasesReceipt: Boolean(invoice.relatedGrnId) && invoice.status !== "draft",
      closesMatchExceptions: exceptions,
      factsToCreate: { payableObligations: 0, payments: 0, journalEntries: 0 },
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  async function cancelSupplierInvoice(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      reason: text(input.reason),
    };
    return execute(
      "cancel_supplier_invoice",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierInvoice",
          actor.tenantId,
          normalized.invoiceId,
          "SUPPLIER_INVOICE_NOT_FOUND",
        );
        const current = await tx.supplierInvoice.findUnique({
          where: { id: normalized.invoiceId },
        });
        const issues = [
          ...cancelIssues(current, normalized.expectedVersion, normalized.reason),
          ...(await billCreditIssues(tx, current.id)),
        ];
        if (issues.length) fail(issues[0].code, issues[0].message, issues[0].status, issues[0].details);
        // FinanceMatchException.status allows open, approved, rejected and
        // resolved: an open exception is resolved by the cancellation.
        const closed = await tx.financeMatchException.updateMany({
          where: { supplierInvoiceId: current.id, status: "open" },
          data: {
            status: "resolved",
            resolution: `Invoice cancelled: ${normalized.reason}`.slice(0, 500),
            resolvedAt: now(),
            resolvedById: actor.user.id,
            version: { increment: 1 },
          },
        });
        const invoice = await tx.supplierInvoice.update({
          where: { id: current.id },
          data: {
            status: "cancelled",
            cancelledAt: now(),
            cancelledById: actor.user.id,
            cancellationReason: normalized.reason,
            version: { increment: 1 },
          },
        });
        const result = invoiceResult(invoice);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_cancelled",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Supplier invoice cancelled; its receipt is released for a corrected invoice.",
            ...command,
            before: invoiceResult(current).invoice,
            after: result.invoice,
            evidence: {
              reason: normalized.reason,
              closedMatchExceptions: closed.count,
              purchaseOrderId: current.relatedPoId,
              receivingDocumentId: current.relatedGrnId,
            },
          }),
        });
        return result;
      },
    );
  }

  // A bill recorded before the goods arrived is linked to its receipt once
  // the warehouse posts it. Each bill line takes the receipt line of the same
  // purchase-order line; quantities and prices stay as billed. A receipt that
  // covers less than the bill is allowed: the three-way match shows the
  // difference as a quantity exception, which is what the match is for.
  async function buildLinkReceiptPlan(db, tenantId, invoice, receivingDocumentId, version) {
    const blockingIssues = [];
    const warnings = [];
    const add = (code, message, status = 409) => blockingIssues.push({ code, message, status });
    if (invoice.version !== version) add("FINANCE_VERSION_CONFLICT", "Supplier invoice changed concurrently.");
    if (!["draft", "submitted"].includes(invoice.status))
      add("SUPPLIER_INVOICE_STATUS_INVALID", "Only a draft or submitted supplier invoice can be linked to its receipt.");
    else if (!awaitingReceipt(invoice))
      add("SUPPLIER_INVOICE_RECEIPT_ALREADY_LINKED", "This supplier invoice already names its receipt.");
    const receipt = receivingDocumentId
      ? await db.receivingDocument.findFirst({
          where: { id: receivingDocumentId, tenantId },
          include: { lines: true },
        })
      : null;
    if (!receipt) {
      add("RECEIVING_DOCUMENT_NOT_FOUND", "Choose a posted receipt of this purchase order.", 404);
      return { operation: "link_supplier_invoice_receipt", allowed: false, blockingIssues, warnings, lines: [], paymentExecution: false, ledgerMutation: false };
    }
    if (receipt.postingStatus !== "posted" || receipt.reversedAt)
      add("SUPPLIER_INVOICE_RECEIPT_NOT_POSTED", `Receipt ${receipt.documentNumber || receipt.id} is not posted or was reversed.`);
    if (receipt.poId !== invoice.relatedPoId)
      add("SUPPLIER_INVOICE_RECEIPT_OTHER_PO", `Receipt ${receipt.documentNumber || receipt.id} belongs to another purchase order.`);
    if (receipt.supplierId && receipt.supplierId !== invoice.supplierId)
      add("SUPPLIER_INVOICE_SOURCE_INVALID", "The receipt is from another supplier.");
    if (receipt.currency && receipt.currency !== invoice.currency)
      add("FINANCE_CURRENCY_MISMATCH", "The receipt currency does not match the supplier invoice currency.");
    const receiptLineIds = receipt.lines.map((line) => line.id);
    const billedRows = await lessReleasedGoods({ prisma: db, tenantId, sourceDocumentType: "ReceivingDocument", lines: receiptLineIds.length
      ? await db.supplierInvoiceLine.findMany({
          where: {
            receivingLineId: { in: receiptLineIds },
            supplierInvoiceId: { not: invoice.id },
            supplierInvoice: { tenantId, status: { in: [...RECEIPT_HOLDING_SUPPLIER_INVOICE_STATUSES] } },
          },
          select: { id: true, receivingLineId: true, quantity: true },
        })
      : [] });
    const billed = new Map();
    for (const row of billedRows)
      billed.set(row.receivingLineId, (billed.get(row.receivingLineId) || 0n) + financeUnits(row.quantity || 0));
    const lines = [];
    for (const line of invoice.lines) {
      const candidates = receipt.lines.filter(
        (entry) => entry.purchaseOrderLineId === line.purchaseOrderLineId && entry.itemId === line.itemId && entry.sku === line.sku,
      );
      if (!candidates.length) {
        add("SUPPLIER_INVOICE_RECEIPT_LINE_MISSING", `Receipt ${receipt.documentNumber || receipt.id} has no goods for line ${line.lineNumber} (${line.sku}). Wait for the receipt that does.`);
        continue;
      }
      if (candidates.length > 1) {
        add("SUPPLIER_INVOICE_RECEIPT_LINE_AMBIGUOUS", `Receipt ${receipt.documentNumber || receipt.id} splits line ${line.lineNumber} (${line.sku}) over several receipt lines; record this supplier invoice again from the receipt instead.`);
        continue;
      }
      const [match] = candidates;
      // A receipt line that accepted nothing was a delivery rejected in full
      // (design audit L1-14): there is nothing to bill against, and a bill
      // linked to it could not move to the replacement delivery. Refused.
      if (financeUnits(match.acceptedQty || 0) <= 0n) {
        add("SUPPLIER_INVOICE_RECEIPT_LINE_REJECTED", `Receipt ${receipt.documentNumber || receipt.id} accepted none of line ${line.lineNumber} (${line.sku}): that delivery was rejected in full. Link this supplier invoice to the replacement delivery.`);
        continue;
      }
      const available = financeUnits(match.acceptedQty || 0) - (billed.get(match.id) || 0n);
      const quantity = financeUnits(line.quantity || 0);
      if (quantity > available)
        warnings.push({
          code: "SUPPLIER_INVOICE_RECEIPT_SHORT",
          message: `Line ${line.lineNumber} (${line.sku}) invoices ${financeFixed(quantity)} but the receipt has ${financeFixed(available > 0n ? available : 0n)} left to invoice; the three-way match will show the difference.`,
        });
      lines.push({
        supplierInvoiceLineId: line.id,
        lineNumber: line.lineNumber,
        sku: line.sku,
        receivingLineId: match.id,
        billedQuantity: financeFixed(quantity),
        availableQuantity: financeFixed(available > 0n ? available : 0n),
      });
    }
    return {
      operation: "link_supplier_invoice_receipt",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      warnings,
      receipt: { id: receipt.id, documentNumber: receipt.documentNumber },
      lines,
      expectedVersion: version,
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  async function previewLinkReceipt(invoiceId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_invoice.revise", tenantId: actor.tenantId });
    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, tenantId: actor.tenantId },
      include: { lines: { orderBy: { lineNumber: "asc" } } },
    });
    if (!invoice)
      fail("SUPPLIER_INVOICE_NOT_FOUND", "Supplier invoice was not found.", 404);
    return buildLinkReceiptPlan(prisma, actor.tenantId, invoice, text(input.receivingDocumentId), expectedVersion(input.expectedVersion));
  }

  async function linkReceipt(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      receivingDocumentId: text(input.receivingDocumentId),
    };
    return execute(
      "link_supplier_invoice_receipt",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierInvoice",
          actor.tenantId,
          normalized.invoiceId,
          "SUPPLIER_INVOICE_NOT_FOUND",
        );
        const current = await tx.supplierInvoice.findUnique({
          where: { id: normalized.invoiceId },
          include: { lines: { orderBy: { lineNumber: "asc" } } },
        });
        const receiptLines = await tx.receivingLine.findMany({
          where: { receivingDocumentId: normalized.receivingDocumentId },
          select: { id: true },
        });
        await lockChildRows(tx, "ReceivingLine", receiptLines.map((line) => line.id));
        const plan = await buildLinkReceiptPlan(tx, actor.tenantId, current, normalized.receivingDocumentId, normalized.expectedVersion);
        enforce(plan);
        for (const line of plan.lines)
          await tx.supplierInvoiceLine.update({
            where: { id: line.supplierInvoiceLineId },
            data: { receivingLineId: line.receivingLineId, version: { increment: 1 } },
          });
        const invoice = await tx.supplierInvoice.update({
          where: { id: current.id },
          data: { relatedGrnId: plan.receipt.id, version: { increment: 1 } },
        });
        const result = { ...invoiceResult(invoice), receipt: plan.receipt, warnings: plan.warnings };
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_receipt_linked",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Supplier invoice recorded before the goods arrived is now linked to its posted receipt.",
            ...command,
            before: invoiceResult(current).invoice,
            after: result.invoice,
            evidence: {
              purchaseOrderId: current.relatedPoId,
              receivingDocumentId: plan.receipt.id,
              lines: plan.lines,
              warnings: plan.warnings,
            },
          }),
        });
        return result;
      },
    );
  }

  async function previewMatchSupplierInvoice(invoiceId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.three_way_match.execute", tenantId: actor.tenantId });
    const plan = await buildSupplierMatchPlan({
      prisma,
      tenantId: actor.tenantId,
      invoiceId,
    });
    const version = expectedVersion(input.expectedVersion);
    const blockingIssues = [...plan.blockingIssues];
    if (plan.invoice && plan.invoice.version !== version)
      blockingIssues.push({
        code: "FINANCE_VERSION_CONFLICT",
        message: "Supplier invoice changed concurrently.",
        status: 409,
      });
    return {
      ...plan,
      allowed: blockingIssues.length === 0,
      blockingIssues,
      expectedVersion: version,
    };
  }

  async function matchSupplierInvoice(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      matchNumber: text(input.matchNumber),
    };
    return execute(
      "match_supplier_invoice",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierInvoice",
          actor.tenantId,
          normalized.invoiceId,
          "SUPPLIER_INVOICE_NOT_FOUND",
        );
        const current = await tx.supplierInvoice.findUnique({
          where: { id: normalized.invoiceId },
          include: { lines: true },
        });
        if (!["submitted", "exception"].includes(current.status))
          fail(
            "SUPPLIER_INVOICE_STATUS_INVALID",
            "Only a submitted supplier invoice, or one the match held, can start a match run.",
            409,
          );
        if (current.version !== normalized.expectedVersion)
          fail(
            "FINANCE_VERSION_CONFLICT",
            "Supplier invoice changed concurrently.",
            409,
          );
        await lockChildRows(
          tx,
          "ReceivingLine",
          current.lines.map((line) => line.receivingLineId),
        );
        await lockChildRows(
          tx,
          "PurchaseOrderLine",
          current.lines.map((line) => line.purchaseOrderLineId),
        );
        const plan = enforce(
          await buildSupplierMatchPlan({
            prisma: tx,
            tenantId: actor.tenantId,
            invoiceId: current.id,
          }),
        );
        // Matched again (design audit L2-04): the earlier runs are replaced.
        // Their differences still open or rejected are resolved as superseded,
        // with the new run named; accepted ones stay as they were decided.
        const earlierRuns = plan.rematch
          ? await tx.threeWayMatch.findMany({
              where: { tenantId: actor.tenantId, invoiceId: current.id, status: { not: "superseded" } },
              select: { id: true, matchNumber: true },
            })
          : [];
        const matchId = idFactory();
        const match = await tx.threeWayMatch.create({
          data: {
            id: matchId,
            tenantId: actor.tenantId,
            matchNumber:
              normalized.matchNumber ||
              `MATCH-${current.invoiceNumber}-${current.version + 1}`,
            poId: current.relatedPoId,
            grnId: current.relatedGrnId,
            invoiceId: current.id,
            supplierId: current.supplierId,
            supplierName: current.supplierName,
            poAmount: plan.totals.purchaseOrder,
            invoiceAmount: plan.totals.invoice,
            varianceAmount: plan.totals.variance,
            currency: current.currency,
            status: plan.resultStatus,
            blockingReason: plan.exceptions.length
              ? `${plan.exceptions.length} line-level match exception(s)`
              : null,
            matchedAt: now(),
            matchedById: actor.user.id,
            // The rule and tolerances this match used, kept with it.
            metadata: {
              rule: plan.rule,
              tolerances: plan.tolerances,
              ...(earlierRuns.length ? { supersedes: earlierRuns.map((run) => run.id) } : {}),
            },
            lines: {
              create: plan.lines.map((line) => ({
                id: idFactory(),
                ...line,
              })),
            },
          },
          include: { lines: true },
        });
        let superseded = 0;
        if (earlierRuns.length) {
          const earlierIds = earlierRuns.map((run) => run.id);
          superseded = (await tx.financeMatchException.updateMany({
            where: { matchId: { in: earlierIds }, status: { in: ["open", "rejected"] } },
            data: {
              status: "resolved",
              resolution: `Superseded by match ${match.matchNumber}.`,
              resolvedAt: now(),
              resolvedById: actor.user.id,
              version: { increment: 1 },
            },
          })).count;
          await tx.threeWayMatch.updateMany({
            where: { id: { in: earlierIds } },
            data: { status: "superseded", version: { increment: 1 } },
          });
        }
        const matchLineByInvoiceLine = new Map(
          match.lines.map((line) => [line.supplierInvoiceLineId, line.id]),
        );
        for (const exception of plan.exceptions)
          await tx.financeMatchException.create({
            data: {
              id: idFactory(),
              tenantId: actor.tenantId,
              matchId: match.id,
              matchLineId: matchLineByInvoiceLine.get(
                exception.supplierInvoiceLineId,
              ),
              supplierInvoiceId: current.id,
              exceptionType: exception.exceptionType,
              status: "open",
              expectedValue: exception.expectedValue,
              actualValue: exception.actualValue,
              varianceValue: exception.varianceValue,
              currency: exception.currency,
            },
          });
        const invoice = await tx.supplierInvoice.update({
          where: { id: current.id },
          data: {
            status: plan.resultStatus,
            matchStatus: plan.resultStatus,
            varianceAmount: plan.totals.variance,
            version: { increment: 1 },
          },
        });
        const result = {
          ...invoiceResult(invoice),
          match: {
            id: match.id,
            matchNumber: match.matchNumber,
            status: match.status,
            lineCount: match.lines.length,
            exceptionCount: plan.exceptions.length,
          },
          reconciliation: plan.lines.map((line) => ({
            supplierInvoiceLineId: line.supplierInvoiceLineId,
            purchaseOrderLineId: line.purchaseOrderLineId,
            receivingLineId: line.receivingLineId,
            status: line.status,
            quantityVariance: line.quantityVariance,
            priceVariance: line.priceVariance,
            amountVariance: line.amountVariance,
          })),
        };
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_matched",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: earlierRuns.length
              ? "Supplier invoice matched again line by line; the earlier match is superseded."
              : "Supplier invoice three-way match completed line by line.",
            ...command,
            before: invoiceResult(current).invoice,
            after: result.invoice,
            evidence: {
              matchId: match.id,
              purchaseOrderId: current.relatedPoId,
              receivingDocumentId: current.relatedGrnId,
              exceptionIds: [],
              rule: plan.rule,
              ...(earlierRuns.length
                ? { supersededMatchIds: earlierRuns.map((run) => run.id), supersededExceptions: superseded }
                : {}),
            },
          }),
        });
        return result;
      },
    );
  }

  async function reviewMatchException(exceptionId, input, context) {
    if (!text(input.resolution))
      fail(
        MATCH_EXCEPTION_RESOLUTION_REQUIRED,
        MATCH_EXCEPTION_RESOLUTION_MESSAGE,
        422,
      );
    const payload = {
      exceptionId: required(exceptionId, "exceptionId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      decision: required(input.decision, "decision"),
      resolution: text(input.resolution),
    };
    return execute(
      "review_match_exception",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "FinanceMatchException",
          actor.tenantId,
          normalized.exceptionId,
          "MATCH_EXCEPTION_NOT_FOUND",
        );
        const current = await tx.financeMatchException.findUnique({
          where: { id: normalized.exceptionId },
        });
        if (current.status !== "open")
          fail(
            "MATCH_EXCEPTION_STATUS_INVALID",
            "Only an open match exception can be reviewed.",
            409,
          );
        if (current.version !== normalized.expectedVersion)
          fail(
            "FINANCE_VERSION_CONFLICT",
            "Match exception changed concurrently.",
            409,
          );
        if (!MATCH_EXCEPTION_DECISIONS.includes(normalized.decision))
          fail(
            "MATCH_EXCEPTION_DECISION_INVALID",
            "Decision must be approved, rejected or accept_received.",
            422,
          );
        // The match row is locked first, so two reviews of the same match
        // run one after the other and the second sees the first's decision.
        await lockTenantRow(
          tx,
          "ThreeWayMatch",
          actor.tenantId,
          current.matchId,
          "THREE_WAY_MATCH_NOT_FOUND",
        );
        const matchRun = await tx.threeWayMatch.findUnique({
          where: { id: current.matchId },
          select: { metadata: true },
        });
        const [decisionIssue] = exceptionDecisionIssues(matchRun, current, normalized.decision);
        if (decisionIssue) fail(decisionIssue.code, decisionIssue.message, decisionIssue.status);
        const acceptedAtReceived = normalized.decision === ACCEPT_RECEIVED;
        const exception = await tx.financeMatchException.update({
          where: { id: current.id },
          data: {
            // Accepted at the received quantity is an approval of the
            // difference; the payable leaves out what was not received.
            status: acceptedAtReceived ? "approved" : normalized.decision,
            resolution: normalized.resolution,
            resolvedAt: now(),
            resolvedById: actor.user.id,
            version: { increment: 1 },
            ...(acceptedAtReceived
              ? { metadata: { ...(current.metadata || {}), acceptedAt: RECEIVED_QUANTITY } }
              : {}),
          },
        });
        // Once every exception of the match is approved, the match is no
        // longer an open variance: the match run and the invoice's match
        // status say "variance_approved". The invoice keeps its own status
        // and version; approving it is still its own step.
        const siblings = await tx.financeMatchException.findMany({
          where: { matchId: current.matchId },
          select: { status: true },
        });
        const resolvedStatus = matchStatusAfterReview(
          siblings.map((row) => row.status),
        );
        let matchAfter = null;
        if (resolvedStatus) {
          const match = await tx.threeWayMatch.update({
            where: { id: current.matchId },
            data: { status: resolvedStatus, version: { increment: 1 } },
          });
          matchAfter = { id: match.id, status: match.status };
          await tx.supplierInvoice.updateMany({
            where: {
              id: current.supplierInvoiceId,
              tenantId: actor.tenantId,
              matchStatus: "exception",
            },
            data: { matchStatus: resolvedStatus },
          });
        }
        const result = {
          entityType: "FinanceMatchException",
          entityId: exception.id,
          exception: {
            id: exception.id,
            supplierInvoiceId: exception.supplierInvoiceId,
            status: exception.status,
            resolution: exception.resolution,
            version: exception.version,
            ...(acceptedAtReceived ? { acceptedAt: RECEIVED_QUANTITY } : {}),
          },
          ...(matchAfter ? { match: matchAfter } : {}),
        };
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "match_exception_reviewed",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Line-level supplier invoice match exception reviewed.",
            ...command,
            before: {
              id: current.id,
              status: current.status,
              version: current.version,
            },
            after: result.exception,
            evidence: {
              matchId: current.matchId,
              matchLineId: current.matchLineId,
              supplierInvoiceId: current.supplierInvoiceId,
              ...(matchAfter ? { matchStatus: matchAfter.status } : {}),
            },
          }),
        });
        return result;
      },
    );
  }

  async function previewReviewMatchException(exceptionId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.match_exception.review", tenantId: actor.tenantId });
    const exception = await prisma.financeMatchException.findFirst({
      where: { id: exceptionId, tenantId: actor.tenantId },
    });
    if (!exception)
      fail("MATCH_EXCEPTION_NOT_FOUND", "Match exception was not found.", 404);
    const version = expectedVersion(input.expectedVersion);
    const decision = text(input.decision);
    const blockingIssues = [];
    if (exception.version !== version)
      blockingIssues.push({
        code: "FINANCE_VERSION_CONFLICT",
        message: "Match exception changed concurrently.",
        status: 409,
      });
    if (exception.status !== "open")
      blockingIssues.push({
        code: "MATCH_EXCEPTION_STATUS_INVALID",
        message: "Only an open match exception can be reviewed.",
        status: 409,
      });
    if (!MATCH_EXCEPTION_DECISIONS.includes(decision))
      blockingIssues.push({
        code: "MATCH_EXCEPTION_DECISION_INVALID",
        message: "Decision must be approved, rejected or accept_received.",
        status: 422,
      });
    else {
      const matchRun = await prisma.threeWayMatch.findFirst({
        where: { id: exception.matchId, tenantId: actor.tenantId },
        select: { metadata: true },
      });
      blockingIssues.push(...exceptionDecisionIssues(matchRun, exception, decision));
    }
    if (!text(input.resolution))
      blockingIssues.push({
        code: MATCH_EXCEPTION_RESOLUTION_REQUIRED,
        message: MATCH_EXCEPTION_RESOLUTION_MESSAGE,
        status: 422,
      });
    // What the match's status would become: resolved when this decision
    // approves its last open exception.
    const siblings = await prisma.financeMatchException.findMany({
      where: { matchId: exception.matchId },
      select: { id: true, status: true },
    });
    const statusAfter = decision === ACCEPT_RECEIVED ? "approved" : decision;
    const matchStatus = blockingIssues.length
      ? null
      : matchStatusAfterReview(
          siblings.map((row) => (row.id === exception.id ? statusAfter : row.status)),
        );
    return {
      operation: "review_match_exception",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      before: {
        id: exception.id,
        status: exception.status,
        version: exception.version,
      },
      after: {
        status: statusAfter,
        version: exception.version + 1,
        ...(decision === ACCEPT_RECEIVED ? { acceptedAt: RECEIVED_QUANTITY } : {}),
        ...(matchStatus ? { matchStatus } : {}),
      },
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  async function previewApproveSupplierInvoice(invoiceId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_invoice.approve", tenantId: actor.tenantId });
    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, tenantId: actor.tenantId },
    });
    if (!invoice)
      fail("SUPPLIER_INVOICE_NOT_FOUND", "Supplier invoice was not found.", 404);
    const [openOrRejected, existingPayable] = await Promise.all([
      prisma.financeMatchException.count({
        where: {
          supplierInvoiceId: invoice.id,
          status: { in: ["open", "rejected"] },
        },
      }),
      prisma.payableObligation.findUnique({
        where: { supplierInvoiceId: invoice.id },
      }),
    ]);
    const version = expectedVersion(input.expectedVersion);
    const blockingIssues = [];
    if (invoice.version !== version)
      blockingIssues.push({
        code: "FINANCE_VERSION_CONFLICT",
        message: "Supplier invoice changed concurrently.",
        status: 409,
      });
    if (!["matched", "exception"].includes(invoice.status))
      blockingIssues.push({
        code: "SUPPLIER_INVOICE_STATUS_INVALID",
        message: "Only a matched invoice can be approved.",
        status: 409,
      });
    if (openOrRejected)
      blockingIssues.push({
        code: "MATCH_EXCEPTION_REVIEW_REQUIRED",
        message:
          "Every line-level match exception must be approved before invoice approval.",
        status: 409,
      });
    // A payable whose approval was reversed is opened again, under its number.
    const reopened = existingPayable?.status === "cancelled" ? existingPayable : null;
    if (existingPayable && !reopened)
      blockingIssues.push({
        code: "PAYABLE_OBLIGATION_ALREADY_EXISTS",
        message: "This supplier invoice already has a payable obligation.",
        status: 409,
      });
    // The approval would be refused as a self-approval (design audit C4).
    const selfApproval = await selfApprovalCheck(prisma, {
      tenantId: actor.tenantId,
      actorId: actor.user.id,
      authorIds: approvalAuthorIds("supplier_invoice", invoice),
      permissionCode: "finance.supplier_invoice.approve",
    });
    if (selfApproval.blocked) blockingIssues.push(selfApprovalRefusal("supplier invoice"));
    const { openFlags } = await duplicateChecks(prisma, actor.tenantId, invoice);
    blockingIssues.push(...duplicateReviewIssues(openFlags, amountsVisible(actor)));
    const typedNumber = text(input.obligationNumber);
    if (typedNumber && typedNumber !== reopened?.obligationNumber && (await payableNumberTaken(prisma, actor.tenantId, typedNumber)))
      blockingIssues.push(payableNumberDuplicate(typedNumber));
    const notReceived = await notReceivedPart(prisma, invoice);
    const opening = openingPayable(invoice, await approvedCreditTotal(prisma, invoice.id), notReceived.amount);
    blockingIssues.push(...opening.issues);
    return {
      operation: "approve_supplier_invoice",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      before: invoiceResult(invoice).invoice,
      after: {
        invoiceStatus: "approved",
        payableStatus: opening.status,
        obligationNumber:
          typedNumber || reopened?.obligationNumber || (await nextPayableNumber(prisma, actor.tenantId, invoice)),
        originalAmount: notReceived.lines.length ? opening.originalAmount : String(invoice.totalAmount ?? invoice.amount),
        ...(notReceived.lines.length
          ? { invoiceTotal: String(invoice.totalAmount ?? invoice.amount), notReceivedAmount: financeFixed(notReceived.amount), notReceived: notReceived.lines }
          : {}),
        approvedCreditAmount: opening.approvedCreditAmount,
        outstandingAmount: opening.outstandingAmount,
        currency: invoice.currency,
        dueDate: invoice.dueDate?.toISOString(),
      },
      factsToCreate: {
        payableObligations: 1,
        payments: 0,
        journalEntries: 0,
      },
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  async function approveSupplierInvoice(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      obligationNumber: text(input.obligationNumber),
    };
    return execute(
      "approve_supplier_invoice",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierInvoice",
          actor.tenantId,
          normalized.invoiceId,
          "SUPPLIER_INVOICE_NOT_FOUND",
        );
        const current = await tx.supplierInvoice.findUnique({
          where: { id: normalized.invoiceId },
        });
        if (!["matched", "exception"].includes(current.status))
          fail(
            "SUPPLIER_INVOICE_STATUS_INVALID",
            "Only a matched invoice can be approved.",
            409,
          );
        if (current.version !== normalized.expectedVersion)
          fail(
            "FINANCE_VERSION_CONFLICT",
            "Supplier invoice changed concurrently.",
            409,
          );
        const openOrRejected = await tx.financeMatchException.count({
          where: {
            supplierInvoiceId: current.id,
            status: { in: ["open", "rejected"] },
          },
        });
        if (openOrRejected)
          fail(
            "MATCH_EXCEPTION_REVIEW_REQUIRED",
            "Every line-level match exception must be approved before invoice approval.",
            409,
          );
        // Who submitted the bill does not approve it, unless no one else
        // may; then the audit row says so (design audit C4).
        const selfApproval = await selfApprovalCheck(tx, {
          tenantId: actor.tenantId,
          actorId: actor.user.id,
          authorIds: approvalAuthorIds("supplier_invoice", current),
          permissionCode: "finance.supplier_invoice.approve",
        });
        if (selfApproval.blocked) {
          const refusal = selfApprovalRefusal("supplier invoice");
          fail(refusal.code, refusal.message, refusal.status);
        }
        // Recomputed here, so a bill entered or edited after the preview is
        // seen. Not retryable: the approver has to look at the flag.
        const { openFlags } = await duplicateChecks(tx, actor.tenantId, current);
        const [issue] = duplicateReviewIssues(openFlags, amountsVisible(actor));
        if (issue) fail(issue.code, issue.message, issue.status, issue.details);
        const reopened = await tx.payableObligation.findFirst({
          where: { supplierInvoiceId: current.id, tenantId: actor.tenantId, status: "cancelled" },
        });
        const typedNumber = normalized.obligationNumber;
        if (typedNumber && typedNumber !== reopened?.obligationNumber && (await payableNumberTaken(tx, actor.tenantId, typedNumber))) {
          const duplicate = payableNumberDuplicate(typedNumber);
          fail(duplicate.code, duplicate.message, duplicate.status, duplicate.details);
        }
        const obligationNumber =
          typedNumber || reopened?.obligationNumber || (await nextPayableNumber(tx, actor.tenantId, current));
        // A credit memo approved before the bill: the payable opens at the
        // bill's total less that credit (credit approval locks this bill, so
        // the two cannot pass each other). A quantity difference accepted at
        // the received quantity: the payable leaves out what was not received.
        const notReceived = await notReceivedPart(tx, current);
        const opening = openingPayable(current, await approvedCreditTotal(tx, current.id), notReceived.amount);
        if (opening.issues.length)
          fail(opening.issues[0].code, opening.issues[0].message, opening.issues[0].status);
        const invoice = await tx.supplierInvoice.update({
          where: { id: current.id },
          data: {
            status: "approved",
            approvedAt: now(),
            approvedById: actor.user.id,
            version: { increment: 1 },
          },
        });
        let payable;
        try {
          const receivedQuantityBasis = notReceived.lines.length
            ? {
                invoiceTotal: financeFixed(financeUnits(current.totalAmount ?? current.amount)),
                notReceivedAmount: financeFixed(notReceived.amount),
                lines: notReceived.lines,
              }
            : null;
          const data = {
            obligationNumber,
            originalAmount: notReceived.lines.length ? opening.originalAmount : current.totalAmount ?? current.amount,
            approvedCreditAmount: opening.approvedCreditAmount,
            outstandingAmount: opening.outstandingAmount,
            currency: current.currency,
            dueDate: current.dueDate,
            status: opening.status,
            approvedAt: now(),
            approvedById: actor.user.id,
          };
          if (reopened) {
            const { receivedQuantityBasis: _earlier, ...kept } = reopened.metadata || {};
            payable = await tx.payableObligation.update({
              where: { id: reopened.id },
              data: {
                ...data,
                metadata: { ...kept, ...(receivedQuantityBasis ? { receivedQuantityBasis } : {}) },
                cancelledAt: null,
                cancelledById: null,
                cancellationReason: null,
                version: { increment: 1 },
              },
            });
          } else
            payable = await tx.payableObligation.create({
              data: {
                id: idFactory(),
                tenantId: actor.tenantId,
                supplierInvoiceId: current.id,
                ...data,
                ...(receivedQuantityBasis ? { metadata: { receivedQuantityBasis } } : {}),
              },
            });
        } catch (error) {
          if (!isUniqueConflictOn(error, "PayableObligation", "obligationNumber"))
            throw error;
          // Another approval committed the same number after it was checked
          // above. A typed number is a real duplicate; an assigned one only
          // needs the approval run again to pick the next free number, which
          // execute does by itself up to APPROVAL_RETRIES times before
          // returning this.
          if (typedNumber) {
            const duplicate = payableNumberDuplicate(typedNumber);
            fail(duplicate.code, duplicate.message, duplicate.status, duplicate.details);
          }
          fail(
            "PAYABLE_OBLIGATION_NUMBER_CONFLICT",
            `Payable number ${obligationNumber} was taken by another approval at the same time. Retry the approval to assign the next free number.`,
            409,
            { obligationNumber, retryable: true },
          );
        }
        const result = {
          ...invoiceResult(invoice),
          payable: payableResult(payable).payable,
        };
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_approved",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Supplier invoice approved and payable obligation recorded.",
            ...command,
            before: invoiceResult(current).invoice,
            after: result,
            evidence: {
              payableObligationId: payable.id,
              matchStatus: current.matchStatus,
              approvedCreditAmount: opening.approvedCreditAmount,
              ...(selfApproval.auditFlag ? { selfApproval: selfApproval.auditFlag } : {}),
              ...(notReceived.lines.length
                ? { notReceivedAmount: financeFixed(notReceived.amount), notReceived: notReceived.lines }
                : {}),
            },
          }),
        });
        return result;
      },
      { retries: APPROVAL_RETRIES },
    );
  }

  // Taking an approval back while nothing has happened to the bill to pay
  // (approvalReversalIssues): the bill to pay is cancelled with nothing
  // outstanding, and the invoice stands where its match left it, to be
  // approved again or cancelled. A reason is required; the audit log keeps
  // who had approved it.
  function reversalReasonIssues(invoice, version, reason) {
    const issues = [];
    if (invoice.version !== version)
      issues.push({ code: "FINANCE_VERSION_CONFLICT", message: "Supplier invoice changed concurrently.", status: 409 });
    if (!text(reason))
      issues.push({ code: "SUPPLIER_INVOICE_REVERSAL_REASON_REQUIRED", message: "Enter why the approval is reversed.", status: 422 });
    return issues;
  }

  async function previewReverseSupplierInvoiceApproval(invoiceId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_invoice.approve", tenantId: actor.tenantId });
    const invoice = await prisma.supplierInvoice.findFirst({ where: { id: invoiceId, tenantId: actor.tenantId } });
    if (!invoice) fail("SUPPLIER_INVOICE_NOT_FOUND", "Supplier invoice was not found.", 404);
    const version = expectedVersion(input.expectedVersion);
    const facts = await approvalReversalFacts(prisma, invoice);
    const blockingIssues = [...approvalReversalIssues(invoice, facts), ...reversalReasonIssues(invoice, version, input.reason)];
    return {
      operation: "reverse_supplier_invoice_approval",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      expectedVersion: version,
      currentStatus: invoice.status,
      nextStatus: statusBeforeApproval(invoice),
      cancelsPayable: facts.payable?.obligationNumber || null,
      factsToCreate: { payableObligations: 0, payments: 0, journalEntries: 0 },
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  async function reverseSupplierInvoiceApproval(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      reason: text(input.reason),
    };
    return execute(
      "reverse_supplier_invoice_approval",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        // The bill to pay first, then the invoice: the order a hold, a
        // payment and a credit take.
        const payableRow = await tx.payableObligation.findFirst({ where: { supplierInvoiceId: normalized.invoiceId, tenantId: actor.tenantId }, select: { id: true } });
        await lockTenantRowIfPresent(tx, "PayableObligation", actor.tenantId, payableRow?.id);
        await lockTenantRow(tx, "SupplierInvoice", actor.tenantId, normalized.invoiceId, "SUPPLIER_INVOICE_NOT_FOUND");
        const current = await tx.supplierInvoice.findUnique({ where: { id: normalized.invoiceId } });
        const facts = await approvalReversalFacts(tx, current);
        const [first] = [...approvalReversalIssues(current, facts), ...reversalReasonIssues(current, normalized.expectedVersion, normalized.reason)];
        if (first) fail(first.code, first.message, first.status, first.details);
        const payable = facts.payable
          ? await tx.payableObligation.update({
              where: { id: facts.payable.id },
              data: {
                status: "cancelled",
                outstandingAmount: "0.0000",
                cancelledAt: now(),
                cancelledById: actor.user.id,
                cancellationReason: normalized.reason.slice(0, 500),
                version: { increment: 1 },
              },
            })
          : null;
        const invoice = await tx.supplierInvoice.update({
          where: { id: current.id },
          data: { status: statusBeforeApproval(current), approvedAt: null, approvedById: null, version: { increment: 1 } },
        });
        const result = { ...invoiceResult(invoice), ...(payable ? { payable: payableResult(payable).payable } : {}) };
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_approval_reversed",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Supplier invoice approval reversed; its payable is cancelled.",
            ...command,
            before: { ...invoiceResult(current).invoice, ...(facts.payable ? { payable: payableResult(facts.payable).payable } : {}) },
            after: result,
            evidence: {
              reason: normalized.reason,
              payableObligationId: payable?.id || null,
              approvedById: current.approvedById,
              approvedAt: current.approvedAt?.toISOString() || null,
            },
          }),
        });
        return result;
      },
      { retries: APPROVAL_RETRIES },
    );
  }

  // The approver dismisses one duplicate flag of this bill with a reason. The
  // flag is recomputed, so only a flag that still holds can be dismissed, and
  // the dismissal keeps the basis it was given on: editing either bill later
  // reopens it. The bill's version is checked but not changed. The request
  // names the other bill's version as shown, so a dismissal is never recorded
  // against a state of the other bill the approver did not see.
  async function previewDismissDuplicate(invoiceId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_invoice.approve", tenantId: actor.tenantId });
    const invoice = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, tenantId: actor.tenantId },
    });
    if (!invoice)
      fail("SUPPLIER_INVOICE_NOT_FOUND", "Supplier invoice was not found.", 404);
    const version = expectedVersion(input.expectedVersion);
    const otherVersion = expectedVersion(input.otherVersion, "otherVersion");
    const blockingIssues = dismissDuplicateIssues(invoice, version, input);
    const checks = await duplicateChecks(prisma, actor.tenantId, invoice);
    const flag = openFlagNamed(checks, actor, text(input.otherInvoiceId), text(input.kind));
    if (!flag) blockingIssues.push(duplicateFlagNotFound());
    else if (flag.otherInvoice?.version !== otherVersion) blockingIssues.push(duplicateFlagChanged());
    return {
      operation: "dismiss_supplier_invoice_duplicate",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      expectedVersion: version,
      flag: flag ? duplicateFlagView(flag, amountsVisible(actor)) : null,
      openFlagsAfter: visibleOpenFlags(checks, actor).length - (flag ? 1 : 0),
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  async function dismissDuplicate(invoiceId, input, context) {
    const payload = {
      invoiceId: required(invoiceId, "invoiceId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      otherInvoiceId: text(input.otherInvoiceId),
      otherVersion: expectedVersion(input.otherVersion, "otherVersion"),
      kind: text(input.kind),
      reason: text(input.reason),
    };
    return execute(
      "dismiss_supplier_invoice_duplicate",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierInvoice",
          actor.tenantId,
          normalized.invoiceId,
          "SUPPLIER_INVOICE_NOT_FOUND",
        );
        const current = await tx.supplierInvoice.findUnique({
          where: { id: normalized.invoiceId },
        });
        const issues = dismissDuplicateIssues(current, normalized.expectedVersion, normalized);
        if (issues.length) fail(issues[0].code, issues[0].message, issues[0].status);
        const checks = await duplicateChecks(tx, actor.tenantId, current);
        const flag = openFlagNamed(checks, actor, normalized.otherInvoiceId, normalized.kind);
        if (!flag) {
          const missing = duplicateFlagNotFound();
          fail(missing.code, missing.message, missing.status);
        }
        if (flag.otherInvoice?.version !== normalized.otherVersion) {
          const changed = duplicateFlagChanged();
          fail(changed.code, changed.message, changed.status);
        }
        const review = await tx.supplierInvoiceDuplicateReview.create({
          data: {
            id: idFactory(),
            tenantId: actor.tenantId,
            supplierInvoiceId: current.id,
            otherInvoiceId: flag.otherInvoiceId,
            kind: flag.kind,
            basis: flag.basis,
            reason: normalized.reason,
            dismissedById: actor.user.id,
            dismissedAt: now(),
          },
        });
        const result = {
          ...invoiceResult(current),
          review: {
            id: review.id,
            otherInvoiceId: review.otherInvoiceId,
            kind: review.kind,
            reason: review.reason,
            dismissedById: review.dismissedById,
            dismissedAt: review.dismissedAt.toISOString(),
          },
          openFlags: visibleOpenFlags(checks, actor).length - 1,
        };
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_invoice_duplicate_dismissed",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Duplicate flag dismissed with a reason; the supplier invoice itself was not changed.",
            ...command,
            before: invoiceResult(current).invoice,
            after: result.invoice,
            evidence: {
              reviewId: review.id,
              otherInvoiceId: flag.otherInvoiceId,
              otherVersion: normalized.otherVersion,
              kind: flag.kind,
              numberKey: flag.numberKey ?? null,
              daysApart: flag.daysApart,
              windowDays: flag.windowDays,
              basis: flag.basis,
              reason: normalized.reason,
            },
          }),
        });
        return result;
      },
    );
  }

  async function changePayableStatus(
    action,
    payableId,
    input,
    context,
  ) {
    const commandType = `${action}_payable_obligation`;
    const payload = {
      payableId: required(payableId, "payableId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      reason: text(input.reason),
    };
    return execute(
      commandType,
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "PayableObligation",
          actor.tenantId,
          normalized.payableId,
          "PAYABLE_OBLIGATION_NOT_FOUND",
        );
        const current = await tx.payableObligation.findUnique({
          where: { id: normalized.payableId },
        });
        if (current.version !== normalized.expectedVersion)
          fail(
            "FINANCE_VERSION_CONFLICT",
            "Payable obligation changed concurrently.",
            409,
          );
        let data;
        if (action === "hold") {
          if (!["approved", "export_ready"].includes(current.status))
            fail(
              "PAYABLE_STATUS_INVALID",
              "Only an approved or export-ready obligation can be held.",
              409,
            );
          data = {
            status: "held",
            heldAt: now(),
            heldById: actor.user.id,
            holdReason: required(normalized.reason, "reason"),
          };
        } else if (action === "release") {
          if (current.status !== "held")
            fail(
              "PAYABLE_STATUS_INVALID",
              "Only a held obligation can be released.",
              409,
            );
          data = {
            status: "approved",
            heldAt: null,
            heldById: null,
            holdReason: null,
          };
        } else if (action === "mark_export_ready") {
          if (current.status !== "approved")
            fail(
              "PAYABLE_STATUS_INVALID",
              "Only an approved obligation can be marked export ready.",
              409,
            );
          data = {
            status: "export_ready",
            exportReadyAt: now(),
            exportReadyById: actor.user.id,
          };
        } else
          fail("FINANCE_COMMAND_INVALID", "Unknown payable action.", 422);
        const payable = await tx.payableObligation.update({
          where: { id: current.id },
          data: { ...data, version: { increment: 1 } },
        });
        await tx.supplierInvoice.update({
          where: { id: current.supplierInvoiceId },
          data: {
            status: action === "hold" ? "held" : "approved",
            ...(action === "hold"
              ? {
                  heldAt: now(),
                  heldById: actor.user.id,
                  holdReason: data.holdReason,
                }
              : { heldAt: null, heldById: null, holdReason: null }),
            version: { increment: 1 },
          },
        });
        const result = payableResult(payable);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: commandType,
            entityType: result.entityType,
            entityId: result.entityId,
            summary: `Payable obligation ${action.replaceAll("_", " ")}.`,
            ...command,
            before: payableResult(current).payable,
            after: result.payable,
            evidence: { supplierInvoiceId: current.supplierInvoiceId },
          }),
        });
        return result;
      },
    );
  }

  async function previewPayableAction(action, payableId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: action === "hold" ? "finance.payable.hold" : action === "release" ? "finance.payable.release" : "finance.payable.mark_export_ready", tenantId: actor.tenantId });
    const payable = await prisma.payableObligation.findFirst({
      where: { id: payableId, tenantId: actor.tenantId },
    });
    if (!payable)
      fail(
        "PAYABLE_OBLIGATION_NOT_FOUND",
        "Payable obligation was not found.",
        404,
      );
    const version = expectedVersion(input.expectedVersion);
    const blockingIssues = [];
    let nextStatus = payable.status;
    if (payable.version !== version)
      blockingIssues.push({
        code: "FINANCE_VERSION_CONFLICT",
        message: "Payable obligation changed concurrently.",
        status: 409,
      });
    if (action === "hold") {
      nextStatus = "held";
      if (!["approved", "export_ready"].includes(payable.status))
        blockingIssues.push({
          code: "PAYABLE_STATUS_INVALID",
          message: "Only an approved or export-ready obligation can be held.",
          status: 409,
        });
      if (!text(input.reason))
        blockingIssues.push({
          code: "FINANCE_VALIDATION_FAILED",
          message: "reason is required.",
          status: 422,
        });
    } else if (action === "release") {
      nextStatus = "approved";
      if (payable.status !== "held")
        blockingIssues.push({
          code: "PAYABLE_STATUS_INVALID",
          message: "Only a held obligation can be released.",
          status: 409,
        });
    } else if (action === "mark-export-ready") {
      nextStatus = "export_ready";
      if (payable.status !== "approved")
        blockingIssues.push({
          code: "PAYABLE_STATUS_INVALID",
          message:
            "Only an approved obligation can be marked export ready.",
          status: 409,
        });
    } else
      blockingIssues.push({
        code: "FINANCE_COMMAND_INVALID",
        message: "Unknown payable action.",
        status: 422,
      });
    return {
      operation: `${action}_payable_obligation`,
      allowed: blockingIssues.length === 0,
      blockingIssues,
      before: payableResult(payable).payable,
      after: {
        ...payableResult(payable).payable,
        status: nextStatus,
        version: payable.version + 1,
      },
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  // Based on a posted return, or given for a reason.
  const supplierCreditPlan = (db, tenantId, input) =>
    input.reasonCode
      ? buildInvoiceCreditPlan({ prisma: db, tenantId, kind: "supplier", input })
      : buildSupplierCreditMemoPlan({ prisma: db, tenantId, input });

  async function previewSupplierCreditMemo(input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_credit.create", tenantId: actor.tenantId });
    return creditPlanView(await supplierCreditPlan(prisma, actor.tenantId, normalizedCreditMemoInput(input)), amountsVisible(actor));
  }

  async function createSupplierCreditMemo(input, context) {
    const payload = normalizedCreditMemoInput(input);
    return execute(
      "create_supplier_credit_memo",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        // The bill first, as cancelling or approving it does, then the
        // return, as reversing it does: a credit and those cannot pass
        // each other.
        await lockTenantRowIfPresent(tx, "SupplierInvoice", actor.tenantId, normalized.supplierInvoiceId);
        await lockTenantRowIfPresent(tx, "ReturnPostingDocument", actor.tenantId, normalized.returnPostingId);
        await lockChildRows(
          tx,
          "SupplierInvoiceLine",
          normalized.lines.map((line) => line.supplierInvoiceLineId),
        );
        await lockChildRows(
          tx,
          "ReturnPostingLine",
          normalized.lines.map((line) => line.returnPostingLineId),
        );
        const plan = enforce(await supplierCreditPlan(tx, actor.tenantId, normalized));
        const memo = await tx.supplierCreditMemo.create({
          data: {
            id: idFactory(),
            tenantId: actor.tenantId,
            creditMemoNumber: plan.creditMemo.creditMemoNumber,
            supplierInvoiceId: plan.invoice.id,
            returnPostingId: plan.returnPosting?.id ?? null,
            reasonCode: plan.reasonCode ?? null,
            reasonNote: plan.reasonNote ?? null,
            supplierId: plan.invoice.supplierId,
            supplierNameSnapshot: plan.invoice.supplierName,
            currency: plan.creditMemo.currency,
            subtotalAmount: plan.creditMemo.subtotalAmount,
            enteredTaxAmount: plan.creditMemo.enteredTaxAmount,
            totalAmount: plan.creditMemo.totalAmount,
            status: "draft",
            lines: {
              create: plan.lines.map((line) => ({
                id: idFactory(),
                ...line,
              })),
            },
          },
        });
        const result = creditMemoResult(memo);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_credit_memo_created",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: memo.returnPostingId
              ? "Supplier credit memo draft created from posted supplier return evidence."
              : "Supplier credit memo draft created without a return, for a stated reason.",
            ...command,
            before: null,
            after: result.creditMemo,
            evidence: {
              supplierInvoiceId: memo.supplierInvoiceId,
              returnPostingId: memo.returnPostingId,
              ...(memo.reasonCode ? { reasonCode: memo.reasonCode, reasonNote: memo.reasonNote } : {}),
              lineIds: plan.lines.map((line) => line.returnPostingLineId || line.supplierInvoiceLineId),
            },
          }),
        });
        return result;
      },
    );
  }

  async function approveSupplierCreditMemo(memoId, input, context) {
    const payload = {
      memoId: required(memoId, "memoId"),
      expectedVersion: expectedVersion(input.expectedVersion),
    };
    return execute(
      "approve_supplier_credit_memo",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierCreditMemo",
          actor.tenantId,
          normalized.memoId,
          "SUPPLIER_CREDIT_MEMO_NOT_FOUND",
        );
        const current = await tx.supplierCreditMemo.findUnique({
          where: { id: normalized.memoId },
        });
        if (current.status !== "draft")
          fail(
            "SUPPLIER_CREDIT_STATUS_INVALID",
            "Only a draft supplier credit memo can be approved.",
            409,
          );
        if (current.version !== normalized.expectedVersion)
          fail(
            "FINANCE_VERSION_CONFLICT",
            "Supplier credit memo changed concurrently.",
            409,
          );
        // The payable first (holding a payable locks it, then its bill),
        // then the bill, so approving the bill cannot pass this credit, then
        // the return, so reversing it cannot either.
        const existing = await tx.payableObligation.findUnique({
          where: { supplierInvoiceId: current.supplierInvoiceId },
          select: { id: true },
        });
        if (existing)
          await lockTenantRow(tx, "PayableObligation", actor.tenantId, existing.id, "PAYABLE_OBLIGATION_NOT_FOUND");
        await lockTenantRowIfPresent(tx, "SupplierInvoice", actor.tenantId, current.supplierInvoiceId);
        await lockTenantRowIfPresent(tx, "ReturnPostingDocument", actor.tenantId, current.returnPostingId);
        const [invoice, posting, payable] = await Promise.all([
          tx.supplierInvoice.findFirst({ where: { id: current.supplierInvoiceId, tenantId: actor.tenantId } }),
          current.returnPostingId ? tx.returnPostingDocument.findFirst({ where: { id: current.returnPostingId, tenantId: actor.tenantId } }) : null,
          tx.payableObligation.findUnique({ where: { supplierInvoiceId: current.supplierInvoiceId } }).then(livePayable),
        ]);
        const [issue] = supplierCreditApprovalIssues({ memo: current, invoice, posting, payable });
        if (issue) fail(issue.code, issue.message, issue.status, issue.details);
        // Without a payable yet, the bill's approval takes this credit off.
        if (payable)
          await tx.payableObligation.update({
            where: { id: payable.id },
            data: { ...payableAfterCredit(payable, current), version: { increment: 1 } },
          });
        const memo = await tx.supplierCreditMemo.update({
          where: { id: current.id },
          data: {
            status: "approved",
            approvedAt: now(),
            approvedById: actor.user.id,
            version: { increment: 1 },
          },
        });
        const result = creditMemoResult(memo);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_credit_memo_approved",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: "Supplier credit memo approved; no payment or ledger entry was created.",
            ...command,
            before: creditMemoResult(current).creditMemo,
            after: result.creditMemo,
            evidence: {
              supplierInvoiceId: current.supplierInvoiceId,
              returnPostingId: current.returnPostingId,
              payableObligationId: payable?.id || null,
            },
          }),
        });
        return result;
      },
    );
  }

  // A draft credit memo entered by mistake is cancelled with a reason. It is
  // kept on record, and its quantities no longer count against the return
  // or the bill, so a correct credit can be made and the return reversed.
  async function previewCancelSupplierCreditMemo(memoId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_credit.create", tenantId: actor.tenantId });
    const memo = await prisma.supplierCreditMemo.findFirst({
      where: { id: memoId, tenantId: actor.tenantId },
    });
    if (!memo)
      fail("SUPPLIER_CREDIT_MEMO_NOT_FOUND", "Supplier credit memo was not found.", 404);
    const version = expectedVersion(input.expectedVersion);
    const blockingIssues = creditCancelIssues(memo, version, input.reason);
    return {
      operation: "cancel_supplier_credit_memo",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      before: creditMemoResult(memo).creditMemo,
      after: { ...creditMemoResult(memo).creditMemo, status: "cancelled", version: memo.version + 1 },
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  async function cancelSupplierCreditMemo(memoId, input, context) {
    const payload = {
      memoId: required(memoId, "memoId"),
      expectedVersion: expectedVersion(input.expectedVersion),
      reason: text(input.reason),
    };
    return execute(
      "cancel_supplier_credit_memo",
      input,
      context,
      payload,
      async (tx, actor, normalized, command) => {
        await lockTenantRow(
          tx,
          "SupplierCreditMemo",
          actor.tenantId,
          normalized.memoId,
          "SUPPLIER_CREDIT_MEMO_NOT_FOUND",
        );
        const current = await tx.supplierCreditMemo.findUnique({
          where: { id: normalized.memoId },
        });
        const [issue] = creditCancelIssues(current, normalized.expectedVersion, normalized.reason);
        if (issue) fail(issue.code, issue.message, issue.status);
        const memo = await tx.supplierCreditMemo.update({
          where: { id: current.id },
          data: {
            status: "cancelled",
            cancelledAt: now(),
            cancelledById: actor.user.id,
            cancellationReason: normalized.reason,
            version: { increment: 1 },
          },
        });
        const result = creditMemoResult(memo);
        await tx.auditLog.create({
          data: audit({
            idFactory,
            actor,
            action: "supplier_credit_memo_cancelled",
            entityType: result.entityType,
            entityId: result.entityId,
            summary: current.returnPostingId
              ? "Draft supplier credit memo cancelled; its quantities no longer count against the return or the bill."
              : "Draft supplier credit memo cancelled; what it credited no longer counts against the bill.",
            ...command,
            before: creditMemoResult(current).creditMemo,
            after: result.creditMemo,
            evidence: {
              reason: normalized.reason,
              supplierInvoiceId: current.supplierInvoiceId,
              returnPostingId: current.returnPostingId,
            },
          }),
        });
        return result;
      },
    );
  }

  async function previewApproveSupplierCreditMemo(memoId, input, context) {
    assertEnabled(env);
    const actor = await resolveProvisionedActor(prisma, assertIdentity(context));
    assertAuthorized({ actor, permission: "finance.supplier_credit.approve", tenantId: actor.tenantId });
    const memo = await prisma.supplierCreditMemo.findFirst({
      where: { id: memoId, tenantId: actor.tenantId },
    });
    if (!memo)
      fail(
        "SUPPLIER_CREDIT_MEMO_NOT_FOUND",
        "Supplier credit memo was not found.",
        404,
      );
    const [invoice, posting, payable] = await Promise.all([
      prisma.supplierInvoice.findFirst({ where: { id: memo.supplierInvoiceId, tenantId: actor.tenantId } }),
      memo.returnPostingId ? prisma.returnPostingDocument.findFirst({ where: { id: memo.returnPostingId, tenantId: actor.tenantId } }) : null,
      prisma.payableObligation.findUnique({ where: { supplierInvoiceId: memo.supplierInvoiceId } }).then(livePayable),
    ]);
    const version = expectedVersion(input.expectedVersion);
    const blockingIssues = [];
    if (memo.version !== version)
      blockingIssues.push({
        code: "FINANCE_VERSION_CONFLICT",
        message: "Supplier credit memo changed concurrently.",
        status: 409,
      });
    if (memo.status !== "draft")
      blockingIssues.push({
        code: "SUPPLIER_CREDIT_STATUS_INVALID",
        message: "Only a draft supplier credit memo can be approved.",
        status: 409,
      });
    blockingIssues.push(...supplierCreditApprovalIssues({ memo, invoice, posting, payable }));
    const after = payable ? payableAfterCredit(payable, memo) : null;
    return {
      operation: "approve_supplier_credit_memo",
      allowed: blockingIssues.length === 0,
      blockingIssues,
      before: creditMemoResult(memo).creditMemo,
      after: {
        ...creditMemoResult(memo).creditMemo,
        status: "approved",
        version: memo.version + 1,
      },
      // Without a payable yet, the credit is taken off when the bill is
      // approved.
      payableImpact: payable
        ? {
            id: payable.id,
            outstandingBefore: String(payable.outstandingAmount),
            outstandingAfter: after.outstandingAmount,
            statusBefore: payable.status,
            statusAfter: after.status,
          }
        : null,
      deductedAtBillApproval: !payable,
      paymentExecution: false,
      ledgerMutation: false,
    };
  }

  return {
    previewSupplierInvoice,
    createSupplierInvoice,
    reviseSupplierInvoice,
    previewSubmitSupplierInvoice,
    submitSupplierInvoice,
    previewMatchSupplierInvoice,
    matchSupplierInvoice,
    previewReviewMatchException,
    reviewMatchException,
    previewApproveSupplierInvoice,
    approveSupplierInvoice,
    previewCancelSupplierInvoice,
    cancelSupplierInvoice,
    previewReverseSupplierInvoiceApproval,
    reverseSupplierInvoiceApproval,
    previewDismissDuplicate,
    dismissDuplicate,
    previewLinkReceipt,
    linkReceipt,
    previewPayableAction,
    holdPayable: (id, input, context) =>
      changePayableStatus("hold", id, input, context),
    releasePayable: (id, input, context) =>
      changePayableStatus("release", id, input, context),
    markPayableExportReady: (id, input, context) =>
      changePayableStatus("mark_export_ready", id, input, context),
    previewSupplierCreditMemo,
    createSupplierCreditMemo,
    previewApproveSupplierCreditMemo,
    approveSupplierCreditMemo,
    previewCancelSupplierCreditMemo,
    cancelSupplierCreditMemo,
  };
}
