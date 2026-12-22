// Each item's A/B/C class and demand type for the reorder list, read from the
// Demand & forecast overview (GET /api/inventory/demand,
// server/domain/item-demand-overview.mjs), so both pages say the same thing
// from the same weeks of sales. Planning tools show the class beside each
// replenishment row so a buyer can work through the A items first; nothing
// here changes the ranking, a reorder point or an order.

export type DemandPattern = "smooth" | "erratic" | "intermittent" | "lumpy" | "new";
export type AbcClass = "A" | "B" | "C";
export type DemandClass = { abc: AbcClass | null; pattern: DemandPattern | null };
export type DemandOverviewReply = {
  status: "ok" | "unavailable";
  weeks?: number;
  abc?: { status: "ok" } | { status: "unavailable"; reason: string };
  rows?: { itemId: string; abc: AbcClass | null; pattern: DemandPattern | null }[];
};
// classed: the overview put items into A/B/C classes (one currency, every
// sales line priced); otherwise noClassReason says why and rows carry only
// their demand type.
export type DemandClasses = { weeks: number; classed: boolean; noClassReason: string | null; byItem: Map<string, DemandClass> };

export const ABC_CLASSES: readonly AbcClass[] = ["A", "B", "C"];

// The classes by item, or null when the overview has none to give (no
// database, only some warehouses visible, history cut short, no sales).
export function demandClasses(reply: DemandOverviewReply | null | undefined): DemandClasses | null {
  if (!reply || reply.status !== "ok" || !Array.isArray(reply.rows) || !reply.rows.length) return null;
  const classed = reply.abc?.status === "ok";
  const byItem = new Map<string, DemandClass>();
  for (const row of reply.rows) byItem.set(row.itemId, { abc: classed ? row.abc ?? null : null, pattern: row.pattern ?? null });
  const noClassReason = !classed && reply.abc && reply.abc.status === "unavailable" ? reply.abc.reason : null;
  return { weeks: reply.weeks ?? 52, classed, noClassReason, byItem };
}

// The chosen class from the address: A, B or C, and only once classes are known.
export function chosenClass(value: string | null | undefined, classes: DemandClasses | null): AbcClass | "" {
  return classes?.classed && ABC_CLASSES.includes(value as AbcClass) ? (value as AbcClass) : "";
}

// The rows of one class, in the order given; with no class chosen, every row.
export function rowsOfClass<T extends { itemId: string }>(rows: T[], abc: AbcClass | "", classes: DemandClasses | null): T[] {
  if (!abc || !classes) return rows;
  return rows.filter((row) => classes.byItem.get(row.itemId)?.abc === abc);
}
