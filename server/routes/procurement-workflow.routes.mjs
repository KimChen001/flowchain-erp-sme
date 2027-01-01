import { canReadProcurementDocument, maskProcurementRecord, maskProcurementSnapshot, procurementReadAccess } from "../domain/procurement-read-access.mjs";
import { readerApprovalStanding, withCanApprove, withCanApproveOne } from "../domain/approval-rights.mjs";
const denied = (send, res) => send(res, 403, { code: "PERMISSION_DENIED", message: "Your role cannot view these procurement records.", details: [] }) || true;
import { createHash } from "node:crypto";
import { mayApprove } from "../domain/self-approval.mjs";
import { createProcurementRequestCommandService } from "../services/procurement-request-command-service.mjs";
import { PROCUREMENT_PATH_POLICY, recommendProcurementPath } from "../domain/procurement-workflow.mjs";
import { notifyApprovalWaiting } from "../notifications/approval-notifier.mjs";
import { createPurchaseOrderDocumentReadService } from "../domain/purchase-order-document-read-service.mjs";
import { DOCUMENT_NUMBER_LOOKUP_LIMIT } from "../repositories/db-procurement-read-repository.mjs";
import { can } from "../auth/authorization-service.mjs";
import { resolveProvisionedActor } from "../domain/pilot-identity.mjs";
import { databaseClient } from "../domain/today-work-read-service.mjs";
import { readPurchaseOrderEmail, sendPurchaseOrderEmail } from "../services/purchase-order-email-service.mjs";
import { createReceivingWorkbenchQueryService } from "../domain/receiving-workbench-query-service.mjs";
import { askForReplacement, readRejectedGoods, takeRejectedGoodsOffOrder } from "../services/rejected-goods-service.mjs";
// Purchase request commands write PostgreSQL directly. Permissions come from
// the signed-in actor's role grants inside the service, not from role names.
const requestCommands = (ctx) => ctx.repositories?.procurementRequests
  || createProcurementRequestCommandService({ masterData: ctx.repositories?.masterData, env: ctx.env || process.env });
// PO commands go through the same PostgreSQL authority as mobile approval.
const purchaseOrderCommands = (ctx) => {
  if (!ctx.repositories?.procurementAuthority) throw new Error("PostgreSQL procurement authority is not configured.");
  return ctx.repositories.procurementAuthority;
};
const purchaseOrderDocuments = (ctx) => ctx.repositories?.purchaseOrderDocuments
  || createPurchaseOrderDocumentReadService({ env: ctx.env || process.env });
