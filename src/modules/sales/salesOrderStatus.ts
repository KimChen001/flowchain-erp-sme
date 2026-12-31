// The one status the sales order list shows for an order, worked out from the
// three statuses it stores (workflow, reservation, fulfillment), with at most
// one hint under it. The stored statuses and the filters that send them do
// not change; the order detail keeps showing them one by one.
//
// A fully shipped order has used up its reservations, so its reservation
// status reads "Not reserved": that is never shown as its status or hint.

export type SalesOrderStatuses = {
  workflowStatus: string;
  reservationStatus: string;
  fulfillmentStatus: string;
};

export type SalesOrderStage =
  | "draft"
  | "confirmed"
  | "partially_reserved"
  | "ready_to_ship"
  | "partially_fulfilled"
  | "fully_fulfilled"
  | "on_hold"
  | "closed"
  | "cancelled";

export type StageTone = "success" | "warning" | "info" | "neutral";

// Labels as [English, Chinese]; "Fulfilled" / 已履约 is the same word the order
// detail and the order evidence page use for a fully shipped order.
export const SALES_ORDER_STAGES: Record<SalesOrderStage, { label: [string, string]; tone: StageTone }> = {
  draft: { label: ["Draft", "草稿"], tone: "neutral" },
  confirmed: { label: ["Confirmed", "已确认"], tone: "info" },
  partially_reserved: { label: ["Partly reserved", "部分预留"], tone: "warning" },
  ready_to_ship: { label: ["Ready to ship", "可发货"], tone: "info" },
  partially_fulfilled: { label: ["Partly fulfilled", "部分履约"], tone: "info" },
  fully_fulfilled: { label: ["Fulfilled", "已履约"], tone: "success" },
  on_hold: { label: ["On hold", "暂停"], tone: "warning" },
  closed: { label: ["Closed", "已关闭"], tone: "neutral" },
  cancelled: { label: ["Cancelled", "已取消"], tone: "neutral" },
};

// Cancelled and draft first, then shipped in full (nothing is left to hold or
// reserve; the server closes such an order), then closed with some of it not
// shipped, then on hold, then how far shipping and reserving have got.
export function salesOrderStage(order: SalesOrderStatuses): SalesOrderStage {
  if (order.workflowStatus === "cancelled") return "cancelled";
  if (order.workflowStatus === "draft") return "draft";
  if (order.fulfillmentStatus === "fully_fulfilled") return "fully_fulfilled";
  if (order.workflowStatus === "closed") return "closed";
  if (order.workflowStatus === "on_hold") return "on_hold";
  if (order.fulfillmentStatus === "partially_fulfilled") return "partially_fulfilled";
  if (order.reservationStatus === "fully_reserved") return "ready_to_ship";
  if (order.reservationStatus === "partially_reserved") return "partially_reserved";
  return "confirmed";
}

// What the status leaves out, for an order on hold, closed or partly shipped:
// how far it had got (part shipped), else whether stock is held for what is left.
export function salesOrderStageHint(order: SalesOrderStatuses, stage = salesOrderStage(order)): [string, string] | null {
  if (stage === "closed") return order.fulfillmentStatus === "partially_fulfilled" ? ["Partly fulfilled", "部分履约"] : null;
  if (stage !== "on_hold" && stage !== "partially_fulfilled") return null;
  if (stage === "on_hold" && order.fulfillmentStatus === "partially_fulfilled") return ["Partly fulfilled", "部分履约"];
  if (order.reservationStatus === "fully_reserved") return ["Stock reserved", "已预留库存"];
  if (order.reservationStatus === "partially_reserved") return ["Partly reserved", "部分预留"];
  return null;
}

const DAY = 86_400_000;
const calendarDay = (value?: string | null) => String(value || "").slice(0, 10);

// Days past a calendar day, 0 when it has not passed or is not set.
export function daysPast(day: string | null | undefined, today: string): number {
  const late = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${calendarDay(day)}T00:00:00Z`)) / DAY);
  return Number.isFinite(late) && late > 0 ? late : 0;
}

// Days past the promised date while goods are still to ship, by the rule Today
// uses: a confirmed order, not shipped in full.
export function salesOrderDaysLate(order: SalesOrderStatuses & { promisedDate?: string | null }, today: string): number {
  if (order.workflowStatus !== "confirmed" || order.fulfillmentStatus === "fully_fulfilled") return 0;
  return daysPast(order.promisedDate, today);
}

export const daysLateText = (days: number): [string, string] => [days === 1 ? "1 day late" : `${days} days late`, `逾期 ${days} 天`];

// What the customer still owes on the order's invoices and the first day it is
// due. The amount is null when one of them is not known to this reader.
export function owedOn(invoices: Array<{ outstandingAmount?: string | null; dueDate?: string | null }>): { amount: number | null; due: string | null; more: boolean } {
  const amounts = invoices.map((invoice) => (invoice.outstandingAmount == null ? null : Number(invoice.outstandingAmount)));
  const days = invoices.map((invoice) => calendarDay(invoice.dueDate)).filter(Boolean).sort();
  return {
    amount: amounts.length && amounts.every((amount) => amount !== null && Number.isFinite(amount)) ? Math.round(amounts.reduce<number>((sum, amount) => sum + (amount || 0), 0) * 100) / 100 : null,
    due: days[0] || null,
    more: days.length > 0 && days[days.length - 1] !== days[0],
  };
}
