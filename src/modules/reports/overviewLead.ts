import type { MetricDefinition, ReportChart } from "./governedReports";

// The overview's leading card: the amounts of the business over the months they
// are made of. An amount is the chart's key as well: picked, the chart shows
// that amount alone; picked again, purchases and sales side by side.
export const LEAD_CHART = "overview_purchases_and_sales";

// Each amount, its series in the chart (none: the figure's own months) and its color.
export const LEAD_FIGURES: Record<string, { series: string | null; color: string }> = {
  purchase_order_amount: { series: "Committed PO amount", color: "#2563eb" },
  sales_order_amount: { series: "Sales order amount", color: "#14b8a6" },
  invoice_amount: { series: null, color: "#64748b" },
};

// What the leading chart draws for the picked amount.
export function leadChart(chart: ReportChart, item: MetricDefinition | undefined): ReportChart {
  const figure = item && LEAD_FIGURES[item.id];
  // The figures over the chart name the colors, so it needs no legend.
  if (!item || !figure) return { ...chart, legend: false };
  const own = { ...chart, title: item.label, description: item.description, brief: undefined, drilldownPath: item.drilldownPath, legend: false };
  if (figure.series && chart.seriesKeys?.includes(figure.series)) {
    return { ...own, seriesKeys: [figure.series], colors: [figure.color] };
  }
  // The same months as the two others, so the chart keeps its places.
  const months = new Map((item.trend || []).map(point => [point.period, point.value]));
  const names = [...new Set([...(chart.data || []).map(row => String(row.name)), ...months.keys()])].sort((a, b) => a.localeCompare(b));
  return { ...own, data: months.size ? names.map(name => ({ name, [item.label]: months.get(name) ?? 0 })) : [], seriesKeys: [item.label], colors: [figure.color], currencyCode: item.currencyCode ?? chart.currencyCode };
}

// An amount the chart has nothing to draw for stays a plain figure.
export const canLead = (chart: ReportChart, item: MetricDefinition | undefined) => {
  const figure = item && LEAD_FIGURES[item.id];
  if (!item || !figure) return false;
  return figure.series && chart.seriesKeys?.includes(figure.series) ? Boolean(chart.data?.length) : (item.trend || []).length > 1;
};
