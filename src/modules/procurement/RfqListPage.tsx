import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CalendarClock, FileSearch, Inbox, MessageSquareQuote } from "lucide-react";
import { A, Field, inputStyle } from "../../components/ui";
import { ActionableMetricCard } from "../../components/cards/ActionableMetricCard";
import { EntityLink } from "../../components/business/EntityLink";
import { ExportButton, ListCard, ListSearchCard, ListStateRow, NothingYet, PrimaryButton, RecordCell, RefreshButton, ResetButton, StatusChip, listHeadRowStyle, listRowClass, listRowStyle, statusToneOf } from "../../components/ui/listLayout";
import { STATUS_TONE_COLORS } from "../../components/ui/statusTones";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdIdClass, tdNameClass, tdNowrapClass, thClass } from "../../components/ui/workbenchTable";
import { procurementApi } from "./procurementApi";
import { ListPager, usePagedRows } from "./listPaging";
import { exportRowsToCsv } from "../../lib/data-export";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { formatCalendarDay, todayInTimeZone } from "../../lib/format";
import { daysBetween } from "./workQueue";
import type { ProcurementDocument } from "./procurementTypes";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { CREATE_RFQ_PERMISSION, NewRfqDialog } from "./NewRfqDialog";
import { usePlaceState } from "../../components/navigation/usePlaceMemory";

// Rows to a page, as on the purchase order list (design audit U-14).
const PAGE_SIZE = 50;

const RFQ_STATUS_LABELS: Record<string, readonly [string, string]> = {
  draft: ["Draft", "草稿"],
  open: ["Open", "未结"],
  collecting_quotes: ["Collecting quotes", "收集报价"],
  closed: ["Closed", "已关闭"],
  cancelled: ["Cancelled", "已取消"],
};
const OPEN_STATUSES = ["draft", "open", "collecting_quotes"];
// Status groups the metric cards link to, so each card's list shows the RFQs
// it counts: every open RFQ, and those taking quotes (open, or collecting
// quotes once the first quote is recorded).
const RFQ_STATUS_GROUPS: Record<string, readonly string[]> = {
  active: OPEN_STATUSES,
  taking_quotes: ["open", "collecting_quotes"],
};

const COPY = {
  open: ["Open RFQs", "未结询价单"],
  openNote: ["Draft, open or collecting quotes", "草稿、未结或正在收集报价"],
  collecting: ["Collecting quotes", "收集报价"],
  collectingNote: ["Opened, waiting for supplier quotes", "已开启，等待供应商报价"],
  takingQuotes: ["Open or collecting quotes", "未结或收集报价中"],
  complete: ["All quotes in", "报价已收齐"],
  completeNote: ["Every invited supplier has responded", "所有受邀供应商均已回复"],
  dueSoon: ["Due in 7 days", "7 天内截止"],
  // Under the due date of an open RFQ that closes within the week, or has.
  dueToday: ["Today", "今天截止"],
  leftOne: ["1 day left", "还剩 1 天"],
  left: ["{n} days left", "还剩 {n} 天"],
  lateOne: ["1 day late", "逾期 1 天"],
  late: ["{n} days late", "逾期 {n} 天"],
  dueSoonNote: ["Open RFQs closing within a week", "一周内截止的未结询价单"],
  searchTitle: ["RFQ search", "询价单查询"],
  searchSubtitle: ["Search requests for quotation by number, subject, item, status and due date.", "按询价单号、主题、物料、状态和截止日期查询询价单。"],
  search: ["Search", "搜索"],
  searchPlaceholder: ["RFQ, subject, item or source request", "询价单号、主题、物料或来源申请"],
  status: ["Status", "状态"],
  allStatuses: ["All statuses", "全部状态"],
  quotes: ["Quotes", "报价"],
  anyQuotes: ["Any", "全部"],
  quotesComplete: ["All quotes in", "报价已收齐"],
  quotesWaiting: ["Waiting for quotes", "等待报价"],
  due: ["Due date", "截止日期"],
  anyDue: ["Any time", "不限"],
  listTitle: ["RFQ list", "询价单列表"],
  rfq: ["RFQ", "询价单"],
  subject: ["Subject / item", "主题 / 物料"],
  exportItem: ["Item", "物料"],
  exportCategory: ["Category", "类别"],
  exportUnit: ["Unit", "单位"],
  quantity: ["Quantity", "数量"],
  severalItems: ["{count} items", "{count} 种物料"],
  responses: ["Supplier responses", "供应商回复"],
  compare: ["Compare quotes", "比较报价"],
  fromRequest: ["From", "来源"],
  loadFailed: ["RFQ records could not be loaded", "询价单加载失败"],
  // Sourcing step 3: an RFQ starts from an approved purchase request.
  newRfq: ["New RFQ", "新建询价单"],
  empty: ["No RFQs in this workspace yet", "当前工作区还没有询价单"],
  emptyDetail: ["Choose New RFQ to ask suppliers for quotes on an approved purchase request.", "选择“新建询价单”，为已批准的采购申请向供应商询价。"],
  emptyDetailReadOnly: ["An RFQ starts from an approved purchase request.", "询价单从已批准的采购申请发起。"],
  noMatch: ["No RFQs match these filters", "没有符合筛选条件的询价单"],
} as const;

