import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { Reveal } from "../../components/motion/Motion";
import { A, Card, Field, inputStyle } from "../../components/ui";
import { ExportButton, ListCard, ListSearchCard, ListStateRow, NothingYet, RefreshButton, ResetButton, listHeadRowStyle, listRowClass } from "../../components/ui/listLayout";
import { LoadingList } from "../../components/ui/loading";
import { STATUS_TONE_COLORS } from "../../components/ui/statusTones";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";
import { apiErrorView, type ApiErrorView } from "../../lib/apiErrorText";
import { exportRowsToCsv } from "../../lib/data-export";
import { formatCalendarDay } from "../../lib/format";
import { ListPager, usePagedRows } from "../procurement/listPaging";
import { formatMetric } from "../reports/currencyFormatting.mjs";
import { AGING_COLORS } from "./AgingOverview";
import { AGING_KEYS, agingByCustomer, agingNumber, agingRows, agingTotals, agingUnits, type AgingItem, type AgingKey, type AgingPart, type CustomerAging } from "./receivablesAging";

type Payload = { timezone: string; groups: Array<{ currency: string; total: string | null }>; items: AgingItem[] };

const COPY = {
  search: ["Search", "搜索"],
  searchPlaceholder: ["Customer", "客户"],
  searchTitle: ["Find a customer", "查找客户"],
  currency: ["Currency", "币种"],
  allCurrencies: ["All currencies", "全部币种"],
  list: ["What each customer owes", "各客户欠款"],
  asOf: ["As of {day} ({timezone})", "截至 {day}（{timezone}）"],
  all: ["All", "全部"],
  current: ["Not yet due", "未到期"],
  "1_30": ["1–30 days late", "逾期 1–30 天"],
  "31_60": ["31–60 days late", "逾期 31–60 天"],
  "61_90": ["61–90 days late", "逾期 61–90 天"],
  "90_plus": ["Over 90 days", "逾期 90 天以上"],
  customer: ["Customer", "客户"],
  unnamed: ["No customer name", "未记录客户名称"],
  split: ["By age", "账龄"],
  oldest: ["Longest overdue", "最长逾期"],
  overdue: ["Overdue", "已逾期"],
  total: ["Owed", "欠款"],
  daysOne: ["1 day", "1 天"],
  daysMany: ["{n} days", "{n} 天"],
  lateOne: ["1 day late", "逾期 1 天"],
  lateMany: ["{n} days late", "逾期 {n} 天"],
  invoiceOne: ["1 invoice", "1 张发票"],
  invoiceMany: ["{n} invoices", "{n} 张发票"],
  due: ["Due {day}", "{day} 到期"],
  openAll: ["All {n} in Receivables", "在应收款中查看全部 {n} 张"],
  openThem: ["Open in Receivables", "在应收款中打开"],
  noMatch: ["No customer matches", "没有符合条件的客户"],
  empty: ["Nothing is owed to us", "暂无未收的应收款"],
  emptyDetail: ["What customers owe shows here once an invoice is issued.", "销售发票开具后，客户的欠款会显示在这里。"],
  loadFailed: ["Could not load this finance page. Try again.", "财务页面加载失败，请重试。"],
} as const;
type CopyKey = keyof typeof COPY;

// How many of a customer's invoices open under its row; the rest are one
// click away in Receivables.
const INVOICES_SHOWN = 10;
const PAGE_ROWS = 50;
const SEARCH_DELAY = 350;
const LATE = STATUS_TONE_COLORS.danger.color;

const isBucket = (value: string | null): value is AgingKey => AGING_KEYS.includes(value as AgingKey);

