import type { ReportChart } from "../governedReports";

// The server names a month "2026-12". People read it by its name, written in
// the workspace's regional format like every other date; filters, links and
// downloads keep the stored value.
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (name: string) => MONTH.test(name);

// A chart is monthly when its rows, or its columns, are all months. A single
// SKU that happens to look like one stays as recorded.
export function isMonthly(chart: ReportChart) {
  const monthly = (names: string[]) => names.some(isMonth) && names.every(name => isMonth(name) || name === "Undated");
  return monthly((chart.data || []).map(row => String((row as { name?: unknown }).name ?? ""))) || monthly(chart.seriesKeys || []);
}

const written = (period: string, locale: string, format: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...format }).format(new Date(`${period}-01T00:00:00Z`));

/** "Dec 2026". */
export const monthName = (period: string, locale: string) => written(period, locale, { month: "short", year: "numeric" });

// Along an axis the year is said once: under the first month and each January.
export function axisMonth(period: string, index: number, locale: string) {
  const month = written(period, locale, { month: "short" });
  return index === 0 || period.endsWith("-01") ? `${month}\n${written(period, locale, { year: "numeric" })}` : month;
}