export function RfqListPage() {
  const { language, locale, timezone, formatNumber, workspaceToday } = useI18n();
  const tr = (key: keyof typeof COPY) => COPY[key][language === "en-US" ? 0 : 1];
  const statusLabel = (status?: string) => status ? (RFQ_STATUS_LABELS[status] ? RFQ_STATUS_LABELS[status][language === "en-US" ? 0 : 1] : status) : "—";
  const [rows, setRows] = useState<ProcurementDocument[]>([]);
  const [state, setState] = useState<"loading" | "loaded" | "error">("loading");
  const [query, setQuery] = usePlaceState("query", "");
  // "New RFQ" for those the server lets create one (PURCHASE_REQUEST_PERMISSIONS.createRfq).
  const canCreateRfq = Boolean(usePermissionSet()?.has(CREATE_RFQ_PERMISSION));
  const [newRfqOpen, setNewRfqOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  // Status, quotes and due live in the URL, so the metric cards can set them.
  const status = searchParams.get("status") || "";
  const quotes = searchParams.get("quotes") || "";
  const due = searchParams.get("due") || "";
  const setParam = (name: string, value: string) => {
    const params = new URLSearchParams(searchParams);
    if (value) params.set(name, value); else params.delete(name);
    setSearchParams(params, { replace: true });
  };

  const load = useCallback(async () => {
    setState("loading");
    try {
      setRows(await procurementApi.listDocuments("rfq"));
      setState("loaded");
    } catch {
      setRows([]);
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The workspace's day from the server (design audit B3): never the browser's own.
  const today = workspaceToday;
  // Until the localization has loaded the day is "": no window yet, and no
  // Invalid Date (which would throw and take the list down).
  const inAWeek = today ? new Date(Date.parse(`${today}T12:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10) : "";
  const isOpen = (row: ProcurementDocument) => OPEN_STATUSES.includes(String(row.status || ""));
  const quotesIn = (row: ProcurementDocument) => (row.supplierCount ?? 0) > 0 && (row.respondedSupplierCount ?? 0) >= (row.supplierCount ?? 0);
  const dueSoon = (row: ProcurementDocument) => isOpen(row) && Boolean(inAWeek) && Boolean(row.dueDate) && String(row.dueDate) <= inAWeek;
  const overdue = (row: ProcurementDocument) => isOpen(row) && Boolean(row.dueDate) && String(row.dueDate) < today;
  const daysLeft = (row: ProcurementDocument) => {
    if (!dueSoon(row)) return "";
    const days = daysBetween(today, String(row.dueDate).slice(0, 10));
    if (!Number.isFinite(days)) return "";
    if (!days) return tr("dueToday");
    const count = Math.abs(days);
    return tr(days > 0 ? (count === 1 ? "leftOne" : "left") : count === 1 ? "lateOne" : "late").replace("{n}", String(count));
  };
  const quantityOf = (row: ProcurementDocument) => row.quantity !== null && row.quantity !== undefined && Number.isFinite(Number(row.quantity)) ? `${formatNumber(Number(row.quantity))} ${unitLabel(row.unit, language, Number(row.quantity))}`.trim() : "";
  // An RFQ for more than one item names them all (items); the row says how many.
  const itemNamesOf = (row: ProcurementDocument) => (row.items || [row]).map((item) => item.itemName || item.sku || "").filter(Boolean).join("; ");
  const needle = query.trim().toLowerCase();
  const shown = rows.filter((row) =>
    (!status || (RFQ_STATUS_GROUPS[status] ? RFQ_STATUS_GROUPS[status].includes(String(row.status || "")) : row.status === status))
    && (!quotes || (quotes === "complete" ? quotesIn(row) : !quotesIn(row)))
    && (!due || dueSoon(row))
    && (!needle || [row.number, row.id, row.title, row.itemName, row.sku, row.category, row.prNumber, ...(row.items || []).flatMap((item) => [item.sku, item.itemName])].some((value) => String(value || "").toLowerCase().includes(needle))),
  );
  const paged = usePagedRows(shown, PAGE_SIZE, [status, quotes, due, needle].join("|"));
  // Every RFQ the filters match, worded as the list shows it (design audit U-14).
  const exportRfqs = () => exportRowsToCsv("rfqs-export.csv", shown.map((row) => ({
    [tr("rfq")]: row.number || row.id,
    [tr("subject")]: row.title || "",
    [tr("exportItem")]: itemNamesOf(row),
    [tr("exportCategory")]: row.category || "",
    [tr("quantity")]: row.items ? "" : row.quantity ?? "",
    [tr("exportUnit")]: row.items ? "" : row.unit || "",
    [tr("responses")]: `${row.respondedSupplierCount ?? 0} / ${row.supplierCount ?? 0}`,
    [tr("due")]: row.dueDate ? String(row.dueDate).slice(0, 10) : "",
    [tr("status")]: statusLabel(row.status),
  })), timezone);
  const reset = () => {
    setQuery("");
    setSearchParams({}, { replace: true });
  };
  const value = (count: number) => state === "loaded" ? String(count) : "—";
  if (state === "loaded" && !rows.length) return (
    <div data-testid="procurement-rfq-list">
      <NothingYet title={tr("empty")} detail={tr(canCreateRfq ? "emptyDetail" : "emptyDetailReadOnly")} testId="rfq-list-empty">
        {canCreateRfq && <PrimaryButton onClick={() => setNewRfqOpen(true)} testId="rfq-new">{tr("newRfq")}</PrimaryButton>}
      </NothingYet>
      {newRfqOpen && <NewRfqDialog onClose={() => setNewRfqOpen(false)} />}
    </div>
  );

  return (
    <div className="space-y-5" data-testid="procurement-rfq-list">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <ActionableMetricCard label={tr("open")} value={value(rows.filter(isOpen).length)} description={tr("openNote")} to="/app/procurement/rfq?status=active" icon={FileSearch} color={A.blue} />
        {/* Open RFQs take quotes as well; the first recorded quote moves one to collecting_quotes (design audit L1-32). */}
        <ActionableMetricCard label={tr("collecting")} value={value(rows.filter((row) => row.status === "open" || row.status === "collecting_quotes").length)} description={tr("collectingNote")} to="/app/procurement/rfq?status=taking_quotes" icon={Inbox} color={A.blue} />
        <ActionableMetricCard label={tr("complete")} value={value(rows.filter((row) => isOpen(row) && quotesIn(row)).length)} description={tr("completeNote")} to="/app/procurement/rfq?status=active&quotes=complete" icon={MessageSquareQuote} color={A.orange} />
        <ActionableMetricCard label={tr("dueSoon")} value={value(rows.filter(dueSoon).length)} description={tr("dueSoonNote")} to="/app/procurement/rfq?due=7" icon={CalendarClock} color={A.orange} />
      </div>

      <ListSearchCard
        title={tr("searchTitle")}
        subtitle={tr("searchSubtitle")}
        activeFilters={[status, quotes, due].filter(Boolean).length}
        actions={<>
          <ResetButton onClick={reset} />
          <RefreshButton onClick={() => void load()} />
          <ExportButton onClick={() => void exportRfqs()} />
          {canCreateRfq && <PrimaryButton onClick={() => setNewRfqOpen(true)} testId="rfq-new">{tr("newRfq")}</PrimaryButton>}
        </>}
      >
        <Field label={tr("search")}>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr("searchPlaceholder")} style={inputStyle} />
        </Field>
        <Field label={tr("status")}>
          <select value={status} onChange={(event) => setParam("status", event.target.value)} style={inputStyle}>
            <option value="">{tr("allStatuses")}</option>
            <option value="active">{tr("open")}</option>
            <option value="taking_quotes">{tr("takingQuotes")}</option>
            {Object.keys(RFQ_STATUS_LABELS).map((code) => <option key={code} value={code}>{statusLabel(code)}</option>)}
          </select>
        </Field>
        <Field label={tr("quotes")}>
          <select value={quotes} onChange={(event) => setParam("quotes", event.target.value)} style={inputStyle}>
            <option value="">{tr("anyQuotes")}</option>
            <option value="complete">{tr("quotesComplete")}</option>
            <option value="waiting">{tr("quotesWaiting")}</option>
          </select>
        </Field>
        <Field label={tr("due")}>
          <select value={due} onChange={(event) => setParam("due", event.target.value)} style={inputStyle}>
            <option value="">{tr("anyDue")}</option>
            <option value="7">{tr("dueSoon")}</option>
          </select>
        </Field>
      </ListSearchCard>

      <ListCard title={tr("listTitle")} total={state === "loaded" ? shown.length : undefined} all={state === "loaded" ? rows.length : undefined} shown={paged.pageRows.length}>
        <div className={tableScrollClass}>
          <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
            <thead>
              <tr style={listHeadRowStyle}>
                <th className={thClass} style={{ color: A.gray1 }}>{tr("rfq")}</th>
                <th className={`${thClass} w-full`} style={{ color: A.gray1 }}>{tr("subject")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{tr("quotes")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{tr("due")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{tr("status")}</th>
              </tr>
            </thead>
            <tbody>
              {state === "loading" && <ListStateRow colSpan={5} state="loading" />}
              {state === "error" && <ListStateRow colSpan={5} state="error" title={tr("loadFailed")} onRetry={() => void load()} />}
              {state === "loaded" && shown.length === 0 && <ListStateRow colSpan={5} state="empty" title={tr("noMatch")} />}
              {state === "loaded" && paged.pageRows.map((row, index) => {
                const responded = row.respondedSupplierCount ?? 0;
                return (
                  <tr key={row.id} className={listRowClass} style={listRowStyle(index, paged.pageRows.length)}>
                    <td className={tdIdClass}>
                      <Link
                        className={`${tableLinkClass} text-blue-600`}
                        to={`/app/procurement/rfq/${encodeURIComponent(row.id || "")}`}
                        data-testid={`rfq-id-link-${row.id}`}
                      >
                        {row.number || row.id}
                      </Link>
                      {row.linkedPr && <div className="text-[11px] font-normal" style={{ color: A.sub }}>{tr("fromRequest")} <EntityLink kind="purchase_request" id={row.linkedPr} number={row.prNumber} className="text-[11px] font-medium" /></div>}
                    </td>
                    {/* The quantity asked for, then the item when the subject does not name it. */}
                    <td className={`${tdNameClass} w-full max-w-0`}>
                      <RecordCell title={[row.title, itemNamesOf(row), row.category].filter(Boolean).join(" · ")} under={row.items ? [tr("severalItems").replace("{count}", String(row.items.length)), row.category] : [quantityOf(row), row.itemName && !String(row.title || "").includes(row.itemName) ? row.itemName : "", row.category]}>{row.title || "—"}</RecordCell>
                    </td>
                    <td className={tdNowrapClass}>
                      <StatusChip label={`${responded} / ${row.supplierCount ?? 0}`} tone={quotesIn(row) ? "success" : responded > 0 ? "info" : "neutral"} />
                      {responded > 0 && <div className="mt-0.5"><Link to={`/app/procurement/rfq/${encodeURIComponent(row.id || "")}/comparison`} className="text-xs font-medium text-blue-600 hover:underline">{tr("compare")}</Link></div>}
                    </td>
                    <td className={tdNowrapClass} style={{ color: overdue(row) ? STATUS_TONE_COLORS.danger.color : A.sub }}>{row.dueDate ? formatCalendarDay(row.dueDate, locale) : "—"}{daysLeft(row) && <div className="text-[11px]" data-testid="rfq-days-left">{daysLeft(row)}</div>}</td>
                    <td className={tdNowrapClass}><StatusChip label={statusLabel(row.status)} tone={statusToneOf(row.status)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {state === "loaded" && <ListPager page={paged.page} pageSize={PAGE_SIZE} total={shown.length} onPage={paged.setPage} testId="rfq-list-pager" />}
      </ListCard>
      {newRfqOpen && <NewRfqDialog onClose={() => setNewRfqOpen(false)} />}
    </div>
  );
}
