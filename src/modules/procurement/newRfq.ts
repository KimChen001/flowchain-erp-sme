import { addCalendarDays } from "../../lib/prefill.ts";
import type { ProcurementDocument, RfqSourceRequest } from "./procurementTypes";

// Sourcing step 3, the rules behind "New RFQ" and "Request quotes": which
// requests can go out for quotes, which suppliers are ticked to start with,
// and the due date to start from. The dialog is NewRfqDialog.tsx.

/** The permission the server checks to make an RFQ from a request (PURCHASE_REQUEST_PERMISSIONS.createRfq). */
export const CREATE_RFQ_PERMISSION = "procurement.purchase_order.revise";

// An RFQ the server no longer counts as open for its request (assertNoActiveDownstream).
const ENDED_RFQ_STATUSES = new Set(["cancelled", "closed"]);

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * The RFQ still open for a request, from the RFQ list. A request keeps its
 * link to an RFQ after that RFQ is cancelled, so the link alone is used only
 * when the RFQ list could not be read.
 */
export function openRfqFor(request: Pick<RfqSourceRequest, "id" | "linkedRfq">, rfqs: ProcurementDocument[] | null): ProcurementDocument | null {
  if (!rfqs) return request.linkedRfq ? { id: request.linkedRfq } : null;
  return rfqs.find((rfq) => rfq.linkedPr === request.id && !ENDED_RFQ_STATUSES.has(String(rfq.status || ""))) || null;
}

/**
 * The requests waiting for quotes: approved, with no open RFQ. An approved
 * request has no live purchase order: ordering converts it, and it is
 * approved again only once every order made from it has ended.
 */
export function requestsWaitingForQuotes<T extends RfqSourceRequest>(requests: T[], rfqs: ProcurementDocument[] | null): T[] {
  return requests.filter((request) => request.status === "approved" && !openRfqFor(request, rfqs));
}

/** The earliest need-by date on the request: its lines', else its own; "" when none is recorded. */
export function requestNeedBy(request: RfqSourceRequest) {
  const lineDays = (request.lines || []).map((line) => line.needByDate).filter(isDay).sort();
  return lineDays[0] || (isDay(request.defaultNeedByDate) ? request.defaultNeedByDate : "");
}

/**
 * The due date to start from: 7 days from the workspace's today, or the
 * request's need-by date when that comes first, never before today. "" until
 * the workspace's today is known.
 */
export function defaultRfqDueDate(today: string, request: RfqSourceRequest | null) {
  if (!isDay(today) || !request) return "";
  const inAWeek = addCalendarDays(today, 7);
  const needBy = requestNeedBy(request);
  if (!needBy || needBy >= inAWeek) return inAWeek;
  return needBy < today ? today : needBy;
}

// A supplier's last issued purchase order of an item, as
// GET /api/procurement/item-supplier-orders gives it.
export type PastOrder = { supplierId: string; orderNumber?: string | null; day: string };

// At most this many suppliers per item from past orders, the latest first.
export const PAST_SUPPLIERS_PER_ITEM = 3;

// Why a supplier is ticked: it is on one of the request's lines, it is the
// preferred supplier of a line's item, or a line's item was ordered from it
// before (the SKUs or names of those items, and its latest such order).
export type SupplierSuggestion = { onRequest: boolean; preferred: boolean; preferredFor: string[]; orderedFor: string[]; lastOrder: PastOrder | null };

/**
 * The suppliers ticked to start with, in the order of the request's lines:
 * each active supplier on a line, and each line item's active preferred
 * supplier; then, once pastOrders is read, the active suppliers each line's
 * item was last ordered from (up to PAST_SUPPLIERS_PER_ITEM per item, the
 * latest first). The server refuses an inactive supplier, so none is suggested.
 */
export function suggestedSuppliers(request: RfqSourceRequest, preferredByItem: ReadonlyMap<string, string>, activeIds: ReadonlySet<string>, pastOrders: ReadonlyMap<string, readonly PastOrder[]> = new Map()) {
  const found = new Map<string, SupplierSuggestion>();
  const entry = (id: string) => {
    if (!found.has(id)) found.set(id, { onRequest: false, preferred: false, preferredFor: [], orderedFor: [], lastOrder: null });
    return found.get(id) as SupplierSuggestion;
  };
  for (const line of request.lines || []) {
    const onLine = String(line.supplierId || "").trim();
    if (onLine && activeIds.has(onLine)) entry(onLine).onRequest = true;
    const preferred = line.itemId ? preferredByItem.get(line.itemId) || "" : "";
    if (!preferred || !activeIds.has(preferred)) continue;
    const suggestion = entry(preferred);
    suggestion.preferred = true;
    const what = String(line.sku || line.itemNameSnapshot || "").trim();
    if (what && !suggestion.preferredFor.includes(what)) suggestion.preferredFor.push(what);
  }
  for (const line of request.lines || []) {
    const orders = line.itemId ? [...(pastOrders.get(line.itemId) || [])] : [];
    const what = String(line.sku || line.itemNameSnapshot || "").trim();
    const latest = orders.filter((order) => activeIds.has(order.supplierId)).sort((a, b) => b.day.localeCompare(a.day)).slice(0, PAST_SUPPLIERS_PER_ITEM);
    for (const order of latest) {
      const suggestion = entry(order.supplierId);
      if (what && !suggestion.orderedFor.includes(what)) suggestion.orderedFor.push(what);
      if (!suggestion.lastOrder || order.day > suggestion.lastOrder.day) suggestion.lastOrder = order;
    }
  }
  return found;
}
