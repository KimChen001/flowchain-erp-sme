import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ElementType, ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, Coins, FileText, Inbox, Info, MessageSquareWarning, PauseCircle, Plus, Send, ShieldCheck, Wallet } from "lucide-react";
import { A, Card, Field, inputStyle } from "../../components/ui";
import { ActionableMetricCard } from "../../components/cards/ActionableMetricCard";
import { EntityLink } from "../../components/business/EntityLink";
import { ExportButton, ListCard, ListSearchCard, ListStateRow, NothingYet, RecordCell, RefreshButton, ResetButton, StatusChip, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, metricGridClass, rowActionClass, statusToneOf, useListCopy } from "../../components/ui/listLayout";
import { STATUS_TONE_COLORS } from "../../components/ui/statusTones";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdIdClass, tdNameClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { ListPager } from "../procurement/listPaging";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";
import { exportRowsToCsv } from "../../lib/data-export";
import { fetchAllListRows } from "../../lib/listExport";
import { apiErrorView, type ApiErrorView } from "../../lib/apiErrorText";
import { formatCalendarDay, todayInTimeZone } from "../../lib/format";
import { NoCreditsYet, creditPath } from "./CreditScreens";
import { creditReasonText } from "./creditReasons";
import { financeStatusTone, isPastDue, pastDueReads, shownBillStatus, shownPayableStatus } from "./FinanceControls";
import { matchExceptionLabel } from "../../domain/procurement/variance-types";
import { PALETTE } from "../reports/charts/chartOptions";
import { AgingOverview, amountsByCurrency, type LandingAging } from "./AgingOverview";
import { LoadingList } from "../../components/ui/loading";

// The landing's money, per currency (never added across currencies). A
// reader who may not read the records gets readable: false and no rows; one
// who may read them but not their amounts gets the counts with null amounts.
type LandingMoney = {
  readable: boolean;
  amountsVisible: boolean;
  byCurrency: Array<{ currency: string; count: number; amount: string | null; dueSoonCount?: number; dueSoonAmount?: string | null }>;
};
type Landing = {
  dataSource: string;
  timezone?: string;
  cards: Record<string, number>;
  money?: { dueSoonDays: number; payables: LandingMoney; receivables: LandingMoney; overdueReceivables: LandingMoney };
  aging?: LandingAging;
  currencyLimitations: {
    currencies: string[];
    aggregationStatus: string;
    fxConverted: false;
    message: string;
  };
  settlementClaims: {
    payableMeansPaid: false;
    receivableMeansCollected: false;
  };
};
// A page of a list: `total` counts every record the filters match; `counts`
// are the metric cards over the whole workspace; `suppliers` every supplier
// name on a supplier invoice, for the supplier filter.
type ListPayload = {
  items: Array<Record<string, any>>;
  total: number;
  page?: number;
  pageSize?: number;
  counts?: Record<string, number>;
  suppliers?: string[];
  capabilities: Record<string, { enabled?: boolean }>;
};
// Lists are read 50 records at a time.
const PAGE_SIZE = 50;
const value = (row: Record<string, any>, ...keys: string[]) =>
  keys.map((key) => row[key]).find((entry) => entry !== undefined && entry !== null);
// A hidden or missing amount is null and shows as a dash, never as 0.
const money = (amount: unknown, currency: unknown, locale: string) => {
  if (amount === null || amount === undefined || amount === "") return "—";
  const code = String(currency || "");
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return "—";
  return /^[A-Z]{3}$/.test(code)
    ? new Intl.NumberFormat(locale, {
        style: "currency",
        currency: code,
        maximumFractionDigits: 4,
      }).format(numeric)
    : `${amount} ${code}`.trim();
};
type TranslationKey = Parameters<ReturnType<typeof useI18n>["t"]>[0];
const tokenKeys: Record<string, TranslationKey> = {
  draft: "finance.status.draft",
  submitted: "finance.status.submitted",
  matched: "finance.status.matched",
  exception: "finance.status.exception",
  approved: "finance.status.approved",
  held: "finance.status.held",
  export_ready: "finance.status.export_ready",
  partially_settled: "finance.status.partially_settled",
  settled: "finance.status.settled",
  credited: "finance.status.credited",
  open: "finance.status.open",
  overdue: "finance.status.overdue",
  reviewed: "finance.status.reviewed",
  resolved: "finance.status.resolved",
  cancelled: "finance.status.cancelled",
  variance_approved: "finance.status.variance_approved",
  to_pay: "finance.status.to_pay",
  revise: "finance.action.revise",
  submit: "finance.action.submit",
  match: "finance.action.match",
  approve: "finance.action.approve",
  cancel: "finance.action.cancel",
  hold: "finance.action.hold",
  mark_export_ready: "finance.action.mark_export_ready",
  release: "finance.action.release",
  record_payment: "finance.action.record_payment",
  link_receipt: "finance.action.link_receipt",
};
// A payable still owed, the server's outstandingPayableWhere.
const PAYABLE_OPEN_STATUSES = ["approved", "export_ready", "held", "partially_settled"];
const PAST_DUE_COLOR = STATUS_TONE_COLORS.danger.color;

function Warning({ children, title, testId }: { children: ReactNode; title?: string; testId?: string }) {
  return (
    <div className="flex gap-2 text-sm text-slate-700" title={title || undefined} data-testid={testId}>
      <AlertTriangle className="mt-0.5 shrink-0 text-amber-600" size={16} />
      <span>{children}</span>
    </div>
  );
}

// A failed load names the problem in the interface language; the server's
// code stays in the notice's tooltip.
const LOAD_FAILED = ["Could not load this finance page. Try again.", "财务页面加载失败，请重试。"] as const;