const PURCHASE_ORDER_ACTIONS = Object.freeze({
  submit: "submitPurchaseOrder",
  approve: "approvePurchaseOrder",
  reject: "rejectPurchaseOrder",
  "return-for-revision": "returnPurchaseOrderForRevision",
  issue: "issuePurchaseOrder",
  cancel: "cancelPurchaseOrder",
  close: "closePurchaseOrder",
});
const failure = (send, res, e) => {
  // Serializable transactions that lose a race are safe to retry.
  if (e?.code === "P2034") return send(res, 409, { code: "TRANSACTION_CONFLICT", message: "Another change landed at the same time. Reload and try again.", details: [] });
  // Errors without a status are unexpected; the server error boundary logs
  // them and answers without leaking internals.
  if (!e?.status) throw e;
  return send(res, e.status, {
    code: e.code || "PROCUREMENT_COMMAND_FAILED",
    message: e.message,
    details: e.details || [],
    entityId: e.entityId,
    currentStatus: e.currentStatus,
    currentVersion: e.currentVersion,
    expectedVersion: e.expectedVersion,
  });
};
// afterSend runs once the answer is sent; it must not throw or wait.
const respond = async (ctx, status, run, afterSend) => {
  let result;
  try {
    result = await run();
    ctx.send(ctx.res, status, result);
  } catch (e) {
    failure(ctx.send, ctx.res, e);
    return true;
  }
  afterSend?.(result);
  return true;
};
const commandBody = async (ctx) => {
  const body = (await ctx.readBody(ctx.req)) || {};
  const header = String(ctx.req.headers?.["idempotency-key"] || "").trim();
  return header && !body.idempotencyKey ? { ...body, idempotencyKey: header } : body;
};
// GET /api/procurement/document-numbers?purchase_order=<id>,<id>&purchase_request=…&rfq=…
// → { numbers: { purchase_order: { <id>: <number> }, purchase_request: {…}, rfq: {…} } }
// The numbers pages show for ids they hold (a receipt's PO, an invoice's PO):
// at most DOCUMENT_NUMBER_LOOKUP_LIMIT ids per type, from the caller's
// workspace. A type the caller may not read, and an id the workspace does not
// have, are left out rather than refused, so nothing tells the two apart.
const NUMBER_LOOKUP_TYPES = Object.freeze({ purchase_order: "po", purchase_request: "pr", rfq: "rfq" });
async function documentNumbers(ctx) {
  const { url, send, res } = ctx;
  if (!ctx.identity?.authenticated || !ctx.identity.tenantId) return send(res, 401, { code: "TENANT_CONTEXT_REQUIRED", message: "An authenticated tenant context is required." }) || true;
  const wanted = Object.fromEntries(Object.keys(NUMBER_LOOKUP_TYPES).map((type) => [type, [...new Set(url.searchParams.getAll(type).flatMap((value) => value.split(",")).map((id) => id.trim()).filter(Boolean))].slice(0, DOCUMENT_NUMBER_LOOKUP_LIMIT)]));
  const empty = Object.fromEntries(Object.keys(NUMBER_LOOKUP_TYPES).map((type) => [type, {}]));
  if (!Object.values(wanted).some((ids) => ids.length)) return send(res, 200, { numbers: empty }) || true;
  const access = await procurementReadAccess(ctx);
  const readable = Object.fromEntries(Object.entries(wanted).filter(([type]) => canReadProcurementDocument(NUMBER_LOOKUP_TYPES[type], access)));
  const found = Object.values(readable).some((ids) => ids.length)
    ? await ctx.repositories.procurementRead.documentNumbers({ tenantId: ctx.identity.tenantId, ids: readable })
    : {};
  return send(res, 200, { numbers: { ...empty, ...Object.fromEntries(Object.keys(readable).map((type) => [type, found[type] || {}])) } }) || true;
}

// Whether this reader may approve or withdraw the change waiting on an order:
// the page offers a step only then. The commands still decide.
async function withRevisionStanding(ctx, order) {
  const waiting = order.revisions?.find((revision) => revision.status === "pending");
  if (!waiting) return order;
  const standing = await readerApprovalStanding(ctx, ["purchase_order"]);
  return { ...order, canApproveRevision: mayApprove(standing, "purchase_order", [waiting.requestedById]), canWithdrawRevision: Boolean(standing?.userId) && standing.userId === waiting.requestedById };
}

// An order with what an email about it needs: who asks, the order as they may
// read it, and the document built from it (the one they can print).
async function orderToEmail(ctx, id) {
  const access = await procurementReadAccess(ctx);
  const prisma = await databaseClient(ctx);
  const actor = await resolveProvisionedActor(prisma, ctx.identity);
  const tenantId = actor.tenantId;
  const order = await purchaseOrderCommands(ctx).readPurchaseOrder(id, ctx, { includePrices: access.prices, includePartner: true });
  const document = await purchaseOrderDocuments(ctx).readPurchaseOrderDocument({ tenantId, order, access });
  return { prisma, tenantId, actor, order, document, env: ctx.env || process.env };
}

// A receipt's rejected goods, with the order and supplier they are about: the
// receipt's own access rules first, then the order's.
async function rejectedGoods(ctx, receivingDocumentId, { asks }) {
  const prisma = await databaseClient(ctx);
  const goods = await createReceivingWorkbenchQueryService({ prisma }).getRejectedGoods({ receivingDocumentId }, { identity: ctx.identity });
  // Someone who receives goods and may not open orders is told what the order
  // waits for, and no more.
  const tenantId = goods.actor.tenantId;
  if (asks && !can({ actor: goods.actor, permission: "procurement.purchase_order.read", tenantId })) return { prisma, tenantId, goods };
  const about = await orderToEmail(ctx, goods.purchaseOrder.id);
  const workspace = await prisma.tenant.findUnique({ where: { id: about.tenantId }, select: { locale: true, timezone: true } });
  return { ...about, goods, locale: workspace?.locale || undefined, timezone: workspace?.timezone || undefined };
}

