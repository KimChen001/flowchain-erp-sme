import { createHash, randomUUID } from "node:crypto";
import { procurementDocumentNumber } from "../../shared/document-numbering.mjs";
import { assertAuthorized } from "../auth/authorization-service.mjs";
import { getPrismaClient } from "../persistence/prisma-client.mjs";
import { resolveProvisionedActor } from "./pilot-identity.mjs";
import { PURCHASE_ORDER_STATUS, PURCHASE_REQUEST_STATUS } from "./procurement-status-authority.mjs";
import { receivingDecimalString, receivingDecimalUnits } from "./receiving-transaction-policy.mjs";
import { isPurchaseOrderLineClosed, linesOnPurchaseOrder } from "./open-purchase-order.mjs";
import { openLineUnits, planLineClose } from "./purchase-order-line-close.mjs";
import { applyPromisedDateChanges, currentPromisedDay, isIssuedPurchaseOrder, promiseDay, recordOriginalPromises } from "./purchase-order-promise-dates.mjs";
import { planPurchaseOrderDraftEdit } from "./purchase-order-draft-edit.mjs";
import { REVISABLE_PURCHASE_ORDER_STATUSES, planPurchaseOrderRevision, purchaseOrderRevisionWrites, recheckPurchaseOrderRevision } from "./purchase-order-revision.mjs";
import { DRAFT_EDIT_STEP, approvalAuthorIds, selfApprovalCheck, selfApprovalRefusal } from "./self-approval.mjs";

export class ProcurementCommandError extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.name = "ProcurementCommandError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details) => { throw new ProcurementCommandError(code, message, status, details); };
const text = (value) => String(value ?? "").trim();
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const serial = (value) => value?.toISOString?.() || value || null;
const decimal = (value) => value === null || value === undefined ? null : receivingDecimalString(receivingDecimalUnits(value));
const decimalDifference = (left, right) => receivingDecimalString(receivingDecimalUnits(left || 0) - receivingDecimalUnits(right || 0));
const version = (value) => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) fail("PURCHASE_ORDER_VERSION_INVALID", "expectedVersion must be a non-negative integer.", 422);
  return parsed;
};

function databaseEnabled(env) {
  return true;
}

// Each PO command: the statuses it starts from, the status it leaves, and the
// catalog permission it needs. Drafting commands use "revise" (buyer, manager,
// admin); approval decisions use "approve" and "reject" (manager, admin).
// Where a promise revision can come from besides the command itself, and the
// revision source each gives.
const PROMISE_REVISION_SOURCES = Object.freeze({ supplier_reply: "supplier_reply" });
function promiseRevisionOrigin(value) {
  if (value === undefined || value === null) return null;
  const type = text(value?.type);
  const originId = text(value?.id);
  if (!PROMISE_REVISION_SOURCES[type] || !originId || originId.length > 120) fail("PROMISE_REVISION_ORIGIN_INVALID", "The origin of a promised date change is not one this command takes.", 422, [{ field: "origin" }]);
  return { type, id: originId };
}
// Cancelling a PO that is already pending or approved needs "reject".
const { DRAFT, PENDING_APPROVAL, APPROVED, ISSUED, PARTIALLY_RECEIVED, CLOSED, CANCELLED } = PURCHASE_ORDER_STATUS;
export const PURCHASE_ORDER_COMMANDS = Object.freeze({
  submit: { from: [DRAFT], to: PENDING_APPROVAL, permission: "procurement.purchase_order.revise" },
  approve: { from: [PENDING_APPROVAL], to: APPROVED, permission: "procurement.purchase_order.approve" },
  reject: { from: [PENDING_APPROVAL], to: PURCHASE_ORDER_STATUS.REJECTED, permission: "procurement.purchase_order.reject", reasonRequired: true },
  return_for_revision: { from: [PENDING_APPROVAL], to: DRAFT, permission: "procurement.purchase_order.revise", reasonRequired: true },
  issue: { from: [APPROVED], to: ISSUED, permission: "procurement.purchase_order.revise" },
  cancel: { from: [DRAFT, PENDING_APPROVAL, APPROVED], to: CANCELLED, permission: "procurement.purchase_order.revise", elevatedFrom: { [PENDING_APPROVAL]: "procurement.purchase_order.reject", [APPROVED]: "procurement.purchase_order.reject" } },
  // Short-close: the supplier will not deliver the rest. Received quantities,
  // receipts and invoices stay as they are; nothing more can be received.
  close: { from: [ISSUED, PARTIALLY_RECEIVED], to: CLOSED, permission: "procurement.purchase_order.reject", reasonRequired: true },
});

function mapLine(line = {}, includePrices = true, purchaseOrder = {}) {
  return {
    id: line.id,
    purchaseOrderLineId: line.id,
    itemId: line.itemId,
    sku: line.sku,
    itemName: line.itemName,
    quantity: decimal(line.orderedQuantity),
    orderedQuantity: decimal(line.orderedQuantity),
    receivedQuantity: decimal(line.receivedQuantity),
    // 0 once its remainder is closed, with when, why and how much.
    remainingQuantity: isPurchaseOrderLineClosed(line) ? "0.0000" : decimalDifference(line.orderedQuantity, line.receivedQuantity),
    closedAt: line.metadata?.closedAt || null,
    closeReason: line.metadata?.closeReason || null,
    closedOpenQuantity: line.metadata?.closedOpenQuantity || null,
    unit: line.unit,
    // The date the purchase request asked for (null when none was recorded).
    requestedDate: promiseDay(line.metadata?.requestedDate),
    unitPrice: includePrices ? decimal(line.unitPrice) : null,
    amount: includePrices ? decimal(line.amount) : null,
    // The promised date recorded on the line itself, without the PO's expected
    // date as a fallback (null when none was recorded).
    recordedPromisedDate: promiseDay(line.metadata?.promisedDate),
    // The current expected date, and the date first promised at issue (null
    // when it was not recorded).
    promisedDate: currentPromisedDay(line, purchaseOrder),
    originalPromisedDate: promiseDay(line.originalPromisedDate),
    // Why the purchase request chose a supplier other than the item's
    // preferred one, carried from its line; null when none was needed.
    supplierOverride: line.metadata?.supplierOverride || null,
  };
}

const mapPromiseRevision = (row) => ({
  id: row.id,
  purchaseOrderLineId: row.purchaseOrderLineId,
  previousDate: promiseDay(row.previousDate),
  newDate: promiseDay(row.newDate),
  reason: row.reason,
  actorId: row.actorId,
  source: row.source,
  createdAt: serial(row.createdAt),
});

