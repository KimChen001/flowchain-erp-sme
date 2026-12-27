import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { A, Card, FoldCard, FoldList } from "../../components/ui";
import { EntityLink } from "../../components/business/EntityLink";
import { apiJson } from "../../lib/api-client";
import { useI18n } from "../../i18n/I18n";
import { statusCodeLabel } from "../../i18n/statusLabels";
import { StatusChip, listHeadRowStyle, listRowClass, listRowStyle, statusToneOf } from "../../components/ui/listLayout";
import { financeStatusTone, shownBillStatus, useFinanceStatusLabel } from "../finance/FinanceControls";
import { listTableCardsRef, tableBodyTextClass, tableLinkClass, tableScrollClass, tdIdClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";

// A supplier's purchase records and open risks on its detail page
// (docs/supplier-tiers-design.md §5, T3), from
// GET /api/master-data/suppliers/:id/activity (server/domain/supplier-insights.mjs).
// Each part follows the reader's access: a part they may not see says so and
// is never shown as empty. Risks are the assistant's own signals in its date
// order: the list's "Open issues" and "Overdue POs" together.

export type When = { kind: "overdue" | "due" | "open" | "undated"; days: number | null; date: string | null };
type PurchaseRecord = { id: string; orderNumber: string; date: string | null; status: string; promisedDate: string | null; overdueDays: number; amount: number | null; currency: string | null };
type InvoiceRecord = { id: string; invoiceNumber: string; invoiceDate: string | null; dueDate: string | null; status: string; matchStatus: string | null; paymentStatus?: string | null; amount: number | null; currency: string | null };
export type SupplierIssueType = "po_overdue" | "grn_rejected_qty" | "invoice_variance";
export type SupplierIssue = { id: string; type: SupplierIssueType; entityType: "purchase_order" | "receiving_doc" | "supplier_invoice"; entityId: string; label: string; when: When; data: { days?: number; rejected?: number; unit?: string; variance?: number | null; currency?: string } };
type Issue = SupplierIssue;
export type SupplierActivity = {
  asOf: string;
  supplierId: string;
  visibility: { orders: boolean; orderAmounts: boolean; invoices: boolean; invoiceAmounts: boolean; issues: boolean };
  purchaseOrders: { rows: PurchaseRecord[]; total: number } | null;
  invoices: { rows: InvoiceRecord[]; more: boolean } | null;
  issues: Issue[] | null;
};

// English source copy with its Chinese translation.
const COPY: Record<string, [string, string]> = {
  othersOpen: ["{n} more", "另有 {n} 项"],
  loading: ["Loading…", "正在加载…"],
  more: ["Show {n} more", "再显示 {n} 条"], fewer: ["Show fewer", "收起"],
  loadFailed: ["Could not load this supplier's records.", "无法加载该供应商的记录。"],
  retry: ["Retry", "重试"],
  ordersHidden: ["Purchase orders are hidden for your role.", "你的角色看不到采购订单。"],
  amountsHidden: ["Amounts are hidden for your role.", "你的角色看不到金额。"],
  latest: ["The latest {shown} of {total} purchase orders.", "显示最近 {shown} 张，共 {total} 张采购订单。"],
  po: ["Purchase order", "采购订单"], date: ["Date", "日期"], status: ["Status", "状态"], promised: ["Promised", "承诺交期"], amount: ["Amount", "金额"],
  overdueBy: ["{n} days overdue", "逾期 {n} 天"], overdueByOne: ["1 day overdue", "逾期 1 天"],
  orders: ["Purchase orders", "采购订单"], invoices: ["Supplier invoices", "采购发票"], invoice: ["Invoice", "发票"], match: ["Match", "匹配"],
  invoicesHidden: ["Supplier invoices are hidden for your role.", "你的角色看不到采购发票。"],
  noInvoices: ["No supplier invoices yet.", "暂无采购发票。"],
  moreInvoices: ["Showing the latest 20 invoices.", "仅显示最近 20 张发票。"],
  issuesHidden: ["Hidden for your role: you cannot read the records behind these signals.", "你的角色不可见：你无法查看这些信号对应的记录。"],
  po_overdue: ["Purchase order {n} days overdue", "采购订单逾期 {n} 天"], po_overdue_one: ["Purchase order 1 day overdue", "采购订单逾期 1 天"],
  grn_rejected_qty: ["Receipt with {qty} rejected", "收货拒收 {qty}"],
  invoice_variance: ["Invoice variance {amount}", "发票差异 {amount}"],
  invoice_variance_hidden: ["Invoice variance", "发票差异"],
  since: ["Since {date}", "自 {date} 起"],
  due: ["Due {date}", "应于 {date}"],
};

function useCopy() {
  const { language } = useI18n();
  return (key: string, values: Record<string, string | number> = {}) => {
    const entry = COPY[key];
    const template = entry ? entry[language === "en-US" ? 0 : 1] : key;
    return Object.entries(values).reduce((result, [name, value]) => result.replace(`{${name}}`, String(value)), template);
  };
}

export function useSupplierActivityFormat() {
  const { locale, language } = useI18n();
  return useMemo(() => {
    const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
    return {
      number: (value: number | null | undefined) => (value === null || value === undefined ? "—" : number.format(value)),
      day: (value: string | null) => (value ? date.format(new Date(`${value}T12:00:00Z`)) : "—"),
      // Money stays in its document currency.
      money: (amount: number | null, currency: string | null) => {
        if (amount === null) return "—";
        if (!currency || !/^[A-Z]{3}$/.test(currency)) return number.format(amount);
        return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
      },
      status: (code: string | null) => (code ? statusCodeLabel(code, language) || code : "—"),
    };
  }, [locale, language]);
}

function useSupplierActivity(supplierId: string) {
  const [data, setData] = useState<SupplierActivity | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    apiJson<SupplierActivity>(`/api/master-data/suppliers/${encodeURIComponent(supplierId)}/activity`)
      .then((value) => { if (alive) setData(value); })
      .catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : ""); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [supplierId, tick]);
  return { data, error, loading, reload: () => setTick((value) => value + 1) };
}

