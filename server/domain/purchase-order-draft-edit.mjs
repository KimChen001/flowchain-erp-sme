import { currentPromisedDay, promiseDateValue, promiseDay } from "./purchase-order-promise-dates.mjs";
import { receivingDecimalString, receivingDecimalUnits } from "./receiving-transaction-policy.mjs";

// What editing a draft purchase order changes (decision OC8,
// docs/order-changes-history-reverse-design.md §2.2). A draft is nobody's
// commitment yet: it has no receipt, invoice, issue date or original promise,
// so its lines change in place and the order goes through approval as usual.
// The audit row keeps every value before and after.
//
// changes: [{ purchaseOrderLineId, quantity?, unitPrice?, promisedDate?,
// remove? }]. A line not named, and a field not given, stay as they are.
// Pure: the command (procurement-db-command-service.mjs) writes the plan.

export class PurchaseOrderDraftEditError extends Error {
  constructor(code, message, field) {
    super(message);
    this.name = "PurchaseOrderDraftEditError";
    this.code = code;
    this.status = 422;
    this.details = [{ field }];
  }
}

const fail = (code, message, field) => { throw new PurchaseOrderDraftEditError(code, message, field); };
const text = (value) => String(value ?? "").trim();
const given = (value) => value !== undefined && value !== null;
const SCALE = 10_000n;
// The database keeps amounts and quantities as Decimal(18, 4).
const LIMIT = 10n ** 18n;

function positiveUnits(value, code, label, field) {
  let units;
  try {
    units = text(value) ? receivingDecimalUnits(value) : 0n;
  } catch {
    units = 0n;
  }
  if (units <= 0n || units >= LIMIT) fail(code, `${label} must be a number above 0 with at most four decimal places.`, field);
  return units;
}

const unitsOf = (value) => receivingDecimalUnits(value ?? 0);
const shown = receivingDecimalString;

export function planPurchaseOrderDraftEdit(purchaseOrder, changes = []) {
  if (!Array.isArray(changes) || !changes.length) fail("PURCHASE_ORDER_DRAFT_UNCHANGED", "Nothing was changed.", "lines");
  const lines = new Map((purchaseOrder.lines || []).map((line) => [line.id, line]));
  const named = new Map();
  for (const [index, change] of changes.entries()) {
    const id = text(change?.purchaseOrderLineId);
    if (!lines.has(id)) fail("PURCHASE_ORDER_LINE_NOT_FOUND", "The line is not on this purchase order.", `lines.${index}.purchaseOrderLineId`);
    if (named.has(id)) fail("PURCHASE_ORDER_LINE_DUPLICATED", "Each line can change once per request.", `lines.${index}.purchaseOrderLineId`);
    named.set(id, { index, change });
  }

  const headerDay = promiseDay(purchaseOrder.expectedDate);
  const kept = [];
  const removed = [];
  for (const line of lines.values()) {
    const { index, change } = named.get(line.id) || {};
    const before = { quantity: unitsOf(line.orderedQuantity), unitPrice: given(line.unitPrice) ? unitsOf(line.unitPrice) : null, amount: unitsOf(line.amount), day: currentPromisedDay(line, purchaseOrder) };
    if (change?.remove === true) { removed.push({ line, before }); continue; }
    const quantity = given(change?.quantity) ? positiveUnits(change.quantity, "PURCHASE_ORDER_QUANTITY_INVALID", "The quantity", `lines.${index}.quantity`) : before.quantity;
    const unitPrice = given(change?.unitPrice) ? positiveUnits(change.unitPrice, "PURCHASE_ORDER_PRICE_INVALID", "The unit price", `lines.${index}.unitPrice`) : before.unitPrice;
    const day = given(change?.promisedDate) ? promiseDay(change.promisedDate) : before.day;
    if (given(change?.promisedDate) && !day) fail("PROMISED_DATE_INVALID", "Enter the date as a calendar date.", `lines.${index}.promisedDate`);
    const repriced = quantity !== before.quantity || unitPrice !== before.unitPrice;
    // A line whose quantity and price stay keeps its amount as recorded (a
    // quoted amount can differ from quantity times price by its rounding).
    const amount = !repriced ? before.amount : unitPrice === null ? before.amount : (quantity * unitPrice + SCALE / 2n) / SCALE;
    if (amount >= LIMIT) fail("PURCHASE_ORDER_QUANTITY_INVALID", "The line amount is too large.", `lines.${index}.quantity`);
    kept.push({ line, before, quantity, unitPrice, amount, day, repriced, moved: day !== before.day });
  }
  if (!kept.length) fail("PURCHASE_ORDER_LINE_REQUIRED", "An order needs at least one line. Cancel the order instead.", "lines");
  if (!removed.length && !kept.some((entry) => entry.repriced || entry.moved)) fail("PURCHASE_ORDER_DRAFT_UNCHANGED", "Nothing was changed.", "lines");

  // The order's expected date is its earliest line date. A line that only
  // read the order's date gets it as its own first, so it does not move.
  const datesMoved = removed.length > 0 || kept.some((entry) => entry.moved);
  const expectedDay = datesMoved ? kept.map((entry) => entry.day).filter(Boolean).sort()[0] || null : headerDay;
  const headerMoves = expectedDay !== headerDay;
  const updates = kept.flatMap((entry) => {
    const pinned = headerMoves && entry.day && !promiseDay(entry.line.metadata?.promisedDate);
    if (!entry.repriced && !entry.moved && !pinned) return [];
    return [{
      id: entry.line.id,
      version: entry.line.version,
      data: {
        ...(entry.repriced ? { orderedQuantity: shown(entry.quantity), unitPrice: entry.unitPrice === null ? null : shown(entry.unitPrice), amount: shown(entry.amount) } : {}),
        ...(entry.moved || pinned ? { metadata: { ...(entry.line.metadata || {}), promisedDate: entry.day } } : {}),
      },
    }];
  });
  const amountBefore = given(purchaseOrder.amount) ? unitsOf(purchaseOrder.amount) : null;
  const total = kept.reduce((sum, entry) => sum + entry.amount, 0n);
  if (total >= LIMIT) fail("PURCHASE_ORDER_QUANTITY_INVALID", "The order amount is too large.", "lines");
  const pair = (from, to) => (from === to ? {} : { from: from === null ? null : shown(from), to: to === null ? null : shown(to) });
  const changed = kept.filter((entry) => entry.repriced || entry.moved).map((entry) => ({
    purchaseOrderLineId: entry.line.id,
    sku: entry.line.sku || null,
    ...(entry.quantity !== entry.before.quantity ? { quantity: pair(entry.before.quantity, entry.quantity) } : {}),
    ...(entry.unitPrice !== entry.before.unitPrice ? { unitPrice: pair(entry.before.unitPrice, entry.unitPrice) } : {}),
    ...(entry.moved ? { promisedDate: { from: entry.before.day, to: entry.day } } : {}),
  }));
  return {
    updates,
    removedLineIds: removed.map(({ line }) => line.id),
    order: { amount: shown(total), expectedDate: headerMoves && expectedDay ? promiseDateValue(expectedDay) : purchaseOrder.expectedDate },
    // For the audit row.
    summary: {
      changed,
      removed: removed.map(({ line, before }) => ({ purchaseOrderLineId: line.id, sku: line.sku || null, quantity: shown(before.quantity), unitPrice: before.unitPrice === null ? null : shown(before.unitPrice) })),
      amount: { from: amountBefore === null ? null : shown(amountBefore), to: shown(total) },
    },
    pricesChanged: changed.some((entry) => entry.unitPrice),
  };
}