// A change to the order as a page shows it. Without prices its money is left
// out: unit prices, line amounts and the order amounts.
function mapRevision(row, includePrices, names = new Map()) {
  const changes = row.changes || {};
  const priced = (entry) => (includePrices ? entry : { ...entry, unitPrice: null, amount: null });
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    reason: row.reason,
    approvalRequired: row.approvalRequired,
    changes: { lines: (changes.lines || []).map(priced), added: (changes.added || []).map(priced), removed: (changes.removed || []).map(priced), warehouse: changes.warehouse || null },
    amountBefore: includePrices ? decimal(row.amountBefore) : null,
    amountAfter: includePrices ? decimal(row.amountAfter) : null,
    requestedById: row.requestedById,
    requestedByName: names.get(row.requestedById) || null,
    requestedAt: serial(row.requestedAt),
    decidedById: row.decidedById,
    decidedByName: names.get(row.decidedById) || null,
    decidedAt: serial(row.decidedAt),
    decisionNote: row.decisionNote,
    effectiveAt: serial(row.effectiveAt),
    sentAt: serial(row.sentAt),
  };
}

function mapPurchaseOrder(row, { includePrices = true, includePartner = true, names } = {}) {
  const lines = linesOnPurchaseOrder(row.lines);
  return {
    id: row.id,
    // The number people see; orderNumber is the same for older readers.
    number: procurementDocumentNumber(row),
    orderNumber: procurementDocumentNumber(row),
    status: row.status,
    supplierId: row.supplierId,
    supplierSnapshot: includePartner && (row.supplierId || row.supplierName) ? { id: row.supplierId, supplierName: row.supplierName } : null,
    currency: row.currency,
    totalAmount: includePrices ? decimal(row.amount) : null,
    amountSummary: includePrices ? { amount: decimal(row.amount), currency: row.currency } : null,
    sourceRequestId: row.sourceRequestId,
    sourceRfqId: row.sourceRfqId,
    expectedDate: serial(row.expectedDate),
    // An imported order's number and day in the system it came from; else null.
    importedNumber: row.importedNumber ?? null,
    orderDate: serial(row.orderDate ?? null),
    // When the PO was issued to the supplier; null when it was not recorded.
    issuedAt: serial(row.issuedAt),
    receivingBaseStatus: row.receivingBaseStatus,
    version: row.version,
    lines: lines.map((line) => mapLine(line, includePrices, row)),
    // Changes made after approval, oldest first (purchase-order-revision.mjs).
    revisions: (row.revisions || []).map((revision) => mapRevision(revision, includePrices, names)),
    promiseRevisions: lines.flatMap((line) => line.promiseRevisions || []).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(mapPromiseRevision),
    approvalTimeline: Array.isArray(row.metadata?.approvalTimeline) ? row.metadata.approvalTimeline : [],
    metadata: row.metadata || {},
    updatedAt: serial(row.updatedAt),
  };
}

const LINES_WITH_REVISIONS = { revisions: { orderBy: [{ requestedAt: "asc" }, { id: "asc" }] }, lines: { orderBy: { id: "asc" }, include: { promiseRevisions: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } } };

