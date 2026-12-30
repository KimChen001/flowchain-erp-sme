import type { DashboardView, MetricDefinition, ReportChart } from "./governedReports";

// A dashboard opens on one leading card: its main amount over the chart that
// amount is made of. Each figure names its series in the chart (none: the
// figure's own months) and its color. Where there are several, a click shows
// one alone and the next click all of them again.
export type LeadFigure = { series: string | null; color: string };
export type Lead = {
  chart: string;
  figures: Record<string, LeadFigure>;
  // The other charts, in order, with their widths of 12 columns.
  layout: Array<[string, number]>;
  // A figure one of them shows as well: it is not said twice.
  inChart?: Record<string, string>;
};

const BLUE = "#2563eb";
export const LEADS: Partial<Record<DashboardView, Lead>> = {
  overview: {
    chart: "overview_purchases_and_sales",
    figures: {
      purchase_order_amount: { series: "Committed PO amount", color: BLUE },
      sales_order_amount: { series: "Sales order amount", color: "#14b8a6" },
      invoice_amount: { series: null, color: "#64748b" },
    },
    layout: [["overview_stock_status", 4], ["overview_service", 4], ["overview_suppliers", 4]],
  },
  procurement: {
    chart: "procurement_spend_trend",
    figures: { purchase_order_amount: { series: "Committed amount", color: BLUE } },
    layout: [["procurement_lifecycle", 6], ["procurement_value_bridge", 6], ["procurement_po_status", 4], ["procurement_supplier_pareto", 7], ["procurement_spend_treemap", 5], ["procurement_receipt_calendar", 12]],
  },
  sales: {
    chart: "sales_order_trend",
    figures: { sales_order_amount: { series: "Order amount", color: BLUE }, sales_order_count: { series: "Sales orders", color: "#0d9488" } },
    layout: [["sales_fulfillment", 5], ["sales_shipped_in_full", 7], ["sales_promised_dates", 7], ["sales_order_status", 4], ["sales_customer_pareto", 7], ["sales_open_demand", 5]],
  },
  inventory: {
    chart: "inventory_value_by_cover",
    figures: { stock_value: { series: null, color: BLUE } },
    layout: [["inventory_value_by_class", 4], ["inventory_stock_status", 4], ["inventory_value_beyond", 4], ["inventory_stock_position", 6], ["inventory_on_hand_by_sku", 6], ["inventory_available_to_promise", 6], ["inventory_risk_matrix", 12]],
  },
  finance: {
    chart: "finance_invoice_trend",
    figures: { invoice_amount: { series: "Invoice amount", color: BLUE } },
    layout: [["finance_match_rate", 4], ["finance_variance_by_supplier", 8], ["finance_match_outcome", 4], ["finance_invoice_status", 4], ["finance_invoice_flow", 12]],
    inChart: { invoice_match_rate: "finance_match_rate" },
  },
};

// Charts that say again what another part of the page says: an order's status
// beside its stages, an invoice's result and status beside the match rate, a
// supplier's on-time share beside its scorecard. They are off until someone
// turns them on under Adjust view; a saved view shows what it was saved with.
export const OFF_AT_FIRST: Partial<Record<DashboardView, string[]>> = {
  procurement: ["procurement_po_status"],
  sales: ["sales_order_status"],
  finance: ["finance_match_outcome", "finance_invoice_status"],
  suppliers: ["supplier_on_time"],
};

export function chartsOff(view: DashboardView, params: URLSearchParams): string[] {
  const chosen = params.get("hiddenCharts");
  if (chosen !== null || params.has("savedView")) return (chosen || "").split(",").filter(Boolean);
  return OFF_AT_FIRST[view] || [];
}

// No records at all, or a ranking of one. A chart that is empty for a reason
// (a role, a mix of currencies) says the reason, so it stays.
export function saysNothing(chart: ReportChart): boolean {
  const rows = (chart.data || []).length;
  if (chart.type === "pareto") return rows === 1 || (rows === 0 && chart.emptyState === NO_RECORDS);
  return rows === 0 && !chart.series?.length && !chart.links?.length && chart.emptyState === NO_RECORDS;
}
const NO_RECORDS = "No records in the selected range.";

const hasSeries = (chart: ReportChart, figure: LeadFigure) => Boolean(figure.series && chart.seriesKeys?.includes(figure.series));

// The figures the chart draws with nothing picked.
export const drawnFigures = (lead: Lead, chart: ReportChart, ids: string[]) => ids.filter(id => hasSeries(chart, lead.figures[id]));

// What the leading chart draws for the picked figure.
export function leadChart(lead: Lead, chart: ReportChart, shown: string[], item: MetricDefinition | undefined): ReportChart {
  const figure = item && lead.figures[item.id];
  // Figures over the chart that name every color in it leave no need of a legend.
  if (!item || !figure) return shown.length > 1 && drawnFigures(lead, chart, shown).length === (chart.seriesKeys || []).length ? { ...chart, legend: false } : chart;
  const own: ReportChart = { ...chart, type: "bar", title: item.label, description: item.description, drilldownPath: item.drilldownPath, legend: false, measures: undefined, colors: [figure.color] };
  if (hasSeries(chart, figure)) {
    return { ...own, seriesKeys: [figure.series!], unit: chart.measures?.find(measure => measure.key === figure.series)?.unit || chart.unit };
  }
  // The same months as the others, so the chart keeps its places.
  const months = new Map((item.trend || []).map(point => [point.period, point.value]));
  const names = [...new Set([...(chart.data || []).map(row => String(row.name)), ...months.keys()])].sort((a, b) => a.localeCompare(b));
  return { ...own, data: months.size ? names.map(name => ({ name, [item.label]: months.get(name) ?? 0 })) : [], seriesKeys: [item.label], currencyCode: item.currencyCode ?? chart.currencyCode };
}

// One figure has nothing to be told apart from, and one with no months to draw
// stays a plain figure.
export function canPick(lead: Lead, chart: ReportChart, shown: string[], item: MetricDefinition | undefined) {
  const figure = item && lead.figures[item.id];
  if (!item || !figure || shown.length < 2) return false;
  return hasSeries(chart, figure) ? Boolean(chart.data?.length) : (item.trend || []).length > 1;
}
