import { isPurchaseOrderLineClosed, isPurchaseOrderLineRemoved } from "./open-purchase-order.mjs";
import { currentPromisedDay, isIssuedPurchaseOrder, promiseDateValue, promiseDay } from "./purchase-order-promise-dates.mjs";
import { purchaseOrderReceiptStatus, receivingDecimalString, receivingDecimalUnits } from "./receiving-transaction-policy.mjs";

// Changing a purchase order after it was approved (decisions OC1 to OC5,
// docs/order-changes-history-reverse-design.md §2.2). A change that makes the
// order bigger (a higher quantity, an added line, a higher amount) waits for
// approval while the order stays as it is; any other change applies at once.
// Either way it is one PurchaseOrderRevision row with the values before and
// after, and it gets its number when it takes effect.
//
//   planPurchaseOrderRevision   what a request would change, or why it cannot
//   recheckPurchaseOrderRevision  the same rules again when it is approved
//   purchaseOrderRevisionWrites the rows to write when it takes effect
//   priceInForceAt              a line's price on the day of a receipt
//
// Pure: the command (procurement-db-command-service.mjs) reads and writes.

export class PurchaseOrderRevisionError extends Error {
  constructor(code, message, status = 422, details = undefined) {
    super(message);
    this.name = "PurchaseOrderRevisionError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status, details) => { throw new PurchaseOrderRevisionError(code, message, status, details); };
const text = (value) => String(value ?? "").trim();
const given = (value) => value !== undefined && value !== null && text(value) !== "";
const array = (value) => (Array.isArray(value) ? value : []);
const SCALE = 10_000n;
// The database keeps amounts and quantities as Decimal(18, 4).
const LIMIT = 10n ** 18n;
const units = (value) => receivingDecimalUnits(value ?? 0);
const shown = receivingDecimalString;
const shownOrNull = (value) => (value === null ? null : shown(value));
const amountOf = (quantity, price) => (quantity * price + SCALE / 2n) / SCALE;
const nameOf = (line) => text(line?.sku) || text(line?.itemName) || "This line";

export const REVISABLE_PURCHASE_ORDER_STATUSES = Object.freeze(["approved", "issued", "partially_received"]);

function positive(value, code, label, field) {
  let parsed;
  try { parsed = receivingDecimalUnits(value); } catch { parsed = 0n; }
  if (parsed <= 0n || parsed >= LIMIT) fail(code, `${label} must be a number above 0 with at most four decimal places.`, 422, [{ field }]);
  return parsed;
}

// purchaseOrder: the stored order with its lines.
// input: { lines: [{ purchaseOrderLineId, quantity?, unitPrice?, remove? }],
//   addedLines: [{ itemId, quantity, unitPrice, promisedDate }], warehouseId? }.
//   A line not named, and a field not given, stay as they are.
// facts: { invoiced: Map(line id → units on invoices that are not cancelled),
//   openReceipts: Map(line id → number of a receipt still being prepared),
//   items: Map(item id → { id, sku, name, unit }), warehouses: Map(id →
//   { id, code, name }) }.
// Returns { changes, approvalRequired, amount: { from, to }, pricesTouched }.
export function planPurchaseOrderRevision(purchaseOrder, input = {}, facts = {}, { lineIdFactory = () => null } = {}) {
  const invoiced = facts.invoiced || new Map();
  const openReceipts = facts.openReceipts || new Map();
  const lines = new Map(array(purchaseOrder.lines).filter((line) => !isPurchaseOrderLineRemoved(line)).map((line) => [line.id, line]));
  const changed = [];
  const removed = [];
  const named = new Set();
  for (const [index, change] of array(input.lines).entries()) {
    const id = text(change?.purchaseOrderLineId);
    const at = (field) => `lines.${index}.${field}`;
    const line = lines.get(id);
    if (!line) fail("PURCHASE_ORDER_LINE_NOT_FOUND", "The line is not on this purchase order.", 422, [{ field: at("purchaseOrderLineId") }]);
    if (named.has(id)) fail("PURCHASE_ORDER_LINE_DUPLICATED", "Each line can change once per request.", 422, [{ field: at("purchaseOrderLineId") }]);
    named.add(id);
    const quantityBefore = units(line.orderedQuantity);
    const priceBefore = given(line.unitPrice) ? units(line.unitPrice) : null;
    const amountBefore = units(line.amount);
    const received = units(line.receivedQuantity);
    const billed = invoiced.get(id) || 0n;
    const about = { purchaseOrderLineId: id, sku: line.sku || null, itemName: line.itemName || null, unit: line.unit || null };
    const quantity = change.remove === true ? 0n : given(change.quantity) ? positive(change.quantity, "PURCHASE_ORDER_QUANTITY_INVALID", "The quantity", at("quantity")) : quantityBefore;
    const unitPrice = change.remove !== true && given(change.unitPrice) ? positive(change.unitPrice, "PURCHASE_ORDER_PRICE_INVALID", "The unit price", at("unitPrice")) : priceBefore;
    const repriced = unitPrice !== priceBefore;
    if (change.remove !== true && quantity === quantityBefore && !repriced) continue;
    if (isPurchaseOrderLineClosed(line)) fail("PURCHASE_ORDER_LINE_ALREADY_CLOSED", `What was left of ${nameOf(line)} is closed, so the line can no longer change.`, 409, [{ field: at("purchaseOrderLineId") }]);
    // A receipt being prepared counts on the line as it is. Raising the
    // quantity leaves it valid; the other changes could make it unpostable.
    const receipt = openReceipts.get(id);
    if (receipt && (repriced || quantity < quantityBefore)) fail("PURCHASE_ORDER_HAS_OPEN_RECEIPTS", `Cancel or post receipt ${receipt}, which is still being prepared for ${nameOf(line)}, first.`, 409, [{ field: at("purchaseOrderLineId"), receipt }]);
    if (change.remove === true) {
      if (received > 0n) fail("PURCHASE_ORDER_LINE_RECEIVED", `Part of ${nameOf(line)} was received, so it cannot be removed. Lower its quantity to what was received instead.`, 409, [{ field: at("remove") }]);
      if (billed > 0n) fail("PURCHASE_ORDER_LINE_INVOICED", `${nameOf(line)} is on a supplier invoice, so it cannot be removed.`, 409, [{ field: at("remove") }]);
      removed.push({ ...about, quantity: shown(quantityBefore), unitPrice: shownOrNull(priceBefore), amount: shown(amountBefore) });
      continue;
    }
    if (quantity < received) fail("PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED", `${shown(received).replace(/\.?0+$/, "")} of ${nameOf(line)} were already received; the quantity cannot go below that.`, 409, [{ field: at("quantity"), received: shown(received) }]);
    if (quantity < billed) fail("PURCHASE_ORDER_QUANTITY_BELOW_INVOICED", `${shown(billed).replace(/\.?0+$/, "")} of ${nameOf(line)} are already invoiced; the quantity cannot go below that.`, 409, [{ field: at("quantity"), invoiced: shown(billed) }]);
    if (repriced && billed > 0n) fail("PURCHASE_ORDER_PRICE_INVOICED", `Part of ${nameOf(line)} is already invoiced at the current price. Lower this line to the invoiced quantity and add a line at the new price.`, 409, [{ field: at("unitPrice"), invoiced: shown(billed) }]);
    const amount = unitPrice === null ? amountBefore : amountOf(quantity, unitPrice);
    if (amount >= LIMIT) fail("PURCHASE_ORDER_QUANTITY_INVALID", "The line amount is too large.", 422, [{ field: at("quantity") }]);
    changed.push({
      ...about,
      quantity: { from: shown(quantityBefore), to: shown(quantity) },
      unitPrice: { from: shownOrNull(priceBefore), to: shownOrNull(unitPrice) },
      amount: { from: shown(amountBefore), to: shown(amount) },
    });
  }

  const added = array(input.addedLines).map((entry, index) => {
    const at = (field) => `addedLines.${index}.${field}`;
    const item = (facts.items || new Map()).get(text(entry?.itemId));
    if (!item) fail("PURCHASE_ORDER_ITEM_NOT_FOUND", "Choose an active item for the new line.", 422, [{ field: at("itemId") }]);
    const quantity = positive(entry.quantity, "PURCHASE_ORDER_QUANTITY_INVALID", "The quantity", at("quantity"));
    const unitPrice = positive(entry.unitPrice, "PURCHASE_ORDER_PRICE_INVALID", "The unit price", at("unitPrice"));
    const day = promiseDay(entry.promisedDate);
    if (!day) fail("PROMISED_DATE_INVALID", "Enter the date the new line is expected.", 422, [{ field: at("promisedDate") }]);
    const amount = amountOf(quantity, unitPrice);
    if (amount >= LIMIT) fail("PURCHASE_ORDER_QUANTITY_INVALID", "The line amount is too large.", 422, [{ field: at("quantity") }]);
    return { purchaseOrderLineId: text(entry.purchaseOrderLineId) || lineIdFactory(), itemId: item.id, sku: item.sku || null, itemName: item.name || null, unit: item.unit || null, quantity: shown(quantity), unitPrice: shown(unitPrice), amount: shown(amount), promisedDate: day };
  });

  const warehouseBefore = text(purchaseOrder.metadata?.targetWarehouseId) || null;
  let warehouse = null;
  if (given(input.warehouseId) && text(input.warehouseId) !== warehouseBefore) {
    const to = (facts.warehouses || new Map()).get(text(input.warehouseId));
    if (!to) fail("WAREHOUSE_NOT_FOUND", "Choose an active warehouse.", 422, [{ field: "warehouseId" }]);
    if ([...lines.values()].some((line) => units(line.receivedQuantity) > 0n)) fail("PURCHASE_ORDER_WAREHOUSE_RECEIVED", "Goods were already received on this order, so its warehouse can no longer change.", 409, [{ field: "warehouseId" }]);
    const from = (facts.warehouses || new Map()).get(warehouseBefore);
    warehouse = { from: warehouseBefore ? { id: warehouseBefore, name: from?.name || from?.code || null } : null, to: { id: to.id, name: to.name || to.code || null } };
  }

  if (!changed.length && !removed.length && !added.length && !warehouse) fail("PURCHASE_ORDER_REVISION_UNCHANGED", "Nothing was changed.", 422, [{ field: "lines" }]);

  // The order keeps something to receive, or something already received.
  const after = new Map(changed.map((entry) => [entry.purchaseOrderLineId, units(entry.quantity.to)]));
  const gone = new Set(removed.map((entry) => entry.purchaseOrderLineId));
  const left = [...lines.values()].filter((line) => !gone.has(line.id));
  const stillOpen = added.length > 0 || left.some((line) => !isPurchaseOrderLineClosed(line) && (after.get(line.id) ?? units(line.orderedQuantity)) > units(line.receivedQuantity));
  if (!stillOpen && !left.some((line) => units(line.receivedQuantity) > 0n)) fail("PURCHASE_ORDER_LINE_REQUIRED", "An order needs at least one line still to come. Cancel or close the order instead.", 409, [{ field: "lines" }]);

  // The recorded amount moves by what the lines move, so a rounding it was
  // quoted with stays as it is.
  const lineTotal = [...lines.values()].reduce((sum, line) => sum + units(line.amount), 0n);
  const amountBefore = given(purchaseOrder.amount) ? units(purchaseOrder.amount) : lineTotal;
  const amountAfter = amountBefore
    + changed.reduce((sum, entry) => sum + units(entry.amount.to) - units(entry.amount.from), 0n)
    + added.reduce((sum, entry) => sum + units(entry.amount), 0n)
    - removed.reduce((sum, entry) => sum + units(entry.amount), 0n);
  if (amountAfter >= LIMIT) fail("PURCHASE_ORDER_QUANTITY_INVALID", "The order amount is too large.", 422, [{ field: "lines" }]);

  const raised = changed.some((entry) => units(entry.quantity.to) > units(entry.quantity.from));
  return {
    changes: { lines: changed, added, removed, warehouse },
    // OC2: a higher quantity, an added line or a higher amount.
    approvalRequired: raised || added.length > 0 || amountAfter > amountBefore,
    amount: { from: shown(amountBefore), to: shown(amountAfter < 0n ? 0n : amountAfter) },
    pricesTouched: added.length > 0 || changed.some((entry) => entry.unitPrice.to !== entry.unitPrice.from),
  };
}

// The request a recorded change was made from, for planning it again.
export function revisionInput(changes = {}) {
  return {
    lines: [
      ...array(changes.lines).map((entry) => ({
        purchaseOrderLineId: entry.purchaseOrderLineId,
        ...(entry.quantity.to !== entry.quantity.from ? { quantity: entry.quantity.to } : {}),
        ...(entry.unitPrice.to !== entry.unitPrice.from ? { unitPrice: entry.unitPrice.to } : {}),
      })),
      ...array(changes.removed).map((entry) => ({ purchaseOrderLineId: entry.purchaseOrderLineId, remove: true })),
    ],
    addedLines: array(changes.added),
    ...(changes.warehouse ? { warehouseId: changes.warehouse.to.id } : {}),
  };
}

// At approval: goods may have arrived and invoices come in while the change
// waited, so the same rules run on the order as it is now, and the values it
// started from must still be the order's. Throws when it can no longer apply.
export function recheckPurchaseOrderRevision(purchaseOrder, revision, facts = {}) {
  const now = planPurchaseOrderRevision(purchaseOrder, revisionInput(revision.changes), facts);
  // Value by value: the database does not keep the order of an object's keys.
  const values = (value) => (value && typeof value === "object" ? [value.from, value.to] : value);
  const from = (changes) => JSON.stringify([...[changes.lines, changes.removed].map((entries) => array(entries).map((entry) => [entry.purchaseOrderLineId, values(entry.quantity), values(entry.unitPrice)])), changes.warehouse?.from?.id || null]);
  if (from(now.changes) !== from(revision.changes)) fail("PURCHASE_ORDER_REVISION_OUTDATED", "The order changed since this change was asked for. Reject it and ask for the change again.", 409);
  return now;
}

// What to write when a change takes effect. Lines not touched keep their
// promised date even when the order's expected date (its earliest line date)
// moves. An added line's original promise is fixed here once the supplier has
// the order; before that, issuing fixes it.
export function purchaseOrderRevisionWrites(purchaseOrder, { id: revisionId, number, changes, amount }, { at, actorId, reason }) {
  const iso = at.toISOString();
  const changed = new Map(array(changes.lines).map((entry) => [entry.purchaseOrderLineId, entry]));
  const removed = new Set(array(changes.removed).map((entry) => entry.purchaseOrderLineId));
  const issued = isIssuedPurchaseOrder(purchaseOrder);
  const next = array(purchaseOrder.lines).map((line) => {
    if (removed.has(line.id)) return { line, data: { orderedQuantity: "0.0000", amount: "0.0000", metadata: { ...(line.metadata || {}), closedAt: iso, closedById: actorId, closeReason: reason, closedOpenQuantity: "0.0000", removedAt: iso, removedInRevision: number } } };
    const entry = changed.get(line.id);
    return { line, data: entry ? { orderedQuantity: entry.quantity.to, unitPrice: entry.unitPrice.to, amount: entry.amount.to } : null };
  });
  const added = array(changes.added).map((entry, index) => ({
    id: entry.purchaseOrderLineId, itemId: entry.itemId, sku: entry.sku, itemName: entry.itemName, unit: entry.unit,
    orderedQuantity: entry.quantity, receivedQuantity: "0.0000", unitPrice: entry.unitPrice, amount: entry.amount,
    metadata: { promisedDate: entry.promisedDate, targetWarehouseId: changes.warehouse?.to?.id || text(purchaseOrder.metadata?.targetWarehouseId) || null, addedInRevision: number, addedPosition: index + 1 },
    ...(issued ? { originalPromisedDate: promiseDateValue(entry.promisedDate) } : {}),
  }));

  const linesAfter = [...next.map(({ line, data }) => ({ ...line, ...(data || {}) })), ...added];
  const headerDay = promiseDay(purchaseOrder.expectedDate);
  const earliest = linesAfter.filter((line) => !isPurchaseOrderLineClosed(line)).map((line) => currentPromisedDay(line, purchaseOrder)).filter(Boolean).sort()[0] || null;
  const headerMoves = Boolean(earliest && earliest !== headerDay);
  const moved = changes.warehouse?.to?.id || null;
  const updates = next.flatMap(({ line, data }) => {
    const pinned = headerMoves && headerDay && !promiseDay(line.metadata?.promisedDate) ? { promisedDate: headerDay } : {};
    const target = moved && line.metadata?.targetWarehouseId ? { targetWarehouseId: moved } : {};
    if (!data && !Object.keys(pinned).length && !Object.keys(target).length) return [];
    return [{ id: line.id, version: line.version, data: { ...(data || {}), metadata: { ...(data?.metadata || line.metadata || {}), ...pinned, ...target } } }];
  });
  return {
    updates,
    added,
    order: {
      amount: amount.to,
      expectedDate: headerMoves ? promiseDateValue(earliest) : purchaseOrder.expectedDate,
      status: purchaseOrderReceiptStatus(linesAfter, purchaseOrder.status, purchaseOrder.receivingBaseStatus),
    },
    metadata: {
      ...(moved ? { targetWarehouseId: moved } : {}),
      revisionNumber: number,
      revisionSent: false,
      revisionId,
    },
  };
}

// The unit price of a line on the day of a receipt: goods received before a
// price change were bought at the price before it. revisions: the applied
// revisions of the line's order ({ effectiveAt, changes }), in any order.
export function priceInForceAt(line, revisions = [], at = null) {
  const moment = at ? new Date(at).getTime() : NaN;
  if (!Number.isFinite(moment)) return line?.unitPrice ?? null;
  const later = array(revisions)
    .filter((revision) => revision?.effectiveAt && new Date(revision.effectiveAt).getTime() > moment)
    .sort((a, b) => new Date(a.effectiveAt).getTime() - new Date(b.effectiveAt).getTime());
  for (const revision of later) {
    const entry = array(revision.changes?.lines).find((change) => change.purchaseOrderLineId === line?.id && change.unitPrice?.to !== change.unitPrice?.from);
    if (entry) return entry.unitPrice.from;
  }
  return line?.unitPrice ?? null;
}

// The applied revisions of some orders, by order id, for priceInForceAt. A
// client without the table (a test's) has no revisions.
export async function appliedRevisionsByOrder(client, { tenantId, purchaseOrderIds = [] }) {
  const ids = [...new Set(array(purchaseOrderIds).map(text).filter(Boolean))];
  if (!ids.length || !client?.purchaseOrderRevision?.findMany) return new Map();
  const rows = await client.purchaseOrderRevision.findMany({ where: { tenantId, purchaseOrderId: { in: ids }, status: "applied" }, select: { purchaseOrderId: true, number: true, effectiveAt: true, changes: true }, orderBy: [{ purchaseOrderId: "asc" }, { number: "asc" }] });
  const byOrder = new Map();
  for (const row of rows) byOrder.set(row.purchaseOrderId, [...(byOrder.get(row.purchaseOrderId) || []), row]);
  return byOrder;
}