export function createDbProcurementCommandService({ prisma, env = process.env, idFactory = randomUUID, now = () => new Date(), faultInjection } = {}) {
  const db = async () => prisma || getPrismaClient(env);
  const inject = async (stage) => {
    const requested = text(faultInjection || env.FLOWCHAIN_TEST_FAULT_INJECTION);
    if (requested === stage) fail("PROCUREMENT_FAULT_INJECTED", `Fault injected at ${stage}.`, 500, { stage });
  };
  const actorFor = async (client, context, permission) => {
    const actor = await resolveProvisionedActor(client, context?.identity || context);
    assertAuthorized({ actor, permission, tenantId: actor.tenantId });
    return actor;
  };

  async function readPurchaseOrder(id, context, options = {}) {
    databaseEnabled(env);
    const client = await db();
    const actor = await actorFor(client, context, "procurement.purchase_order.read");
    // By id, or by the number the order shows (PO-202611-0001).
    const row = await client.purchaseOrder.findFirst({ where: { id: text(id), tenantId: actor.tenantId }, include: LINES_WITH_REVISIONS })
      || await client.purchaseOrder.findFirst({ where: { number: text(id), tenantId: actor.tenantId }, include: LINES_WITH_REVISIONS });
    if (!row) fail("PURCHASE_ORDER_NOT_FOUND", "Purchase order was not found.", 404);
    return mapPurchaseOrder(row, { ...options, names: await revisionNames(client, actor.tenantId, row.revisions) });
  }

  // The names of the people on an order's changes, for the page.
  async function revisionNames(client, tenantId, revisions = []) {
    const ids = [...new Set(revisions.flatMap((revision) => [revision.requestedById, revision.decidedById]).filter(Boolean))];
    if (!ids.length) return new Map();
    const users = await client.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true, email: true } });
    return new Map(users.map((user) => [user.id, user.name || user.email]));
  }

  async function listPurchaseOrdersForApproval(context, options = {}) {
    databaseEnabled(env);
    const client = await db();
    const actor = await actorFor(client, context, "procurement.purchase_order.read");
    const rows = await client.purchaseOrder.findMany({ where: { tenantId: actor.tenantId, status: PURCHASE_ORDER_STATUS.PENDING_APPROVAL }, include: { lines: true }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: Math.min(200, Math.max(1, Number(options.limit || 100))) });
    return rows.map((row) => mapPurchaseOrder(row, options));
  }

  // Runs one idempotent PO command in a serializable transaction: replays a
  // completed command with the same key, locks and version-checks the PO, then
  // lets execute() change it and writes the audit, change feed and command rows.
  async function runCommand({ id, commandType, permission, input, payload, context, execute }) {
    databaseEnabled(env);
    const client = await db();
    const initial = await actorFor(client, context, permission);
    const key = text(input.idempotencyKey);
    if (!key) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = payload.expectedVersion;
    const requestHash = hash(payload);
    const where = { tenantId_commandType_idempotencyKey: { tenantId: initial.tenantId, commandType, idempotencyKey: key } };
    const replay = (row) => {
      if (!row) return null;
      if (row.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD", "The idempotency key was reused with a different payload.", 409);
      if (row.status !== "completed" || !row.resultPayload) fail("COMMAND_EXECUTION_IN_PROGRESS", "The command is already in progress.", 409);
      return { ...row.resultPayload, idempotentReplay: true };
    };
    const prior = replay(await client.businessCommandExecution.findUnique({ where }));
    if (prior) return prior;
    try {
      return await client.$transaction(async (tx) => {
      const actor = await actorFor(tx, context, permission);
      const inside = replay(await tx.businessCommandExecution.findUnique({ where }));
      if (inside) return inside;
      const execution = await tx.businessCommandExecution.create({ data: { id: idFactory(), tenantId: actor.tenantId, commandType, idempotencyKey: key, requestHash, status: "pending", entityType: "PurchaseOrder", entityId: text(id) } });
      await tx.$queryRawUnsafe('SELECT "id" FROM "PurchaseOrder" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', actor.tenantId, text(id));
      const row = await tx.purchaseOrder.findFirst({ where: { id: text(id), tenantId: actor.tenantId }, include: { lines: { orderBy: { id: "asc" } } } });
      if (!row) fail("PURCHASE_ORDER_NOT_FOUND", "Purchase order was not found.", 404);
      if (row.version !== expectedVersion) fail("SYNC_VERSION_CONFLICT", "Purchase order changed concurrently.", 409, { entityId: row.id, expectedVersion, currentVersion: row.version, conflictFields: ["version", "status"], availableActions: ["reload"], serverTime: serial(now()) });
      const audit = await execute(tx, actor, row);
      const updated = await tx.purchaseOrder.findFirst({ where: { id: row.id, tenantId: actor.tenantId }, include: LINES_WITH_REVISIONS });
      await inject("after_po_update");
      const result = { entityType: "PurchaseOrder", entityId: updated.id, status: updated.status, entityVersion: updated.version, purchaseOrder: mapPurchaseOrder(updated), pendingSync: false, serverTime: serial(now()), ...(audit.result || {}) };
      await inject("before_audit");
      await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_db_command_service", module: "procurement", action: audit.action, entityType: "PurchaseOrder", entityId: updated.id, summary: audit.summary, metadata: { commandType, idempotencyKey: key, expectedVersion, ...audit.metadata } } });
      await inject("before_change_feed");
      await tx.domainChangeFeed.create({ data: { tenantId: actor.tenantId, entityType: "PurchaseOrder", entityId: updated.id, operation: "upsert", entityVersion: updated.version, actorId: actor.user.id, source: "procurement_db_command_service", requestId: key, payloadHash: hash({ id: updated.id, version: updated.version, status: updated.status }), sensitivityGroups: ["procurement_prices", "finance_partner_snapshot"], moduleKey: "procurement", authorizationClass: "procurement.purchase_order.read", resourceTenantId: actor.tenantId } });
      await inject("before_commit");
      await tx.businessCommandExecution.update({ where: { id: execution.id }, data: { status: "completed", entityType: "PurchaseOrder", entityId: updated.id, resultPayload: result, completedAt: now() } });
      return { ...result, idempotentReplay: false };
      }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 30_000 });
    } catch (error) {
      // A concurrent device may win the idempotency unique key between the
      // preflight read and transaction. Return its committed result.
      if (error?.code === "P2002") {
        const committed = replay(await client.businessCommandExecution.findUnique({ where }));
        if (committed) return committed;
      }
      throw error;
    }
  }

  async function executeAction(id, action, input = {}, context) {
    const command = PURCHASE_ORDER_COMMANDS[action];
    if (!command) fail("PURCHASE_ORDER_ACTION_UNSUPPORTED", `Unsupported purchase order action: ${action}.`, 400);
    const permission = command.permission;
    await actorFor(await db(), context, permission);
    if (!text(input.idempotencyKey)) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = version(input.expectedVersion);
    if (command.reasonRequired && !text(input.reason)) fail("PO_ACTION_REASON_REQUIRED", "A reason is required.", 422);
    return runCommand({
      id,
      commandType: `purchase_order.${action}`,
      permission,
      input,
      context,
      payload: { id: text(id), action, expectedVersion, reason: text(input.reason), sourceDeviceId: text(input.sourceDeviceId) || null },
      execute: async (tx, actor, row) => {
        if (!command.from.includes(row.status)) fail("PURCHASE_ORDER_WORKFLOW_CONFLICT", `A ${row.status} purchase order cannot take the ${action} action.`, 409, { entityId: row.id, currentStatus: row.status, currentVersion: row.version });
        const elevated = command.elevatedFrom?.[row.status];
        if (elevated) assertAuthorized({ actor, permission: elevated, tenantId: actor.tenantId });
        // Who created or submitted the order does not approve it, unless no
        // one else may; then the audit row says so (design audit C4).
        let selfApproval = null;
        if (action === "approve") {
          const check = await selfApprovalCheck(tx, { tenantId: actor.tenantId, actorId: actor.user.id, authorIds: approvalAuthorIds("purchase_order", row), permissionCode: permission });
          if (check.blocked) { const refusal = selfApprovalRefusal("purchase order"); fail(refusal.code, refusal.message, refusal.status, { entityId: row.id }); }
          selfApproval = check.auditFlag;
        }
        if (action === "cancel" || action === "close") {
          refusePendingRevision(row, action === "cancel" ? "cancelling" : "closing");
          // A receipt still being prepared against the PO would become unpostable.
          const openReceipt = await tx.receivingDocument.findFirst({ where: { tenantId: actor.tenantId, poId: row.id, postingStatus: "unposted", workflowStatus: { not: "cancelled" } }, select: { id: true, documentNumber: true } });
          if (openReceipt) fail("PURCHASE_ORDER_HAS_OPEN_RECEIPTS", `Cancel or post receipt ${openReceipt.documentNumber || openReceipt.id}, which is still being prepared for this purchase order, first.`, 409, { receivingDocumentId: openReceipt.id });
          await supplierInvoiceGuard(tx, actor, row, action);
        }
        // What was still open when the PO was closed, for the audit and the PO.
        const closedOpenQuantities = action === "close"
          ? row.lines.map((line) => ({ purchaseOrderLineId: line.id, sku: line.sku, openQuantity: receivingDecimalString(openLineUnits(line)) })).filter((line) => receivingDecimalUnits(line.openQuantity) > 0n)
          : [];
        const closed = action === "close" ? { closedAt: serial(now()), closedById: actor.user.id, closeReason: text(input.reason), closedOpenQuantities } : {};
        const nextStatus = command.to;
        const timeline = [...(Array.isArray(row.metadata?.approvalTimeline) ? row.metadata.approvalTimeline : []), { action, actorId: actor.user.id, at: serial(now()), reason: text(input.reason) || null }];
        // Receiving restores receivingBaseStatus when a receipt is reversed.
        const receivingBaseStatus = [APPROVED, ISSUED].includes(nextStatus) ? nextStatus : row.receivingBaseStatus;
        // FlowChain records the issue; the buyer sends the PO to the supplier.
        // The issue date is written once (a trigger refuses a change), and
        // metadata keeps the same instant.
        const issuedAt = action === "issue" ? row.issuedAt || now() : null;
        const issued = action === "issue" ? { transmissionStatus: "issued_outside_flowchain", issuedAt: serial(issuedAt), issuedById: actor.user.id } : {};
        if (action === "issue") {
          const supplier = row.supplierId ? await tx.supplier.findFirst({ where: { id: row.supplierId, tenantId: actor.tenantId }, select: { status: true } }) : null;
          if (supplier && String(supplier.status || "active").toLowerCase() !== "active") fail("SUPPLIER_NOT_ACTIVE", "This purchase order's supplier is not active. Activate the supplier before issuing the order.", 409, { entityId: row.id, supplierId: row.supplierId, supplierStatus: supplier.status });
        }
        // Issuing fixes each dated line's original promise, which supplier
        // scorecards and the on-time KPI measure against: the supplier has the
        // PO from then on. Approval does not, so the buyer can still set the
        // date the supplier confirms (design audit L1-05). A PO received
        // without being issued gets its original promise at the first receipt
        // (receiving-posting-command-service.mjs). A line that has one keeps it.
        const recordsPromises = action === "issue";
        const originalPromisesRecorded = recordsPromises ? await recordOriginalPromises(tx, { purchaseOrder: row }) : [];
        // The supplier gets the order as it is now: every earlier change with it.
        if (action === "issue" && row.metadata?.revisionNumber) await markRevisionsSent(tx, actor, row);
        await tx.purchaseOrder.update({ where: { id: row.id }, data: { status: nextStatus, receivingBaseStatus, version: { increment: 1 }, ...(action === "issue" && !row.issuedAt ? { issuedAt } : {}), metadata: { ...(row.metadata || {}), ...issued, ...(action === "issue" && row.metadata?.revisionNumber ? { revisionSent: true } : {}), ...closed, approvalTimeline: timeline, lastApprovalAction: action, lastApprovalActorId: actor.user.id, lastApprovalReason: text(input.reason) || null, sourceDeviceId: text(input.sourceDeviceId) || null } } });
        const restoredRequests = action === "cancel" || action === "reject" ? await restoreRequestDemand(tx, actor, row, action, text(input.reason)) : [];
        return { action: `purchase_order_${action}`, summary: `${action} purchase order ${row.id}.`, metadata: { reason: text(input.reason) || null, sourceDeviceId: text(input.sourceDeviceId) || null, ...(recordsPromises ? { originalPromisesRecorded } : {}), ...(action === "close" ? { closedOpenQuantities } : {}), ...(restoredRequests.length ? { restoredPurchaseRequestId: restoredRequests[0], ...(restoredRequests.length > 1 ? { restoredPurchaseRequestIds: restoredRequests } : {}) } : {}), ...(selfApproval ? { selfApproval } : {}) } };
      },
    });
  }

  // Supplier invoices hold a PO open (design audit L1-10 / L7-03). A PO with
  // a supplier invoice that is not cancelled cannot be cancelled: the invoice
  // would wait for goods that never come. A PO cannot be closed while one of
  // its invoices has a match difference nobody has reviewed yet: review it
  // first (approve or accept it, or reject it and ask the supplier). The
  // invoice's lines name the PO's lines, so an invoice is found either way.
  async function supplierInvoiceGuard(tx, actor, row, action) {
    const lineIds = row.lines.map((line) => line.id);
    // Closing one line asks only about the invoices of that line (no order id).
    const ofThisOrder = { OR: [...(row.id ? [{ relatedPoId: row.id }] : []), ...(lineIds.length ? [{ lines: { some: { purchaseOrderLineId: { in: lineIds } } } }] : [])] };
    if (action === "cancel") {
      const invoice = await tx.supplierInvoice.findFirst({ where: { tenantId: actor.tenantId, status: { not: "cancelled" }, ...ofThisOrder }, select: { id: true, invoiceNumber: true, status: true }, orderBy: { id: "asc" } });
      if (invoice) fail("PURCHASE_ORDER_HAS_SUPPLIER_INVOICES", `Supplier invoice ${invoice.invoiceNumber || invoice.id} is recorded against this purchase order, so it cannot be cancelled. Cancel the invoice first, or close the order once its invoices are resolved.`, 409, { supplierInvoiceId: invoice.id, invoiceStatus: invoice.status });
      return;
    }
    const held = await tx.financeMatchException.findFirst({ where: { tenantId: actor.tenantId, status: "open", supplierInvoice: { status: { not: "cancelled" }, ...ofThisOrder } }, select: { supplierInvoiceId: true, supplierInvoice: { select: { invoiceNumber: true } } }, orderBy: { id: "asc" } });
    if (held) fail("PURCHASE_ORDER_HAS_INVOICE_EXCEPTIONS", `Supplier invoice ${held.supplierInvoice?.invoiceNumber || held.supplierInvoiceId} on this purchase order has a match difference that is still to review. Review it before closing the order.`, 409, { supplierInvoiceId: held.supplierInvoiceId });
  }

  // When the last PO made from a request is cancelled or rejected, the
  // request is approved again, so its demand is not lost and it can be
  // turned into a new PO (design audit L1-09). The request's own history
  // says so, naming the PO. A PO combined from several requests (sourcing
  // step 6) names them all in metadata.sourceRequestIds, and each one moves.
  // Returns the ids of the requests that moved.
  async function restoreRequestDemand(tx, actor, purchaseOrder, action, reason) {
    const requestIds = [...new Set([text(purchaseOrder.sourceRequestId), ...(Array.isArray(purchaseOrder.metadata?.sourceRequestIds) ? purchaseOrder.metadata.sourceRequestIds.map(text) : [])].filter(Boolean))].sort();
    const restored = [];
    for (const requestId of requestIds) {
      const moved = await restoreOneRequest(tx, actor, purchaseOrder, requestId, action, reason);
      if (moved) restored.push(moved);
    }
    return restored;
  }

  async function restoreOneRequest(tx, actor, purchaseOrder, requestId, action, reason) {
    await tx.$queryRawUnsafe('SELECT "id" FROM "PurchaseRequest" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', actor.tenantId, requestId);
    const request = await tx.purchaseRequest.findFirst({ where: { id: requestId, tenantId: actor.tenantId } });
    if (!request || request.status !== PURCHASE_REQUEST_STATUS.CONVERTED) return null;
    // Still ordered while any PO it made (as the source, or one of the POs a
    // combined order made from it) is not cancelled or rejected.
    const linkedIds = [...new Set([text(request.linkedPoId), ...(Array.isArray(request.metadata?.linkedPurchaseOrderIds) ? request.metadata.linkedPurchaseOrderIds.map(text) : [])].filter(Boolean))];
    const live = await tx.purchaseOrder.count({ where: { tenantId: actor.tenantId, status: { notIn: [CANCELLED, PURCHASE_ORDER_STATUS.REJECTED] }, OR: [{ sourceRequestId: requestId }, ...(linkedIds.length ? [{ id: { in: linkedIds } }] : [])] } });
    if (live > 0) return null;
    const at = serial(now());
    const number = text(purchaseOrder.number) || purchaseOrder.id;
    const version = Number(request.metadata?.version || 0) + 1;
    const entry = { action: "demand_restored", actorId: actor.user.id, at, reason: reason || null, purchaseOrderId: purchaseOrder.id, purchaseOrderAction: action };
    await tx.purchaseRequest.update({ where: { id: request.id }, data: { status: PURCHASE_REQUEST_STATUS.APPROVED, metadata: { ...(request.metadata || {}), version, lastAction: "demand_restored", lastActorId: actor.user.id, lastReason: reason || null, timeline: [...(Array.isArray(request.metadata?.timeline) ? request.metadata.timeline : []), entry] } } });
    await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_db_command_service", module: "procurement", action: "purchase_request_demand_restored", entityType: "PurchaseRequest", entityId: request.id, summary: `Purchase request ${text(request.number) || request.id} is approved again: purchase order ${number} was ${action === "cancel" ? "cancelled" : "rejected"}.`, metadata: { purchaseOrderId: purchaseOrder.id, purchaseOrderNumber: number, purchaseOrderAction: action, from: PURCHASE_REQUEST_STATUS.CONVERTED, to: PURCHASE_REQUEST_STATUS.APPROVED, version, reason: reason || null } } });
    return request.id;
  }

  // Closes what is left of one line: the supplier will not send the rest,
  // while other lines are still coming (step 4 of the order-changes design).
  // It asks for the permission and the reason that Close PO asks for, and is
  // held up by the same things on this line: a receipt still being prepared
  // and an invoice difference nobody has reviewed. The order's status stays.
  async function closePurchaseOrderLine(id, input = {}, context) {
    const permission = "procurement.purchase_order.reject";
    await actorFor(await db(), context, permission);
    if (!text(input.idempotencyKey)) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = version(input.expectedVersion);
    const [lineId, reason] = [text(input.purchaseOrderLineId), text(input.reason)];
    if (!reason) fail("PO_ACTION_REASON_REQUIRED", "A reason is required.", 422, [{ field: "reason" }]);
    return runCommand({
      id, commandType: "purchase_order.close_line", permission, input, context,
      payload: { id: text(id), expectedVersion, purchaseOrderLineId: lineId, reason },
      execute: async (tx, actor, row) => {
        if (![ISSUED, PARTIALLY_RECEIVED].includes(row.status)) fail("PURCHASE_ORDER_WORKFLOW_CONFLICT", `Cannot close a line of a purchase order from ${row.status}.`, 409, { entityId: row.id, currentStatus: row.status, currentVersion: row.version });
        if (row.metadata?.pendingRevision?.lineIds?.includes(lineId)) refusePendingRevision(row, "closing this line of");
        const plan = planLineClose(row, lineId, { reason, actorId: actor.user.id, at: serial(now()) });
        const openReceipt = await tx.receivingDocument.findFirst({ where: { tenantId: actor.tenantId, postingStatus: "unposted", workflowStatus: { not: "cancelled" }, lines: { some: { purchaseOrderLineId: lineId } } }, select: { id: true, documentNumber: true } });
        if (openReceipt) fail("PURCHASE_ORDER_HAS_OPEN_RECEIPTS", `Cancel or post receipt ${openReceipt.documentNumber || openReceipt.id}, which is still being prepared for this line, first.`, 409, { receivingDocumentId: openReceipt.id });
        await supplierInvoiceGuard(tx, actor, { id: null, lines: [{ id: lineId }] }, "close");
        for (const change of [plan.line, ...plan.pins]) {
          const written = await tx.purchaseOrderLine.updateMany({ where: { id: change.id, purchaseOrderId: row.id, version: change.version }, data: { metadata: change.metadata, version: { increment: 1 } } });
          if (written.count !== 1) fail("SYNC_VERSION_CONFLICT", "A purchase order line changed concurrently.", 409, { entityId: change.id });
        }
        await tx.purchaseOrder.update({ where: { id: row.id }, data: { expectedDate: plan.expectedDate, version: { increment: 1 } } });
        return { action: "purchase_order_line_closed", summary: `close_line purchase order ${row.id}.`, metadata: { purchaseOrderLineId: lineId, sku: plan.sku, closedOpenQuantity: plan.openQuantity, reason } };
      },
    });
  }

  // Changes promised dates on lines of an issued PO. Each changed line gets a
  // revision row and an audit row (purchase-order-promise-dates.mjs); the PO
  // gets the usual command audit row. An optional origin says where the dates
  // came from: { type: "supplier_reply", id } for a supplier reply's card
  // (docs/supplier-reply-dates-design.md §4.7). The revisions then have source
  // supplier_reply and the audit rows carry the reply's id; the original
  // promise stays as it is. The result lists the revisions written.
  async function revisePromisedDates(id, input = {}, context) {
    const permission = "procurement.purchase_order.revise";
    await actorFor(await db(), context, permission);
    const origin = promiseRevisionOrigin(input.origin);
    if (!text(input.idempotencyKey)) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = version(input.expectedVersion);
    const changes = (Array.isArray(input.lines) ? input.lines : []).map((line) => ({ purchaseOrderLineId: text(line?.purchaseOrderLineId), promisedDate: text(line?.promisedDate) }));
    if (!changes.length) fail("PROMISED_DATE_CHANGES_REQUIRED", "Choose at least one line and a new promised date.", 422, [{ field: "lines" }]);
    if (!text(input.reason)) fail("PROMISE_REVISION_REASON_REQUIRED", "Give a reason for changing the promised date.", 422, [{ field: "reason" }]);
    return runCommand({
      id,
      commandType: "purchase_order.revise_promised_dates",
      permission,
      input,
      context,
      payload: { id: text(id), expectedVersion, lines: changes, reason: text(input.reason), ...(origin ? { origin } : {}) },
      execute: async (tx, actor, row) => {
        // An approved PO not issued yet takes the date the supplier confirms
        // as a plain change: its original promise is recorded at issue or at
        // the first receipt, so nothing is a revision yet (design audit L1-05).
        // Once issued, every change is a revision.
        if (!isIssuedPurchaseOrder(row) && row.status !== APPROVED) fail("PURCHASE_ORDER_NOT_ISSUED", "Promised dates are revised on approved or issued purchase orders.", 409, { entityId: row.id, currentStatus: row.status });
        const outcome = await applyPromisedDateChanges(tx, { tenantId: actor.tenantId, purchaseOrder: row, changes, reason: input.reason, actorId: actor.user.id, source: origin ? PROMISE_REVISION_SOURCES[origin.type] : "procurement_db_command_service", at: now(), idFactory, origin });
        if (!outcome.changedLineIds.length) fail("PROMISED_DATE_UNCHANGED", "The lines already have these promised dates.", 422, [{ field: "lines" }]);
        const revisionIds = outcome.revisions.map((revision) => revision.id);
        return { action: "purchase_order_promised_dates_revised", summary: `${outcome.revisions.length ? "Revised" : "Set"} promised dates on ${outcome.changedLineIds.length} line(s) of purchase order ${row.id}${origin ? " from a supplier reply" : ""}.`, metadata: { reason: text(input.reason), revisionIds, changedLineIds: outcome.changedLineIds, originalPromisesRecorded: outcome.originalPromisesRecorded, ...(origin ? { origin } : {}) }, result: { revisionIds, changedLineIds: outcome.changedLineIds } };
      },
    });
  }

  // Edits a draft's lines: quantity, unit price, expected date, or removing a
  // line (decision OC8). The order then goes through approval as usual, and
  // who edited it counts as one of its authors there. Changing a price needs
  // the permission to see prices as well.
  async function editPurchaseOrderDraft(id, input = {}, context) {
    const permission = "procurement.purchase_order.revise";
    await actorFor(await db(), context, permission);
    if (!text(input.idempotencyKey)) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = version(input.expectedVersion);
    const optional = (value) => (value === undefined || value === null ? null : text(value));
    const changes = (Array.isArray(input.lines) ? input.lines : []).map((line) => ({
      purchaseOrderLineId: text(line?.purchaseOrderLineId), quantity: optional(line?.quantity), unitPrice: optional(line?.unitPrice), promisedDate: optional(line?.promisedDate), remove: line?.remove === true,
    }));
    return runCommand({
      id,
      commandType: "purchase_order.edit_draft",
      permission,
      input,
      context,
      payload: { id: text(id), expectedVersion, lines: changes },
      execute: async (tx, actor, row) => {
        if (row.status !== DRAFT) fail("PURCHASE_ORDER_NOT_DRAFT", "Only a draft purchase order can be edited.", 409, { entityId: row.id, currentStatus: row.status, currentVersion: row.version });
        const plan = planPurchaseOrderDraftEdit(row, changes);
        if (plan.pricesChanged) assertAuthorized({ actor, permission: "procurement.prices.read", tenantId: actor.tenantId });
        for (const update of plan.updates) {
          const written = await tx.purchaseOrderLine.updateMany({ where: { id: update.id, purchaseOrderId: row.id, version: update.version }, data: { ...update.data, version: { increment: 1 } } });
          if (written.count !== 1) fail("SYNC_VERSION_CONFLICT", "A purchase order line changed concurrently.", 409, { entityId: update.id });
        }
        if (plan.removedLineIds.length) await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: row.id, id: { in: plan.removedLineIds } } });
        const timeline = [...(Array.isArray(row.metadata?.approvalTimeline) ? row.metadata.approvalTimeline : []), { action: DRAFT_EDIT_STEP, actorId: actor.user.id, at: serial(now()), reason: null }];
        await tx.purchaseOrder.update({ where: { id: row.id }, data: { ...plan.order, version: { increment: 1 }, metadata: { ...(row.metadata || {}), approvalTimeline: timeline } } });
        return { action: "purchase_order_draft_edited", summary: `${DRAFT_EDIT_STEP} purchase order ${row.id}.`, metadata: plan.summary };
      },
    });
  }

  // While a change waits for approval the order goes on as it is, but it is
  // not ended or its waiting line closed under the approver.
  function refusePendingRevision(row, doing) {
    if (!row.metadata?.pendingRevision) return;
    fail("PURCHASE_ORDER_REVISION_PENDING", `A change to this purchase order is waiting for approval. Approve, reject or withdraw it before ${doing} the order.`, 409, { entityId: row.id, revisionId: row.metadata.pendingRevision.id });
  }

  const markRevisionsSent = (tx, actor, row) => tx.purchaseOrderRevision.updateMany({ where: { tenantId: actor.tenantId, purchaseOrderId: row.id, status: "applied", sentAt: null }, data: { sentAt: now(), sentById: actor.user.id } });

  // What the change rules check besides the order itself: what invoices claim
  // on its lines, receipts still being prepared, and the items and warehouses
  // a change names.
  async function revisionFacts(tx, actor, row, input) {
    const lineIds = row.lines.map((line) => line.id);
    const itemIds = [...new Set((input.addedLines || []).map((line) => text(line?.itemId)).filter(Boolean))];
    const warehouseIds = [...new Set([text(input.warehouseId), text(row.metadata?.targetWarehouseId)].filter(Boolean))];
    const [invoiceLines, receiptLines, items, warehouses] = await Promise.all([
      tx.supplierInvoiceLine.findMany({ where: { purchaseOrderLineId: { in: lineIds }, supplierInvoice: { tenantId: actor.tenantId, status: { not: "cancelled" } } }, select: { purchaseOrderLineId: true, quantity: true } }),
      tx.receivingLine.findMany({ where: { purchaseOrderLineId: { in: lineIds }, receivingDocument: { tenantId: actor.tenantId, postingStatus: "unposted", workflowStatus: { not: "cancelled" } } }, select: { purchaseOrderLineId: true, receivingDocument: { select: { id: true, documentNumber: true } } } }),
      itemIds.length ? tx.item.findMany({ where: { tenantId: actor.tenantId, id: { in: itemIds }, status: "active" }, select: { id: true, sku: true, name: true, unit: true } }) : [],
      warehouseIds.length ? tx.warehouse.findMany({ where: { tenantId: actor.tenantId, id: { in: warehouseIds } }, select: { id: true, code: true, name: true, status: true } }) : [],
    ]);
    const invoiced = new Map();
    for (const line of invoiceLines) invoiced.set(line.purchaseOrderLineId, (invoiced.get(line.purchaseOrderLineId) || 0n) + receivingDecimalUnits(line.quantity || 0));
    return {
      invoiced,
      openReceipts: new Map(receiptLines.map((line) => [line.purchaseOrderLineId, line.receivingDocument.documentNumber || line.receivingDocument.id])),
      items: new Map(items.map((item) => [item.id, item])),
      // The warehouse it leaves keeps its name even when it is no longer active.
      warehouses: new Map(warehouses.filter((warehouse) => warehouse.status === "active" || warehouse.id !== text(input.warehouseId)).map((warehouse) => [warehouse.id, warehouse])),
    };
  }

  // Writes a change that takes effect now, with the next number. The caller
  // has the order locked. Returns the number.
  async function applyRevision(tx, actor, row, { id: revisionId, changes, amount, reason, record }) {
    const at = now();
    const last = await tx.purchaseOrderRevision.findFirst({ where: { purchaseOrderId: row.id, status: "applied" }, orderBy: { number: "desc" }, select: { number: true } });
    const number = (last?.number || 0) + 1;
    const writes = purchaseOrderRevisionWrites(row, { id: revisionId, number, changes, amount }, { at, actorId: actor.user.id, reason });
    await record({ number, at });
    for (const update of writes.updates) {
      const written = await tx.purchaseOrderLine.updateMany({ where: { id: update.id, purchaseOrderId: row.id, version: update.version }, data: { ...update.data, version: { increment: 1 } } });
      if (written.count !== 1) fail("SYNC_VERSION_CONFLICT", "A purchase order line changed concurrently.", 409, { entityId: update.id });
    }
    for (const line of writes.added) await tx.purchaseOrderLine.create({ data: { ...line, purchaseOrderId: row.id } });
    const { pendingRevision: _decided, ...metadata } = row.metadata || {};
    await tx.purchaseOrder.update({ where: { id: row.id }, data: { ...writes.order, version: { increment: 1 }, metadata: { ...metadata, ...writes.metadata } } });
    return { number, status: writes.order.status };
  }

  // Asks for a change to an approved or issued order. One that raises it
  // waits for approval and leaves the order as it is; any other applies at
  // once (decisions OC1 and OC2). Prices need the permission to see them.
  async function revisePurchaseOrder(id, input = {}, context) {
    const permission = "procurement.purchase_order.revise";
    await actorFor(await db(), context, permission);
    if (!text(input.idempotencyKey)) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = version(input.expectedVersion);
    const reason = text(input.reason);
    if (!reason) fail("PO_ACTION_REASON_REQUIRED", "A reason is required.", 422, [{ field: "reason" }]);
    const optional = (value) => (value === undefined || value === null ? null : text(value));
    const request = {
      lines: (Array.isArray(input.lines) ? input.lines : []).map((line) => ({ purchaseOrderLineId: text(line?.purchaseOrderLineId), quantity: optional(line?.quantity), unitPrice: optional(line?.unitPrice), remove: line?.remove === true })),
      addedLines: (Array.isArray(input.addedLines) ? input.addedLines : []).map((line) => ({ itemId: text(line?.itemId), quantity: optional(line?.quantity), unitPrice: optional(line?.unitPrice), promisedDate: optional(line?.promisedDate) })),
      warehouseId: optional(input.warehouseId),
    };
    return runCommand({
      id, commandType: "purchase_order.revise", permission, input, context,
      payload: { id: text(id), expectedVersion, reason, ...request },
      execute: async (tx, actor, row) => {
        if (!REVISABLE_PURCHASE_ORDER_STATUSES.includes(row.status)) fail("PURCHASE_ORDER_WORKFLOW_CONFLICT", `Cannot change a purchase order from ${row.status}.`, 409, { entityId: row.id, currentStatus: row.status, currentVersion: row.version });
        refusePendingRevision(row, "changing");
        const plan = planPurchaseOrderRevision(row, request, await revisionFacts(tx, actor, row, request), { lineIdFactory: idFactory });
        if (plan.pricesTouched) assertAuthorized({ actor, permission: "procurement.prices.read", tenantId: actor.tenantId });
        const revisionId = idFactory();
        const asked = { id: revisionId, tenantId: actor.tenantId, purchaseOrderId: row.id, reason, changes: plan.changes, approvalRequired: plan.approvalRequired, amountBefore: plan.amount.from, amountAfter: plan.amount.to, requestedById: actor.user.id };
        const metadata = { revisionId, changes: plan.changes, amount: plan.amount, reason };
        if (plan.approvalRequired) {
          const requestedAt = now();
          await tx.purchaseOrderRevision.create({ data: { ...asked, status: "pending", requestedAt } });
          const lineIds = [...plan.changes.lines, ...plan.changes.removed].map((line) => line.purchaseOrderLineId);
          await tx.purchaseOrder.update({ where: { id: row.id }, data: { version: { increment: 1 }, metadata: { ...(row.metadata || {}), pendingRevision: { id: revisionId, requestedById: actor.user.id, requestedAt: serial(requestedAt), lineIds } } } });
          return { action: "purchase_order_change_requested", summary: `request_change purchase order ${row.id}.`, metadata, result: { revisionId, revisionStatus: "pending", revisionNumber: null } };
        }
        const { number } = await applyRevision(tx, actor, row, { id: revisionId, changes: plan.changes, amount: plan.amount, reason, record: ({ number, at }) => tx.purchaseOrderRevision.create({ data: { ...asked, status: "applied", number, requestedAt: at, effectiveAt: at } }) });
        return { action: "purchase_order_revised", summary: `revise purchase order ${row.id}.`, metadata: { ...metadata, revisionNumber: number }, result: { revisionId, revisionStatus: "applied", revisionNumber: number } };
      },
    });
  }

  // Decides a waiting change. Approving needs the approve permission and,
  // unless no one else may, someone other than who asked (OC3); the change
  // then takes effect if the order still allows it. Rejecting needs a reason.
  // Whoever asked can withdraw it.
  const REVISION_DECISIONS = {
    approve: { permission: "procurement.purchase_order.approve", action: "purchase_order_change_approved", summary: "approve_change" },
    reject: { permission: "procurement.purchase_order.reject", action: "purchase_order_change_rejected", summary: "reject_change", status: "rejected", reasonRequired: true },
    withdraw: { permission: "procurement.purchase_order.revise", action: "purchase_order_change_withdrawn", summary: "withdraw_change", status: "withdrawn" },
  };
  async function decideRevision(id, revisionId, decision, input = {}, context) {
    const rule = REVISION_DECISIONS[decision];
    await actorFor(await db(), context, rule.permission);
    if (!text(input.idempotencyKey)) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = version(input.expectedVersion);
    const reason = text(input.reason);
    if (rule.reasonRequired && !reason) fail("PO_ACTION_REASON_REQUIRED", "A reason is required.", 422, [{ field: "reason" }]);
    return runCommand({
      id, commandType: `purchase_order.${decision}_revision`, permission: rule.permission, input, context,
      payload: { id: text(id), revisionId: text(revisionId), expectedVersion, reason },
      execute: async (tx, actor, row) => {
        const revision = await tx.purchaseOrderRevision.findFirst({ where: { id: text(revisionId), tenantId: actor.tenantId, purchaseOrderId: row.id } });
        if (!revision) fail("PURCHASE_ORDER_REVISION_NOT_FOUND", "The change was not found on this purchase order.", 404);
        if (revision.status !== "pending") fail("PURCHASE_ORDER_REVISION_DECIDED", "This change was already decided.", 409, { revisionId: revision.id, revisionStatus: revision.status });
        const decided = { decidedById: actor.user.id, decidedAt: now(), decisionNote: reason || null };
        const metadata = { revisionId: revision.id, changes: revision.changes, amount: { from: decimal(revision.amountBefore), to: decimal(revision.amountAfter) }, reason: reason || null };
        if (decision !== "approve") {
          if (decision === "withdraw" && revision.requestedById !== actor.user.id) fail("PURCHASE_ORDER_REVISION_NOT_YOURS", "Only the person who asked for this change can withdraw it. Someone who approves orders can reject it.", 403);
          await tx.purchaseOrderRevision.update({ where: { id: revision.id }, data: { status: rule.status, ...decided } });
          const { pendingRevision: _decided, ...rest } = row.metadata || {};
          await tx.purchaseOrder.update({ where: { id: row.id }, data: { version: { increment: 1 }, metadata: rest } });
          return { action: rule.action, summary: `${rule.summary} purchase order ${row.id}.`, metadata, result: { revisionId: revision.id, revisionStatus: rule.status, revisionNumber: null } };
        }
        const check = await selfApprovalCheck(tx, { tenantId: actor.tenantId, actorId: actor.user.id, authorIds: [revision.requestedById], permissionCode: rule.permission });
        if (check.blocked) fail("SELF_APPROVAL_BLOCKED", "You asked for this change. Someone else who may approve it has to approve it.", 409, { entityId: row.id });
        // Everything may have been received while the change waited; a closed
        // or cancelled order cannot have a waiting change.
        if (![...REVISABLE_PURCHASE_ORDER_STATUSES, PURCHASE_ORDER_STATUS.FULLY_RECEIVED].includes(row.status)) fail("PURCHASE_ORDER_WORKFLOW_CONFLICT", `Cannot change a purchase order from ${row.status}.`, 409, { entityId: row.id, currentStatus: row.status, currentVersion: row.version });
        const plan = recheckPurchaseOrderRevision(row, revision, await revisionFacts(tx, actor, row, { addedLines: revision.changes.added, warehouseId: revision.changes.warehouse?.to?.id }));
        const { number } = await applyRevision(tx, actor, row, { id: revision.id, changes: revision.changes, amount: plan.amount, reason: revision.reason, record: ({ number, at }) => tx.purchaseOrderRevision.update({ where: { id: revision.id }, data: { status: "applied", number, effectiveAt: at, ...decided } }) });
        return { action: rule.action, summary: `${rule.summary} purchase order ${row.id}.`, metadata: { ...metadata, revisionNumber: number, ...(check.auditFlag ? { selfApproval: check.auditFlag } : {}) }, result: { revisionId: revision.id, revisionStatus: "applied", revisionNumber: number } };
      },
    });
  }

  // The buyer sent the supplier the order as it is now (OC5): FlowChain sends
  // nothing itself. Marks every change not yet sent.
  async function markRevisionSent(id, input = {}, context) {
    const permission = "procurement.purchase_order.revise";
    await actorFor(await db(), context, permission);
    if (!text(input.idempotencyKey)) fail("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 422);
    const expectedVersion = version(input.expectedVersion);
    return runCommand({
      id, commandType: "purchase_order.mark_revision_sent", permission, input, context,
      payload: { id: text(id), expectedVersion },
      execute: async (tx, actor, row) => {
        if (row.status === APPROVED) fail("PURCHASE_ORDER_NOT_ISSUED", "This order was not issued yet. Issue it to the supplier instead.", 409, { entityId: row.id, currentStatus: row.status });
        const sent = await markRevisionsSent(tx, actor, row);
        if (!sent.count) fail("PURCHASE_ORDER_REVISION_ALREADY_SENT", "The supplier already has the latest version of this order.", 409, { entityId: row.id });
        await tx.purchaseOrder.update({ where: { id: row.id }, data: { version: { increment: 1 }, metadata: { ...(row.metadata || {}), revisionSent: true } } });
        return { action: "purchase_order_revision_sent", summary: `send_change purchase order ${row.id}.`, metadata: { revisionNumber: row.metadata?.revisionNumber || null } };
      },
    });
  }

  return {
    readPurchaseOrder,
    listPurchaseOrdersForApproval,
    revisePurchaseOrder,
    approvePurchaseOrderRevision: (id, revisionId, input, context) => decideRevision(id, revisionId, "approve", input, context),
    rejectPurchaseOrderRevision: (id, revisionId, input, context) => decideRevision(id, revisionId, "reject", input, context),
    withdrawPurchaseOrderRevision: (id, revisionId, input, context) => decideRevision(id, revisionId, "withdraw", input, context),
    markPurchaseOrderRevisionSent: markRevisionSent,
    submitPurchaseOrder: (id, input, context) => executeAction(id, "submit", input, context),
    approvePurchaseOrder: (id, input, context) => executeAction(id, "approve", input, context),
    issuePurchaseOrder: (id, input, context) => executeAction(id, "issue", input, context),
    cancelPurchaseOrder: (id, input, context) => executeAction(id, "cancel", input, context),
    closePurchaseOrder: (id, input, context) => executeAction(id, "close", input, context),
    rejectPurchaseOrder: (id, input, context) => executeAction(id, "reject", input, context),
    returnPurchaseOrderForRevision: (id, input, context) => executeAction(id, "return_for_revision", input, context),
    revisePromisedDates,
    editPurchaseOrderDraft,
    closePurchaseOrderLine,
  };
}
