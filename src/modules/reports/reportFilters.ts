// The filters that narrow each dashboard's figures. The report service leaves
// a filter alone on records without its field (subjectFilters in
// server/domain/runtime-report-read-model.mjs): sales orders have no supplier,
// and stock is what is there now, whatever the dates. A dashboard offers only
// what changes something on it; report-filters-that-apply.test.mjs holds this
// list against the figures.
const NARROWED_BY: Record<string, string[]> = {
  overview: ["from", "to", "supplier", "customer", "currency"],
  procurement: ["from", "to", "supplier", "currency"],
  sales: ["from", "to", "customer", "currency"],
  inventory: [],
  finance: ["from", "to", "supplier", "currency"],
  suppliers: ["from", "to", "supplier", "currency"],
};
// Set from a chart or a figure, on the dashboard that has it.
const SET_BY_FIGURES = ["status", "stock", "match"];

export const narrowsReport = (view: string, filter: string) => SET_BY_FIGURES.includes(filter) || Boolean(NARROWED_BY[view]?.includes(filter));