// One open issue as a sentence in the interface language: what the detail
// page's "Risks and exceptions" and the Supplier risks page both print.
export function useSupplierIssueText() {
  const t = useCopy();
  const f = useSupplierActivityFormat();
  return {
    issueText: (issue: Issue) => {
      if (issue.type === "po_overdue") { const days = issue.data.days ?? issue.when.days ?? 0; return days === 1 ? t("po_overdue_one") : t("po_overdue", { n: days }); }
      if (issue.type === "grn_rejected_qty") return t("grn_rejected_qty", { qty: `${f.number(issue.data.rejected)}${issue.data.unit ? ` ${issue.data.unit}` : ""}` });
      return issue.data.variance === null || issue.data.variance === undefined ? t("invoice_variance_hidden") : t("invoice_variance", { amount: f.money(issue.data.variance, issue.data.currency || null) });
    },
  };
}

// A status as a chip in the shared status colours; "—" when there is none.
const Status = ({ code, label }: { code: string | null; label: string }) =>
  code ? <StatusChip label={label} tone={statusToneOf(code)} /> : <>—</>;

const Note = ({ children, testId }: { children: React.ReactNode; testId?: string }) => (
  <p data-testid={testId} className="px-5 pb-4 pt-1 text-xs" style={{ color: A.sub }}>{children}</p>
);

// The newest records first; the rest of what was read opens under them.
const FIRST_RECORDS = 6;
const RecordRow = ({ index, count, testId, children }: { index: number; count: number; testId: string; children: React.ReactNode }) => (
  <motion.tr initial={index < FIRST_RECORDS ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2, delay: Math.max(0, index - FIRST_RECORDS) * 0.015 }}
    className={listRowClass} style={listRowStyle(index, count)} data-testid={testId}>{children}</motion.tr>
);