export async function handleProcurementWorkflowRoute(ctx) {
  const { req, res, url, send } = ctx;
  if (!url.pathname.startsWith("/api/procurement/")) return false;
  if (req.method === "GET" && url.pathname === "/api/procurement/document-numbers") return documentNumbers(ctx);
  // Lists answer only the collections the actor may read, with prices and
  // amounts masked by role (procurement-read-access.mjs).
  const list = async (key, type) => {
    if (!ctx.identity?.authenticated || !ctx.identity.tenantId) return send(res, 401, { code: "TENANT_CONTEXT_REQUIRED", message: "An authenticated tenant context is required." }) || true;
    const access = await procurementReadAccess(ctx);
    if (!canReadProcurementDocument(type, access)) return denied(send, res);
    const snapshot = await ctx.repositories.procurementRead.snapshot({ tenantId: ctx.identity.tenantId, only: [key] });
    const rows = maskProcurementSnapshot(snapshot, access)[key];
    // Requests and orders say whether this reader may approve each (approval-rights.mjs).
    const kind = { purchaseRequests: "purchase_request", purchaseOrders: "purchase_order" }[key];
    return send(res, 200, kind ? withCanApprove(rows, kind, await readerApprovalStanding(ctx, [kind])) : rows) || true;
  };
  if (req.method === "GET" && url.pathname === "/api/procurement/requests") return list("purchaseRequests", "pr");
  // One purchase order from several approved requests for one supplier
  // (sourcing step 6): what it would make, then the order itself.
  if (req.method === "POST" && url.pathname === "/api/procurement/requests/combined-order-preview")
    return respond(ctx, 200, async () => requestCommands(ctx).previewCombinedPurchaseOrder(await commandBody(ctx), ctx));
  if (req.method === "POST" && url.pathname === "/api/procurement/requests/combined-order")
    return respond(ctx, 201, async () => requestCommands(ctx).createCombinedPurchaseOrder(await commandBody(ctx), ctx));
  const requestDetail = url.pathname.match(/^\/api\/procurement\/requests\/([^/]+)$/);
  if (req.method === "GET" && requestDetail)
    return respond(ctx, 200, async () => withCanApproveOne(maskProcurementRecord(await requestCommands(ctx).readPurchaseRequest(decodeURIComponent(requestDetail[1]), ctx), "pr", await procurementReadAccess(ctx)), "purchase_request", await readerApprovalStanding(ctx, ["purchase_request"])));
  if (req.method === "POST" && url.pathname === "/api/procurement/requests")
    return respond(ctx, 201, async () => requestCommands(ctx).createPurchaseRequest(await commandBody(ctx), ctx));
  if (req.method === "PATCH" && requestDetail)
    return respond(ctx, 200, async () => requestCommands(ctx).updatePurchaseRequestDraft(decodeURIComponent(requestDetail[1]), await commandBody(ctx), ctx));
  const action = url.pathname.match(
    /^\/api\/procurement\/requests\/([^/]+)\/(submit|approve|reject|withdraw|reopen|cancel)$/,
  );
  // A submitted PR waits for approval; its approvers are emailed after the
  // answer, and a replayed submit sends nothing.
  if (req.method === "POST" && action)
    return respond(ctx, 200, async () => requestCommands(ctx).transitionPurchaseRequest(decodeURIComponent(action[1]), action[2], await commandBody(ctx), ctx),
      (result) => action[2] === "submit" && notifyApprovalWaiting(ctx, result, { documentType: "purchase_request", documentId: result?.id }));
  // What "Create purchase order" would make, before it is made (design audit L1-26).
  const poPreview = url.pathname.match(/^\/api\/procurement\/requests\/([^/]+)\/purchase-order-preview$/);
  if (req.method === "GET" && poPreview)
    return respond(ctx, 200, async () => requestCommands(ctx).previewPurchaseOrdersFromPurchaseRequest(decodeURIComponent(poPreview[1]), ctx));
  const recommendation = url.pathname.match(
    /^\/api\/procurement\/requests\/([^/]+)\/path-recommendation$/,
  );
  if (req.method === "GET" && recommendation)
    return respond(ctx, 200, async () => recommendProcurementPath(await requestCommands(ctx).readPurchaseRequest(decodeURIComponent(recommendation[1]), ctx), PROCUREMENT_PATH_POLICY, {}, {}));
  const rfq = url.pathname.match(
    /^\/api\/procurement\/requests\/([^/]+)\/rfqs$/,
  );
  if (req.method === "POST" && rfq)
    return respond(ctx, 201, async () => requestCommands(ctx).createRfqFromPurchaseRequest(decodeURIComponent(rfq[1]), await commandBody(ctx), ctx));
  const po = url.pathname.match(
    /^\/api\/procurement\/requests\/([^/]+)\/(direct-purchase-order|generate-purchase-orders)$/,
  );
  if (req.method === "POST" && po)
    return respond(ctx, 201, async () => requestCommands(ctx).createPurchaseOrdersFromPurchaseRequest(decodeURIComponent(po[1]), await commandBody(ctx), ctx));
  if (req.method === "GET" && url.pathname === "/api/procurement/rfqs") return list("rfqs", "rfq");
  if (req.method === "GET" && url.pathname === "/api/procurement/orders") return list("purchaseOrders", "po");
  const orderDetail = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)$/);
  // Prices as the mobile detail shows them: only with procurement.prices.read.
  if (req.method === "GET" && orderDetail)
    return respond(ctx, 200, async () => {
      const access = await procurementReadAccess(ctx);
      const order = await purchaseOrderCommands(ctx).readPurchaseOrder(decodeURIComponent(orderDetail[1]), ctx, { includePrices: access.prices, includePartner: true });
      const withStanding = await withRevisionStanding(ctx, order);
      return access.prices ? withStanding : { ...withStanding, restrictedFields: ["amounts"] };
    });
  // Editing a draft order's lines. The answer names the order and its version,
  // never its prices: the page reads the order again.
  if (req.method === "PATCH" && orderDetail) {
    const id = decodeURIComponent(orderDetail[1]);
    return respond(ctx, 200, async () => {
      const body = await commandBody(ctx);
      const idempotencyKey = body.idempotencyKey || `desktop.edit-draft:${id}:v${body.expectedVersion}:${createHash("sha256").update(JSON.stringify(body.lines || [])).digest("hex").slice(0, 16)}`;
      const { purchaseOrder: _order, ...result } = await purchaseOrderCommands(ctx).editPurchaseOrderDraft(id, { ...body, idempotencyKey }, ctx);
      return result;
    });
  }
  // The order emailed to its supplier. GET says whether this person may send it
  // now and what the dialog starts with; POST sends it and marks the order
  // issued, or its newest version sent.
  const orderEmail = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)\/email$/);
  if (req.method === "GET" && orderEmail)
    return respond(ctx, 200, async () => readPurchaseOrderEmail(await orderToEmail(ctx, decodeURIComponent(orderEmail[1]))));
  if (req.method === "POST" && orderEmail)
    return respond(ctx, 200, async () => {
      const input = (await ctx.readBody(ctx.req)) || {};
      const sending = await orderToEmail(ctx, decodeURIComponent(orderEmail[1]));
      const workspace = await sending.prisma.tenant.findUnique({ where: { id: sending.tenantId }, select: { locale: true, timezone: true } });
      return sendPurchaseOrderEmail({ ...sending, orders: purchaseOrderCommands(ctx), context: ctx, input, mailer: ctx.mailer, locale: workspace?.locale || undefined, timezone: workspace?.timezone || undefined });
    });
  // Goods a receipt turned away: what waits for them, a letter that asks the
  // supplier to replace them, or the order without them.
  const rejected = url.pathname.match(/^\/api\/procurement\/receiving\/([^/]+)\/rejected-goods(?:\/(ask|take-off))?$/);
  if (rejected && req.method === (rejected[2] ? "POST" : "GET"))
    return respond(ctx, 200, async () => {
      const input = rejected[2] ? await commandBody(ctx) : null;
      const about = await rejectedGoods(ctx, decodeURIComponent(rejected[1]), { asks: !rejected[2] });
      if (!rejected[2]) return readRejectedGoods(about);
      return rejected[2] === "ask"
        ? askForReplacement({ ...about, input, mailer: ctx.mailer })
        : takeRejectedGoodsOffOrder({ goods: about.goods, orders: purchaseOrderCommands(ctx), context: ctx, input });
    });
  // The printable PO a person sends: read exactly as the detail above (same
  // permission, tenant and price masking), then built from what is recorded.
  // Without prices the document comes back marked not printable.
  const orderDocument = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)\/document$/);
  if (req.method === "GET" && orderDocument)
    return respond(ctx, 200, async () => {
      const access = await procurementReadAccess(ctx);
      const order = await purchaseOrderCommands(ctx).readPurchaseOrder(decodeURIComponent(orderDocument[1]), ctx, { includePrices: access.prices, includePartner: true });
      return { document: await purchaseOrderDocuments(ctx).readPurchaseOrderDocument({ tenantId: ctx.identity.tenantId, order, access }) };
    });
  const poAction = url.pathname.match(
    /^\/api\/procurement\/orders\/([^/]+)\/(submit|approve|reject|return-for-revision|issue|cancel|close)$/,
  );
  if (req.method === "POST" && poAction) {
    const command = PURCHASE_ORDER_ACTIONS[poAction[2]];
    const id = decodeURIComponent(poAction[1]);
    return respond(ctx, 200, async () => {
      const body = await commandBody(ctx);
      // The desktop page sends no key: a resend of the same action, version and
      // reason is the same command.
      const idempotencyKey = body.idempotencyKey || `desktop.${poAction[2]}:${id}:v${body.expectedVersion}:${createHash("sha256").update(String(body.reason || "")).digest("hex").slice(0, 16)}`;
      return purchaseOrderCommands(ctx)[command](id, { ...body, idempotencyKey }, ctx);
    }, (result) => poAction[2] === "submit" && notifyApprovalWaiting(ctx, result, { documentType: "purchase_order", documentId: result?.entityId }));
  }
  // Revising a promised date on an issued PO keeps the original promise and
  // records the revision with its reason.
  const promisedDates = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)\/promised-dates$/);
  if (req.method === "POST" && promisedDates) {
    const id = decodeURIComponent(promisedDates[1]);
    return respond(ctx, 200, async () => {
      const body = await commandBody(ctx);
      const idempotencyKey = body.idempotencyKey || `desktop.promised-dates:${id}:v${body.expectedVersion}:${createHash("sha256").update(JSON.stringify([body.lines || [], String(body.reason || "")])).digest("hex").slice(0, 16)}`;
      return purchaseOrderCommands(ctx).revisePromisedDates(id, { ...body, idempotencyKey }, ctx);
    });
  }
  // Changing an approved or issued order (purchase-order-revision.mjs). A
  // change that raises it waits for approval, and its approvers are emailed.
  // The answers carry no prices: the page reads the order again.
  const orderRevisions = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)\/revisions$/);
  if (req.method === "POST" && orderRevisions) {
    const id = decodeURIComponent(orderRevisions[1]);
    return respond(ctx, 200, async () => {
      const body = await commandBody(ctx);
      const idempotencyKey = body.idempotencyKey || `desktop.revise:${id}:v${body.expectedVersion}:${createHash("sha256").update(JSON.stringify([body.lines || [], body.addedLines || [], body.warehouseId || "", String(body.reason || "")])).digest("hex").slice(0, 16)}`;
      const { purchaseOrder: _order, ...result } = await purchaseOrderCommands(ctx).revisePurchaseOrder(id, { ...body, idempotencyKey }, ctx);
      return result;
    }, (result) => result?.revisionStatus === "pending" && notifyApprovalWaiting(ctx, result, { documentType: "purchase_order_change", documentId: result.entityId }));
  }
  const revisionDecision = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)\/revisions\/([^/]+)\/(approve|reject|withdraw)$/);
  if (req.method === "POST" && revisionDecision) {
    const [id, revisionId, decision] = [decodeURIComponent(revisionDecision[1]), decodeURIComponent(revisionDecision[2]), revisionDecision[3]];
    const command = { approve: "approvePurchaseOrderRevision", reject: "rejectPurchaseOrderRevision", withdraw: "withdrawPurchaseOrderRevision" }[decision];
    return respond(ctx, 200, async () => {
      const body = await commandBody(ctx);
      const idempotencyKey = body.idempotencyKey || `desktop.${decision}-revision:${revisionId}:v${body.expectedVersion}:${createHash("sha256").update(String(body.reason || "")).digest("hex").slice(0, 16)}`;
      const { purchaseOrder: _order, ...result } = await purchaseOrderCommands(ctx)[command](id, revisionId, { ...body, idempotencyKey }, ctx);
      return result;
    });
  }
  const revisionSent = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)\/revisions-sent$/);
  if (req.method === "POST" && revisionSent) {
    const id = decodeURIComponent(revisionSent[1]);
    return respond(ctx, 200, async () => {
      const body = await commandBody(ctx);
      const { purchaseOrder: _order, ...result } = await purchaseOrderCommands(ctx).markPurchaseOrderRevisionSent(id, { ...body, idempotencyKey: body.idempotencyKey || `desktop.revision-sent:${id}:v${body.expectedVersion}` }, ctx);
      return result;
    });
  }
  // Closing what is left of one line. The answer carries no prices: the page
  // reads the order again.
  const lineClose = url.pathname.match(/^\/api\/procurement\/orders\/([^/]+)\/lines\/([^/]+)\/close$/);
  if (req.method === "POST" && lineClose) {
    const [id, purchaseOrderLineId] = [decodeURIComponent(lineClose[1]), decodeURIComponent(lineClose[2])];
    return respond(ctx, 200, async () => {
      const body = await commandBody(ctx);
      const idempotencyKey = body.idempotencyKey || `desktop.close-line:${id}:${purchaseOrderLineId}:v${body.expectedVersion}:${createHash("sha256").update(String(body.reason || "")).digest("hex").slice(0, 16)}`;
      const { purchaseOrder: _order, ...result } = await purchaseOrderCommands(ctx).closePurchaseOrderLine(id, { ...body, purchaseOrderLineId, idempotencyKey }, ctx);
      return result;
    });
  }
  const rfqAction = url.pathname.match(
    /^\/api\/procurement\/rfqs\/([^/]+)\/(open|cancel)$/,
  );
  if (req.method === "POST" && rfqAction)
    return respond(ctx, 200, async () => requestCommands(ctx).transitionRfq(decodeURIComponent(rfqAction[1]), rfqAction[2], await commandBody(ctx), ctx));
  // Changing an RFQ that still takes quotes: its due date, who is invited, and
  // a supplier's answer that it will not quote.
  const rfqChange = url.pathname.match(/^\/api\/procurement\/rfqs\/([^/]+)\/change$/);
  if (req.method === "POST" && rfqChange)
    return respond(ctx, 200, async () => requestCommands(ctx).changeRfq(decodeURIComponent(rfqChange[1]), await commandBody(ctx), ctx));
  const rfqSupplierAnswer = url.pathname.match(/^\/api\/procurement\/rfqs\/([^/]+)\/suppliers\/([^/]+)\/(decline|reopen)$/);
  if (req.method === "POST" && rfqSupplierAnswer)
    return respond(ctx, 200, async () => requestCommands(ctx).recordRfqSupplierAnswer(decodeURIComponent(rfqSupplierAnswer[1]), decodeURIComponent(rfqSupplierAnswer[2]), rfqSupplierAnswer[3], await commandBody(ctx), ctx));
  // An awarded RFQ's purchase order: what it would be, then the order itself
  // once the buyer confirms (sourcing step 1).
  const awardPreview = url.pathname.match(/^\/api\/procurement\/rfqs\/([^/]+)\/purchase-order-preview$/);
  if (req.method === "GET" && awardPreview)
    return respond(ctx, 200, async () => requestCommands(ctx).previewPurchaseOrderFromAward(decodeURIComponent(awardPreview[1]), ctx));
  const awardOrder = url.pathname.match(/^\/api\/procurement\/rfqs\/([^/]+)\/purchase-order$/);
  if (req.method === "POST" && awardOrder)
    return respond(ctx, 201, async () => requestCommands(ctx).createPurchaseOrderFromAward(decodeURIComponent(awardOrder[1]), await commandBody(ctx), ctx));
  return false;
}
