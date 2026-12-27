import { createHash, randomUUID } from "node:crypto";
import { assertAuthorized, can } from "../auth/authorization-service.mjs";
import { resolveProvisionedActor } from "../domain/pilot-identity.mjs";
import {
  PR_TRANSITIONS,
  PURCHASE_ORDER_STATUS,
  PURCHASE_REQUEST_STATUS,
  RFQ_STATUS,
  RFQ_TRANSITIONS,
  canonicalPurchaseRequestLines,
  missingSupplierOverrides,
  procurementError,
  tenantScopedProcurementMasterData,
} from "../domain/procurement-workflow.mjs";
import { receivingDecimalString, receivingDecimalUnits } from "../domain/receiving-transaction-policy.mjs";
import { itemStockUnit, unitOtherThanStock } from "../domain/item-stock-unit.mjs";
import { applyPromisedDateChanges } from "../domain/purchase-order-promise-dates.mjs";
import { mergeOperationalSettings } from "../domain/workspace-settings-contract.mjs";
import { getPrismaClient } from "../persistence/prisma-client.mjs";
import { isTransactionConflict } from "../persistence/transaction-conflict.mjs";
import { allocateDocumentNumber } from "../domain/document-numbering.mjs";
import { isPrismaConcurrencyError } from "../domain/prisma-concurrency-error.mjs";
import { procurementDocumentNumber } from "../../shared/document-numbering.mjs";
import { sanitizeSuggestionTrail } from "../../shared/prefill-suggestions.mjs";
import { mapPurchaseOrder, mapPurchaseRequest, mapRfq } from "../repositories/db-procurement-read-repository.mjs";
import { RFQ_SUPPLIER_PARTICIPATION_STATUS } from "../domain/procurement-status-authority.mjs";
import { listItemSupplierRecords, mapItemSupplierRecord, saveItemSupplierIn } from "../domain/master-data-commands.mjs";
import { boughtInStockUnit } from "../domain/reorder-list.mjs";
import { instantCalendarDay } from "../domain/tenant-calendar-day.mjs";
import { readClientTimezone } from "../domain/tenant-timezone.mjs";
import { approvalAuthorIds, selfApprovalCheck, selfApprovalRefusal } from "../domain/self-approval.mjs";

// Requests have their own codes since design audit C4 (L1-07 = L4-11), so a
// role may raise requests without ordering. The migration that added them
// gave each to the roles holding the purchase-order code these commands used
// before ("read"; "revise" for drafting; "approve" and "reject"). Turning a
// request into an RFQ or purchase orders is ordering, and stays on "revise".
export const PURCHASE_REQUEST_PERMISSIONS = Object.freeze({
  read: "procurement.purchase_request.read",
  create: "procurement.purchase_request.create",
  update: "procurement.purchase_request.create",
  submit: "procurement.purchase_request.submit",
  withdraw: "procurement.purchase_request.submit",
  reopen: "procurement.purchase_request.create",
  cancel: "procurement.purchase_request.create",
  approve: "procurement.purchase_request.approve",
  reject: "procurement.purchase_request.reject",
  createRfq: "procurement.purchase_order.revise",
  createPurchaseOrders: "procurement.purchase_order.revise",
  openRfq: "procurement.purchase_order.revise",
  cancelRfq: "procurement.purchase_order.revise",
  changeRfq: "procurement.purchase_order.revise",
});
const RFQ_NEXT_STATUS = Object.freeze({ open: RFQ_STATUS.OPEN, cancel: RFQ_STATUS.CANCELLED });
const INACTIVE_RFQ_STATUSES = [RFQ_STATUS.CANCELLED, RFQ_STATUS.CLOSED];
// An RFQ a buyer can still change: its due date and who is invited.
const CHANGEABLE_RFQ_STATUSES = [RFQ_STATUS.DRAFT, RFQ_STATUS.OPEN, RFQ_STATUS.COLLECTING_QUOTES];
// A supplier's answer, other than a quote, and where it is recorded from.
const RFQ_SUPPLIER_ANSWERS = Object.freeze({
  decline: { from: [RFQ_SUPPLIER_PARTICIPATION_STATUS.PLANNED, RFQ_SUPPLIER_PARTICIPATION_STATUS.INVITED_INTERNAL], to: RFQ_SUPPLIER_PARTICIPATION_STATUS.DECLINED },
  reopen: { from: [RFQ_SUPPLIER_PARTICIPATION_STATUS.DECLINED], to: RFQ_SUPPLIER_PARTICIPATION_STATUS.INVITED_INTERNAL },
});

const NEXT_STATUS = Object.freeze({
  submit: PURCHASE_REQUEST_STATUS.SUBMITTED,
  approve: PURCHASE_REQUEST_STATUS.APPROVED,
  reject: PURCHASE_REQUEST_STATUS.REJECTED,
  withdraw: PURCHASE_REQUEST_STATUS.DRAFT,
  // A rejected request goes back to draft to be revised (design audit L1-16).
  reopen: PURCHASE_REQUEST_STATUS.DRAFT,
  cancel: PURCHASE_REQUEST_STATUS.CANCELLED,
});
// The statuses an action starts from, where the status table alone would
// allow more: withdraw takes a request out of approval, reopen revives a
// rejected one.
const ACTION_FROM = Object.freeze({
  withdraw: [PURCHASE_REQUEST_STATUS.SUBMITTED, PURCHASE_REQUEST_STATUS.APPROVED],
  reopen: [PURCHASE_REQUEST_STATUS.REJECTED],
});
// A PO that no longer stands for the request's demand: cancelled, or
// rejected (design audit L1-09; the downstream check also counted rejected
// POs as live, so the request could not be converted again).
export const ENDED_PURCHASE_ORDER_STATUSES = Object.freeze([PURCHASE_ORDER_STATUS.CANCELLED, PURCHASE_ORDER_STATUS.REJECTED]);

const SCALE = 10_000n;
const text = (value) => String(value ?? "").trim();
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const serial = (value) => value?.toISOString?.() || value || null;
// The internal id (global primary key). The number people see is separate:
// the workspace's next PREFIX-YYYYMM-NNNN, assigned in the creating
// transaction (nextNumber below).
const documentId = (prefix) => `${prefix}-${randomUUID().slice(0, 8).toUpperCase()}`;
const numberOf = procurementDocumentNumber;
const NUMBERED_MODEL = Object.freeze({ purchase_request: "purchaseRequest", rfq: "rfq", purchase_order: "purchaseOrder" });
const fail = (code, message, status = 400, details = [], extra = {}) => { throw procurementError(code, message, details, status, extra); };

function units(value, field) {
  try {
    return receivingDecimalUnits(String(value));
  } catch {
    return fail("LINE_VALUE_INVALID", `${field} must be a number with at most four decimal places.`, 400, [{ field }]);
  }
}
// Four-place fixed point multiply, rounded half up; inputs are non-negative.
const multiply = (left, right) => (left * right + SCALE / 2n) / SCALE;

function currencyCode(value, field) {
  const code = text(value).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) fail("CURRENCY_INVALID", `${field} must be a three-letter currency code.`, 400, [{ field }]);
  return code;
}

function dateOnly(value, field) {
  const raw = text(value);
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) fail("DATE_INVALID", `${field} must be a YYYY-MM-DD date.`, 400, [{ field }]);
  return raw;
}

// A PO line must be in its item's stock unit, since no conversion between
// units is recorded (item-stock-unit.mjs). A request saved before that rule,
// or whose item's unit changed since, is refused here rather than turned into
// a PO whose receipt would book boxes as pieces.
// What converting an approved request makes: one PO per supplier, currency
// and delivery warehouse; and what refuses it, first problem first:
// - a line without a supplier, currency or warehouse;
// - a line priced at 0: the request's price is an estimate, the PO's a
//   promise to the supplier, so nobody's 0 becomes an approved PO (L1-03);
// - a supplier that is not active, a draft one included (L1-28).
export async function purchaseOrderPlan(client, tenantId, row) {
  const issues = [];
  const lines = row.lines || [];
  const missing = lines.flatMap((line, index) => ["supplierId", "currency", "targetWarehouseId"].filter((field) => !text(line.metadata?.[field])).map((field) => ({ field: `lines.${index}.${field}` })));
  if (!lines.length || missing.length) issues.push({ code: "DIRECT_PO_NOT_ALLOWED", message: "Every line needs a supplier, a currency and a delivery warehouse before a PO can be created.", details: missing.length ? missing : [{ field: "lines" }] });
  const unpriced = lines.flatMap((line, index) => receivingDecimalUnits(String(line.amount ?? "0")) > 0n ? [] : [{ field: `lines.${index}.${line.quantity === null ? "estimatedAmount" : "estimatedUnitPrice"}` }]);
  if (unpriced.length) issues.push({ code: "PURCHASE_REQUEST_LINE_UNPRICED", message: "Every line needs a price above 0 before a PO can be created.", details: unpriced });
  const supplierIds = [...new Set(lines.map((line) => text(line.metadata?.supplierId)).filter(Boolean))];
  const suppliers = supplierIds.length ? await client.supplier.findMany({ where: { tenantId, id: { in: supplierIds } }, select: { id: true, status: true } }) : [];
  const statusOf = new Map(suppliers.map((supplier) => [supplier.id, text(supplier.status || "active").toLowerCase()]));
  const inactive = lines.flatMap((line, index) => {
    const supplierId = text(line.metadata?.supplierId);
    return supplierId && statusOf.get(supplierId) !== "active" ? [{ field: `lines.${index}.supplierId`, supplierId, supplierStatus: statusOf.get(supplierId) || null }] : [];
  });
  if (inactive.length) issues.push({ code: "SUPPLIER_NOT_ACTIVE", message: "A line's supplier is not active. Activate the supplier or choose another before creating the PO.", details: inactive });
  const groups = new Map();
  for (const line of lines) {
    const meta = line.metadata || {};
    const groupKey = [meta.supplierId, meta.currency, meta.targetWarehouseId].join("::");
    if (!groups.has(groupKey)) groups.set(groupKey, { supplierId: meta.supplierId, supplierName: text(meta.supplierSnapshot?.supplierName) || null, currency: meta.currency, warehouseId: meta.targetWarehouseId, lines: [] });
    groups.get(groupKey).lines.push(line);
  }
  return { issues, groups };
}

async function assertLinesInStockUnit(tx, tenantId, lines) {
  const itemIds = [...new Set(lines.map((line) => text(line.itemId)).filter(Boolean))];
  if (!itemIds.length) return;
  const items = new Map((await tx.item.findMany({ where: { tenantId, id: { in: itemIds } }, select: { id: true, sku: true, unit: true, metadata: true } })).map((item) => [item.id, item]));
  const details = [];
  lines.forEach((line, index) => {
    const item = items.get(text(line.itemId));
    const stockUnit = itemStockUnit(item);
    const unit = unitOtherThanStock(stockUnit, [line.unit]);
    if (unit) details.push({ field: `lines.${index}.unit`, code: "PURCHASE_UNIT_CONVERSION_MISSING", sku: item.sku, unit, stockUnit, message: `${item.sku} is requested in ${unit} but stocked in ${stockUnit}, and no conversion between the two is recorded.` });
  });
  if (details.length) fail("PURCHASE_UNIT_CONVERSION_MISSING", `${details[0].message} Cancel this request and request the item in ${details[0].stockUnit}.`, 422, details);
}

const versionOf = (row) => Number(row?.metadata?.version ?? 0);
const decimalText =(value) => value === null || value === undefined ? null : receivingDecimalString(receivingDecimalUnits(String(value)));
function expected(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) fail("VERSION_INVALID", "expectedVersion must be a non-negative integer.", 422, [{ field: "expectedVersion" }]);
  return parsed;
}
function assertCurrentVersion(row, expectedVersion) {
  const currentVersion = versionOf(row);
  if (currentVersion !== expectedVersion) fail("VERSION_CONFLICT", "This purchase request was changed by someone else. Reload it and try again.", 409, [], { entityId: row.id, expectedVersion, currentVersion });
}