// What each overview card counts. Amount tiles read "{n invoices} …" under
// the amount, or the plain note under the count when the amount is hidden.
const LANDING_COPY = {
  toPay: ["To pay", "待付款"],
  owedToUs: ["Owed to us", "应收未收"],
  invoiceOne: ["1 invoice", "1 张发票"],
  invoiceMany: ["{n} invoices", "{n} 张发票"],
  toPayCounted: ["{invoices} approved, not paid in full", "{invoices}已批准，未全额付款"],
  toPayNote: ["Approved, not yet paid in full", "已批准，尚未全额付款"],
  dueSoon: ["{amount} due within {days} days", "{days} 天内到期 {amount}"],
  nothingDueSoon: ["nothing due within {days} days", "{days} 天内没有到期"],
  owedCounted: ["{invoices} issued, not paid in full", "{invoices}已开具，未全额收款"],
  owedNote: ["Issued, not yet paid in full", "已开具，尚未全额收款"],
  overdueCounted: ["{invoices} past the due date", "{invoices}已过到期日"],
  overdueNote: ["Past the due date and not paid in full", "已过到期日且未全额收款"],
  amountHidden: ["amount hidden for your role", "当前角色无权查看金额"],
  awaitingMatch: ["Submitted, waiting for the three-way match", "已提交，等待三单匹配"],
  matchExceptions: ["Supplier invoices held by a match exception: a price or quantity differs from the PO or receipt", "因匹配例外被扣住的采购发票：价格或数量与采购订单、收货不一致"],
  awaitingIssue: ["Approved, not yet sent to the customer", "已批准，尚未开具给客户"],
  disputedReceivables: ["The customer has raised a dispute", "客户提出了争议"],
  supplierCredits: ["Raised from posted supplier returns", "由已过账的供应商退货生成"],
  customerCredits: ["Raised from posted customer returns", "由已过账的客户退货生成"],
  // One line for the currency, in place of the old currency card.
  currencySingle: ["Amounts in {currency} · no currency conversion", "金额币种 {currency} · 未进行汇率折算"],
  currencyMulti: ["Amounts per currency ({currencies}) · never added together or converted", "金额按币种分别列示（{currencies}）· 不跨币种合计，不折算"],
  currencyNone: ["No amounts recorded yet · no currency conversion", "暂无金额记录 · 未进行汇率折算"],
} as const;
type LandingCopyKey = keyof typeof LANDING_COPY;

// A count worth opening, one row each; only those with something in them.
function CountRow({ label, value, description, to, icon: Icon, color }: { label: string; value: number; description: string; to: string; icon: ElementType; color: string }) {
  const { formatNumber } = useI18n();
  return (
    <Link
      to={to}
      title={description}
      aria-label={`${label}: ${formatNumber(value)}, ${description}`}
      className="group flex min-h-11 items-center gap-3 px-4 outline-none transition-colors hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 sm:px-5"
    >
      <Icon size={15} strokeWidth={1.8} className="shrink-0" style={{ color }} />
      <span className="min-w-0 flex-1 text-[13px]" style={{ color: A.label }}>{label}</span>
      <span className="text-sm font-semibold tabular-nums" style={{ color: A.label }}>{formatNumber(value)}</span>
      <ChevronRight size={14} aria-hidden="true" className="transition-transform duration-200 group-hover:translate-x-0.5" style={{ color: A.gray1 }} />
    </Link>
  );
}