// Who owes us, by how late it is: the total split by age on top, then one
// row per customer, the most overdue first. A part of the split narrows the
// list to who owes in it; a row opens to its invoices.
export function ReceivablesAgingPage() {
  const { t, language, locale, timezone, workspaceToday, formatNumber } = useI18n();
  const say = (key: CopyKey, values: Record<string, string> = {}) =>
    COPY[key][language === "en-US" ? 0 : 1].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<ApiErrorView | null>(null);
  const [open, setOpen] = useState("");
  const load = useCallback(() => {
    setError(null);
    void apiJson<Payload>("/api/finance/aging").then(setData).catch((reason) => setError(apiErrorView(reason, language, COPY.loadFailed)));
  }, [language]);
  useEffect(load, [load]);

  const asked = params.get("bucket");
  const bucket = isBucket(asked) ? asked : "";
  const currency = params.get("currency") || "";
  const inAddress = params.get("search") || "";
  const [search, setSearch] = useState(inAddress);
  const setQuery = useCallback((updates: Record<string, string>, replace = false) => setParams((before) => {
    const next = new URLSearchParams(before);
    for (const [key, value] of Object.entries(updates)) value ? next.set(key, value) : next.delete(key);
    return next;
  }, { replace }), [setParams]);
  // The box follows the address when a link or Reset changes it; the address
  // follows the box once typing pauses.
  useEffect(() => { setSearch((typed) => (typed.trim() === inAddress ? typed : inAddress)); }, [inAddress]);
  useEffect(() => {
    if (search.trim() === inAddress) return;
    const timer = window.setTimeout(() => setQuery({ search: search.trim() }, true), SEARCH_DELAY);
    return () => window.clearTimeout(timer);
  }, [search, inAddress, setQuery]);

  const customers = useMemo(() => agingByCustomer(data?.items || []), [data]);
  const totals = useMemo(() => agingTotals(customers), [customers]);
  const words = search.trim().toLocaleLowerCase();
  const rows = useMemo(() => agingRows(customers, { bucket, currency, matches: (name) => name.toLocaleLowerCase().includes(words) }), [customers, bucket, currency, words]);
  const { page, pageRows, setPage } = usePagedRows(rows, PAGE_ROWS, `${bucket}|${currency}|${words}`);

  if (error) return <div className="flex items-start gap-2 text-sm text-slate-700" title={error.code}><AlertTriangle className="mt-0.5 shrink-0 text-amber-600" size={16} /><span>{error.message}</span></div>;
  if (!data) return <LoadingList figures={0} />;
  if (!customers.length) return <div data-testid="receivables-aging"><NothingYet title={say("empty")} detail={say("emptyDetail")} testId="no-aging-yet" /></div>;

  const amountsVisible = data.groups.every((group) => group.total !== null);
  const several = totals.length > 1;
  const money = (part: AgingPart, code: string) => (amountsVisible ? formatMetric(agingNumber(part.amount), "currency", code, { locale, language }) : "—");
  const invoices = (n: number) => (n === 1 ? say("invoiceOne") : say("invoiceMany", { n: formatNumber(n) }));
  const figure = (part: AgingPart, code: string) => (amountsVisible ? money(part, code) : formatNumber(part.count));
  const weight = (part: AgingPart) => (amountsVisible ? agingNumber(part.amount) : part.count);
  const pick = (key: AgingKey | "", code: string) => {
    const again = key === bucket && (!several || code === currency);
    setQuery(again ? { bucket: "", currency: "" } : { bucket: key, currency: several ? code : "" });
  };

  const exportRows = () => exportRowsToCsv("receivables-aging-export.csv", rows.map((row) => ({
    [say("customer")]: row.name || say("unnamed"),
    [say("currency")]: row.currency,
    ...Object.fromEntries(AGING_KEYS.map((key) => [say(key), amountsVisible ? agingNumber(row.buckets[key].amount) : ""])),
    [say("total")]: amountsVisible ? agingNumber(row.total.amount) : "",
    [say("oldest")]: row.oldestDays,
  })), timezone);

  return (
    <div className="space-y-4" data-testid="receivables-aging">
      <Card className="space-y-5 p-4" data-testid="aging-split" title={say("asOf", { day: formatCalendarDay(workspaceToday, locale), timezone: data.timezone })}>
        {totals.map((sum) => {
          const here = !several || sum.currency === currency;
          const parts: Array<[AgingKey | "", string, AgingPart, string]> = [["", say("all"), sum.total, ""], ...AGING_KEYS.map((key): [AgingKey, string, AgingPart, string] => [key, say(key), sum.buckets[key], AGING_COLORS[key]])];
          return (
            <section key={sum.currency} data-testid={`aging-split-${sum.currency}`}>
              <motion.div className="flex h-3 w-full origin-left gap-0.5 overflow-hidden rounded-full" aria-hidden="true" initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}>
                <Split buckets={sum.buckets} weight={weight} picked={here ? bucket : ""} />
              </motion.div>
              <div className="-mx-2 mt-2 grid grid-cols-2 sm:grid-cols-6">
                {parts.map(([key, label, part, color]) => {
                  const on = key === bucket && (here || (!key && !currency));
                  return (
                    <button key={key || "all"} type="button" aria-pressed={on} disabled={!part.count} onClick={() => pick(key, sum.currency)} title={[label, amountsVisible ? money(part, sum.currency) : "", invoices(part.count)].filter(Boolean).join(" · ")} data-testid={`aging-${sum.currency}-${key || "all"}`}
                      className={`min-w-0 rounded-lg px-2 py-1.5 text-left transition-colors ${on ? "bg-blue-50" : "enabled:hover:bg-slate-50"} disabled:cursor-default`}>
                      <span className="block truncate text-[15px] font-semibold leading-6 tabular-nums" style={{ color: part.count ? A.label : A.gray2 }}>{figure(part, sum.currency)}</span>
                      <span className="flex items-center gap-1.5 text-xs leading-4" style={{ color: on ? A.blue : A.sub }}>
                        {color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color, opacity: part.count ? 1 : 0.35 }} />}
                        <span className="min-w-0 truncate">{label}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
        {several && <p className="text-xs" style={{ color: A.sub }}>{t("finance.unconverted")}</p>}
      </Card>

      <ListSearchCard title={say("searchTitle")} actions={<>
        <ResetButton onClick={() => { setSearch(""); setQuery({ search: "", bucket: "", currency: "" }); }} />
        <RefreshButton onClick={load} />
        <ExportButton onClick={() => void exportRows()} />
      </>}>
        <Field label={say("search")}>
          <input type="search" aria-label={say("search")} value={search} placeholder={say("searchPlaceholder")} onChange={(event) => setSearch(event.target.value)} style={inputStyle} />
        </Field>
        {several ? (
          <Field label={say("currency")}>
            <select aria-label={say("currency")} value={currency} onChange={(event) => setQuery({ currency: event.target.value })} style={inputStyle}>
              <option value="">{say("allCurrencies")}</option>
              {totals.map((sum) => <option key={sum.currency} value={sum.currency}>{sum.currency}</option>)}
            </select>
          </Field>
        ) : null}
      </ListSearchCard>

      <ListCard title={say("list")} total={rows.length} all={customers.length} shown={pageRows.length} testId="aging-customers">
        <div className={tableScrollClass}>
          <table className={`w-full text-left ${tableBodyTextClass}`}>
            <thead>
              <tr style={listHeadRowStyle}>
                <th className={`${thClass} w-[42%]`} style={{ color: A.gray1 }}>{say("customer")}</th>
                <th className={`${thClass} w-[18%]`} style={{ color: A.gray1 }}>{say("split")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{say("oldest")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{bucket ? say(bucket) : say("overdue")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{say("total")}</th>
              </tr>
            </thead>
            {!rows.length && <tbody><ListStateRow colSpan={5} state="empty" title={say("noMatch")} /></tbody>}
            {pageRows.map((row) => {
              const shown = open === row.key;
              const asideOf = bucket ? row.buckets[bucket] : row.overdue;
              const largest = totals.find((sum) => sum.currency === row.currency)!.largest;
              return (
                <tbody key={row.key} className="border-t border-slate-100 first-of-type:border-t-0" data-testid="aging-customer">
                  <tr className={`${listRowClass} cursor-pointer`} onClick={(event) => { if (!(event.target as HTMLElement).closest("a, button") && !window.getSelection()?.toString()) setOpen(shown ? "" : row.key); }}>
                    <td className="w-[42%] max-w-0 px-4 py-3">
                      <button type="button" aria-expanded={shown} onClick={() => setOpen(shown ? "" : row.key)} className="flex w-full min-w-0 items-center gap-1.5 text-left">
                        <ChevronRight size={14} aria-hidden="true" className={`shrink-0 transition-transform duration-200 ${shown ? "rotate-90" : ""}`} style={{ color: A.gray1 }} />
                        <span className="min-w-0">
                          <span className="block truncate font-medium" style={{ color: A.label }}>{row.name || say("unnamed")}</span>
                          <span className="block text-xs font-normal" style={{ color: A.sub }}>{invoices(row.total.count)}</span>
                        </span>
                      </button>
                    </td>
                    <td className="w-[18%] px-4 py-3 max-sm:!hidden" title={AGING_KEYS.filter((key) => row.buckets[key].count).map((key) => `${say(key)}: ${figure(row.buckets[key], row.currency)}`).join("\n")}>
                      <span className="block w-full min-w-16" aria-hidden="true">
                        <span className="flex h-2 gap-px overflow-hidden rounded-full" style={{ width: `${Math.max(4, (100 * weight(row.total)) / (weight(largest) || 1))}%` }}>
                          <Split buckets={row.buckets} weight={weight} picked={bucket} />
                        </span>
                      </span>
                    </td>
                    <td className={tdNumericRightClass} style={{ color: row.oldestDays ? A.label : A.gray2 }}>{row.oldestDays ? (row.oldestDays === 1 ? say("daysOne") : say("daysMany", { n: formatNumber(row.oldestDays) })) : "—"}</td>
                    <td className={tdNumericRightClass} style={{ color: !asideOf.count ? A.gray2 : bucket === "current" ? A.label : LATE }}>{asideOf.count ? money(asideOf, row.currency) : "—"}</td>
                    <td className={`${tdNumericRightClass} font-semibold`} style={{ color: A.label }}>{money(row.total, row.currency)}</td>
                  </tr>
                  <tr><td colSpan={5} className="p-0"><Reveal open={shown}><Invoices row={row} money={money} say={say} /></Reveal></td></tr>
                </tbody>
              );
            })}
          </table>
        </div>
        <ListPager page={page} pageSize={PAGE_ROWS} total={rows.length} onPage={setPage} testId="aging-pager" />
      </ListCard>
    </div>
  );
}

// The coloured parts of a bar, in age order; a picked age stands out.
function Split({ buckets, weight, picked }: { buckets: Record<AgingKey, AgingPart>; weight: (part: AgingPart) => number; picked: AgingKey | "" }) {
  return <>{AGING_KEYS.filter((key) => buckets[key].count).map((key) => (
    <span key={key} className="h-full transition-opacity duration-200" style={{ flexGrow: Math.max(0, weight(buckets[key])), flexBasis: 0, minWidth: 3, background: AGING_COLORS[key], opacity: picked && picked !== key ? 0.25 : 1 }} />
  ))}</>;
}

// A customer's open invoices, the oldest due first; each opens its invoice.
function Invoices({ row, money, say }: { row: CustomerAging; money: (part: AgingPart, code: string) => string; say: (key: CopyKey, values?: Record<string, string>) => string }) {
  const { locale, formatNumber } = useI18n();
  const more = row.items.length > INVOICES_SHOWN;
  const line = (item: AgingItem): ReactNode => {
    const number = item.customerInvoiceNumber || item.obligationNumber;
    return (
      <li key={item.id} className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-0.5 py-1 text-[13px]" data-testid="aging-invoice">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: AGING_COLORS[item.agingBucket] }} aria-hidden="true" />
        {item.customerInvoiceId ? <Link className={`${tableLinkClass} text-blue-600`} to={`/app/sales/invoices/${encodeURIComponent(item.customerInvoiceId)}`}>{number}</Link> : <span className="font-medium">{number}</span>}
        <span className="text-xs" style={{ color: A.sub }}>{say("due", { day: formatCalendarDay(item.dueDate, locale) })}</span>
        <span className="ml-auto flex items-center gap-4">
          {item.overdueDays > 0 && <span className="text-xs" style={{ color: LATE }}>{item.overdueDays === 1 ? say("lateOne") : say("lateMany", { n: formatNumber(item.overdueDays) })}</span>}
          <span className="min-w-20 text-right font-medium tabular-nums" style={{ color: A.label }}>{money({ count: 1, amount: agingUnits(item.outstandingAmount) }, item.currency)}</span>
        </span>
      </li>
    );
  };
  return (
    <div className="pb-3 pl-9 pr-4">
      <ul>{row.items.slice(0, INVOICES_SHOWN).map(line)}</ul>
      {row.name && <Link className={`${tableLinkClass} mt-1 inline-flex min-h-8 items-center text-[13px] text-blue-600`} to={`/app/finance/receivables?status=outstanding&search=${encodeURIComponent(row.name)}`}>{more ? say("openAll", { n: formatNumber(row.items.length) }) : say("openThem")}</Link>}
    </div>
  );
}