// Turns validated canonical lines into PurchaseRequestLine rows with exact
// four-place amounts. The PR total is only kept when every line uses the PR
// currency: amounts in different currencies are never added together.
function persistableLines(lines, headerCurrency) {
  let total = 0n;
  let singleCurrency = true;
  const rows = lines.map((line, index) => {
    const currency = currencyCode(line.currency || headerCurrency, `lines.${index}.currency`);
    const byAmount = line.lineBasis === "amount";
    const quantity = byAmount ? null : units(line.quantity, `lines.${index}.quantity`);
    const unitPrice = byAmount ? null : units(line.estimatedUnitPrice, `lines.${index}.estimatedUnitPrice`);
    const amount = byAmount ? units(line.estimatedAmount, `lines.${index}.estimatedAmount`) : multiply(quantity, unitPrice);
    if (currency !== headerCurrency) singleCurrency = false;
    total += amount;
    return {
      id: randomUUID(),
      itemId: line.itemId || null,
      sku: line.sku || null,
      itemName: text(line.itemNameSnapshot || line.itemName) || null,
      quantity: quantity === null ? null : receivingDecimalString(quantity),
      unit: text(line.unitSnapshot || line.unit) || null,
      unitPrice: unitPrice === null ? null : receivingDecimalString(unitPrice),
      amount: receivingDecimalString(amount),
      metadata: {
        clientLineId: text(line.lineId) || null,
        sourceType: line.sourceType || line.lineType,
        lineBasis: line.lineBasis || "quantity",
        supplierId: line.supplierId,
        supplierSnapshot: line.supplierSnapshot || null,
        currency,
        targetWarehouseId: text(line.targetWarehouseId || line.warehouseId) || null,
        needByDate: dateOnly(line.needByDate, `lines.${index}.needByDate`),
        serviceStartDate: text(line.serviceStartDate) || null,
        serviceEndDate: text(line.serviceEndDate) || null,
        specificationSnapshot: text(line.specificationSnapshot) || null,
        commodityId: text(line.commodityId) || null,
        internalLineComment: text(line.internalLineComment) || null,
        // Why a supplier other than the item's preferred one was chosen.
        ...(line.supplierOverride ? { supplierOverride: line.supplierOverride } : {}),
      },
    };
  });
  const suppliers = [...new Set(rows.map((row) => row.metadata.supplierId))];
  return {
    rows,
    amount: singleCurrency ? receivingDecimalString(total) : null,
    supplierId: suppliers.length === 1 ? suppliers[0] : null,
    supplierName: suppliers.length === 1 ? text(rows[0].metadata.supplierSnapshot?.supplierName) || null : null,
  };
}

// The audit row's list of lines that use a supplier other than the item's
// preferred one, with the reason given.
// A line with missingReason was saved before a reason was asked for (see
// missingSupplierOverrides) and is listed with reasonCode null.
function supplierOverrideAudit(rows, extra = () => ({})) {
  return rows
    .filter((row) => row.metadata?.supplierOverride)
    .map((row) => {
      const override = row.metadata.supplierOverride;
      return { clientLineId: row.metadata.clientLineId || null, ...extra(row), itemId: row.itemId || null, supplierId: row.metadata.supplierId, preferredSupplierId: override.preferredSupplierId || null, reasonCode: override.reasonCode || null, note: override.note || null, ...(override.missingReason ? { missingReason: true } : {}) };
    });
}
const withOverrides = (list) => (list.length ? { supplierOverrides: list } : {});

