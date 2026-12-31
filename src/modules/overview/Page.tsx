import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { CheckCircle2, ChevronDown, Circle, RefreshCw } from "lucide-react";
import { A, Card } from "../../components/ui";
import { LoadingRows, RecordCell, StatusChip, listHeadRowStyle, listRowClass, listRowStyle, statusToneOf } from "../../components/ui/listLayout";
import { listTableCardsRef, tableBodyTextClass, tdIdClass, tdNameClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import AiSuggestionsPage from "./AiSuggestionsPage";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";
import { useDocumentNumbers } from "../../lib/documentNumbers";
import { formatDateTimeInTimeZone, formatLocaleAmount, formatQuantity, instantDayInTimeZone } from "../../lib/format";
import { unitLabel } from "../../i18n/unitLabels";
import { documentStatusLabel } from "../../i18n/statusLabels";
import { reorderListText } from "../inventory/reorderListCopy";
import { REORDER_POINT_SAVED_EVENT } from "../inventory/reorderPointSaved";
import { ORDER_CHANGED_EVENT, RFQ_CHANGED_EVENT, WORK_CHANGED_EVENT } from "../purchasing/orderChanged";
import { useTodayCopy, type TodayCopyKey } from "./todayCopy";
import { groupsByKind, reorderRequestHref, type ReorderRequest, todayKindCount, todayLinkTarget, todayRowKey, todayRows, todayTileCounts } from "./todayRows";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { DecisionCard, SetAsideList, decisionButtonClass, decisionRowProps, type DecisionShared, type TodayDecisions } from "./DecisionCards";
import { useTodayRowFormat } from "./todayRowFormat";

// Today: the work that needs doing, from the rules the rest of the app uses
// (GET /api/home/overview, server/domain/today-work.mjs), in one list by kind,
// earliest date first (owner 12/30: "keep only Today's work"), a row with a
// prepared next step holding it (DecisionCards.tsx); the first-day checklist
// while any setup step is open; and the documents changed most recently.
// Every row links to its record.

type Navigate = (moduleId: string, focus?: { entityType: string; entityId: string } | null, options?: any) => void;
type WorkKind =
  | "purchase_order_overdue" | "purchase_order_due" | "reorder_now" | "bill_exception" | "bill_to_approve" | "bill_to_match"
  | "bill_awaiting_receipt" | "customer_invoice_to_issue" | "receivable_overdue" | "payable_overdue" | "sales_order_to_reserve" | "sales_order_to_ship"
  | "purchase_order_to_approve" | "purchase_order_change_to_approve" | "purchase_request_to_approve" | "purchase_request_to_convert" | "draft_purchase_order"
  | "rfq_to_order" | "rfq_to_award" | "rfq_without_quotes" | "rfq_to_open"
  | "contract_notice_due" | "contract_ending" | "contract_past_end";
// The list that has every row of a kind, for the ones past those listed here.
const KIND_LISTS: Record<WorkKind, string> = {
  purchase_order_overdue: "/app/procurement/orders?overdue=true", purchase_order_due: "/app/procurement/orders?status=open", purchase_order_to_approve: "/app/procurement/orders?status=pending_approval",
  purchase_order_change_to_approve: "/app/procurement/orders", draft_purchase_order: "/app/procurement/orders?status=draft", reorder_now: "/app/inventory/reorder",
  bill_exception: "/app/procurement/bills?status=exception", bill_to_approve: "/app/procurement/bills?status=matched", bill_to_match: "/app/procurement/bills?status=submitted", bill_awaiting_receipt: "/app/procurement/bills",
  customer_invoice_to_issue: "/app/sales/invoices?status=approved", receivable_overdue: "/app/finance/receivables?status=overdue", payable_overdue: "/app/finance/payables?status=overdue",
  sales_order_to_reserve: "/app/sales/orders?status=unshipped", sales_order_to_ship: "/app/sales/orders?status=unshipped",
  purchase_request_to_approve: "/app/procurement/requests?status=submitted", purchase_request_to_convert: "/app/procurement/requests?status=approved",
  rfq_to_order: "/app/procurement/rfq?status=collecting_quotes", rfq_to_award: "/app/procurement/rfq?status=collecting_quotes", rfq_without_quotes: "/app/procurement/rfq?status=open", rfq_to_open: "/app/procurement/rfq?status=draft",
  contract_notice_due: "/app/contracts", contract_ending: "/app/contracts", contract_past_end: "/app/contracts",
};
type WorkItem = {
  id: string;
  kind: WorkKind;
  entityType: string;
  recordId: string;
  label: string;
  name: string | null;
  href: string;
  actionHref: string | null;
  date: string | null;
  dateKind: "due" | "order_by" | "invoice" | "promised" | "required" | "notice_by" | "ends" | "terminates" | "ended";
  overdueDays: number;
  detail: Record<string, any>;
};
type DocumentRow = { type: string; id: string; number: string; status: string; partner: string | null; amount: number | null; currency: string; updatedAt: string; canonicalRoute: string };
// note: what a step still needs although it reads done or not started
// (no item linked to a supplier; opening stock imported, not posted).
type SetupStepNote = { id: "no_item_suppliers" | "opening_stock_to_post"; count?: number; href: string | null };
type SetupStep = { note?: SetupStepNote; id: "items" | "suppliers" | "customers" | "opening_stock" | "teammates"; count: number; done: boolean; href: string | null; blocked: "permission" | "unavailable" | null };
type HomeOverview = {
  today: string;
  workItems: WorkItem[];
  workTotal: number;
  workByKind?: Record<string, number>;
  workOverdueByKind?: Record<string, number>;
  overdue: number;
  todayChanges: number;
  recentDocuments: DocumentRow[];
  firstRun: { steps: SetupStep[]; done: number; total: number } | null;
  // The rows FlowChain prepared a next step for, and those set aside
  // (DecisionCards.tsx); without a database, { available: false }.
  decisions?: TodayDecisions;
  hidden: string[];
  limitations: string[];
  generatedAt: string;
};

// An opened kind lists its first ten rows; "Show all" opens the rest.
const GROUP_ROWS = 10;

// One request for the overview at a time. Opening Today from the menu
// (/app/overview) draws the page, then the redirect to /app/overview/risks
// draws it again: the second waits for the answer the first asked for
// instead of asking again (two at once made each take twice as long).
let overviewRequest: Promise<HomeOverview> | null = null;
// After a change (afterChange) an answer already on its way may not hold it,
// so Today reads once more when that one is in; several changes share the
// second read.
function requestOverview(afterChange = false): Promise<HomeOverview> {
  if (afterChange && overviewRequest) return overviewRequest.then(() => requestOverview(), () => requestOverview());
  if (!overviewRequest) overviewRequest = apiJson<HomeOverview>("/api/home/overview").finally(() => { overviewRequest = null; });
  return overviewRequest;
}
const HIDDEN_KEYS: Record<string, TodayCopyKey> = {
  purchasing: "hiddenPurchasing",
  inventory: "hiddenInventory",
  bills: "hiddenBills",
  sales_orders: "hiddenSalesOrders",
  customer_invoices: "hiddenCustomerInvoices",
  receivables: "hiddenReceivables",
  payables: "hiddenPayables",
  contracts: "hiddenContracts",
};
const SOURCE_KEYS: Record<string, TodayCopyKey> = {
  reorder_list: "sourceReorder",
  customer_invoices: "sourceCustomerInvoices",
  receivables: "sourceReceivables",
  payables: "sourcePayables",
  purchase_orders: "sourcePurchaseOrders",
  setup_counts: "sourceSetup",
  database: "sourceDatabase",
  contracts: "sourceContracts",
  rfq_awards: "sourceRfqAwards",
};
const LINK = "fc-entity-link font-semibold text-blue-600 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
// A text link or button at least 36 px tall on a phone, for a finger.
const PHONE_TAP = "max-sm:inline-flex max-sm:min-h-9 max-sm:items-center";
// An approved supplier invoice still to pay, or an issued customer invoice
// still to be paid, is in progress (blue); the shared tones do not know the
// codes.
const documentTone = (status: string) => statusToneOf(status);

// The value of a Today tile, at the KPI size of the list pages' cards from a
// tablet up and a step smaller three to a row on a phone.
const TILE_VALUE = "relative text-[15px] font-semibold leading-6 tabular-nums";

export default function OverviewPanel({ initialView = "" }: { initialView?: string; onNavigate: Navigate; onOpenAi: () => void }) {
  if (initialView === "ai") return <AiSuggestionsPage />;
  return <RuntimeHomepage />;
}

function RuntimeHomepage() {
  const { locale, timezone } = useI18n();
  const t = useTodayCopy();
  const [overview, setOverview] = useState<HomeOverview | null>(null);
  const [state, setState] = useState<"loading" | "loaded" | "error">("loading");
  const [filter, setFilter] = useState<"all" | "overdue">("all");
  // Today's work is one line per kind. Where it is narrow, any of them opens
  // under its line; on a wide page the chosen one's rows stand beside the
  // list, and nothing else moves. fullKinds show every row rather than the
  // first GROUP_ROWS.
  const [openKinds, setOpenKinds] = useState<Partial<Record<WorkKind, boolean>>>({});
  const [chosen, setChosen] = useState<WorkKind | null>(null);
  const [fullKinds, setFullKinds] = useState<Partial<Record<WorkKind, boolean>>>({});
  // A kind once opened stays in the page, with what was opened or typed in it.
  const seenKinds = useRef(new Set<WorkKind>());
  // A link may name a kind of work or one of its rows (a late order's page
  // does): it opens there, once.
  const { hash } = useLocation();
  const target = todayLinkTarget(hash);
  const landed = useRef("");
  useEffect(() => {
    if (state !== "loaded" || !target || landed.current === hash) return;
    landed.current = hash;
    const kind = target.kind as WorkKind;
    setFilter("all");
    setChosen(kind);
    setOpenKinds((open) => ({ ...open, [kind]: true }));
    if (target.key && todayRows<WorkItem>(overview).filter((item) => item.kind === kind).slice(GROUP_ROWS).some((item) => todayRowKey(item) === target.key)) setFullKinds((full) => ({ ...full, [kind]: true }));
    // Once its rows have opened (.fc-fold).
    window.setTimeout(() => {
      const row = target.key ? document.querySelector(`[data-row="${CSS.escape(target.key)}"]`) : null;
      (row || document.querySelector(`[data-testid="today-work-group"][data-kind="${CSS.escape(kind)}"] button`))?.scrollIntoView({ block: "center" });
    }, 260);
  }, [state, hash]);
  // Wide enough for the kinds and the chosen one's rows side by side (56rem).
  const frame = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    if (!frame.current) return;
    const read = () => setWide((frame.current?.clientWidth || 0) >= 896);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(frame.current);
    return () => watch.disconnect();
  }, [state === "error"]);
  const mounted = useRef(true);
  // After a decision Today reloads quietly, so the rows do not flash.
  const load = async (quiet = false) => {
    if (!quiet) setState("loading");
    try {
      const next = await requestOverview(quiet);
      if (!mounted.current) return;
      setOverview(next);
      setState("loaded");
    } catch {
      // A quiet reload that fails leaves the rows as they were.
      if (!mounted.current || quiet) return;
      setOverview(null);
      setState("error");
    }
  };
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, []);
  // A step taken in the assistant beside the page shows here too; several in
  // a row (approve all) read once.
  useEffect(() => {
    let timer = 0;
    const reread = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void load(true), 400); };
    const events = [WORK_CHANGED_EVENT, ORDER_CHANGED_EVENT, RFQ_CHANGED_EVENT, REORDER_POINT_SAVED_EVENT];
    for (const name of events) window.addEventListener(name, reread);
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, reread);
    };
  }, []);
  const decisions = overview?.decisions?.available ? overview.decisions : null;
  const waiting = decisions?.waiting || [];
  const setAside = decisions?.setAside || [];
  // A work item labelled with a purchase request's, RFQ's or order's id shows its document number.
  const labelled = [...(overview?.workItems || []), ...waiting.map((entry) => entry.row as WorkItem), ...setAside.map((entry) => entry.row as WorkItem)];
  const shownNumber = useDocumentNumbers(labelled.filter((item) => item.label === item.recordId).map((item) => [item.entityType, item.recordId] as const));
  const labelOf = (item: WorkItem) => item.label === item.recordId ? shownNumber(item.entityType, item.recordId) || item.label : item.label;
  // A row's date and its colours, as the assistant's decision cards show them too.
  const { day, dateText, tone } = useTodayRowFormat(overview?.today || "");

  if (state === "error") {
    return (
      <Card className="p-12 text-center">
        <h2 className="text-lg font-semibold">{t("loadFailed")}</h2>
        <button onClick={() => load()} className="mt-3 inline-flex items-center gap-1 text-sm text-blue-600"><RefreshCw size={14} />{t("retry")}</button>
      </Card>
    );
  }

  const today = overview?.today || "";
  // Every row but those set aside, the ones with a prepared next step among
  // them. Both tiles count these rows (todayTileCounts), so the kinds add up
  // to the tile.
  const asideKeys = (rows: typeof setAside) => new Set(rows.map((entry) => todayRowKey(entry.row)));
  const prepared = new Map(waiting.map((entry) => [todayRowKey(entry.row), entry]));
  const items = todayRows<WorkItem>(overview);
  const { work: workTotal, overdue: overdueTotal } = todayTileCounts(overview);
  const shown = filter === "overdue" ? items.filter((item) => item.overdueDays > 0) : items;
  // One line per kind, in the order of each kind's earliest row.
  const groups = groupsByKind(shown);
  // Every one of a kind, also those past the rows that were sent.
  const kindTotal = (kind: WorkKind, rows: WorkItem[]) => (filter === "all"
    ? todayKindCount(overview, kind, rows.length, asideKeys(setAside))
    : todayKindCount({ workByKind: overview?.workOverdueByKind }, kind, rows.length, asideKeys(setAside.filter((entry) => entry.row.overdueDays > 0))));
  // With one kind there is nothing to choose: it is open from the start.
  const side = wide && groups.length > 1;
  const beside = side ? groups.find((group) => group.kind === chosen) || groups[0] : undefined;
  const isOpen = (kind: WorkKind) => (side ? beside?.kind === kind : openKinds[kind] ?? groups.length === 1);
  const toggleKind = (kind: WorkKind) => {
    setChosen(kind);
    setOpenKinds((open) => (side ? { [kind]: true } : { ...open, [kind]: !isOpen(kind) }));
  };
  // Colour only where something is late.
  const dateColor = (item: WorkItem) => (item.overdueDays > 0 ? tone(item).color : A.sub);
  const shared: DecisionShared = {
    canDecide: decisions?.canDecide === true, decideKinds: decisions?.canDecideKinds ?? null, today, day, dateText, tone,
    kindLabel: (row) => t(`kind_${row.kind}` as TodayCopyKey), labelOf: (row) => labelOf(row as WorkItem), onChanged: () => { void load(true); },
  };
  const recent = overview?.recentDocuments || [];
  // A unit reads in the interface language (unitLabel): "35 pcs" in English.
  const quantity = (value: unknown, unit?: string | null) => `${formatQuantity(value as number)}${unit ? ` ${unitLabel(unit, t.language, Number(value))}` : ""}`;
  // Amounts use the document currency; a hidden amount (null) is never shown as 0.
  const money = (value: unknown, currency?: string | null) => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? "—" : formatLocaleAmount(Number(value), currency, locale, { maximumFractionDigits: 2 });
  // A reorder row opens the purchase request the reorder list's "Create
  // purchase request" opens for the item, with the same reason.
  const reorderHref = (item: WorkItem) => {
    const request = item.detail?.purchaseRequest as ReorderRequest | null | undefined;
    if (!request?.itemId) return null;
    const reason = reorderListText(t.language, "reason", { position: quantity(item.detail.position, item.detail.unit), reorderPoint: quantity(item.detail.reorderPoint, item.detail.unit), date: item.date || "" });
    return reorderRequestHref(request, reason, item.detail.shortfall);
  };

  const reasons = (item: WorkItem): string[] => {
    const d = item.detail || {};
    const supplier = item.name ? t.partner("supplier", item.name) : null;
    const customer = item.name ? t.partner("customer", item.name) : null;
    const amount = d.amount === null || d.amount === undefined ? null : t("amount", { amount: money(d.amount, d.currency) });
    const lines: Array<string | null> = (() => {
      switch (item.kind) {
        case "purchase_order_overdue":
        case "purchase_order_due":
          return [
            d.remaining !== null && d.remaining !== undefined ? t("stillToReceive", { qty: quantity(d.remaining, d.unit) }) : t.count("linesToReceive", Number(d.openLines) || 0),
            d.received > 0 && d.ordered !== null && d.ordered !== undefined ? t("receivedOf", { received: formatQuantity(d.received), ordered: quantity(d.ordered, d.unit) }) : null,
            d.notIssued ? t("notIssued") : null,
            supplier,
          ];
        case "reorder_now":
          return [
            item.name,
            t("position", { position: quantity(d.position, d.unit), reorderPoint: quantity(d.reorderPoint, d.unit) }),
            d.stockSignal === "stock_below_safety" ? t("belowSafety") : d.stockSignal === "stock_shortage" ? t("shortage") : null,
          ];
        case "bill_awaiting_receipt": return [t("billAwaitingReceipt"), amount, supplier];
        case "bill_to_match": return [t("billToMatch"), amount, supplier];
        case "bill_to_approve": return [t("billToApprove"), item.overdueDays > 0 ? t.count("pastDue", item.overdueDays) : null, amount, supplier];
        case "bill_exception": return [t("billException"), item.overdueDays > 0 ? t.count("pastDue", item.overdueDays) : null, amount, supplier];
        case "customer_invoice_to_issue": return [t("issueToCustomer"), amount, customer];
        case "receivable_overdue": return [d.outstanding === null || d.outstanding === undefined ? t("owedHidden") : t("owed", { amount: money(d.outstanding, d.currency) }), d.disputed ? t("disputed") : null, customer];
        case "payable_overdue": return [d.outstanding === null || d.outstanding === undefined ? t("owedHidden") : t("owed", { amount: money(d.outstanding, d.currency) }), d.held ? t("paymentHeld") : null, supplier];
        case "sales_order_to_reserve": return [d.quantity === null || d.quantity === undefined ? t.count("linesToReserve", Number(d.lines) || 0) : t("toReserve", { qty: quantity(d.quantity, d.unit) }), customer];
        case "sales_order_to_ship": return [d.quantity === null || d.quantity === undefined ? t.count("linesToShip", Number(d.lines) || 0) : t("toShip", { qty: quantity(d.quantity, d.unit) }), customer];
        case "purchase_order_to_approve":
        case "purchase_order_change_to_approve": return [t("awaitingApproval"), supplier];
        case "purchase_request_to_approve": return [amount === null ? null : t("requestAmount", { amount: money(d.amount, d.currency) })];
        case "purchase_request_to_convert": return [t("requestConvert")];
        case "draft_purchase_order": return [supplier];
        case "rfq_to_order": return [d.title, item.name ? t("rfqAwardedTo", { name: item.name }) : null];
        case "rfq_to_award": return [d.title, t.count("rfqQuotesIn", Number(d.quoted) || 0)];
        case "rfq_without_quotes": return [d.title, d.waiting > 0 ? t.count("rfqNoReply", Number(d.waiting)) : t(d.quoted > 0 ? "rfqQuoteDraft" : "rfqNobodyLeft")];
        case "rfq_to_open": return [d.title, t("rfqNotAsked")];
        case "contract_notice_due": return [d.title, supplier, d.endDate ? t("renewsUnlessNotice", { date: day(d.endDate) }) : null];
        // A termination recorded from a day still to come ends it then; no renewal applies.
        case "contract_ending": return [d.title, supplier, d.terminatesOn ? t("terminationRecorded") : d.renewal === "by_agreement" ? t("renewByAgreement") : null];
        case "contract_past_end": return [d.title, supplier, d.renewal === "automatic" ? t("recordNewEnd") : t("recordOutcome")];
        default: return [];
      }
    })();
    return lines.filter((line): line is string => Boolean(line));
  };

  const notes: ReactNode[] = [];
  if (overview?.hidden?.length) notes.push(t("hiddenNote", { kinds: overview.hidden.map((code) => (HIDDEN_KEYS[code] ? t(HIDDEN_KEYS[code]) : code)).join(", ") }));
  if (overview?.limitations?.includes("reorder_not_checked_for_warehouse_scope")) notes.push(t("reorderScope"));
  const unavailable = (overview?.limitations || []).filter((code) => code.startsWith("today_source_unavailable:")).map((code) => code.slice("today_source_unavailable:".length));
  if (overview?.limitations?.includes("today_database_sources_unavailable")) unavailable.push("database");
  if (unavailable.length) notes.push(t("notChecked", { sources: [...new Set(unavailable)].map((code) => (SOURCE_KEYS[code] ? t(SOURCE_KEYS[code]) : code)).join(", ") }));
  const truncated = (overview?.limitations || []).filter((code) => /^truncated:(customer_invoices|receivables|payables|contracts)$/.test(code));
  if (truncated.length) notes.push(t("truncated", { subjects: truncated.map((code) => t(code.endsWith("contracts") ? "sourceContracts" : code.endsWith("payables") ? "sourcePayables" : code.endsWith("receivables") ? "sourceReceivables" : "sourceCustomerInvoices")).join(", ") }));
  if (overview?.limitations?.includes("truncated:invoice_exceptions")) notes.push(t("heldInvoicesTruncated"));

  const tiles = [
    { id: "all" as const, label: t("tileWork"), note: t("tileWorkNote"), value: workTotal },
    { id: "overdue" as const, label: t("tileOverdue"), note: t("tileOverdueNote"), value: overdueTotal },
  ];
  // Under the count of documents changed today: when the last change was, from
  // the newest recent document (the same documents the count reads), never
  // just today's date. With none today it says so, with the last change's day.
  const lastChange = recent[0]?.updatedAt || "";
  const lastChangeDay = instantDayInTimeZone(lastChange, timezone);
  const changesSub = !today
    ? ""
    : (overview?.todayChanges ?? 0) > 0
      ? (lastChange ? t("changesShort", { when: formatDateTimeInTimeZone(lastChange, locale, timezone) }) : "")
      : lastChangeDay && lastChangeDay < today
        ? t("changesNoneLast", { date: day(lastChangeDay) })
        : t("changesNone");

  // Two counts that filter the list under them: the number and its name, with
  // what it counts on hover (owner 12/26). The documents changed today sit
  // with Recent documents (owner 11/13: Today was too full). The chosen one's
  // background slides across, as the tabs above do.
  const tileSwitch = (
    <div className="inline-flex max-w-full rounded-xl border bg-white p-1 max-sm:order-last" style={{ borderColor: A.border }} data-testid="today-tiles">
      <LayoutGroup id="today-tiles">
        {tiles.map((tile) => (
          <button
            key={tile.id}
            type="button"
            aria-pressed={filter === tile.id}
            title={tile.note}
            onClick={() => setFilter(tile.id)}
            className="relative flex min-w-0 items-baseline gap-1.5 rounded-lg px-3.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            style={{ color: filter === tile.id ? A.blue : A.label }}
            data-testid={`today-tile-${tile.id}`}
          >
            {/* "—" until Today has loaded, never a 0 that is not true yet. */}
            {filter === tile.id ? <motion.span layoutId="today-tile-pill" className="fc-subnav-pill" aria-hidden="true" transition={{ type: "spring", stiffness: 520, damping: 42, mass: 0.8 }} /> : null}
            <div className={TILE_VALUE}>{overview ? tile.value : "—"}</div>
            <div className="fc-label relative" style={{ color: filter === tile.id ? A.blue : A.sub }}>{tile.label}</div>
          </button>
        ))}
      </LayoutGroup>
    </div>
  );

  // One row of a kind: with a prepared next step, its line holds it and opens
  // to why; otherwise the whole line opens the record.
  const workRow = (item: WorkItem) => {
    const entry = prepared.get(todayRowKey(item));
    if (entry) return <DecisionCard entry={entry} grouped startOpen={target?.key === todayRowKey(item)} email={decisions?.supplierEmail?.canSend ? decisions.supplierEmail : null} {...shared} />;
    const request = item.kind === "reorder_now" ? reorderHref(item) : null;
    return (
      <div className="@container fc-task-grouped">
        <div className="fc-task-line relative">
          <div className="fc-task-text">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <Link to={item.href} className={`text-[13px] ${LINK} after:absolute after:inset-0`}>{labelOf(item)}</Link>
              <span className="text-xs tabular-nums" style={{ color: dateColor(item) }} data-testid="today-work-date">{dateText(item)}</span>
            </div>
            <div className="text-xs leading-5" style={{ color: A.sub }}>{reasons(item).join(" · ")}</div>
          </div>
          {request ? <div className="fc-task-act relative z-10"><Link to={request} className={decisionButtonClass.primary} data-testid="today-reorder-request">{t("createRequest")}</Link></div> : null}
        </div>
      </div>
    );
  };
  const kindRows = (kind: WorkKind, rows: WorkItem[], total: number) => {
    const listed = fullKinds[kind] ? rows : rows.slice(0, GROUP_ROWS);
    const rest = rows.length - GROUP_ROWS;
    // More than the page was sent: its list page has them all. The reorder
    // list says more of each item than its row here.
    const toList = total > rows.length || kind === "reorder_now";
    return (
      <>
        <ul>
          {/* A row that is settled, or filtered out, closes up and the rows
              below move into its place. */}
          <AnimatePresence initial={false}>
            {listed.map((item, index) => {
              const key = todayRowKey(item);
              const entry = prepared.get(key);
              return (
                <motion.li
                  key={key}
                  className="fc-task overflow-hidden"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1, transition: { duration: 0.22, delay: Math.min(Math.max(0, index - GROUP_ROWS), 10) * 0.02 } }}
                  exit={{ height: 0, opacity: 0, transition: { duration: 0.24 } }}
                  data-row={key}
                  {...(entry ? decisionRowProps(entry) : { "data-testid": "today-work-item", "data-kind": item.kind })}
                >
                  {workRow(item)}
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
        {toList || rest > 0 ? (
          <div className="flex flex-wrap items-baseline gap-x-4 px-3 py-2 text-xs leading-5">
            {rest > 0 ? (
              <button type="button" className={`text-xs font-medium text-blue-600 hover:underline ${PHONE_TAP}`} aria-expanded={Boolean(fullKinds[kind])} onClick={() => setFullKinds((full) => ({ ...full, [kind]: !full[kind] }))} data-testid="today-work-group-all">
                {fullKinds[kind] ? t("showFewer") : total > rows.length ? t("showMore", { n: rest }) : t("showAll", { n: total })}
              </button>
            ) : null}
            {toList ? <Link to={KIND_LISTS[kind]} className={`text-xs ${LINK} ${PHONE_TAP}`} data-testid="today-work-group-list">{t("openList")}</Link> : null}
          </div>
        ) : null}
      </>
    );
  };

  return (
    <div data-testid="runtime-homepage" className="space-y-4">
      {overview?.firstRun ? (
        <Card className="p-5" data-testid="first-run-checklist">
          <h2 className="text-sm font-semibold">{t("setupTitle")}</h2>
          <p className="mt-1 text-xs" style={{ color: A.sub }}>{t("setupNote", { done: overview.firstRun.done, total: overview.firstRun.total })}</p>
          <ol className="mt-3 grid gap-2 md:grid-cols-5">
            {overview.firstRun.steps.map((step, index) => (
              <li key={step.id} data-testid={`first-run-step-${step.id}`} data-done={step.done ? "true" : "false"} className="rounded-md border p-3" style={{ borderColor: A.gray4 }}>
                <div className="flex items-center gap-2 text-sm font-medium">
                  {step.done ? <CheckCircle2 size={16} style={{ color: "#0F766E" }} aria-hidden /> : <Circle size={16} style={{ color: A.gray2 }} aria-hidden />}
                  <span>{index + 1}. {t(`step_${step.id}` as TodayCopyKey)}</span>
                </div>
                <div className="mt-1 text-xs" style={{ color: step.done ? "#0F766E" : A.sub }}>{step.done ? t("stepDone", { n: step.count }) : step.note?.id === "opening_stock_to_post" ? t("stepToPost", { n: step.note.count ?? 0 }) : t("stepOpen")}</div>
                {step.note ? (
                  <div className="mt-1 text-xs" style={{ color: A.orange }} data-testid={`first-run-note-${step.note.id}`}>
                    {t(step.note.id === "no_item_suppliers" ? "noteNoItemSuppliers" : "noteOpeningStockToPost")}
                    {step.note.href ? <>{" "}<Link to={step.note.href} className={LINK}>{t(step.note.id === "no_item_suppliers" ? "noteLinkItems" : "notePost")}</Link></> : null}
                  </div>
                ) : null}
                {/* Drafts waiting to post: the note's link, not Start (which would import again). */}
                {!step.done && step.note?.id !== "opening_stock_to_post" ? (step.href ? <Link to={step.href} className={`mt-2 inline-block text-xs ${LINK}`}>{t("stepStart")}</Link> : <div className="mt-2 text-xs" style={{ color: A.sub }}>{t(step.blocked === "unavailable" ? "stepUnavailable" : "stepAskAdmin")}</div>) : null}
              </li>
            ))}
          </ol>
        </Card>
      ) : null}

      <div className="@container" ref={frame}>
        <Card className="p-2 sm:p-3" data-testid="today-work">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-2 pl-3 pr-1 pt-1">
            <h2 className="text-[15px] font-semibold leading-6">{t("workTitle")}</h2>
            {tileSwitch}
            <button onClick={() => load()} aria-label={t("refresh")} title={t("refresh")} className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-slate-100 max-sm:h-9 max-sm:w-9"><RefreshCw size={15} /></button>
          </div>
          {state === "loading" ? (
            // The kinds, and the chosen one's rows where they stand beside.
            <div className={wide ? "grid grid-cols-3 gap-x-3" : ""}>
              <LoadingRows rows={5} label={t("loading")} />
              {wide ? <div className="col-span-2 border-l pl-3" style={{ borderColor: A.border }}><LoadingRows rows={5} /></div> : null}
            </div>
          ) : shown.length === 0 ? (
            <div className="py-10 text-center text-sm" style={{ color: A.sub }}>
              <p data-testid="today-work-empty">{filter === "overdue" ? t("noOverdueWork") : t("noWork")}</p>
              {filter === "all" ? <div className="mx-auto mt-1 max-w-md text-xs">{t("noWorkHint")}</div> : null}
            </div>
          ) : (
            // One line per kind: its name over its earliest date, and how many.
            // Its rows open under it, or beside the list where it is wide: the
            // same elements in both, so nothing typed in a row is lost when the
            // page changes width.
            <LayoutGroup id="today-kinds">
              <ul
                className={`grid ${side ? "gap-x-3 gap-y-0.5" : `grid-flow-dense gap-x-6 ${groups.length > 1 ? "@xl:grid-cols-2" : ""}`}`}
                style={side ? { gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)", gridTemplateRows: `repeat(${groups.length}, auto) 1fr` } : undefined}
                data-testid="today-work-list"
              >
                {groups.map(({ kind, rows }) => {
                  const open = isOpen(kind);
                  if (open) seenKinds.current.add(kind);
                  const head = rows[0];
                  const total = kindTotal(kind, rows);
                  return (
                    <li key={kind} className={side ? "contents" : `fc-task min-w-0 @xl:first:border-t ${open ? "col-span-full" : ""}`} data-testid="today-work-group" data-kind={kind} data-count={total}>
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => toggleKind(kind)}
                        className={`relative flex min-h-11 w-full min-w-0 items-center gap-3 rounded-[10px] py-1.5 pl-3 pr-2 text-left outline-none transition-colors hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-500 ${side ? "col-start-1" : ""}`}
                        data-testid="today-work-group-toggle"
                      >
                        {side && open ? <motion.span layoutId="today-kind-pill" className="fc-subnav-pill" aria-hidden="true" transition={{ type: "spring", stiffness: 520, damping: 42, mass: 0.8 }} /> : null}
                        <span className="relative min-w-0 flex-1">
                          <span className="block text-sm font-medium leading-5" style={{ color: side && open ? A.blue : A.label }}>{t(`kind_${kind}` as TodayCopyKey)}</span>
                          <span className="block text-xs leading-[18px] tabular-nums" style={{ color: dateColor(head) }}>{dateText(head)}</span>
                        </span>
                        <span className="relative shrink-0 text-[15px] font-semibold leading-6 tabular-nums" style={{ color: side && open ? A.blue : A.label }} title={t("kindAll", { n: total })} data-testid="today-work-group-count">{total}</span>
                        {side ? null : <ChevronDown size={16} aria-hidden className={`shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} style={{ color: A.gray2 }} />}
                      </button>
                      <div className={`fc-fold min-w-0 ${side ? "col-start-2 row-span-full border-l pl-3" : ""}`} style={side ? { borderColor: A.border } : undefined} data-side={side ? "" : undefined} data-open={open ? "" : undefined}>
                        <div>{open || seenKinds.current.has(kind) ? kindRows(kind, rows, total) : null}</div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </LayoutGroup>
          )}
          {state === "loaded" && setAside.length ? <SetAsideList entries={setAside} {...shared} /> : null}
          {state === "loaded" && notes.length ? (
            <div className="mx-3 space-y-1 pb-1 pt-3 text-xs" style={{ color: A.sub }} data-testid="today-work-notes">
              {notes.map((note, index) => <p key={index}>{note}</p>)}
            </div>
          ) : null}
        </Card>
      </div>

      <Card className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b px-5 py-3 sm:px-6">
          <h2 className="min-w-0 text-[15px] font-semibold leading-6">{t("recentTitle")}</h2>
          {/* How many documents changed today, and when the last change was. */}
          <div className="flex flex-wrap items-baseline gap-x-2 text-xs" data-testid="today-changes" title={today ? t("changesNote", { date: day(today) }) : undefined}>
            {/* With none today, only when the last one was. */}
            {(overview?.todayChanges ?? 0) > 0 ? <div className="font-semibold" style={{ color: A.label }}>{t("changesCount", { n: overview?.todayChanges ?? 0 })}</div> : null}
            {changesSub ? <div style={{ color: A.sub }} data-testid="today-changes-note">{changesSub}</div> : null}
          </div>
        </div>
        {state === "loading" ? (
          <LoadingRows rows={3} label={t("loading")} />
        ) : recent.length === 0 ? (
          <div className="py-12 text-center text-sm" style={{ color: A.sub }}><p>{t("recentEmpty")}</p><p className="text-xs">{t("recentEmptyHint")}</p></div>
        ) : (
          // On a phone each document is a card: its number and status on top,
          // the other columns as labelled lines (listTableCardsRef).
          <div className="overflow-x-auto" ref={listTableCardsRef}>
            <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass} sm:[&_tr>:first-child]:!pl-6 sm:[&_tr>:last-child]:!pr-6`} data-testid="recent-documents">
              <thead>
                <tr style={listHeadRowStyle}>
                  <th className={`${thClass} w-[45%]`} style={{ color: A.gray1 }} data-card-title="">{t("colNumber")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("colStatus")}</th>
                  <th className={thRightClass} style={{ color: A.gray1 }}>{t("colAmount")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{t("colUpdated")}</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((row, index) => {
                  const type = t(`type_${row.type}` as TodayCopyKey) || row.type;
                  return (
                    <tr key={`${row.type}-${row.id}`} className={listRowClass} style={listRowStyle(index, recent.length)}>
                      {/* What it is and with whom, under its number. */}
                      <td className={`${tdNameClass} w-[45%] min-w-[156px] max-w-0`}>
                        <RecordCell title={[row.number, type, row.partner].filter(Boolean).join(" · ")} under={[<span key="type" data-testid="recent-document-type">{type}</span>, row.partner]}>
                          <Link to={row.canonicalRoute} className={LINK}>{row.number}</Link>
                        </RecordCell>
                      </td>
                      {/* A customer invoice words "Issued" as the finance pages do, a purchase order as purchasing does (documentStatusLabel). */}
                      <td className={tdNowrapClass}><StatusChip label={documentStatusLabel(row.type, row.status, t.language) ?? t.status(row.status)} tone={documentTone(row.status)} /></td>
                      <td className={tdNumericRightClass}>{money(row.amount, row.currency)}</td>
                      <td className={tdNowrapClass} style={{ color: A.sub }}>{formatDateTimeInTimeZone(row.updatedAt, locale, timezone)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