export function FinanceLanding() {
  const { t, language, locale, formatNumber } = useI18n();
  const say = (key: LandingCopyKey, values: Record<string, string> = {}) =>
    LANDING_COPY[key][language === "en-US" ? 0 : 1].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
  const [data, setData] = useState<Landing | null>(null);
  const [error, setError] = useState<ApiErrorView | null>(null);
  useEffect(() => {
    void apiJson<Landing>("/api/finance/landing")
      .then(setData)
      .catch((reason) => setError(apiErrorView(reason, language, LOAD_FAILED)));
  }, []);
  if (error) return <Warning title={error.code}>{error.message}</Warning>;
  if (!data) return <LoadingList />;
  const currencies = data.currencyLimitations.currencies;
  const invoices = (n: number) => say(n === 1 ? "invoiceOne" : "invoiceMany", { n: formatNumber(n) });
  const amounts = (rows: Array<{ currency: string; amount: string | null | undefined }>) => amountsByCurrency(rows, { locale, language, currencies });
  const days = String(data.money?.dueSoonDays ?? 7);
  // An amount tile: the amount per currency over "{n invoices} …"; for a
  // reader who may not see the amount, the count over the plain note. A
  // server without the amounts (an older API) shows the count alone.
  const amountTile = (
    totals: LandingMoney | undefined,
    count: number | undefined,
    counted: LandingCopyKey,
    plain: LandingCopyKey,
    extra?: string,
  ) => {
    if (totals?.amountsVisible)
      return { value: amounts(totals.byCurrency), description: [say(counted, { invoices: invoices(count ?? 0) }), extra].filter(Boolean).join(" · ") };
    const value = count === undefined ? "—" : String(count);
    // An amount this role may not see: the card says what it counts instead.
    return totals ? { value: count === undefined ? "—" : invoices(count), description: `${say(plain)} · ${say("amountHidden")}` } : { value, description: say(plain) };
  };
  const payables = data.money?.payables;
  const dueSoonRows = (payables?.byCurrency || []).filter((row) => (row.dueSoonCount || 0) > 0);
  const toPayCount = data.cards.approvedPayableObligations;
  const dueSoonText = !payables?.amountsVisible || !toPayCount
    ? undefined
    : dueSoonRows.length
      ? say("dueSoon", { amount: amounts(dueSoonRows.map((row) => ({ currency: row.currency, amount: row.dueSoonAmount }))), days })
      : say("nothingDueSoon", { days });
  const toPay = amountTile(payables, toPayCount, "toPayCounted", "toPayNote", dueSoonText);
  const owed = amountTile(data.money?.receivables, data.cards.openReceivables, "owedCounted", "owedNote");
  const overdue = amountTile(data.money?.overdueReceivables, data.cards.overdueReceivables, "overdueCounted", "overdueNote");
  // Each row opens the list it counts, with the same filter; one with
  // nothing in it is left out (owner 12/26: no row of zeros).
  const others = ([
    ["supplierInvoicesAwaitingMatch", t("finance.awaitingMatch"), say("awaitingMatch"), "/app/procurement/bills?status=submitted", Inbox, A.orange],
    ["customerInvoicesAwaitingIssue", t("finance.awaitingIssue"), say("awaitingIssue"), "/app/sales/invoices?status=approved", Send, A.blue],
    ["disputedReceivables", t("finance.disputedReceivables"), say("disputedReceivables"), "/app/finance/receivables?disputeStatus=open", MessageSquareWarning, A.orange],
    ["supplierCreditMemos", t("finance.supplierCredits"), say("supplierCredits"), "/app/finance/credits", FileText, A.purple],
    ["customerCreditNotes", t("finance.customerCredits"), say("customerCredits"), "/app/finance/customer-credit-notes", FileText, A.purple],
  ] as const).filter(([key]) => (data.cards[key] ?? 0) > 0);
  const currencyLine = currencies.length > 1
    ? say("currencyMulti", { currencies: currencies.join(language === "en-US" ? ", " : "、") })
    : currencies.length === 1
      ? say("currencySingle", { currency: currencies[0] })
      : say("currencyNone");
  const timezone = data.timezone || "";
  const asOfDay = data.aging ? formatCalendarDay(todayInTimeZone(timezone || undefined, new Date(data.aging.asOf)), locale) : "";
  return (
    <div className="space-y-4" data-testid="operational-finance-landing">
      {/* Drawn only when amounts are in more than one currency; with one, the
          amounts show it themselves (owner 12/26). */}
      <div className={currencies.length > 1 ? "flex items-center gap-1.5 text-[12px]" : "sr-only"} style={{ color: A.sub }} data-testid="finance-currency-limitation">
        <Coins size={13} className="shrink-0" />
        <span>{currencyLine}</span>
      </div>
      <div className={metricGridClass} data-testid="finance-overview-cards">
        <ActionableMetricCard label={say("toPay")} value={toPay.value} description={toPay.description} to="/app/finance/payables?status=outstanding" icon={Wallet} color={A.blue} />
        <ActionableMetricCard label={say("owedToUs")} value={owed.value} description={owed.description} to="/app/finance/receivables?status=outstanding" icon={Coins} color={PALETTE[1]} />
        <ActionableMetricCard label={t("finance.overdueReceivables")} value={overdue.value} description={overdue.description} to="/app/finance/receivables?status=overdue" icon={AlertTriangle} color={A.red} />
        <ActionableMetricCard label={t("finance.matchExceptions")} value={String(data.cards.matchExceptions || 0)} description={say("matchExceptions")} to="/app/procurement/bills?status=exception" icon={AlertCircle} color={A.orange} />
      </div>
      {data.aging && <AgingOverview aging={data.aging} day={asOfDay} />}
      {others.length > 0 && (
        <Card className="divide-y divide-slate-100 overflow-hidden" data-testid="finance-overview-secondary">
          {others.map(([key, label, description, to, icon, color]) => (
            <CountRow key={key} label={label} value={data.cards[key] ?? 0} description={description} to={to} icon={icon} color={color} />
          ))}
        </Card>
      )}
      {/* The page's one notice, as a caption: nothing here pays or collects money. */}
      <div className="flex items-start gap-1.5 text-[12px]" style={{ color: A.sub }} data-testid="finance-overview-notice">
        <Info size={13} className="mt-0.5 shrink-0" />
        <span>{t("finance.noMoneyMoved")}</span>
      </div>
    </div>
  );
}