export function createProcurementRequestCommandService({ prisma, masterData, env = process.env, idFactory = randomUUID, now = () => new Date() } = {}) {
  const db = async () => prisma || getPrismaClient(env);
  const actorFor = async (client, context, permission) => {
    const actor = await resolveProvisionedActor(client, context?.identity || context);
    assertAuthorized({ actor, permission, tenantId: actor.tenantId });
    return actor;
  };
  const validateLines = async (lines, tenantId) => {
    if (!Array.isArray(lines) || !lines.length) fail("LINES_REQUIRED", "A purchase request needs at least one line.", 400, [{ field: "lines" }]);
    if (!masterData) fail("MASTER_DATA_UNAVAILABLE", "Master data is not configured.", 503);
    return canonicalPurchaseRequestLines(lines, tenantScopedProcurementMasterData(masterData, tenantId));
  };
  // Each saved line's supplierOverride as it should read now: its recorded
  // reason, a "no reason recorded" mark when it skips the item's preferred
  // supplier without one, or null. Never refuses anything.
  // Read before the command's transaction (master data has its own
  // connection), as a map by line id; null when it could not be read, and
  // then nothing is marked.
  const currentOverrides = async (id, context, permission) => {
    if (!masterData) return null;
    try {
      const client = await db();
      const actor = await actorFor(client, context, permission);
      const row = await readRequest(client, actor.tenantId, id);
      if (!row) return null;
      const overrides = await missingSupplierOverrides(row.lines, tenantScopedProcurementMasterData(masterData, actor.tenantId));
      return new Map(row.lines.map((line, index) => [line.id, overrides[index]]));
    } catch {
      return null;
    }
  };
  const readRequest = async (client, tenantId, id) => client.purchaseRequest.findFirst({ where: { id: text(id), tenantId }, include: { lines: { orderBy: { id: "asc" } } } });
  const lockRequest = async (tx, tenantId, id) => {
    await tx.$queryRawUnsafe('SELECT "id" FROM "PurchaseRequest" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', tenantId, text(id));
    const row = await readRequest(tx, tenantId, id);
    if (!row) fail("ENTITY_NOT_FOUND", "Purchase request was not found.", 404);
    return row;
  };
  const timelineEntry = (action, actor, reason) => ({ action, actorId: actor.user.id, at: serial(now()), reason: text(reason) || null });
  // The workspace's next number for a new purchase request, RFQ or purchase
  // order (shared/document-numbering.mjs), inside the creating transaction.
  // A number another document of the type already shows, as its number or
  // as the id an older document shows, is skipped.
  const nextNumber = (tx, tenantId, documentType) => allocateDocumentNumber(tx, {
    tenantId, documentType, at: now(),
    isTaken: async (number) => Boolean(await tx[NUMBERED_MODEL[documentType]].findFirst({ where: { tenantId, OR: [{ number }, { id: number }] }, select: { id: true } })),
  });

  // Runs one command exactly once per (tenant, commandType, idempotencyKey):
  // a repeat with the same payload returns the stored result, a repeat with a
  // different payload is refused. The write, its audit row and the execution
  // record commit together. When the client sends no key, the key is derived
  // from the target, the expected version and the payload, so a resend is a
  // replay and a changed request still meets the version check.
  // `attempts` above one runs a transaction that lost a serialization
  // conflict again: every create advances the workspace's number sequence
  // row for its type, so two documents saved at once meet there and the
  // later one takes the next number on its next attempt.
  async function runCommand({ context, permission, commandType, idempotencyKey, derivedKey, payload, execute, attempts = 1 }) {
    const client = await db();
    const initial = await actorFor(client, context, permission);
    const requestHash = hash(payload);
    const key = text(idempotencyKey) || `${derivedKey}:${requestHash.slice(0, 24)}`;
    const where = { tenantId_commandType_idempotencyKey: { tenantId: initial.tenantId, commandType, idempotencyKey: key } };
    const replay = (row) => {
      if (!row) return null;
      if (row.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD", "The idempotency key was reused with a different payload.", 409);
      if (row.status !== "completed" || !row.resultPayload) fail("COMMAND_EXECUTION_IN_PROGRESS", "The command is already in progress.", 409);
      return { ...row.resultPayload, idempotentReplay: true };
    };
    for (let attempt = 1; ; attempt += 1) {
      const prior = replay(await client.businessCommandExecution.findUnique({ where }));
      if (prior) return prior;
      try {
        return await client.$transaction(async (tx) => {
          const actor = await actorFor(tx, context, permission);
          const inside = replay(await tx.businessCommandExecution.findUnique({ where }));
          if (inside) return inside;
          const execution = await tx.businessCommandExecution.create({ data: { id: idFactory(), tenantId: actor.tenantId, commandType, idempotencyKey: key, requestHash, status: "pending" } });
          const { result, entityType, entityId, audit } = await execute(tx, actor, { idempotencyKey: key });
          await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_request_command_service", module: "procurement", entityType, entityId, ...audit, metadata: { commandType, idempotencyKey: key, ...(audit.metadata || {}) } } });
          await tx.businessCommandExecution.update({ where: { id: execution.id }, data: { status: "completed", entityType, entityId, resultPayload: result, completedAt: now() } });
          return { ...result, idempotentReplay: false };
        }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 30_000 });
      } catch (error) {
        if (error?.code === "P2002") {
          const committed = replay(await client.businessCommandExecution.findUnique({ where }));
          if (committed) return committed;
        }
        if (attempt < attempts && (isTransactionConflict(error) || isPrismaConcurrencyError(error))) {
          await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.floor(Math.random() * 20)));
          continue;
        }
        throw error;
      }
    }
  }

  // The request's number is the workspace's next PR-YYYYMM-NNNN, assigned in
  // the creating transaction; a number the client sends is ignored and is
  // not part of the request fingerprint.
  // automation: { ruleId, ruleVersion, runId } of the standing instruction
  // that drafts it (automation-service.mjs). It is an argument of its own and
  // never read from input, so no request sent to the server can claim it.
  async function createPurchaseRequest(input = {}, context, { automation = null } = {}) {
    const client = await db();
    const actor = await actorFor(client, context, PURCHASE_REQUEST_PERMISSIONS.create);
    const lines = await validateLines(input.lines, actor.tenantId);
    const tenant = await client.tenant.findUnique({ where: { id: actor.tenantId }, select: { currency: true } });
    const currency = currencyCode(input.defaultCurrency || input.currency || tenant?.currency, "defaultCurrency");
    const needBy = dateOnly(input.defaultNeedByDate, "defaultNeedByDate");
    const persisted = persistableLines(lines, currency);
    const id = documentId("PR");
    // Which values a prefilled form suggested and what the user did with
    // them: codes and ids only. It goes to the audit row, outside the
    // idempotency payload, so it never changes what the request means.
    const suggestions = sanitizeSuggestionTrail(input.suggestionTrail);
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.create,
      commandType: "purchase_request.create",
      // Without a client key every create is a new request.
      idempotencyKey: input.idempotencyKey || idFactory(),
      payload: { departmentId: text(input.departmentId), currency, needBy, lines: persisted.rows.map(({ id: _id, ...row }) => row) },
      attempts: 5,
      execute: async (tx, commandActor) => {
        const number = await nextNumber(tx, commandActor.tenantId, "purchase_request");
        // No department given: the requester's own, from their profile, then
        // operations, the form's default. A request the assistant's form made
        // is recorded as the assistant's (design audit 2026-11-15, L5-24: every
        // chat request was "operations" and "manual").
        const departmentId = text(input.departmentId) || text(commandActor.user?.department) || "operations";
        const source = automation ? "automation" : suggestions?.origin === "ai_assistant" ? "ai_assistant" : "manual";
        const created = await tx.purchaseRequest.create({
          data: {
            id, number, tenantId: commandActor.tenantId, status: PURCHASE_REQUEST_STATUS.DRAFT,
            requester: commandActor.user.id, supplierId: persisted.supplierId, supplierName: persisted.supplierName,
            requiredDate: needBy ? new Date(`${needBy}T00:00:00Z`) : null, amount: persisted.amount, currency,
            reason: text(input.reason) || null, source,
            metadata: { version: 1, requesterId: commandActor.user.id, departmentId, procurementPath: "undecided", emergencyPurchase: Boolean(input.emergencyPurchase), singleSource: Boolean(input.singleSource), ...(automation ? { automation } : {}), timeline: [timelineEntry("create", commandActor)] },
            lines: { create: persisted.rows },
          },
        });
        const purchaseRequest = mapPurchaseRequest(await readRequest(tx, commandActor.tenantId, created.id));
        return { result: purchaseRequest, entityType: "PurchaseRequest", entityId: created.id, audit: { action: "purchase_request_created", summary: `Created purchase request ${number}.`, metadata: { version: 1, number, amount: persisted.amount, currency, ...withOverrides(supplierOverrideAudit(persisted.rows)), ...(suggestions ? { suggestions } : {}), ...(automation ? { automation } : {}) } } };
      },
    });
  }

  async function updatePurchaseRequestDraft(id, input = {}, context) {
    const client = await db();
    const actor = await actorFor(client, context, PURCHASE_REQUEST_PERMISSIONS.update);
    const expectedVersion = expected(input.expectedVersion);
    const lines = input.lines === undefined ? null : await validateLines(input.lines, actor.tenantId);
    const payload = { id: text(id), expectedVersion, departmentId: input.departmentId ?? null, defaultCurrency: input.defaultCurrency ?? null, defaultNeedByDate: input.defaultNeedByDate ?? null, lines };
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.update,
      commandType: "purchase_request.update",
      idempotencyKey: input.idempotencyKey,
      derivedKey: `purchase_request.update:${text(id)}:v${expectedVersion}`,
      payload,
      execute: async (tx, commandActor) => {
        const row = await lockRequest(tx, commandActor.tenantId, id);
        assertCurrentVersion(row, expectedVersion);
        if (row.status !== PURCHASE_REQUEST_STATUS.DRAFT) fail("INVALID_STATE_TRANSITION", "Only a draft purchase request can be edited.", 409, [], { currentStatus: row.status, currentVersion: versionOf(row) });
        const currency = input.defaultCurrency === undefined ? row.currency : currencyCode(input.defaultCurrency, "defaultCurrency");
        const needBy = input.defaultNeedByDate === undefined ? serial(row.requiredDate)?.slice(0, 10) || null : dateOnly(input.defaultNeedByDate, "defaultNeedByDate");
        const persisted = lines ? persistableLines(lines, currency) : null;
        const version = versionOf(row) + 1;
        if (persisted) await tx.purchaseRequestLine.deleteMany({ where: { purchaseRequestId: row.id } });
        await tx.purchaseRequest.update({
          where: { id: row.id },
          data: {
            currency,
            requiredDate: needBy ? new Date(`${needBy}T00:00:00Z`) : null,
            ...(persisted ? { amount: persisted.amount, supplierId: persisted.supplierId, supplierName: persisted.supplierName, lines: { create: persisted.rows } } : {}),
            ...(input.reason !== undefined ? { reason: text(input.reason) || null } : {}),
            metadata: { ...(row.metadata || {}), version, ...(input.departmentId !== undefined ? { departmentId: text(input.departmentId) } : {}), timeline: [...(row.metadata?.timeline || []), timelineEntry("update", commandActor)] },
          },
        });
        const purchaseRequest = mapPurchaseRequest(await readRequest(tx, commandActor.tenantId, row.id));
        return { result: purchaseRequest, entityType: "PurchaseRequest", entityId: row.id, audit: { action: "purchase_request_updated", summary: `Updated purchase request ${numberOf(row)}.`, metadata: { expectedVersion, version, ...(persisted ? withOverrides(supplierOverrideAudit(persisted.rows)) : {}) } } };
      },
    });
  }

  async function transitionPurchaseRequest(id, action, input = {}, context) {
    const next = NEXT_STATUS[action];
    if (!next) fail("UNSUPPORTED_ACTION", `Unsupported purchase request action: ${action}.`, 400);
    const expectedVersion = expected(input.expectedVersion);
    const reason = text(input.reason);
    if (action === "reject" && !reason) fail("REJECT_REASON_REQUIRED", "A reason is required to reject a purchase request.", 400, [{ field: "reason" }]);
    const commandType = `purchase_request.${action}`;
    const overrides = action === "submit" ? await currentOverrides(id, context, PURCHASE_REQUEST_PERMISSIONS.submit) : null;
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS[action],
      commandType,
      idempotencyKey: input.idempotencyKey,
      derivedKey: `${commandType}:${text(id)}:v${expectedVersion}`,
      payload: { id: text(id), action, expectedVersion, reason },
      execute: async (tx, actor) => {
        const row = await lockRequest(tx, actor.tenantId, id);
        assertCurrentVersion(row, expectedVersion);
        if (!(PR_TRANSITIONS[row.status] || []).includes(next) || (ACTION_FROM[action] && !ACTION_FROM[action].includes(row.status))) fail("INVALID_STATE_TRANSITION", `A ${row.status} purchase request cannot be moved to ${next}.`, 409, [], { currentStatus: row.status, currentVersion: versionOf(row) });
        // Cancelling a request that left its author (submitted or approved)
        // says why; a draft is the author's own (design audit L1-16).
        if (action === "cancel" && row.status !== PURCHASE_REQUEST_STATUS.DRAFT && !reason) fail("CANCEL_REASON_REQUIRED", "A reason is required to cancel a submitted or approved purchase request.", 400, [{ field: "reason" }]);
        // Who raised or submitted the request does not approve it, unless no
        // one else may; then the audit row says so (design audit C4).
        let selfApproval = null;
        if (action === "approve") {
          const check = await selfApprovalCheck(tx, { tenantId: actor.tenantId, actorId: actor.user.id, authorIds: approvalAuthorIds("purchase_request", row), permissionCode: PURCHASE_REQUEST_PERMISSIONS.approve });
          if (check.blocked) { const refusal = selfApprovalRefusal("purchase request"); fail(refusal.code, refusal.message, refusal.status); }
          selfApproval = check.auditFlag;
        }
        // Withdrawing or cancelling an approved PR must not orphan its RFQ or POs.
        if (row.status === PURCHASE_REQUEST_STATUS.APPROVED) await assertNoActiveDownstream(tx, actor.tenantId, row.id);
        const version = versionOf(row) + 1;
        // On submit, a line that skips the item's preferred supplier with no
        // reason (saved before reasons were asked, or before the item had a
        // preferred supplier) is marked so the approver sees it; submitting
        // is never refused for it.
        let missingOverrides = [];
        if (overrides) {
          const marked = row.lines.map((line) => {
            const current = line.metadata?.supplierOverride || null;
            const wanted = overrides.get(line.id);
            return { line, current, wanted: wanted === undefined || current?.reasonCode ? current : wanted };
          });
          for (const { line, current, wanted } of marked) {
            if (JSON.stringify(wanted) === JSON.stringify(current)) continue;
            const { supplierOverride: _previous, ...rest } = line.metadata || {};
            await tx.purchaseRequestLine.update({ where: { id: line.id }, data: { metadata: wanted ? { ...rest, supplierOverride: wanted } : rest } });
          }
          missingOverrides = supplierOverrideAudit(marked.map(({ line, wanted }) => ({ ...line, metadata: { ...(line.metadata || {}), supplierOverride: wanted } }))).filter((entry) => entry.missingReason);
        }
        await tx.purchaseRequest.update({
          where: { id: row.id },
          data: {
            status: next,
            metadata: { ...(row.metadata || {}), version, lastAction: action, lastActorId: actor.user.id, lastReason: reason || null, timeline: [...(row.metadata?.timeline || []), timelineEntry(action, actor, reason)] },
          },
        });
        const purchaseRequest = mapPurchaseRequest(await readRequest(tx, actor.tenantId, row.id));
        return { result: purchaseRequest, entityType: "PurchaseRequest", entityId: row.id, audit: { action: `purchase_request_${action}`, summary: `${action} purchase request ${numberOf(row)}.`, metadata: { expectedVersion, version, from: row.status, to: next, reason: reason || null, ...(missingOverrides.length ? { supplierOverridesMissing: missingOverrides } : {}), ...(selfApproval ? { selfApproval } : {}) } } };
      },
    });
  }

  // An approved PR feeds either one open RFQ or its purchase orders, never both.
  async function assertNoActiveDownstream(tx, tenantId, purchaseRequestId) {
    const po = await tx.purchaseOrder.findFirst({ where: { tenantId, sourceRequestId: purchaseRequestId, status: { notIn: [...ENDED_PURCHASE_ORDER_STATUSES] } }, select: { id: true, number: true, metadata: true } });
    if (po) fail("DOWNSTREAM_OBJECT_ALREADY_EXISTS", `Purchase order ${numberOf(po)} already exists for this purchase request.`, 409, [], { entityId: po.id });
    const rfq = await tx.rfq.findFirst({ where: { tenantId, sourceRequestId: purchaseRequestId, status: { notIn: INACTIVE_RFQ_STATUSES } }, select: { id: true, number: true } });
    if (rfq) fail("DOWNSTREAM_OBJECT_ALREADY_EXISTS", `RFQ ${numberOf(rfq)} is still open for this purchase request.`, 409, [], { entityId: rfq.id });
  }
  const assertApproved = (row) => {
    if (row.status !== PURCHASE_REQUEST_STATUS.APPROVED) fail("INVALID_STATE_TRANSITION", "Only an approved purchase request can be sourced.", 409, [], { currentStatus: row.status, currentVersion: versionOf(row) });
  };
  const sourcedRequest = (row, actor, action, patch = {}) => ({
    ...patch,
    metadata: { ...(row.metadata || {}), ...(patch.metadata || {}), version: versionOf(row) + 1, lastAction: action, lastActorId: actor.user.id, timeline: [...(row.metadata?.timeline || []), timelineEntry(action, actor)] },
  });

  // A step the RFQ's command takes on its request, in the request's own history
  // too: the command's audit row is the RFQ's.
  const auditRequest = (tx, actor, row, { action, summary, metadata }) => tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_request_command_service", module: "procurement", action, entityType: "PurchaseRequest", entityId: row.id, summary, metadata } });

  async function createRfqFromPurchaseRequest(id, input = {}, context) {
    const expectedVersion = expected(input.expectedVersion);
    const dueDate = dateOnly(input.dueDate, "dueDate");
    const invitedSupplierIds = [...new Set((Array.isArray(input.invitedSupplierIds) ? input.invitedSupplierIds : []).map(text).filter(Boolean))].sort();
    const title = text(input.title);
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.createRfq,
      commandType: "purchase_request.create_rfq",
      idempotencyKey: input.idempotencyKey,
      derivedKey: `purchase_request.create_rfq:${text(id)}:v${expectedVersion}`,
      payload: { id: text(id), expectedVersion, dueDate, invitedSupplierIds, title },
      attempts: 5,
      execute: async (tx, actor) => {
        const row = await lockRequest(tx, actor.tenantId, id);
        assertCurrentVersion(row, expectedVersion);
        assertApproved(row);
        await assertNoActiveDownstream(tx, actor.tenantId, row.id);
        const suppliers = invitedSupplierIds.length ? await tx.supplier.findMany({ where: { tenantId: actor.tenantId, id: { in: invitedSupplierIds } } }) : [];
        for (const supplierId of invitedSupplierIds) {
          const supplier = suppliers.find((entry) => entry.id === supplierId);
          if (!supplier || text(supplier.status || "active").toLowerCase() !== "active") fail("SUPPLIER_NOT_FOUND", `Supplier ${supplierId} is not an active supplier of this workspace.`, 400, [{ field: "invitedSupplierIds" }]);
        }
        // The RFQ's number is the workspace's next RFQ-YYYYMM-NNNN.
        const rfqId = documentId("RFQ");
        const rfqNumber = await nextNumber(tx, actor.tenantId, "rfq");
        await tx.rfq.create({ data: {
          id: rfqId, number: rfqNumber, tenantId: actor.tenantId, title: title || `RFQ for ${numberOf(row)}`, status: RFQ_STATUS.DRAFT,
          supplierCount: invitedSupplierIds.length, respondedSupplierCount: 0,
          dueDate: dueDate ? new Date(`${dueDate}T00:00:00Z`) : row.requiredDate, sourceRequestId: row.id, currency: row.currency,
          metadata: { version: 1, createdBy: actor.user.id, sourcePurchaseRequestVersion: versionOf(row), invitedSupplierIds, timeline: [timelineEntry("create", actor)] },
        } });
        await tx.rfqLine.createMany({ data: row.lines.map((line) => ({
          id: idFactory(), tenantId: actor.tenantId, rfqId, itemId: line.itemId, sku: line.sku, itemName: line.itemName, quantity: line.quantity, unit: line.unit,
          metadata: { sourcePurchaseRequestLineId: line.id, requiredDate: line.metadata?.needByDate || null, warehouseId: line.metadata?.targetWarehouseId || null, targetUnitPrice: decimalText(line.unitPrice) },
        })) });
        if (invitedSupplierIds.length) await tx.rfqSupplierParticipation.createMany({ data: invitedSupplierIds.map((supplierId) => ({ id: idFactory(), tenantId: actor.tenantId, rfqId, supplierId, status: "planned", metadata: { createdBy: actor.user.id } })) });
        await tx.purchaseRequest.update({ where: { id: row.id }, data: sourcedRequest(row, actor, "create_rfq", { linkedRfqId: rfqId, metadata: { procurementPath: "rfq" } }) });
        await auditRequest(tx, actor, row, { action: "rfq_created_from_purchase_request", summary: `RFQ ${rfqNumber} was created from purchase request ${numberOf(row)}.`, metadata: { rfqNumber } });
        const rfq = await tx.rfq.findUnique({ where: { id: rfqId }, include: { lines: true } });
        const purchaseRequest = mapPurchaseRequest(await readRequest(tx, actor.tenantId, row.id));
        return { result: { purchaseRequest, rfq: mapRfq(rfq) }, entityType: "Rfq", entityId: rfqId, audit: { action: "rfq_created_from_purchase_request", summary: `Created RFQ ${rfqNumber} from purchase request ${numberOf(row)}.`, metadata: { purchaseRequestId: row.id, rfqNumber, expectedVersion, invitedSupplierIds, currency: row.currency } } };
      },
    });
  }

  async function lockRfq(tx, tenantId, id, expectedVersion) {
    await tx.$queryRawUnsafe('SELECT "id" FROM "Rfq" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', tenantId, text(id));
    const row = await tx.rfq.findFirst({ where: { id: text(id), tenantId } });
    if (!row) fail("ENTITY_NOT_FOUND", "RFQ was not found.", 404);
    const currentVersion = versionOf(row);
    if (currentVersion !== expectedVersion) fail("VERSION_CONFLICT", "This RFQ was changed by someone else. Reload it and try again.", 409, [], { entityId: row.id, expectedVersion, currentVersion });
    return row;
  }
  // Refuses a change to an RFQ that has ended or whose award is recorded.
  async function assertRfqChangeable(tx, row, statuses) {
    if (!statuses.includes(row.status)) fail("INVALID_STATE_TRANSITION", `A ${row.status} RFQ cannot be changed.`, 409, [], { currentStatus: row.status });
    const award = await tx.rfqAwardDecision.findUnique({ where: { tenantId_rfqId: { tenantId: row.tenantId, rfqId: row.id } }, select: { id: true } });
    if (award) fail("RFQ_ALREADY_AWARDED", "This RFQ has an award, so it can no longer be changed.", 409, [], { awardDecisionId: award.id });
  }
  // The RFQ row after a change: its version, who changed it and what.
  const changedRfq = (row, actor, action, entries) => ({ ...(row.metadata || {}), version: versionOf(row) + 1, lastAction: action, lastActorId: actor.user.id, timeline: [...(row.metadata?.timeline || []), ...entries] });

  // Changes an RFQ that still takes quotes: a new due date, more suppliers to
  // invite, or both. Quotes already recorded stay. Nothing is sent to anyone.
  async function changeRfq(id, input = {}, context) {
    const expectedVersion = expected(input.expectedVersion);
    const dueDate = dateOnly(input.dueDate, "dueDate");
    const addSupplierIds = [...new Set((Array.isArray(input.addSupplierIds) ? input.addSupplierIds : []).map(text).filter(Boolean))].sort();
    if (!dueDate && !addSupplierIds.length) fail("NOTHING_TO_CHANGE", "Give a new due date or a supplier to invite.", 400);
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.changeRfq,
      commandType: "rfq.change",
      idempotencyKey: input.idempotencyKey,
      derivedKey: `rfq.change:${text(id)}:v${expectedVersion}:${hash([dueDate, addSupplierIds]).slice(0, 16)}`,
      payload: { id: text(id), expectedVersion, dueDate, addSupplierIds },
      execute: async (tx, actor) => {
        const row = await lockRfq(tx, actor.tenantId, id, expectedVersion);
        await assertRfqChangeable(tx, row, CHANGEABLE_RFQ_STATUSES);
        const entries = [], changes = {};
        const from = serial(row.dueDate)?.slice(0, 10) || null;
        if (dueDate && dueDate !== from) {
          const today = instantCalendarDay(now(), await readClientTimezone(tx, actor.tenantId));
          if (dueDate < today) fail("DUE_DATE_PAST", "The due date must be today or later.", 400, [{ field: "dueDate" }]);
          changes.dueDate = { from, to: dueDate };
          entries.push({ ...timelineEntry("change_due_date", actor), dueDate: changes.dueDate });
        }
        if (addSupplierIds.length) {
          const suppliers = await tx.supplier.findMany({ where: { tenantId: actor.tenantId, id: { in: addSupplierIds } }, select: { id: true, name: true, status: true } });
          const active = new Map(suppliers.filter((supplier) => text(supplier.status || "active").toLowerCase() === "active").map((supplier) => [supplier.id, supplier]));
          const unknown = addSupplierIds.find((supplierId) => !active.has(supplierId));
          if (unknown) fail("SUPPLIER_NOT_FOUND", `Supplier ${unknown} is not an active supplier of this workspace.`, 400, [{ field: "addSupplierIds" }]);
          const already = await tx.rfqSupplierParticipation.findFirst({ where: { tenantId: actor.tenantId, rfqId: row.id, supplierId: { in: addSupplierIds } }, select: { supplierId: true } });
          if (already) fail("SUPPLIER_ALREADY_INVITED", "This supplier is already on the RFQ.", 409, [{ field: "addSupplierIds" }], { supplierId: already.supplierId });
          // On a draft they are planned, and invited when it opens, as those
          // chosen at the start are.
          const planned = row.status === RFQ_STATUS.DRAFT;
          await tx.rfqSupplierParticipation.createMany({ data: addSupplierIds.map((supplierId) => ({
            id: idFactory(), tenantId: actor.tenantId, rfqId: row.id, supplierId, metadata: { createdBy: actor.user.id, addedLater: true },
            ...(planned ? { status: RFQ_SUPPLIER_PARTICIPATION_STATUS.PLANNED } : { status: RFQ_SUPPLIER_PARTICIPATION_STATUS.INVITED_INTERNAL, invitedAt: now() }),
          })) });
          changes.invitedSuppliers = addSupplierIds.map((supplierId) => ({ id: supplierId, name: active.get(supplierId).name }));
          entries.push({ ...timelineEntry("invite_supplier", actor), supplierIds: addSupplierIds });
        }
        if (!entries.length) fail("NOTHING_TO_CHANGE", "The RFQ already has this due date.", 400, [{ field: "dueDate" }]);
        const updated = await tx.rfq.update({ where: { id: row.id }, data: {
          ...(changes.dueDate ? { dueDate: new Date(`${dueDate}T00:00:00Z`) } : {}),
          ...(changes.invitedSuppliers ? { supplierCount: await tx.rfqSupplierParticipation.count({ where: { tenantId: actor.tenantId, rfqId: row.id } }) } : {}),
          metadata: changedRfq(row, actor, "change", entries),
        }, include: { lines: true } });
        const said = [changes.dueDate && `due date ${from || "none"} to ${dueDate}`, changes.invitedSuppliers && `invited ${changes.invitedSuppliers.map((supplier) => supplier.name).join(", ")}`].filter(Boolean).join("; ");
        return { result: mapRfq(updated), entityType: "Rfq", entityId: row.id, audit: { action: "rfq_changed", summary: `Changed RFQ ${numberOf(row)}: ${said}.`, metadata: { expectedVersion, version: expectedVersion + 1, ...changes } } };
      },
    });
  }

  // Records that an invited supplier will not quote, so the RFQ stops waiting
  // for it, and takes that back when the supplier quotes after all.
  async function recordRfqSupplierAnswer(id, supplierId, answer, input = {}, context) {
    const rule = Object.hasOwn(RFQ_SUPPLIER_ANSWERS, answer) ? RFQ_SUPPLIER_ANSWERS[answer] : null;
    if (!rule) fail("UNSUPPORTED_ACTION", `Unsupported supplier answer: ${answer}.`, 400);
    const expectedVersion = expected(input.expectedVersion);
    const reason = answer === "decline" ? text(input.reason).slice(0, 500) : "";
    const commandType = `rfq.supplier_${answer}`;
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.changeRfq,
      commandType,
      idempotencyKey: input.idempotencyKey,
      derivedKey: `${commandType}:${text(id)}:${text(supplierId)}:v${expectedVersion}`,
      payload: { id: text(id), supplierId: text(supplierId), answer, expectedVersion, reason },
      execute: async (tx, actor) => {
        const row = await lockRfq(tx, actor.tenantId, id, expectedVersion);
        await assertRfqChangeable(tx, row, [RFQ_STATUS.OPEN, RFQ_STATUS.COLLECTING_QUOTES]);
        const key = { tenantId: actor.tenantId, rfqId: row.id, supplierId: text(supplierId) };
        const participation = await tx.rfqSupplierParticipation.findUnique({ where: { tenantId_rfqId_supplierId: key }, include: { supplier: { select: { name: true } } } });
        if (!participation) fail("SUPPLIER_NOT_INVITED", "This supplier is not on the RFQ.", 404);
        if (!rule.from.includes(participation.status)) fail("RFQ_SUPPLIER_ANSWER_CONFLICT", `A supplier marked ${participation.status} cannot be changed this way.`, 409, [], { currentStatus: participation.status });
        if (answer === "decline" && await tx.supplierQuotation.findUnique({ where: { tenantId_rfqId_supplierId: key }, select: { id: true } })) fail("RFQ_SUPPLIER_HAS_QUOTE", "This supplier already has a quote on the RFQ.", 409);
        const { declinedAt: _at, declineReason: _reason, ...kept } = participation.metadata || {};
        await tx.rfqSupplierParticipation.update({ where: { id: participation.id }, data: {
          status: rule.to, version: { increment: 1 },
          metadata: answer === "decline" ? { ...kept, declinedAt: serial(now()), declineReason: reason || null } : kept,
        } });
        const updated = await tx.rfq.update({ where: { id: row.id }, data: { metadata: changedRfq(row, actor, `supplier_${answer}`, [{ ...timelineEntry(`supplier_${answer}`, actor, reason), supplierIds: [participation.supplierId] }]) }, include: { lines: true } });
        return { result: mapRfq(updated), entityType: "Rfq", entityId: row.id, audit: { action: `rfq_supplier_${answer}`, summary: answer === "decline" ? `${participation.supplier.name} will not quote on RFQ ${numberOf(row)}.` : `${participation.supplier.name} may quote on RFQ ${numberOf(row)} again.`, metadata: { expectedVersion, version: expectedVersion + 1, supplierId: participation.supplierId, from: participation.status, to: rule.to, ...(reason ? { reason } : {}) } } };
      },
    });
  }

  async function transitionRfq(id, action, input = {}, context) {
    const next = RFQ_NEXT_STATUS[action];
    if (!next) fail("UNSUPPORTED_ACTION", `Unsupported RFQ action: ${action}.`, 400);
    const expectedVersion = expected(input.expectedVersion);
    const commandType = `rfq.${action}`;
    return runCommand({
      context,
      permission: action === "open" ? PURCHASE_REQUEST_PERMISSIONS.openRfq : PURCHASE_REQUEST_PERMISSIONS.cancelRfq,
      commandType,
      idempotencyKey: input.idempotencyKey,
      derivedKey: `${commandType}:${text(id)}:v${expectedVersion}`,
      payload: { id: text(id), action, expectedVersion, reason: text(input.reason) },
      execute: async (tx, actor) => {
        const row = await lockRfq(tx, actor.tenantId, id, expectedVersion);
        const currentVersion = versionOf(row);
        if (!(RFQ_TRANSITIONS[row.status] || []).includes(next)) fail("INVALID_STATE_TRANSITION", `A ${row.status} RFQ cannot be moved to ${next}.`, 409, [], { currentStatus: row.status, currentVersion });
        // Opening records that the buyer invited the planned suppliers inside
        // FlowChain; nothing is sent to them.
        if (action === "open") await tx.rfqSupplierParticipation.updateMany({ where: { tenantId: actor.tenantId, rfqId: row.id, status: "planned" }, data: { status: "invited_internal", invitedAt: now(), version: { increment: 1 } } });
        const updated = await tx.rfq.update({ where: { id: row.id }, data: { status: next, metadata: { ...(row.metadata || {}), version: currentVersion + 1, lastAction: action, lastActorId: actor.user.id, lastReason: text(input.reason) || null, timeline: [...(row.metadata?.timeline || []), timelineEntry(action, actor, input.reason)] } }, include: { lines: true } });
        return { result: mapRfq(updated), entityType: "Rfq", entityId: row.id, audit: { action: `rfq_${action}`, summary: `${action} RFQ ${numberOf(row)}.`, metadata: { expectedVersion, version: currentVersion + 1, from: row.status, to: next } } };
      },
    });
  }

  // Groups the approved PR's lines by supplier, currency and delivery
  // warehouse and creates one PO per group, so no PO mixes currencies. The PO
  // is approved with the request (owner decision D3) unless the workspace
  // turns that off, and then it starts as a draft for PO approval.
  async function createPurchaseOrdersFromPurchaseRequest(id, input = {}, context) {
    const expectedVersion = expected(input.expectedVersion);
    const overrides = await currentOverrides(id, context, PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders);
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders,
      commandType: "purchase_request.create_purchase_orders",
      idempotencyKey: input.idempotencyKey,
      derivedKey: `purchase_request.create_purchase_orders:${text(id)}:v${expectedVersion}`,
      payload: { id: text(id), expectedVersion },
      attempts: 5,
      execute: async (tx, actor, { idempotencyKey }) => {
        const row = await lockRequest(tx, actor.tenantId, id);
        assertCurrentVersion(row, expectedVersion);
        assertApproved(row);
        await assertNoActiveDownstream(tx, actor.tenantId, row.id);
        const plan = await purchaseOrderPlan(tx, actor.tenantId, row);
        if (plan.issues.length) fail(plan.issues[0].code, plan.issues[0].message, 422, plan.issues[0].details);
        await assertLinesInStockUnit(tx, actor.tenantId, row.lines);
        const groups = plan.groups;
        // A line that skips the item's preferred supplier with no reason
        // (approved before reasons were asked) reaches its PO marked "no
        // reason recorded"; a recorded reason travels as it is.
        const overrideOf = new Map(row.lines.map((line) => {
          const current = line.metadata?.supplierOverride || null;
          const wanted = overrides?.get(line.id);
          return [line.id, wanted === undefined || current?.reasonCode ? current : wanted];
        }));
        const purchaseOrderIds = [];
        const purchaseOrderNumbers = [];
        const carriedOverrides = [];
        // Approved with the request: the PO never waits in pending approval,
        // and its approval step names the request and who approved it.
        const tenant = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { operationalSettings: true } });
        const approvedWithRequest = mergeOperationalSettings(tenant?.operationalSettings).review.approvedRequestApprovesPurchaseOrder !== false;
        const requestApproval = [...(Array.isArray(row.metadata?.timeline) ? row.metadata.timeline : [])].reverse().find((entry) => entry?.action === "approve") || null;
        const status = approvedWithRequest ? PURCHASE_ORDER_STATUS.APPROVED : PURCHASE_ORDER_STATUS.DRAFT;
        // The PO's approval is the request's: its step names who approved the
        // request and when (what the PO document prints as "Approved on"), and
        // who turned it into the PO. A request approved before approvals were
        // recorded falls back to the conversion.
        const approvalTimeline = approvedWithRequest
          ? [{ action: "approve", actorId: requestApproval?.actorId || actor.user.id, at: requestApproval?.at || serial(now()), reason: null, via: "approved_purchase_request", purchaseRequestId: row.id, requestApprovedBy: requestApproval?.actorId || null, requestApprovedAt: requestApproval?.at || null, convertedBy: actor.user.id, convertedAt: serial(now()) }]
          : [];
        for (const group of groups.values()) {
          // Each order's number is the workspace's next PO-YYYYMM-NNNN; its
          // metadata.orderNumber carries the same number for older readers.
          const poId = documentId("PO");
          const poNumber = await nextNumber(tx, actor.tenantId, "purchase_order");
          purchaseOrderIds.push(poId);
          purchaseOrderNumbers.push(poNumber);
          let total = 0n;
          const lines = group.lines.map((line) => {
            const amount = receivingDecimalUnits(String(line.amount ?? "0"));
            total += amount;
            // An amount-basis line (a service) is ordered as one unit at its amount.
            const quantity = line.quantity === null ? "1.0000" : decimalText(line.quantity);
            const unitPrice = line.unitPrice === null ? receivingDecimalString(amount) : decimalText(line.unitPrice);
            // The reason for a non-preferred supplier travels with the line as
            // recorded: the PO approver sees what the requester gave.
            const supplierOverride = overrideOf.get(line.id) || null;
            return { id: idFactory(), itemId: line.itemId, sku: line.sku, itemName: line.itemName, orderedQuantity: quantity, receivedQuantity: "0.0000", unit: line.unit, unitPrice, amount: receivingDecimalString(amount), metadata: { sourcePurchaseRequestLineId: line.id, targetWarehouseId: group.warehouseId, requestedDate: line.metadata?.needByDate || null, ...(supplierOverride ? { supplierOverride } : {}) } };
          });
          carriedOverrides.push(...supplierOverrideAudit(group.lines.map((line) => ({ ...line, metadata: { ...(line.metadata || {}), supplierOverride: overrideOf.get(line.id) || null } })), (line) => ({ purchaseOrderId: poId, purchaseRequestLineId: line.id })));
          const dates = group.lines.map((line) => line.metadata?.needByDate).filter(Boolean).sort();
          await tx.purchaseOrder.create({ data: {
            id: poId, number: poNumber, tenantId: actor.tenantId, status, ...(approvedWithRequest ? { receivingBaseStatus: PURCHASE_ORDER_STATUS.APPROVED } : {}), supplierId: group.supplierId, supplierName: group.supplierName,
            sourceRequestId: row.id, expectedDate: dates[0] ? new Date(`${dates[0]}T00:00:00Z`) : row.requiredDate,
            amount: receivingDecimalString(total), currency: group.currency, owner: actor.user.name || actor.user.id, version: 0,
            metadata: { orderNumber: poNumber, targetWarehouseId: group.warehouseId, procurementPath: "direct_po", transmissionStatus: "not_sent", createdBy: actor.user.id, sourcePurchaseRequestVersion: versionOf(row), ...(approvedWithRequest ? { approvalTimeline } : {}) },
            lines: { create: lines },
          } });
          // Each line's date from its PR line (a promised date, or else the need-by
          // date) goes through the promise-date helper, like every later change.
          // It only sets the date, on an approved PO too: the original promise
          // is recorded when the PO is issued or first received, once the
          // supplier has it (design audit L1-05).
          const lineDates = lines.map((line, index) => ({ purchaseOrderLineId: line.id, promisedDate: group.lines[index].metadata?.promisedDate || group.lines[index].metadata?.needByDate || null })).filter((change) => change.promisedDate);
          if (lineDates.length) {
            await applyPromisedDateChanges(tx, { tenantId: actor.tenantId, purchaseOrder: await tx.purchaseOrder.findFirst({ where: { id: poId, tenantId: actor.tenantId }, include: { lines: true } }), changes: lineDates, actorId: actor.user.id, source: "procurement_request_command_service", at: now(), idFactory, bumpVersions: false });
          }
          // The order's own history starts here: made from the request, and
          // approved with it under D3 (fresh walk 11/18: a converted PO's
          // history was empty until it was issued).
          await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_request_command_service", module: "procurement", action: "purchase_order_created_from_pr", entityType: "PurchaseOrder", entityId: poId, summary: `Purchase order ${poNumber} created from purchase request ${numberOf(row)}.`, metadata: { purchaseRequestId: row.id, purchaseRequestNumber: numberOf(row), purchaseOrderNumber: poNumber, status } } });
          if (approvedWithRequest) await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: requestApproval?.actorId || actor.user.id, source: "procurement_request_command_service", module: "procurement", action: "purchase_order_approved_with_request", entityType: "PurchaseOrder", entityId: poId, summary: `Purchase order ${poNumber} approved with purchase request ${numberOf(row)}.`, metadata: { purchaseRequestId: row.id, requestApprovedBy: requestApproval?.actorId || null, requestApprovedAt: requestApproval?.at || null } } });
          await tx.domainChangeFeed.create({ data: { tenantId: actor.tenantId, entityType: "PurchaseOrder", entityId: poId, operation: "upsert", entityVersion: 0, actorId: actor.user.id, source: "procurement_request_command_service", requestId: idempotencyKey, payloadHash: hash({ id: poId, version: 0, status }), sensitivityGroups: ["procurement_prices", "finance_partner_snapshot"], moduleKey: "procurement", authorizationClass: "procurement.purchase_order.read", resourceTenantId: actor.tenantId } });
        }
        await tx.purchaseRequest.update({ where: { id: row.id }, data: sourcedRequest(row, actor, "create_purchase_orders", { status: PURCHASE_REQUEST_STATUS.CONVERTED, linkedPoId: purchaseOrderIds[0], metadata: { procurementPath: "direct_po", linkedPurchaseOrderIds: purchaseOrderIds } }) });
        const orders = await tx.purchaseOrder.findMany({ where: { tenantId: actor.tenantId, id: { in: purchaseOrderIds } }, include: { lines: true }, orderBy: { id: "asc" } });
        const purchaseRequest = mapPurchaseRequest(await readRequest(tx, actor.tenantId, row.id));
        return { result: { purchaseRequestId: row.id, purchaseRequest, createdPurchaseOrders: orders.map(mapPurchaseOrder) }, entityType: "PurchaseRequest", entityId: row.id, audit: { action: "purchase_request_converted_to_purchase_orders", summary: `Created ${purchaseOrderIds.length} ${approvedWithRequest ? "approved " : ""}purchase order(s) from purchase request ${numberOf(row)}: ${purchaseOrderNumbers.join(", ")}.`, metadata: { expectedVersion, purchaseOrderIds, purchaseOrderNumbers, approvedWithRequest, ...withOverrides(carriedOverrides) } } };
      },
    });
  }

  // The purchase order an RFQ's award makes (sourcing step 1): the awarded
  // supplier, the RFQ's lines at the awarded quotation revision's prices and
  // quantities, one order per warehouse, each line dated by the quote's
  // delivery date or else its need-by date. The preview and the command read
  // the same plan; what would refuse it comes back as issues.
  async function awardOrderPlan(client, tenantId, rfqId) {
    const rfq = await client.rfq.findFirst({ where: { tenantId, OR: [{ id: text(rfqId) }, { number: text(rfqId) }] }, include: { lines: { orderBy: { id: "asc" } } } });
    if (!rfq) fail("ENTITY_NOT_FOUND", "RFQ was not found.", 404);
    const issues = [];
    const issue = (code, message, details = []) => issues.push({ code, message, details });
    const award = await client.rfqAwardDecision.findFirst({ where: { tenantId, rfqId: rfq.id } });
    const linkedOrder = rfq.linkedPoId ? await client.purchaseOrder.findFirst({ where: { tenantId, id: rfq.linkedPoId }, select: { id: true, number: true, metadata: true, status: true } }) : null;
    if (linkedOrder && !ENDED_PURCHASE_ORDER_STATUSES.includes(linkedOrder.status)) issue("DOWNSTREAM_OBJECT_ALREADY_EXISTS", `Purchase order ${numberOf(linkedOrder)} was already created from this RFQ.`, [{ entityId: linkedOrder.id }]);
    else if (rfq.status !== RFQ_STATUS.COLLECTING_QUOTES) issue("INVALID_STATE_TRANSITION", `A ${rfq.status} RFQ cannot be ordered: only an RFQ collecting quotes, with an award, can.`, [{ currentStatus: rfq.status }]);
    if (!award) issue("RFQ_NOT_AWARDED", "Record the award before creating the purchase order.");
    const request = rfq.sourceRequestId ? await readRequest(client, tenantId, rfq.sourceRequestId) : null;
    if (!request) issue("RFQ_SOURCE_REQUEST_MISSING", "This RFQ has no purchase request to order from.");
    else if (request.status !== PURCHASE_REQUEST_STATUS.APPROVED && !linkedOrder) issue("INVALID_STATE_TRANSITION", `Purchase request ${numberOf(request)} is ${request.status}: only an approved request can be ordered.`, [{ currentStatus: request.status }]);
    if (request && !linkedOrder) {
      const other = await client.purchaseOrder.findFirst({ where: { tenantId, sourceRequestId: request.id, status: { notIn: [...ENDED_PURCHASE_ORDER_STATUSES] } }, select: { id: true, number: true, metadata: true } });
      if (other) issue("DOWNSTREAM_OBJECT_ALREADY_EXISTS", `Purchase order ${numberOf(other)} already exists for purchase request ${numberOf(request)}.`, [{ entityId: other.id }]);
    }
    const [supplier, revision] = award ? await Promise.all([
      client.supplier.findFirst({ where: { tenantId, id: award.supplierId }, select: { id: true, name: true, status: true } }),
      client.supplierQuotationRevision.findFirst({ where: { tenantId, id: award.quotationRevisionId }, include: { lines: true } }),
    ]) : [null, null];
    if (award && (!supplier || text(supplier.status || "active").toLowerCase() !== "active")) issue("SUPPLIER_NOT_FOUND", "The awarded supplier is not an active supplier of this workspace.", [{ supplierId: award.supplierId }]);
    const groups = new Map();
    let total = 0n;
    for (const line of award && revision ? rfq.lines : []) {
      const quoted = revision.lines.find((entry) => entry.rfqLineId === line.id);
      if (!quoted || quoted.unitPrice === null || quoted.unitPrice === undefined) {
        issue("RFQ_LINE_NOT_QUOTED", `The awarded quote has no price for ${line.sku || line.itemName || line.id}.`, [{ rfqLineId: line.id }]);
        continue;
      }
      const requestLine = request?.lines.find((entry) => entry.id === line.metadata?.sourcePurchaseRequestLineId) || null;
      const quantityUnits = receivingDecimalUnits(String(quoted.quantity ?? line.quantity ?? "0"));
      const priceUnits = receivingDecimalUnits(String(quoted.unitPrice));
      const amountUnits = quoted.amount !== null && quoted.amount !== undefined ? receivingDecimalUnits(String(quoted.amount)) : (quantityUnits * priceUnits) / 10_000n;
      total += amountUnits;
      const warehouseId = text(line.metadata?.warehouseId || requestLine?.metadata?.targetWarehouseId) || null;
      const deliveryDate = serial(quoted.deliveryDate || revision.deliveryDate)?.slice(0, 10) || null;
      const needByDate = text(line.metadata?.requiredDate || requestLine?.metadata?.needByDate) || null;
      const key = warehouseId || "";
      if (!groups.has(key)) groups.set(key, { warehouseId, lines: [] });
      groups.get(key).lines.push({
        rfqLineId: line.id, purchaseRequestLineId: requestLine?.id || null, itemId: line.itemId, sku: line.sku, itemName: line.itemName, unit: line.unit,
        quantity: receivingDecimalString(quantityUnits), unitPrice: receivingDecimalString(priceUnits), amount: receivingDecimalString(amountUnits),
        promisedDate: deliveryDate, needByDate,
      });
    }
    return { rfq, award, request, supplier, revision, linkedOrder, groups: [...groups.values()], total: receivingDecimalString(total), currency: award?.currency || rfq.currency, issues };
  }

  const planView = (plan, status) => ({
    rfqId: plan.rfq.id, rfqNumber: numberOf(plan.rfq), purchaseRequestId: plan.request?.id || null, purchaseRequestNumber: plan.request ? numberOf(plan.request) : null,
    supplierId: plan.award?.supplierId || null, supplierName: plan.supplier?.name || null, currency: plan.currency, amount: plan.total, status,
    quotationRevisionNumber: plan.award?.quotationRevisionNumber ?? null, decisionReason: plan.award?.decisionReason || null,
    orders: plan.groups.map((group) => ({ warehouseId: group.warehouseId, lines: group.lines })),
    issues: plan.issues.map(({ code, message, details }) => ({ code, message, details })),
  });

  // The awarded prices that differ from the supplier's price list, one per
  // item: what saving them would change. An item quoted at two prices is left
  // out, since neither is its price, and so is one bought in another unit: its
  // list price is per that unit, and the order's lines are in the stock unit.
  async function awardPriceChanges(client, tenantId, plan) {
    const quoted = new Map();
    for (const line of plan.issues.length ? [] : plan.groups.flatMap((group) => group.lines)) {
      if (line.itemId && receivingDecimalUnits(line.unitPrice) > 0n) quoted.set(line.itemId, [...(quoted.get(line.itemId) || []), line]);
    }
    const changes = [];
    for (const [itemId, lines] of quoted) {
      if (new Set(lines.map((line) => line.unitPrice)).size > 1) continue;
      const item = await client.item.findFirst({ where: { tenantId, id: itemId }, select: { sku: true, unit: true, preferredSupplierId: true, metadata: true } });
      if (!item || !boughtInStockUnit(item, itemStockUnit(item))) continue;
      const preferred = item.preferredSupplierId === plan.award.supplierId;
      const [record] = await listItemSupplierRecords(client, tenantId, { itemId, supplierId: plan.award.supplierId });
      const link = record ? mapItemSupplierRecord(record) : null;
      // A preferred supplier without a row of its own keeps its price on the item.
      const listed = link || (preferred ? { referencePrice: Number(item.metadata?.referencePrice ?? item.metadata?.purchasePrice ?? 0), currency: text(item.metadata?.purchaseCurrency) } : null);
      const price = Number(lines[0].unitPrice);
      const from = listed?.referencePrice ? { price: String(listed.referencePrice), currency: listed.currency || null } : null;
      if (from && listed.referencePrice === price && (!listed.currency || listed.currency === plan.currency)) continue;
      changes.push({ itemId, sku: lines[0].sku, itemName: lines[0].itemName, from, to: { price: String(price), currency: plan.currency }, link, preferred });
    }
    return changes;
  }
  // Saving a price is an item supplier write, and the list it changes shows
  // prices, so both permissions are needed.
  const maySavePrices = (actor) => ["master_data.item.manage", "procurement.prices.read"].every((permission) => can({ actor, permission, tenantId: actor.tenantId }));

  async function approvedRequestStatus(client, tenantId) {
    const tenant = await client.tenant.findUnique({ where: { id: tenantId }, select: { operationalSettings: true } });
    return mergeOperationalSettings(tenant?.operationalSettings).review.approvedRequestApprovesPurchaseOrder !== false;
  }

  // What "Create purchase order" on an awarded RFQ would make, read before
  // anything is created: the supplier, lines, prices, amount and the status
  // the order starts in, and what would refuse it.
  async function previewPurchaseOrderFromAward(id, context) {
    const client = await db();
    const actor = await actorFor(client, context, PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders);
    const plan = await awardOrderPlan(client, actor.tenantId, id);
    const approvedWithRequest = await approvedRequestStatus(client, actor.tenantId);
    return {
      ...planView(plan, approvedWithRequest ? PURCHASE_ORDER_STATUS.APPROVED : PURCHASE_ORDER_STATUS.DRAFT),
      priceChanges: maySavePrices(actor) ? (await awardPriceChanges(client, actor.tenantId, plan)).map(({ itemId, sku, itemName, from, to }) => ({ itemId, sku, itemName, from, to })) : [],
    };
  }

  // Creates the purchase order from the RFQ's award, once the buyer confirms
  // the preview: the order is approved with its purchase request as a
  // request conversion is (D3), the RFQ closes with the order linked, and the
  // request is converted with procurementPath "rfq". With savePrices, the
  // awarded prices also become the supplier's price list for those items, in
  // the same transaction.
  async function createPurchaseOrderFromAward(id, input = {}, context) {
    const savePrices = input.savePrices === true;
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders,
      commandType: "rfq.create_purchase_order",
      idempotencyKey: input.idempotencyKey,
      derivedKey: `rfq.create_purchase_order:${text(id)}`,
      payload: { id: text(id), ...(savePrices ? { savePrices } : {}) },
      attempts: 5,
      execute: async (tx, actor, { idempotencyKey }) => {
        if (savePrices && !maySavePrices(actor)) fail("PRICE_LIST_NOT_PERMITTED", "Your role cannot change supplier prices.", 403);
        const found = await tx.rfq.findFirst({ where: { tenantId: actor.tenantId, OR: [{ id: text(id) }, { number: text(id) }] }, select: { id: true, sourceRequestId: true } });
        if (!found) fail("ENTITY_NOT_FOUND", "RFQ was not found.", 404);
        await tx.$queryRawUnsafe('SELECT "id" FROM "Rfq" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', actor.tenantId, found.id);
        if (found.sourceRequestId) await lockRequest(tx, actor.tenantId, found.sourceRequestId);
        const plan = await awardOrderPlan(tx, actor.tenantId, found.id);
        if (plan.issues.length) fail(plan.issues[0].code, plan.issues[0].message, 409, plan.issues[0].details);
        const { rfq, request: row, award, supplier } = plan;
        await assertLinesInStockUnit(tx, actor.tenantId, plan.groups.flatMap((group) => group.lines));
        const approvedWithRequest = await approvedRequestStatus(tx, actor.tenantId);
        const requestApproval = [...(Array.isArray(row.metadata?.timeline) ? row.metadata.timeline : [])].reverse().find((entry) => entry?.action === "approve") || null;
        const status = approvedWithRequest ? PURCHASE_ORDER_STATUS.APPROVED : PURCHASE_ORDER_STATUS.DRAFT;
        const approvalTimeline = approvedWithRequest
          ? [{ action: "approve", actorId: requestApproval?.actorId || actor.user.id, at: requestApproval?.at || serial(now()), reason: null, via: "approved_purchase_request", purchaseRequestId: row.id, requestApprovedBy: requestApproval?.actorId || null, requestApprovedAt: requestApproval?.at || null, convertedBy: actor.user.id, convertedAt: serial(now()), rfqId: rfq.id, awardDecisionId: award.id }]
          : [];
        const purchaseOrderIds = [];
        const purchaseOrderNumbers = [];
        for (const group of plan.groups) {
          const poId = documentId("PO");
          const poNumber = await nextNumber(tx, actor.tenantId, "purchase_order");
          purchaseOrderIds.push(poId);
          purchaseOrderNumbers.push(poNumber);
          const total = group.lines.reduce((sum, line) => sum + receivingDecimalUnits(line.amount), 0n);
          const lines = group.lines.map((line) => ({
            id: idFactory(), itemId: line.itemId, sku: line.sku, itemName: line.itemName, orderedQuantity: line.quantity, receivedQuantity: "0.0000", unit: line.unit, unitPrice: line.unitPrice, amount: line.amount,
            metadata: { sourcePurchaseRequestLineId: line.purchaseRequestLineId, sourceRfqLineId: line.rfqLineId, targetWarehouseId: group.warehouseId, requestedDate: line.needByDate },
          }));
          const dates = group.lines.map((line) => line.promisedDate || line.needByDate).filter(Boolean).sort();
          await tx.purchaseOrder.create({ data: {
            id: poId, number: poNumber, tenantId: actor.tenantId, status, ...(approvedWithRequest ? { receivingBaseStatus: PURCHASE_ORDER_STATUS.APPROVED } : {}), supplierId: award.supplierId, supplierName: supplier.name,
            sourceRequestId: row.id, sourceRfqId: rfq.id, expectedDate: dates[0] ? new Date(`${dates[0]}T00:00:00Z`) : row.requiredDate,
            amount: receivingDecimalString(total), currency: plan.currency, owner: actor.user.name || actor.user.id, version: 0,
            metadata: { orderNumber: poNumber, targetWarehouseId: group.warehouseId, procurementPath: "rfq", transmissionStatus: "not_sent", createdBy: actor.user.id, sourcePurchaseRequestVersion: versionOf(row), sourceRfqNumber: numberOf(rfq), awardDecisionId: award.id, quotationRevisionId: award.quotationRevisionId, quotationRevisionNumber: award.quotationRevisionNumber, ...(approvedWithRequest ? { approvalTimeline } : {}) },
            lines: { create: lines },
          } });
          // Each line's date is the quote's delivery date, or else its need-by
          // date, set through the promise-date helper as a request conversion does.
          const lineDates = lines.map((line, index) => ({ purchaseOrderLineId: line.id, promisedDate: group.lines[index].promisedDate || group.lines[index].needByDate || null })).filter((change) => change.promisedDate);
          if (lineDates.length) {
            await applyPromisedDateChanges(tx, { tenantId: actor.tenantId, purchaseOrder: await tx.purchaseOrder.findFirst({ where: { id: poId, tenantId: actor.tenantId }, include: { lines: true } }), changes: lineDates, actorId: actor.user.id, source: "procurement_request_command_service", at: now(), idFactory, bumpVersions: false });
          }
          await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_request_command_service", module: "procurement", action: "purchase_order_created_from_rfq_award", entityType: "PurchaseOrder", entityId: poId, summary: `Purchase order ${poNumber} created from the award of RFQ ${numberOf(rfq)}.`, metadata: { rfqId: rfq.id, rfqNumber: numberOf(rfq), awardDecisionId: award.id, purchaseRequestId: row.id, purchaseRequestNumber: numberOf(row), purchaseOrderNumber: poNumber, status } } });
          if (approvedWithRequest) await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: requestApproval?.actorId || actor.user.id, source: "procurement_request_command_service", module: "procurement", action: "purchase_order_approved_with_request", entityType: "PurchaseOrder", entityId: poId, summary: `Purchase order ${poNumber} approved with purchase request ${numberOf(row)}.`, metadata: { purchaseRequestId: row.id, requestApprovedBy: requestApproval?.actorId || null, requestApprovedAt: requestApproval?.at || null } } });
          await tx.domainChangeFeed.create({ data: { tenantId: actor.tenantId, entityType: "PurchaseOrder", entityId: poId, operation: "upsert", entityVersion: 0, actorId: actor.user.id, source: "procurement_request_command_service", requestId: idempotencyKey, payloadHash: hash({ id: poId, version: 0, status }), sensitivityGroups: ["procurement_prices", "finance_partner_snapshot"], moduleKey: "procurement", authorizationClass: "procurement.purchase_order.read", resourceTenantId: actor.tenantId } });
        }
        const priceChanges = savePrices ? await awardPriceChanges(tx, actor.tenantId, plan) : [];
        for (const { itemId, to, link, preferred } of priceChanges) {
          // The item keeps the preferred supplier it has.
          await saveItemSupplierIn(tx, itemId, link?.relationshipId || null, { referencePrice: Number(to.price), currency: to.currency, ...(preferred ? { preferred } : {}), ...(link ? { expectedVersion: link.version } : { supplierId: award.supplierId }) }, actor.user.id, { tenantId: actor.tenantId }, { note: `price awarded in ${numberOf(rfq)}` });
        }
        await tx.rfq.update({ where: { id: rfq.id }, data: {
          status: RFQ_STATUS.CLOSED, linkedPoId: purchaseOrderIds[0], awardedSupplier: supplier.name, supplierId: award.supplierId,
          metadata: { ...(rfq.metadata || {}), version: versionOf(rfq) + 1, lastAction: "create_purchase_order", lastActorId: actor.user.id, purchaseOrderIds, timeline: [...(rfq.metadata?.timeline || []), timelineEntry("create_purchase_order", actor)] },
        } });
        await tx.purchaseRequest.update({ where: { id: row.id }, data: sourcedRequest(row, actor, "create_purchase_orders", { status: PURCHASE_REQUEST_STATUS.CONVERTED, linkedPoId: purchaseOrderIds[0], metadata: { procurementPath: "rfq", linkedPurchaseOrderIds: purchaseOrderIds } }) });
        await auditRequest(tx, actor, row, { action: "purchase_request_converted_to_purchase_orders", summary: `Created ${purchaseOrderIds.length} purchase order(s) from purchase request ${numberOf(row)} through RFQ ${numberOf(rfq)}: ${purchaseOrderNumbers.join(", ")}.`, metadata: { purchaseOrderIds, purchaseOrderNumbers, rfqNumber: numberOf(rfq) } });
        const orders = await tx.purchaseOrder.findMany({ where: { tenantId: actor.tenantId, id: { in: purchaseOrderIds } }, include: { lines: true }, orderBy: { id: "asc" } });
        const closed = await tx.rfq.findUnique({ where: { id: rfq.id }, include: { lines: true } });
        const purchaseRequest = mapPurchaseRequest(await readRequest(tx, actor.tenantId, row.id));
        return { result: { rfq: mapRfq(closed), purchaseRequest, createdPurchaseOrders: orders.map(mapPurchaseOrder) }, entityType: "Rfq", entityId: rfq.id, audit: { action: "rfq_award_converted_to_purchase_order", summary: `Created ${purchaseOrderIds.length} ${approvedWithRequest ? "approved " : ""}purchase order(s) from the award of RFQ ${numberOf(rfq)}: ${purchaseOrderNumbers.join(", ")}.`, metadata: { rfqNumber: numberOf(rfq), awardDecisionId: award.id, purchaseRequestId: row.id, purchaseOrderIds, purchaseOrderNumbers, approvedWithRequest } } };
      },
    });
  }

  // What "Create purchase order" would make, read before anything is
  // created: one PO per supplier, currency and warehouse with its lines and
  // amount, the status it starts in, and what would refuse it (design audit
  // L1-26). The command itself runs the same plan.
  async function previewPurchaseOrdersFromPurchaseRequest(id, context) {
    const client = await db();
    const actor = await actorFor(client, context, PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders);
    const row = await readRequest(client, actor.tenantId, id)
      || await client.purchaseRequest.findFirst({ where: { tenantId: actor.tenantId, number: text(id) }, include: { lines: { orderBy: { id: "asc" } } } });
    if (!row) fail("ENTITY_NOT_FOUND", "Purchase request was not found.", 404);
    const plan = await purchaseOrderPlan(client, actor.tenantId, row);
    const tenant = await client.tenant.findUnique({ where: { id: actor.tenantId }, select: { operationalSettings: true } });
    const approvedWithRequest = mergeOperationalSettings(tenant?.operationalSettings).review.approvedRequestApprovesPurchaseOrder !== false;
    return {
      purchaseRequestId: row.id,
      number: numberOf(row),
      status: row.status,
      version: versionOf(row),
      purchaseOrderStatus: approvedWithRequest ? PURCHASE_ORDER_STATUS.APPROVED : PURCHASE_ORDER_STATUS.DRAFT,
      orders: [...plan.groups.values()].map((group) => ({
        supplierId: group.supplierId,
        supplierName: group.supplierName,
        currency: group.currency,
        warehouseId: group.warehouseId,
        lineCount: group.lines.length,
        // Each line as its PO will carry it, for the card that asks before
        // creating (design audit L11-05): an amount-basis line (a service)
        // is ordered as one unit, as the command orders it.
        lines: group.lines.map((line) => ({ sku: text(line.sku) || null, itemName: text(line.itemName) || null, quantity: line.quantity === null ? "1.0000" : decimalText(line.quantity), unit: text(line.unit) || null })),
        amount: receivingDecimalString(group.lines.reduce((sum, line) => sum + receivingDecimalUnits(String(line.amount ?? "0")), 0n)),
      })),
      issues: plan.issues.map(({ code, message, details }) => ({ code, message, details })),
    };
  }

  // One purchase order from several approved requests for one supplier
  // (sourcing step 6, as Precoro, Procurify and Coupa offer). Lines from
  // every request go to one PO per warehouse, each keeping the request it
  // came from; lines are never merged. Every request is converted and linked
  // to its order; cancelling or rejecting the order approves them all again
  // (restoreRequestDemand in procurement-db-command-service.mjs).
  const COMBINE_MIN = 2;
  const COMBINE_MAX = 20;
  const combinedIds = (input) => [...new Set((Array.isArray(input?.requestIds) ? input.requestIds : []).map(text).filter(Boolean))].sort();
  const byNumber = (left, right) => numberOf(left).localeCompare(numberOf(right)) || left.id.localeCompare(right.id);

  async function combinedOrderPlan(client, tenantId, rows, requestIds) {
    const issues = [];
    if (requestIds.length < COMBINE_MIN || requestIds.length > COMBINE_MAX) issues.push({ code: "COMBINED_ORDER_REQUEST_COUNT", message: `Choose between ${COMBINE_MIN} and ${COMBINE_MAX} purchase requests to combine.`, details: [{ field: "requestIds", count: requestIds.length }] });
    const found = new Set(rows.map((row) => row.id));
    const missing = requestIds.filter((id) => !found.has(id));
    if (missing.length) issues.push({ code: "ENTITY_NOT_FOUND", message: `Purchase request ${missing[0]} was not found.`, details: missing.map((id) => ({ field: "requestIds", id })) });
    const lines = [];
    for (const row of rows) {
      if (row.status !== PURCHASE_REQUEST_STATUS.APPROVED) issues.push({ code: "INVALID_STATE_TRANSITION", message: `Purchase request ${numberOf(row)} is not approved.`, details: [{ requestId: row.id, status: row.status }] });
      const po = await client.purchaseOrder.findFirst({ where: { tenantId, status: { notIn: [...ENDED_PURCHASE_ORDER_STATUSES] }, OR: [{ sourceRequestId: row.id }, ...(row.linkedPoId ? [{ id: row.linkedPoId }] : [])] }, select: { id: true, number: true, metadata: true } });
      if (po) issues.push({ code: "DOWNSTREAM_OBJECT_ALREADY_EXISTS", message: `Purchase order ${numberOf(po)} already exists for purchase request ${numberOf(row)}.`, details: [{ requestId: row.id, purchaseOrderId: po.id }] });
      const rfq = await client.rfq.findFirst({ where: { tenantId, sourceRequestId: row.id, status: { notIn: INACTIVE_RFQ_STATUSES } }, select: { id: true, number: true } });
      if (rfq) issues.push({ code: "DOWNSTREAM_OBJECT_ALREADY_EXISTS", message: `RFQ ${numberOf(rfq)} is still open for purchase request ${numberOf(row)}.`, details: [{ requestId: row.id, rfqId: rfq.id }] });
      const plan = await purchaseOrderPlan(client, tenantId, row);
      for (const issue of plan.issues) issues.push({ ...issue, message: `${numberOf(row)}: ${issue.message}` });
      lines.push(...(row.lines || []).map((line) => ({ line, row })));
    }
    const supplierIds = [...new Set(lines.map(({ line }) => text(line.metadata?.supplierId)).filter(Boolean))];
    if (supplierIds.length > 1) issues.push({ code: "COMBINED_ORDER_MIXED_SUPPLIERS", message: "The requests name more than one supplier. Combine only requests for one supplier.", details: supplierIds.map((supplierId) => ({ supplierId })) });
    const currencies = [...new Set(lines.map(({ line }) => text(line.metadata?.currency)).filter(Boolean))];
    if (currencies.length > 1) issues.push({ code: "COMBINED_ORDER_MIXED_CURRENCIES", message: "The requests use more than one currency. Combine only requests in one currency.", details: currencies.map((currency) => ({ currency })) });
    const groups = new Map();
    for (const entry of lines) {
      const meta = entry.line.metadata || {};
      const key = [meta.supplierId, meta.currency, meta.targetWarehouseId].join("::");
      if (!groups.has(key)) groups.set(key, { supplierId: meta.supplierId, supplierName: text(meta.supplierSnapshot?.supplierName) || null, currency: meta.currency, warehouseId: meta.targetWarehouseId, lines: [] });
      groups.get(key).lines.push(entry);
    }
    return { issues, groups };
  }

  async function previewCombinedPurchaseOrder(input = {}, context) {
    const client = await db();
    const actor = await actorFor(client, context, PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders);
    const requestIds = combinedIds(input);
    const rows = (await client.purchaseRequest.findMany({ where: { tenantId: actor.tenantId, id: { in: requestIds } }, include: { lines: { orderBy: { id: "asc" } } } })).sort(byNumber);
    const plan = await combinedOrderPlan(client, actor.tenantId, rows, requestIds);
    const tenant = await client.tenant.findUnique({ where: { id: actor.tenantId }, select: { operationalSettings: true } });
    const approvedWithRequest = mergeOperationalSettings(tenant?.operationalSettings).review.approvedRequestApprovesPurchaseOrder !== false;
    return {
      requests: rows.map((row) => ({ id: row.id, number: numberOf(row), status: row.status, version: versionOf(row) })),
      purchaseOrderStatus: approvedWithRequest ? PURCHASE_ORDER_STATUS.APPROVED : PURCHASE_ORDER_STATUS.DRAFT,
      orders: [...plan.groups.values()].map((group) => ({
        supplierId: group.supplierId,
        supplierName: group.supplierName,
        currency: group.currency,
        warehouseId: group.warehouseId,
        lineCount: group.lines.length,
        lines: group.lines.map(({ line, row }) => ({ sku: text(line.sku) || null, itemName: text(line.itemName) || null, quantity: line.quantity === null ? "1.0000" : decimalText(line.quantity), unit: text(line.unit) || null, purchaseRequestId: row.id, purchaseRequestNumber: numberOf(row) })),
        amount: receivingDecimalString(group.lines.reduce((sum, { line }) => sum + receivingDecimalUnits(String(line.amount ?? "0")), 0n)),
      })),
      issues: plan.issues.map(({ code, message, details }) => ({ code, message, details })),
    };
  }

  async function createCombinedPurchaseOrder(input = {}, context) {
    const requestIds = combinedIds(input);
    const versions = input.expectedVersions && typeof input.expectedVersions === "object" ? input.expectedVersions : {};
    const expectedVersions = Object.fromEntries(requestIds.map((id) => [id, expected(versions[id])]));
    return runCommand({
      context,
      permission: PURCHASE_REQUEST_PERMISSIONS.createPurchaseOrders,
      commandType: "purchase_request.create_combined_purchase_order",
      idempotencyKey: input.idempotencyKey,
      derivedKey: `purchase_request.create_combined_purchase_order:${requestIds.map((id) => `${id}@v${expectedVersions[id]}`).join(",")}`,
      payload: { requestIds, expectedVersions },
      attempts: 5,
      execute: async (tx, actor, { idempotencyKey }) => {
        // Locked in id order, so two combined orders never wait on each other.
        const locked = [];
        for (const id of requestIds) {
          const row = await lockRequest(tx, actor.tenantId, id);
          assertCurrentVersion(row, expectedVersions[id]);
          locked.push(row);
        }
        const rows = locked.sort(byNumber);
        const plan = await combinedOrderPlan(tx, actor.tenantId, rows, requestIds);
        if (plan.issues.length) fail(plan.issues[0].code, plan.issues[0].message, 422, plan.issues[0].details);
        await assertLinesInStockUnit(tx, actor.tenantId, rows.flatMap((row) => row.lines));
        const tenant = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { operationalSettings: true } });
        const approvedWithRequest = mergeOperationalSettings(tenant?.operationalSettings).review.approvedRequestApprovesPurchaseOrder !== false;
        const status = approvedWithRequest ? PURCHASE_ORDER_STATUS.APPROVED : PURCHASE_ORDER_STATUS.DRAFT;
        // Each request's approval, and the latest of them: the order is
        // approved once its last request was (what its document prints).
        const approvals = rows.map((row) => {
          const entry = [...(Array.isArray(row.metadata?.timeline) ? row.metadata.timeline : [])].reverse().find((item) => item?.action === "approve") || null;
          return { purchaseRequestId: row.id, purchaseRequestNumber: numberOf(row), approvedBy: entry?.actorId || null, approvedAt: entry?.at || null };
        });
        const latest = approvals.filter((entry) => entry.approvedAt).sort((left, right) => String(right.approvedAt).localeCompare(String(left.approvedAt)))[0] || null;
        const approvalTimeline = approvedWithRequest
          ? [{ action: "approve", actorId: latest?.approvedBy || actor.user.id, at: latest?.approvedAt || serial(now()), reason: null, via: "approved_purchase_requests", purchaseRequestIds: rows.map((row) => row.id), requestApprovals: approvals, convertedBy: actor.user.id, convertedAt: serial(now()) }]
          : [];
        const requestNumbers = rows.map(numberOf);
        const purchaseOrderIds = [];
        const purchaseOrderNumbers = [];
        const ordersOfRequest = new Map(rows.map((row) => [row.id, []]));
        for (const group of plan.groups.values()) {
          const poId = documentId("PO");
          const poNumber = await nextNumber(tx, actor.tenantId, "purchase_order");
          purchaseOrderIds.push(poId);
          purchaseOrderNumbers.push(poNumber);
          let total = 0n;
          const lines = group.lines.map(({ line, row }) => {
            const amount = receivingDecimalUnits(String(line.amount ?? "0"));
            total += amount;
            const quantity = line.quantity === null ? "1.0000" : decimalText(line.quantity);
            const unitPrice = line.unitPrice === null ? receivingDecimalString(amount) : decimalText(line.unitPrice);
            const supplierOverride = line.metadata?.supplierOverride || null;
            return { id: idFactory(), itemId: line.itemId, sku: line.sku, itemName: line.itemName, orderedQuantity: quantity, receivedQuantity: "0.0000", unit: line.unit, unitPrice, amount: receivingDecimalString(amount), metadata: { sourcePurchaseRequestLineId: line.id, sourcePurchaseRequestId: row.id, sourcePurchaseRequestNumber: numberOf(row), targetWarehouseId: group.warehouseId, requestedDate: line.metadata?.needByDate || null, ...(supplierOverride ? { supplierOverride } : {}) } };
          });
          // Each order names only the requests whose lines it carries (by
          // number), so cancelling it restores just those requests.
          const groupRows = rows.filter((row) => group.lines.some((entry) => entry.row.id === row.id));
          const groupRequestIds = groupRows.map((row) => row.id);
          const groupNumbers = groupRows.map(numberOf);
          const sourceRequest = groupRows[0];
          for (const id of groupRequestIds) ordersOfRequest.get(id).push(poId);
          const dates = group.lines.map(({ line }) => line.metadata?.needByDate).filter(Boolean).sort();
          await tx.purchaseOrder.create({ data: {
            id: poId, number: poNumber, tenantId: actor.tenantId, status, ...(approvedWithRequest ? { receivingBaseStatus: PURCHASE_ORDER_STATUS.APPROVED } : {}), supplierId: group.supplierId, supplierName: group.supplierName,
            sourceRequestId: sourceRequest.id, expectedDate: dates[0] ? new Date(`${dates[0]}T00:00:00Z`) : sourceRequest.requiredDate,
            amount: receivingDecimalString(total), currency: group.currency, owner: actor.user.name || actor.user.id, version: 0,
            metadata: { orderNumber: poNumber, targetWarehouseId: group.warehouseId, procurementPath: "combined", sourceRequestIds: groupRequestIds, sourceRequestNumbers: groupNumbers, sourcePurchaseRequestVersions: Object.fromEntries(groupRows.map((row) => [row.id, versionOf(row)])), transmissionStatus: "not_sent", createdBy: actor.user.id, ...(approvedWithRequest ? { approvalTimeline } : {}) },
            lines: { create: lines },
          } });
          const lineDates = lines.map((line, index) => ({ purchaseOrderLineId: line.id, promisedDate: group.lines[index].line.metadata?.promisedDate || group.lines[index].line.metadata?.needByDate || null })).filter((change) => change.promisedDate);
          if (lineDates.length) {
            await applyPromisedDateChanges(tx, { tenantId: actor.tenantId, purchaseOrder: await tx.purchaseOrder.findFirst({ where: { id: poId, tenantId: actor.tenantId }, include: { lines: true } }), changes: lineDates, actorId: actor.user.id, source: "procurement_request_command_service", at: now(), idFactory, bumpVersions: false });
          }
          await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_request_command_service", module: "procurement", action: "purchase_order_created_from_prs", entityType: "PurchaseOrder", entityId: poId, summary: `Purchase order ${poNumber} created from purchase requests ${groupNumbers.join(", ")}.`, metadata: { purchaseRequestIds: groupRequestIds, purchaseRequestNumbers: groupNumbers, purchaseOrderNumber: poNumber, status } } });
          if (approvedWithRequest) await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: latest?.approvedBy || actor.user.id, source: "procurement_request_command_service", module: "procurement", action: "purchase_order_approved_with_request", entityType: "PurchaseOrder", entityId: poId, summary: `Purchase order ${poNumber} approved with purchase requests ${groupNumbers.join(", ")}.`, metadata: { purchaseRequestIds: groupRequestIds, requestApprovals: approvals.filter((entry) => groupRequestIds.includes(entry.purchaseRequestId)) } } });
          await tx.domainChangeFeed.create({ data: { tenantId: actor.tenantId, entityType: "PurchaseOrder", entityId: poId, operation: "upsert", entityVersion: 0, actorId: actor.user.id, source: "procurement_request_command_service", requestId: idempotencyKey, payloadHash: hash({ id: poId, version: 0, status }), sensitivityGroups: ["procurement_prices", "finance_partner_snapshot"], moduleKey: "procurement", authorizationClass: "procurement.purchase_order.read", resourceTenantId: actor.tenantId } });
        }
        for (const row of rows) {
          const linked = ordersOfRequest.get(row.id);
          await tx.purchaseRequest.update({ where: { id: row.id }, data: sourcedRequest(row, actor, "create_purchase_orders", { status: PURCHASE_REQUEST_STATUS.CONVERTED, linkedPoId: linked[0], metadata: { procurementPath: "combined", linkedPurchaseOrderIds: linked, combinedWithRequestIds: rows.map((other) => other.id).filter((id) => id !== row.id) } }) });
          await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: "procurement_request_command_service", module: "procurement", action: "purchase_request_combined_into_purchase_order", entityType: "PurchaseRequest", entityId: row.id, summary: `Purchase request ${numberOf(row)} ordered on ${linked.map((id) => purchaseOrderNumbers[purchaseOrderIds.indexOf(id)]).join(", ")} with ${requestNumbers.filter((number) => number !== numberOf(row)).join(", ")}.`, metadata: { purchaseOrderIds: linked, combinedWithRequestIds: rows.map((other) => other.id).filter((id) => id !== row.id), expectedVersion: expectedVersions[row.id] } } });
        }
        const orders = await tx.purchaseOrder.findMany({ where: { tenantId: actor.tenantId, id: { in: purchaseOrderIds } }, include: { lines: true }, orderBy: { id: "asc" } });
        return { result: { purchaseRequestIds: rows.map((row) => row.id), createdPurchaseOrders: orders.map(mapPurchaseOrder) }, entityType: "PurchaseOrder", entityId: purchaseOrderIds[0], audit: { action: "purchase_requests_combined_into_purchase_order", summary: `Created ${purchaseOrderIds.length} ${approvedWithRequest ? "approved " : ""}purchase order(s) from purchase requests ${requestNumbers.join(", ")}: ${purchaseOrderNumbers.join(", ")}.`, metadata: { purchaseRequestIds: rows.map((row) => row.id), expectedVersions, purchaseOrderIds, purchaseOrderNumbers, approvedWithRequest } } };
      },
    });
  }

  async function readPurchaseRequest(id, context) {
    const client = await db();
    const actor = await actorFor(client, context, PURCHASE_REQUEST_PERMISSIONS.read);
    // By id, or by the number the request shows (PR-202611-0001).
    const row = await readRequest(client, actor.tenantId, id)
      || await client.purchaseRequest.findFirst({ where: { tenantId: actor.tenantId, number: text(id) }, include: { lines: { orderBy: { id: "asc" } } } });
    if (!row) fail("ENTITY_NOT_FOUND", "Purchase request was not found.", 404);
    return mapPurchaseRequest(row, { timeZone: await readClientTimezone(client, actor.tenantId) });
  }

  return {
    readPurchaseRequest,
    createPurchaseRequest,
    updatePurchaseRequestDraft,
    transitionPurchaseRequest,
    createRfqFromPurchaseRequest,
    transitionRfq,
    changeRfq,
    recordRfqSupplierAnswer,
    createPurchaseOrdersFromPurchaseRequest,
    previewPurchaseOrdersFromPurchaseRequest,
    previewCombinedPurchaseOrder,
    createCombinedPurchaseOrder,
    previewPurchaseOrderFromAward,
    createPurchaseOrderFromAward,
  };
}
