import { isPurchaseOrderLineClosed } from "./open-purchase-order.mjs";
import { currentPromisedDay, promiseDateValue, promiseDay } from "./purchase-order-promise-dates.mjs";
import { receivingDecimalString, receivingDecimalUnits } from "./receiving-transaction-policy.mjs";

// Closing what is left of one order line (docs/order-changes-history-reverse-
// design.md §2.2): the supplier will not send the rest of it, and the other
// lines are still coming. The line keeps its ordered and received quantities
// and records closedAt with the quantity that was still open, which every
// "still to arrive" figure and the supplier scorecard read.
// Pure: the command (procurement-db-command-service.mjs) writes the plan.

export class PurchaseOrderLineCloseError extends Error {
  constructor(code, message, status, details) {
    super(message);
    this.name = "PurchaseOrderLineCloseError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
const fail = (code, message, status, details) => { throw new PurchaseOrderLineCloseError(code, message, status, details); };

export const openLineUnits = (line) => {
  if (isPurchaseOrderLineClosed(line)) return 0n;
  const open = receivingDecimalUnits(line?.orderedQuantity ?? 0) - receivingDecimalUnits(line?.receivedQuantity ?? 0);
  return open > 0n ? open : 0n;
};

export function planLineClose(purchaseOrder, lineId, { reason, actorId, at }) {
  const lines = purchaseOrder.lines || [];
  const line = lines.find((entry) => entry.id === lineId);
  if (!line) fail("PURCHASE_ORDER_LINE_NOT_FOUND", "The line is not on this purchase order.", 422, [{ field: "purchaseOrderLineId" }]);
  if (isPurchaseOrderLineClosed(line)) fail("PURCHASE_ORDER_LINE_ALREADY_CLOSED", "What was left of this line is already closed.", 409);
  const open = openLineUnits(line);
  if (open === 0n) fail("PURCHASE_ORDER_LINE_NOTHING_OPEN", "Nothing is left to receive on this line.", 409);
  const others = lines.filter((entry) => entry.id !== lineId);
  if (!others.some((entry) => openLineUnits(entry) > 0n)) fail("PURCHASE_ORDER_LAST_OPEN_LINE", "This is the only line still to arrive. Close the order instead.", 409);

  // The order's expected date is its earliest line date, without the lines
  // that will not arrive any more. A line that only read the order's date
  // gets it as its own first, so it does not move.
  const stillDue = others.filter((entry) => !isPurchaseOrderLineClosed(entry));
  const headerDay = promiseDay(purchaseOrder.expectedDate);
  const earliest = stillDue.map((entry) => currentPromisedDay(entry, purchaseOrder)).filter(Boolean).sort()[0] || null;
  const headerMoves = Boolean(earliest && earliest !== headerDay);
  const pins = headerMoves && headerDay
    ? lines.filter((entry) => !promiseDay(entry.metadata?.promisedDate)).map((entry) => ({ id: entry.id, version: entry.version, metadata: { ...(entry.metadata || {}), promisedDate: headerDay } }))
    : [];
  const openQuantity = receivingDecimalString(open);
  return {
    openQuantity,
    sku: line.sku || null,
    line: { id: line.id, version: line.version, metadata: { ...(pins.find((pin) => pin.id === line.id)?.metadata || line.metadata || {}), closedAt: at, closedById: actorId, closeReason: reason, closedOpenQuantity: openQuantity } },
    pins: pins.filter((pin) => pin.id !== line.id),
    expectedDate: headerMoves ? promiseDateValue(earliest) : purchaseOrder.expectedDate,
  };
}
