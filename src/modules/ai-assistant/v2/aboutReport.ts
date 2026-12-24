import { translate, type SupportedLanguage, type TranslationKey } from "../../../i18n/I18n";
import { reportFigureTopic } from "../../../../shared/assistant-report-figures.mjs";

// "Ask about this" (docs/report-collaboration-design.md §5.2): the report
// figure the assistant was opened from. title and dates are the words the
// dashboard shows it with. Its value is not here: the assistant reads the
// figure itself, for this user.
export type AboutReport = AboutReportContext & { dates: string };
export type AboutReportContext = {
  dashboard: string;
  figure: string;
  title: string;
  from?: string;
  to?: string;
  supplier?: string;
  customer?: string;
  currency?: string;
};

/** What the server is told: everything but the date words, which it has as days. */
export function aboutReportContext({ dates: _dates, ...context }: AboutReport): AboutReportContext {
  return context;
}

/** What the figure is limited to, as the panel shows it: its dates, then its filters. */
export const aboutReportScope = (about: AboutReport) => [about.dates, about.supplier, about.customer, about.currency].filter(Boolean).join(" · ");

// The questions offered for each kind of figure, most useful first. "change"
// is worded by the dates: a report with no range has no period before it.
type Starter = TranslationKey extends infer Key ? Key extends `ai.v2.about.ask.${infer Name}` ? Name : never : never;
const STARTERS: Record<string, readonly (Starter | "change")[]> = {
  purchase_spend: ["change", "suppliersBehind", "itemsBehind"],
  sales_orders: ["change", "customersBehind", "itemsSold"],
  purchases_and_sales: ["whyPurchases", "whySales"],
  open_orders: ["lateOrders", "chaseFirst"],
  deliveries: ["lateSuppliers", "change"],
  supplier_invoices: ["invoiceDifferences", "stillOwed"],
  stock: ["runningShort", "orderNow"],
  stock_value: ["worthMost", "runningShort"],
  sales_promises: ["overdueOrders", "canShip"],
  open_sales: ["openSales", "canShip"],
  suppliers: ["topSuppliers", "howDeliver"],
};

export function aboutReportStarters(about: AboutReport, language: SupportedLanguage) {
  const change = about.from && about.to ? "whyChanged" : "lastMonth";
  return (STARTERS[reportFigureTopic(about.figure)] || []).map((starter) => translate(language, `ai.v2.about.ask.${starter === "change" ? change : starter}`));
}