// The supplier's facts (`lead`, from the page) and its open risks in one list,
// then what was bought: orders and invoices share one card and a switch. The
// titles and empty texts come from the page, which keeps its existing copy.
export function SupplierActivityCards({ supplierId, titles, empty, lead }: { supplierId: string; titles: { orders: string; risks: string }; empty: { orders: string; risks: string }; lead?: React.ReactNode }) {
  const t = useCopy();
  const f = useSupplierActivityFormat();
  const billStatusLabel = useFinanceStatusLabel();
  const { issueText } = useSupplierIssueText();
  const { data, error, loading, reload } = useSupplierActivity(supplierId);
  const [shown, setShown] = useState<"orders" | "invoices">("orders");
  const [all, setAll] = useState(false);
  const firstOf = <Row,>(rows: Row[]) => (all ? rows : rows.slice(0, FIRST_RECORDS));
  const moreButton = (count: number) => count > FIRST_RECORDS ? (
    <button type="button" data-testid="supplier-records-more" aria-expanded={all} onClick={() => setAll(!all)} className="flex w-full items-center justify-center gap-1 border-t border-slate-100 py-3 text-xs font-medium text-blue-600 hover:bg-slate-50 focus-visible:-outline-offset-2">
      {all ? t("fewer") : t("more", { n: count - FIRST_RECORDS })}
      <ChevronDown size={14} aria-hidden="true" className={`transition-transform duration-200 ${all ? "rotate-180" : ""}`} />
    </button>
  ) : null;
  const orders = data?.purchaseOrders;
  const invoices = data?.invoices;
  const issues = data?.issues;
  const issueDate = (issue: Issue) => (issue.when.date ? t(issue.when.kind === "open" ? "since" : "due", { date: f.day(issue.when.date) }) : "");
  if (!data) {
    const line = error
      ? <span role="alert" style={{ color: A.danger }}>{t("loadFailed")} <button type="button" className="underline" onClick={reload}>{t("retry")}</button></span>
      : loading ? t("loading") : null;
    return <>
      <FoldList data-testid="supplier-facts">{lead}</FoldList>
      <FoldCard title={titles.orders} line={line} data-testid="supplier-purchase-records" />
    </>;
  }
  const nothingBought = orders && !orders.rows.length && invoices && !invoices.rows.length;
  return (
    <>
      <FoldList data-testid="supplier-facts">{lead}{!issues || !issues.length
        ? <FoldCard title={titles.risks} line={issues ? empty.risks : <span data-testid="supplier-risks-hidden">{t("issuesHidden")}</span>} data-testid="supplier-risks" />
        : <FoldCard title={titles.risks} data-testid="supplier-risks" toggleTestId="supplier-risks-toggle"
            line={<>{issues[0].label} · {issueText(issues[0])}{issues.length > 1 ? ` · ${t("othersOpen", { n: f.number(issues.length - 1) })}` : ""}</>}>
          <ul className="space-y-2 text-xs">
            {issues.map((issue) => (
              <li key={issue.id} className="flex flex-wrap items-baseline gap-x-2" data-testid="supplier-risk">
                <EntityLink kind={issue.entityType} id={issue.entityId} className="font-medium text-blue-600">{issue.label}</EntityLink>
                <span>{issueText(issue)}</span>
                {issueDate(issue) ? <span style={{ color: A.sub }}>{issueDate(issue)}</span> : null}
              </li>
            ))}
          </ul>
        </FoldCard>}</FoldList>
      {nothingBought ? <FoldCard title={titles.orders} line={empty.orders} data-testid="supplier-purchase-records" /> : <Card className="overflow-hidden" data-testid="supplier-purchase-records">
        <div className="px-3 py-3">
          {/* The switch names what is shown; the title is for a screen reader. */}
          <h2 className="sr-only">{titles.orders}</h2>
          <LayoutGroup id="supplier-records">
            <div role="tablist" aria-label={titles.orders} className="flex gap-1">
              {(["orders", "invoices"] as const).map((kind) => (
                <button key={kind} type="button" role="tab" aria-selected={shown === kind} data-testid={`supplier-records-${kind}`} onClick={() => { setShown(kind); setAll(false); }}
                  className={`relative whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium ${shown === kind ? "text-blue-700" : "text-slate-600 hover:bg-slate-100"}`}>
                  {shown === kind && <motion.span layoutId="supplier-records-pill" className="fc-subnav-pill" aria-hidden="true" transition={{ type: "spring", stiffness: 520, damping: 42, mass: 0.8 }} />}
                  <span className="relative">{t(kind)}</span>
                </button>
              ))}
            </div>
          </LayoutGroup>
        </div>
        {shown === "orders" && !orders ? <Note testId="supplier-orders-hidden">{t("ordersHidden")}</Note> : null}
        {shown === "orders" && orders && !orders.rows.length ? <Note>{empty.orders}</Note> : null}
        {shown === "orders" && orders && orders.rows.length ? (
          <div className={tableScrollClass} ref={listTableCardsRef}>
            <table className={`w-full ${tableBodyTextClass}`}>
              <thead><tr style={{ ...listHeadRowStyle, color: A.gray1 }}>
                <th className={thClass}>{t("po")}</th><th className={thClass}>{t("date")}</th><th className={thClass}>{t("status")}</th><th className={thClass}>{t("promised")}</th>
                {data?.visibility.orderAmounts ? <th className={thRightClass}>{t("amount")}</th> : null}
              </tr></thead>
              <tbody>
                {firstOf(orders.rows).map((row, index, shownRows) => (
                  <RecordRow key={row.id} index={index} count={shownRows.length} testId="supplier-purchase-record">
                    <td className={tdIdClass}><EntityLink kind="purchase_order" id={row.id} number={row.orderNumber} className={tableLinkClass} /></td>
                    <td className={tdNowrapClass}>{f.day(row.date)}</td>
                    <td className={tdNowrapClass}><Status code={row.status} label={f.status(row.status)} /></td>
                    <td className={tdNowrapClass}>{f.day(row.promisedDate)}{row.overdueDays > 0 ? <div className="mt-0.5"><StatusChip label={row.overdueDays === 1 ? t("overdueByOne") : t("overdueBy", { n: f.number(row.overdueDays) })} tone="danger" /></div> : null}</td>
                    {data?.visibility.orderAmounts ? <td className={tdNumericRightClass}>{f.money(row.amount, row.currency)}</td> : null}
                  </RecordRow>
                ))}
              </tbody>
            </table>
            {moreButton(orders.rows.length)}
            {(all || orders.rows.length <= FIRST_RECORDS) && orders.total > orders.rows.length ? <Note>{t("latest", { shown: orders.rows.length, total: orders.total })}</Note> : null}
            {!data?.visibility.orderAmounts ? <Note testId="supplier-order-amounts-hidden">{t("amountsHidden")}</Note> : null}
          </div>
        ) : null}
        {shown === "invoices" ? (
          <div data-testid="supplier-invoice-records">
            {!invoices ? <Note testId="supplier-invoices-hidden">{t("invoicesHidden")}</Note> : !invoices.rows.length ? <Note>{t("noInvoices")}</Note> : (
              <div className={tableScrollClass} ref={listTableCardsRef}>
                <table className={`w-full ${tableBodyTextClass}`}>
                  <thead><tr style={{ ...listHeadRowStyle, color: A.gray1 }}>
                    <th className={thClass}>{t("invoice")}</th><th className={thClass}>{t("date")}</th><th className={thClass}>{t("status")}</th><th className={thClass}>{t("match")}</th>
                    {data.visibility.invoiceAmounts ? <th className={thRightClass}>{t("amount")}</th> : null}
                  </tr></thead>
                  <tbody>
                    {firstOf(invoices.rows).map((row, index, shownRows) => (
                      <RecordRow key={row.id} index={index} count={shownRows.length} testId="supplier-invoice-record">
                        <td className={tdIdClass}><EntityLink kind="supplier_invoice" id={row.id} className={tableLinkClass}>{row.invoiceNumber}</EntityLink></td>
                        <td className={tdNowrapClass}>{f.day(row.invoiceDate)}</td>
                        {/* The status the invoice list shows: To pay, Partly paid or Paid once approved (design audit U-22). */}
                        <td className={tdNowrapClass} data-testid="supplier-invoice-record-status">{(() => { const shown = shownBillStatus(row); return <StatusChip label={billStatusLabel(shown)} tone={financeStatusTone(shown)} />; })()}</td>
                        <td className={tdNowrapClass}><Status code={row.matchStatus} label={f.status(row.matchStatus)} /></td>
                        {data.visibility.invoiceAmounts ? <td className={tdNumericRightClass}>{f.money(row.amount, row.currency)}</td> : null}
                      </RecordRow>
                    ))}
                  </tbody>
                </table>
                {moreButton(invoices.rows.length)}
                {(all || invoices.rows.length <= FIRST_RECORDS) && invoices.more ? <Note>{t("moreInvoices")}</Note> : null}
                {!data.visibility.invoiceAmounts ? <Note>{t("amountsHidden")}</Note> : null}
              </div>
            )}
          </div>
        ) : null}
      </Card>}
    </>
  );
}