const LIST_COPY = {
  invoiceTitle: ["Supplier invoice list", "采购发票列表"],
  payableTitle: ["Payables list", "应付款列表"],
  creditTitle: ["Supplier credit note list", "供应商贷项通知单列表"],
  matchTitle: ["Match exception list", "匹配异常列表"],
  awaitingMatch: ["Awaiting match", "待匹配"],
  awaitingMatchNote: ["Submitted, not yet matched to the PO and receipt", "已提交，尚未与采购订单和收货核对"],
  exceptions: ["Match exceptions", "匹配异常"],
  exceptionsNote: ["Price or quantity differs from the PO or receipt", "价格或数量与采购订单、收货不一致"],
  matched: ["Matched, to approve", "已匹配待批准"],
  matchedNote: ["Matched and waiting for approval", "已匹配，等待批准"],
  // Approved invoices by where their payment stands, from their payable
  // (the server's paymentStatus). A seeded or imported invoice approved
  // without a payable is in none of these and reads "Approved".
  toPay: ["To pay", "待付款"],
  toPayNote: ["Approved, nothing paid yet", "已批准，尚未付款"],
  partlyPaid: ["Partly paid", "部分付款"],
  partlyPaidNote: ["Approved and paid in part", "已批准，已付部分款项"],
  // The payables cards, as the receivables page has them.
  unpaid: ["To pay", "待付款"],
  unpaidNote: ["Approved, not yet paid in full", "已批准，尚未全额付款"],
  unpaidStatus: ["Not paid in full", "未全额付款"],
  overdue: ["Overdue", "已逾期"],
  overdueNote: ["Past the due date and not paid in full", "已过到期日且未全额付款"],
  held: ["Held", "已暂停"],
  heldNote: ["Held from payment until released", "暂停付款，解除前不付"],
  paid: ["Paid", "已结清"],
  paidNote: ["Paid in full", "已全额付款"],
  searchTitle: ["Supplier invoice search", "采购发票查询"],
  searchSubtitle: ["Search supplier invoices by number, supplier, purchase order, status and variance.", "按发票编号、供应商、采购订单、状态和差异查询采购发票。"],
  search: ["Search", "搜索"],
  searchPlaceholder: ["Invoice, supplier, PO or receipt", "发票、供应商、采购订单或收货单"],
  supplier: ["Supplier", "供应商"],
  allSuppliers: ["All suppliers", "全部供应商"],
  allStatuses: ["All statuses", "全部状态"],
  variance: ["Variance", "差异"],
  anyVariance: ["Any", "全部"],
  withVariance: ["With a variance", "有差异"],
  noVariance: ["No variance", "无差异"],
  poReceipt: ["PO / receipt", "采购订单 / 收货单"],
  exportPurchaseOrder: ["Purchase order", "采购订单"],
  exportCurrency: ["Currency", "币种"],
  invoiceDate: ["Invoice date", "发票日期"],
  due: ["Due", "到期"],
  dueDate: ["Due date", "到期日"],
  outstanding: ["Outstanding", "未付金额"],
  view: ["View", "查看"],
  actions: ["Actions", "操作"],
  next: ["Next", "下一步"],
  noMatch: ["No supplier invoices match these filters", "没有符合筛选条件的采购发票"],
  noRows: ["Nothing matches these filters", "没有符合筛选条件的记录"],
  payableSearch: ["Payable search", "应付查询"],
  payableSearchSubtitle: ["Approved supplier invoices to pay, by number, supplier and status.", "按单号、供应商和状态查询待付款的已批准采购发票。"],
  creditSearch: ["Supplier credit note search", "供应商贷项通知单查询"],
  creditSearchSubtitle: ["Credit notes raised from posted supplier returns. A credit note is not a refund received.", "由已过账的供应商退货生成的贷项通知单。贷项通知单不等于已收到退款。"],
  matchSearch: ["Match exception search", "匹配异常查询"],
  matchSearchSubtitle: ["Price and quantity differences found when matching invoices.", "发票匹配时发现的价格和数量差异。"],
  searchRecord: ["Number or supplier", "单号或供应商"],
  creditNumber: ["Credit note", "贷项通知单"],
  exceptionNumber: ["Exception", "异常"],
  // What each list shows, and when its first record appears.
  emptyInvoice: ["No supplier invoices yet", "暂无采购发票"],
  emptyInvoiceDetail: ["Supplier invoices appear here once you enter one against a purchase order and its receipt.", "按采购订单和收货登记采购发票后，会显示在这里。"],
  emptyPayable: ["No payables yet", "暂无应付款"],
  emptyPayableDetail: ["A payable is recorded when a supplier invoice is approved, and stays here until it is paid in full.", "采购发票批准后会生成应付款，并在全额付款前一直显示在这里。"],
  emptyCredit: ["No supplier credit notes yet", "暂无供应商贷项通知单"],
  emptyCreditDetail: ["Open a posted supplier return to create one.", "打开已过账的供应商退货单即可新建。"],
  openReturns: ["Supplier returns", "供应商退货"],
  emptyMatch: ["No match exceptions", "暂无匹配异常"],
  emptyMatchDetail: ["Price or quantity differences found when a supplier invoice is matched to its purchase order and receipt appear here.", "采购发票与采购订单、收货核对时发现的价格或数量差异会显示在这里。"],
  // A receipt whose GRN number could not be read: named, never by its id.
  receipt: ["Receipt", "收货单"],
  toReview: ["To review", "待复核"],
  rejected: ["Rejected", "已驳回"],
} as const;

// The statuses each list's filter offers, besides those on the page.
const STATUS_OPTIONS: Record<string, string[]> = {
  // to_pay, partially_settled and settled: approved invoices by payment state.
  invoice: ["draft", "submitted", "matched", "exception", "approved", "to_pay", "partially_settled", "settled", "credited", "cancelled"],
  payable: ["outstanding", "overdue", "approved", "export_ready", "held", "partially_settled", "settled", "credited", "cancelled"],
  credit: [],
  match: [],
};

// One page of a supplier-side list. The address holds the filters and the
// page; the server filters, pages, counts every record the filters match and
// counts the metric cards over the whole workspace.
function FinanceList({
  endpoint,
  capability,
  kind,
}: {
  endpoint: string;
  capability: string;
  kind: "invoice" | "payable" | "credit" | "match";
}) {
  const { t, locale, language, timezone, formatNumber, workspaceToday } = useI18n();
  const tr = (key: keyof typeof LIST_COPY) => LIST_COPY[key][language === "en-US" ? 0 : 1];
  // "Next: Approve"; in Chinese the full-width colon, with no space after it.
  const colon = language === "en-US" ? ": " : "：";
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState<ListPayload | null>(null);
  const [error, setError] = useState<ApiErrorView | null>(null);
  const listSay = useListCopy();
  const invoices = kind === "invoice";
  const payables = kind === "payable";
  const status = searchParams.get("status") || "";
  const search = searchParams.get("search") || "";
  const supplier = invoices ? searchParams.get("supplier") || "" : "";
  // An address with matchStatus=variance (the purchase order cards) starts on invoices with a variance.
  const variance = invoices ? searchParams.get("variance") || (searchParams.get("matchStatus") === "variance" ? "with" : "") : "";
  const page = Math.max(1, Math.floor(Number(searchParams.get("page"))) || 1);
  const [searchText, setSearchText] = useState(search);
  // The box follows the address when a link or Reset changes it; what is being
  // typed (a trailing space) is kept when it searches the same.
  useEffect(() => setSearchText((typed) => (typed.trim() === search ? typed : search)), [search]);
  const request = useMemo(() => {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (search) params.set("search", search);
    if (supplier) params.set("supplier", supplier);
    if (variance) params.set("variance", variance);
    if (page > 1) params.set("page", String(page));
    params.set("pageSize", String(PAGE_SIZE));
    // Payables: overdue first, then the rest still owed, then paid.
    if (payables) params.set("sort", "attention");
    return `${endpoint}?${params.toString()}`;
  }, [endpoint, status, search, supplier, variance, page, payables]);
  const latest = useRef("");
  const load = useCallback(() => {
    setError(null);
    latest.current = request;
    void apiJson<ListPayload>(request)
      .then((payload) => { if (latest.current === request) setData(payload); })
      .catch((reason) => { if (latest.current === request) setError(apiErrorView(reason, language, LOAD_FAILED)); });
  }, [request]);
  useEffect(load, [load]);
  // A change of filter starts at page 1 and replaces the address; a new page
  // is a step that Back undoes.
  const update = (changes: Record<string, string>) => {
    const params = new URLSearchParams(searchParams);
    const paging = "page" in changes;
    if (!paging) params.delete("page");
    if ("variance" in changes) params.delete("matchStatus");
    for (const [key, entry] of Object.entries(changes)) entry ? params.set(key, entry) : params.delete(key);
    setSearchParams(params, { replace: !paging });
  };
  // The list follows the search box once typing pauses, as the receivables
  // list does; Enter searches at once.
  useEffect(() => {
    if (searchText.trim() === search) return;
    const timer = window.setTimeout(() => update({ search: searchText.trim() }), 350);
    return () => window.clearTimeout(timer);
  }, [searchText, search, searchParams]);
  // A page past the end (the records changed since) goes back to the first.
  useEffect(() => {
    if (data && !data.items.length && data.total > 0 && page > 1) update({ page: "" });
  }, [data]);
  // The supplier invoice list names each receipt by its GRN number. The list
  // API gives the receipt's id only, so the receiving list is read once for
  // the numbers; a receipt it does not show (no receiving access) reads
  // "Receipt", never its id.
  const [receiptNumbers, setReceiptNumbers] = useState<Map<string, string>>(() => new Map());
  const receiptsAsked = useRef(false);
  const receiptMissing = invoices && Boolean(data?.items.some((row) => row.relatedGrnId && !receiptNumbers.has(String(row.relatedGrnId))));
  useEffect(() => {
    if (!receiptMissing || receiptsAsked.current) return;
    receiptsAsked.current = true;
    void apiJson<{ items?: Array<{ id: string; documentNumber?: string | null }> }>("/api/procurement/receiving")
      .then((payload) => setReceiptNumbers(new Map((payload.items || []).filter((row) => row.documentNumber).map((row) => [String(row.id), String(row.documentNumber)]))))
      .catch(() => undefined);
  }, [receiptMissing]);
  // A supplier invoice opened from the payables list returns to it, filters kept.
  const location = useLocation();
  const billFromPayables = (billId: string) => `/app/procurement/bills/${encodeURIComponent(billId)}?returnTo=${encodeURIComponent(`${location.pathname}${location.search}`)}`;
  // A failed read keeps a way back: Retry beside the notice (design audit U-15).
  if (error) return (
    <div className="space-y-3" data-testid="finance-list-load-error">
      <Warning title={error.code}>{error.message}</Warning>
      <button type="button" onClick={load} className={listButtonClass.secondary}>{listSay("retry")}</button>
    </div>
  );
  if (!data) return <LoadingList figures={0} />;
  const enabled = data.capabilities?.[capability]?.enabled;
  // The workspace's day from the server (design audit B3): never the browser's own.
  const today = workspaceToday;
  const statusOf = (row: Record<string, any>) => String(value(row, "status", "matchStatus") || "");
  const derivedLabels: Record<string, string> = { outstanding: tr("unpaidStatus") };
  const statusText = (code: string) => derivedLabels[code] || (tokenKeys[code] ? t(tokenKeys[code]) : code || "—");
  // Action codes, labelled; `skip` leaves codes out (Cancel is not a next step).
  const actionsOf = (row: Record<string, any>, skip: string[] = []) =>
    (value(row, "availableActions") || []).filter((action: string) => !skip.includes(action)).map((action: string) => tokenKeys[action] ? t(tokenKeys[action]) : action) as string[];
  const rows = data.items;
  const count = (key: string) => String(data.counts?.[key] ?? 0);
  const statuses = [...new Set([...STATUS_OPTIONS[kind], ...rows.map(statusOf), status].filter(Boolean))];
  const suppliers = [...new Set([...(data.suppliers || []), ...rows.map((row) => String(row.supplierName || "")), supplier].filter(Boolean))].sort();
  const anyFilter = Boolean(status || search || supplier || variance);
  const title = tr(kind === "invoice" ? "invoiceTitle" : kind === "payable" ? "payableTitle" : kind === "credit" ? "creditTitle" : "matchTitle");
  // Every supplier invoice the filters match, page after page from the
  // server, worded as the list shows it (design audit U-14).
  const exportInvoices = async () => {
    const filters = new URLSearchParams();
    if (status) filters.set("status", status);
    if (search) filters.set("search", search);
    if (supplier) filters.set("supplier", supplier);
    if (variance) filters.set("variance", variance);
    const { rows: all } = await fetchAllListRows<Record<string, any>>(endpoint, filters);
    await exportRowsToCsv("supplier-invoices-export.csv", all.map((row) => ({
      [t("finance.invoiceNumber")]: String(row.invoiceNumber || row.id || ""),
      [tr("supplier")]: row.supplierName || "",
      [tr("exportPurchaseOrder")]: row.relatedPoNumber || row.poNumber || row.relatedPoId || "",
      [tr("receipt")]: row.relatedGrnNumber || row.grnNumber || row.relatedGrnId || "",
      [tr("invoiceDate")]: row.invoiceDate ? String(row.invoiceDate).slice(0, 10) : "",
      [tr("dueDate")]: row.dueDate ? String(row.dueDate).slice(0, 10) : "",
      [t("finance.amount")]: Number(row.totalAmount ?? row.amount ?? 0),
      [tr("exportCurrency")]: row.currency || "",
      [tr("variance")]: Number(row.varianceAmount || 0),
      [t("finance.status")]: statusText(statusOf(row)),
    })), timezone);
  };
  const reset = () => {
    setSearchText("");
    setSearchParams({}, { replace: true });
  };
  const empty = {
    invoice: [tr("emptyInvoice"), tr("emptyInvoiceDetail")],
    payable: [tr("emptyPayable"), tr("emptyPayableDetail")],
    credit: [tr("emptyCredit"), tr("emptyCreditDetail")],
    match: [tr("emptyMatch"), tr("emptyMatchDetail")],
  }[kind];
  // Nothing recorded yet: one line and the way to the first one, not a search
  // over an empty table.
  const newInvoice = invoices && enabled ? <Link data-testid="supplier-invoice-new" to="/app/procurement/bills/new" className={listButtonClass.primary}><Plus size={13} />{t("finance.newSupplierInvoice")}</Link> : null;
  if (!rows.length && !anyFilter && !data.total) return (
    <div data-testid={`operational-finance-${kind}-list`}>
      {kind === "credit"
        ? <NoCreditsYet title={empty[0]} detail={empty[1]} to="/app/procurement/returns" action={tr("openReturns")} />
        : <NothingYet title={empty[0]} detail={empty[1]} testId={`no-${kind}-yet`}>{newInvoice}</NothingYet>}
    </div>
  );
  const searchField = (placeholder: string) => (
    <Field label={tr("search")}>
      <input
        aria-label={tr("search")}
        type="search"
        value={searchText}
        onChange={(event) => setSearchText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") update({ search: searchText.trim() }); }}
        placeholder={placeholder}
        style={inputStyle}
      />
    </Field>
  );
  const statusField = (
    <Field label={t("finance.status")}>
      <select aria-label={t("finance.status")} value={status} onChange={(event) => update({ status: event.target.value })} style={inputStyle}>
        <option value="">{tr("allStatuses")}</option>
        {statuses.map((code) => <option key={code} value={code}>{statusText(kind === "payable" ? shownPayableStatus(code) : code)}</option>)}
      </select>
    </Field>
  );
  const pager = (
    <ListPager
      page={data.page || page}
      pageSize={data.pageSize || PAGE_SIZE}
      total={data.total}
      onPage={(next) => update({ page: next > 1 ? String(next) : "" })}
      testId={`operational-finance-${kind}-pager`}
    />
  );
  const emptyRow = (colSpan: number) => !rows.length && <ListStateRow colSpan={colSpan} state="empty" title={tr(invoices ? "noMatch" : "noRows")} />;
  return (
    <div className="space-y-5" data-testid={`operational-finance-${kind}-list`}>
      {invoices && (
        // Six cards: three rows of two on a phone, one row wider.
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="supplier-invoice-metrics">
          <ActionableMetricCard label={tr("awaitingMatch")} value={count("submitted")} description={tr("awaitingMatchNote")} to="/app/procurement/bills?status=submitted" icon={Inbox} color={A.orange} />
          <ActionableMetricCard label={tr("exceptions")} value={count("exception")} description={tr("exceptionsNote")} to="/app/procurement/bills?status=exception" icon={AlertCircle} color={A.red} />
          <ActionableMetricCard label={tr("matched")} value={count("matched")} description={tr("matchedNote")} to="/app/procurement/bills?status=matched" icon={ShieldCheck} color={A.blue} />
          <ActionableMetricCard label={tr("toPay")} value={count("to_pay")} description={tr("toPayNote")} to="/app/procurement/bills?status=to_pay" icon={Wallet} color={A.blue} />
          <ActionableMetricCard label={tr("partlyPaid")} value={count("partially_settled")} description={tr("partlyPaidNote")} to="/app/procurement/bills?status=partially_settled" icon={Coins} color={A.orange} />
          <ActionableMetricCard label={tr("paid")} value={count("settled")} description={tr("paidNote")} to="/app/procurement/bills?status=settled" icon={CheckCircle2} color={A.success} />
        </div>
      )}
      {payables && (
        <div className={metricGridClass} data-testid="payable-metrics">
          <ActionableMetricCard label={tr("unpaid")} value={count("outstanding")} description={tr("unpaidNote")} to="/app/finance/payables?status=outstanding" icon={Wallet} color={A.blue} />
          <ActionableMetricCard label={tr("overdue")} value={count("overdue")} description={tr("overdueNote")} to="/app/finance/payables?status=overdue" icon={AlertTriangle} color={A.red} />
          <ActionableMetricCard label={tr("held")} value={count("held")} description={tr("heldNote")} to="/app/finance/payables?status=held" icon={PauseCircle} color={A.orange} />
          <ActionableMetricCard label={tr("paid")} value={count("settled")} description={tr("paidNote")} to="/app/finance/payables?status=settled" icon={CheckCircle2} color={A.success} />
        </div>
      )}
      {invoices ? (
        <ListSearchCard
          title={tr("searchTitle")}
          subtitle={tr("searchSubtitle")}
          activeFilters={[supplier, status, variance].filter(Boolean).length}
          actions={<>
            <ResetButton onClick={reset} />
            <RefreshButton onClick={load} />
            <ExportButton onClick={() => void exportInvoices()} />
            {newInvoice}
          </>}
        >
          {searchField(tr("searchPlaceholder"))}
          <Field label={tr("supplier")}>
            <select aria-label={tr("supplier")} value={supplier} onChange={(event) => update({ supplier: event.target.value })} style={inputStyle}>
              <option value="">{tr("allSuppliers")}</option>
              {suppliers.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </Field>
          {statusField}
          <Field label={tr("variance")}>
            <select aria-label={tr("variance")} value={variance} onChange={(event) => update({ variance: event.target.value })} style={inputStyle}>
              <option value="">{tr("anyVariance")}</option>
              <option value="with">{tr("withVariance")}</option>
              <option value="none">{tr("noVariance")}</option>
            </select>
          </Field>
        </ListSearchCard>
      ) : (
        <ListSearchCard
          title={tr(kind === "payable" ? "payableSearch" : kind === "credit" ? "creditSearch" : "matchSearch")}
          subtitle={tr(kind === "payable" ? "payableSearchSubtitle" : kind === "credit" ? "creditSearchSubtitle" : "matchSearchSubtitle")}
          activeFilters={status ? 1 : 0}
          actions={<>
            <ResetButton onClick={reset} />
            <RefreshButton onClick={load} />
          </>}
        >
          {searchField(tr("searchRecord"))}
          {statusField}
        </ListSearchCard>
      )}
      {/* What a payable or a credit note is stands in the search card's one
          line; a box here is only for something to act on. */}
      {!enabled && <Warning>{t("finance.capabilityDisabled")}</Warning>}
      <ListCard title={title} total={data.total} shown={rows.length}>
        <div className={tableScrollClass}>
          {invoices ? (
            <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
              <thead>
                <tr style={listHeadRowStyle}>
                  <th className={`${thClass} w-[40%]`} style={{ color: A.gray1 }}>{t("finance.invoiceNumber")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{tr("poReceipt")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{tr("invoiceDate")}</th>
                  <th className={thRightClass} style={{ color: A.gray1 }}>{t("finance.amount")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("finance.status")}</th>
                </tr>
              </thead>
              <tbody>
                {emptyRow(5)}
                {rows.map((row, index) => {
                  const id = String(row.id || "");
                  // An invoice whose every match difference was approved is no
                  // longer an open variance: it reads "Variance approved" until
                  // the invoice itself is approved. Once approved it reads where
                  // its payment stands: To pay (Overdue past its due day),
                  // Partly paid or Paid.
                  const rawStatus = shownBillStatus(row);
                  const pastDue = (rawStatus === "to_pay" || rawStatus === "partially_settled") && isPastDue(row.dueDate, today);
                  const shownStatus = pastDueReads(rawStatus, pastDue);
                  const next = actionsOf(row, ["cancel"]);
                  const varianceAmount = Number(row.varianceAmount || 0);
                  // The variance amount is the price difference only; a quantity
                  // difference still to decide is named instead (design audit
                  // L2-08 / L7-05), never shown as "—".
                  const quantityDifference = Array.isArray(row.openExceptionTypes) && row.openExceptionTypes.includes("quantity");
                  return (
                    <tr className={listRowClass} style={listRowStyle(index, rows.length)} key={id}>
                      <td className={`${tdNameClass} w-[40%] min-w-[156px] max-w-0`}>
                        <RecordCell title={[row.invoiceNumber || id, row.supplierName].filter(Boolean).join(" · ")} under={[row.supplierName]}>
                          <EntityLink kind="supplier_invoice" id={id} className={tableLinkClass}>{String(row.invoiceNumber || id)}</EntityLink>
                        </RecordCell>
                      </td>
                      <td className={tdNowrapClass}>
                        {row.relatedPoId ? <EntityLink kind="purchase_order" id={row.relatedPoId} number={row.relatedPoNumber || row.poNumber} className="font-medium" /> : <span style={{ color: A.gray2 }}>—</span>}
                        <div className="text-[11px]" style={{ color: A.sub }} data-testid="supplier-invoice-receipt-number">{row.relatedGrnId ? <EntityLink kind="receiving_doc" id={row.relatedGrnId} className="text-[11px] font-normal">{row.relatedGrnNumber || receiptNumbers.get(String(row.relatedGrnId)) || tr("receipt")}</EntityLink> : "—"}</div>
                      </td>
                      <td className={tdNowrapClass}>
                        <div>{formatCalendarDay(row.invoiceDate, locale)}</div>
                        {row.dueDate && <div className="text-[11px]" style={{ color: pastDue ? PAST_DUE_COLOR : A.sub }}>{tr("due")} {formatCalendarDay(row.dueDate, locale)}</div>}
                      </td>
                      <td className={tdNumericRightClass}>
                        <span className="font-semibold" style={{ color: A.label }}>{money(row.totalAmount, row.currency, locale)}</span>
                        {/* What it differs by, only when it does. */}
                        {(varianceAmount || quantityDifference) ? (
                          <div className="text-xs" style={{ color: PAST_DUE_COLOR }} data-testid="supplier-invoice-variance">
                            {[varianceAmount ? `${tr("variance")} ${money(row.varianceAmount, row.currency, locale)}` : "", quantityDifference ? matchExceptionLabel("quantity", language) : ""].filter(Boolean).join(" · ")}
                          </div>
                        ) : null}
                      </td>
                      <td className={tdNowrapClass}>
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusChip label={statusText(shownStatus)} tone={financeStatusTone(shownStatus)} />
                          {row.awaitingReceipt && (
                            <span data-testid="bill-awaiting-receipt">
                              <StatusChip label={t("finance.awaitingReceipt")} tone="warning" />
                            </span>
                          )}
                        </div>
                        {next.length > 0 && <div className="mt-1 hidden text-[11px] sm:block" style={{ color: A.sub }}>{tr("next")}{colon}{next.join(" · ")}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : payables ? (
            // The payables list reads like the receivables list: the payable
            // by its invoice number with its supplier, the due date (red once
            // past due), what is still owed and the status. A row opens the
            // invoice, where the payment is recorded.
            <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
              <thead>
                <tr style={listHeadRowStyle}>
                  <th className={`${thClass} w-[45%]`} style={{ color: A.gray1 }}>{t("finance.invoiceNumber")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{tr("dueDate")}</th>
                  <th className={thRightClass} style={{ color: A.gray1 }}>{tr("outstanding")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("finance.status")}</th>
                </tr>
              </thead>
              <tbody>
                {emptyRow(4)}
                {rows.map((row, index) => {
                  const id = String(row.id || "");
                  const billId = String(row.supplierInvoiceId || "");
                  const rawStatus = statusOf(row);
                  // "credited" when credit notes took off all of it.
                  const pastDue = PAYABLE_OPEN_STATUSES.includes(rawStatus) && Number(row.outstandingAmount ?? 1) !== 0 && isPastDue(row.dueDate, today);
                  const shownStatus = pastDueReads(shownPayableStatus(row.paymentStatus || rawStatus), pastDue);
                  return (
                    <tr className={listRowClass} style={listRowStyle(index, rows.length)} key={id} data-testid="payable-row">
                      <td className={`${tdNameClass} w-[45%] min-w-[156px] max-w-0`}>
                        {/* Its own AP- number, the invoice's with a prefix, stays on the invoice page. */}
                        <RecordCell title={[row.supplierInvoiceNumber, row.supplierName, row.obligationNumber].filter(Boolean).join(" · ")} under={[row.supplierName]}>
                          {billId
                            ? <Link to={billFromPayables(billId)} className={`fc-entity-link font-semibold text-blue-600 underline-offset-2 ${tableLinkClass}`}>{String(row.supplierInvoiceNumber || row.obligationNumber || id)}</Link>
                            : String(row.supplierInvoiceNumber || row.obligationNumber || id)}
                        </RecordCell>
                      </td>
                      <td className={tdNowrapClass} style={{ color: pastDue ? PAST_DUE_COLOR : A.sub }}>{formatCalendarDay(row.dueDate, locale)}</td>
                      <td className={`${tdNumericRightClass} font-semibold`} style={{ color: A.label }}>{money(row.outstandingAmount, row.currency, locale)}</td>
                      <td className={tdNowrapClass}>
                        <StatusChip label={statusText(shownStatus)} tone={statusToneOf(shownStatus)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : kind === "credit" ? (
            <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
              <thead>
                <tr style={listHeadRowStyle}>
                  <th className={`${thClass} w-[40%]`} style={{ color: A.gray1 }}>{tr("creditNumber")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("finance.invoiceNumber")}</th>
                  <th className={thRightClass} style={{ color: A.gray1 }}>{t("finance.amount")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("finance.status")}</th>
                </tr>
              </thead>
              <tbody>
                {emptyRow(4)}
                {rows.map((row, index) => {
                  const id = String(row.id || "");
                  const why = row.returnPostingNumber || (row.reasonCode ? creditReasonText("supplier", row.reasonCode, language) : "");
                  return (
                    <tr className={listRowClass} style={listRowStyle(index, rows.length)} key={id} data-testid="supplier-credit-row">
                      <td className={`${tdNameClass} w-[40%] min-w-[156px] max-w-0`}>
                        <RecordCell title={[row.creditMemoNumber, row.supplierName].filter(Boolean).join(" · ")} under={[row.supplierName]}>
                          <Link className="font-semibold text-blue-600 hover:underline" to={creditPath("supplier", id)}>{String(row.creditMemoNumber || id)}</Link>
                        </RecordCell>
                      </td>
                      {/* The invoice it lowers, and the return or the reason under it. */}
                      <td className={tdNowrapClass}>
                        {row.supplierInvoiceId ? <EntityLink kind="supplier_invoice" id={String(row.supplierInvoiceId)} className="font-medium">{String(row.supplierInvoiceNumber || tr("receipt"))}</EntityLink> : <span style={{ color: A.gray2 }}>—</span>}
                        {why ? <div className="text-xs" style={{ color: A.sub }}>{why}</div> : null}
                      </td>
                      <td className={`${tdNumericRightClass} font-semibold`} style={{ color: A.label }}>{money(row.totalAmount, row.currency, locale)}</td>
                      <td className={tdNowrapClass}><StatusChip label={statusText(statusOf(row))} tone={statusToneOf(statusOf(row))} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
              <thead>
                <tr style={listHeadRowStyle}>
                  <th className={thClass} style={{ color: A.gray1 }}>{tr("exceptionNumber")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("finance.invoiceNumber")}</th>
                  <th className={thRightClass} style={{ color: A.gray1 }}>{t("finance.amount")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("finance.status")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const id = String(row.id || "");
                  // It reads as its kind of difference, in the interface language.
                  const label = String((row.exceptionType ? matchExceptionLabel(row.exceptionType, language) : row.matchNumber) || id);
                  const invoice = String(value(row, "invoiceNumber", "supplierInvoiceId") || "—");
                  const amount = value(row, "totalAmount", "varianceValue");
                  // It is reviewed on its supplier invoice, which its number opens.
                  const status = statusOf(row);
                  const open = status === "open";
                  return (
                    <tr className={listRowClass} style={listRowStyle(index, rows.length)} key={id}>
                      <td className={tdIdClass}>{label}</td>
                      <td className={tdNameClass}>{row.supplierInvoiceId ? <EntityLink kind="supplier_invoice" id={String(row.supplierInvoiceId)} className={tableLinkClass}>{invoice}</EntityLink> : invoice}</td>
                      <td className={`${tdNumericRightClass} font-semibold`} style={{ color: A.label }}>
                        {/* A quantity difference is a quantity, not money. */}
                        {row.exceptionType === "quantity"
                          ? amount === null || amount === undefined || !Number.isFinite(Number(amount)) ? "—" : formatNumber(Number(amount))
                          : money(amount, value(row, "currency"), locale)}
                      </td>
                      <td className={tdNowrapClass}>
                        <StatusChip label={open ? tr("toReview") : status === "rejected" ? tr("rejected") : statusText(status)} tone={open ? "warning" : statusToneOf(status)} />
                      </td>
                    </tr>
                  );
                })}
                {emptyRow(4)}
              </tbody>
            </table>
          )}
        </div>
        {pager}
      </ListCard>
    </div>
  );
}

export default function OperationalFinanceP2pWorkbench({
  view,
}: {
  view: "overview" | "invoices" | "payables" | "credits" | "match";
}) {
  if (view === "overview") return <FinanceLanding />;
  if (view === "payables")
    return (
      <FinanceList
        endpoint="/api/finance/payables"
        capability="payable-obligation"
        kind="payable"
      />
    );
  if (view === "credits")
    return (
      <FinanceList
        endpoint="/api/finance/supplier-credit-memos"
        capability="supplier-credit-memo"
        kind="credit"
      />
    );
  if (view === "match")
    return (
      <FinanceList
        endpoint="/api/finance/match-exceptions"
        capability="three-way-match"
        kind="match"
      />
    );
  return (
    <FinanceList
      endpoint="/api/finance/supplier-invoices"
      capability="supplier-invoice"
      kind="invoice"
    />
  );
}
