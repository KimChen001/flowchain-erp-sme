import { workspaceCopy } from "../../i18n/workspaceCopy";
import { useI18n } from "../../i18n/I18n";
import { salesDemandEnglish } from "./salesDemandCopy";
import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { apiJson } from "../../lib/api-client";
import { formatCalendarDay } from "../../lib/format";
import { unitLabel } from "../../i18n/unitLabels";
import { A, SectionHeader } from "../../components/ui";
import { Reveal } from "../../components/motion/Motion";
import { ReturnList } from "../inventory/returns/ReturnLists";
import { Link, Navigate, useLocation } from "react-router";
import { EntityLink } from "../../components/business/EntityLink";
import { ListCard, ListStateBlock, NothingYet, listButtonClass } from "../../components/ui/listLayout";
import { ListPager } from "../procurement/listPaging";
import OutboundWorkbench from "./OutboundWorkbench";
import { coverParts, needsOrdering, type OrderCover } from "./shortageCover";

const LOAD_ERROR = "当前未读取到销售订单记录，请检查工作区数据或刷新后重试。";

type SalesOrder = {
  salesOrderId: string;
  // The order's document number (SO-YYYYMM-NNNN), shown in place of its id.
  orderNumber?: string;
  customerName: string;
  customerTier: string;
  itemId: string;
  sku: string;
  itemName: string;
  orderedQty: number;
  reservedQty: number;
  fulfilledQty: number;
  shortageQty: number;
  promisedDate: string;
  // The status code (fulfilled, ready_to_ship…) and the read API's Chinese label for it.
  status?: string;
  statusLabel: string;
  priority: string;
  deliveryRiskLevel: "blocked" | "high" | "medium" | "low";
  deliveryRiskLabel: string;
  deliveryRiskReason: string;
  linkedInventory?: { availableQuantity?: number; safetyStock?: number; status?: string } | null;
  // number: the order's document number (shown in place of its id).
  linkedPurchaseOrders: Array<{ id: string; number?: string; supplierName?: string; status?: string; expectedDate?: string }>;
  linkedSuppliers: Array<{ id: string; name: string; risk?: string; status?: string }>;
  linkedReceivingDocs: Array<{ id: string; status?: string; poId?: string }>;
  linkedExceptionCases: string[];
  evidence: Array<{ type: string; id: string; label: string; summary?: string; status?: string }>;
  dataLimitations: string[];
  // The order's lines with their own quantities (db-sales-order-read-repository.mjs).
  lines?: Array<{
    id?: string;
    itemId?: string;
    sku?: string;
    itemName?: string;
    orderedQuantity?: number;
    reservedQuantity?: number;
    fulfilledQuantity?: number;
    unit?: string | null;
  }>;
};
type SalesOrderLine = NonNullable<SalesOrder["lines"]>[number];

// What a line still needs: ordered less reserved and shipped (the server's
// shortage, line by line, so lines of different SKUs are never added up).
const lineShort = (line: SalesOrderLine) =>
  Math.max(0, Number(line.orderedQuantity || 0) - Number(line.reservedQuantity || 0) - Number(line.fulfilledQuantity || 0));
// The lines a risk row lists: the short ones (all of them when none is short),
// at most three; the order page has the rest.
const RISK_LINES = 3;
function riskLines(order: SalesOrder) {
  const lines = order.lines || [];
  const short = lines.filter((line) => lineShort(line) > 0);
  const shown = short.length ? short : lines;
  return { shown: shown.slice(0, RISK_LINES), more: Math.max(0, lines.length - Math.min(shown.length, RISK_LINES)), short: short.length, of: lines.length };
}

type SalesDemandPageProps = {
  initialView?: string;
};

const riskColor: Record<string, string> = {
  blocked: A.red,
  high: A.red,
  medium: A.orange,
  low: A.green,
};

const RISK_PAGE_SIZE = 25;

// The risk reason by level, in plain words; another reason is shown as sent.
function riskReason(order: SalesOrder, say: (english: string, chinese: string) => string, copy: (label: string) => string) {
  if (order.deliveryRiskLevel === "blocked") return say("The order is on hold.", "订单已暂停。");
  if (order.deliveryRiskLevel === "high") return say("Part of the order is not yet reserved or shipped.", "订单有部分数量尚未预留或发货。");
  return copy(order.deliveryRiskReason);
}

// Display copy in the interface language: the page's own map first, then the
// workspace dictionary. Server labels (status, risk, tier) are translated here,
// when shown; the values the server sends are never changed. New copy is
// written in English with its Chinese translation through say().
function useSalesCopy() {
  const { language } = useI18n();
  return useMemo(() => {
    const english = language === "en-US";
    const copy = (label: string) => (english ? salesDemandEnglish[label] || workspaceCopy(label, language) : workspaceCopy(label, language));
    const say = (englishText: string, chineseText: string) => (english ? englishText : chineseText);
    // The read API names a customer without a recorded name "未命名客户";
    // recorded names are shown as stored.
    const customerLabel = (order: SalesOrder) => (order.customerName === "未命名客户" ? copy("未命名客户") : order.customerName);
    // An order with several lines is named after its first item; the read API
    // writes that name in Chinese, so the English one is built from the lines.
    const itemParts = (order: SalesOrder) => {
      const lines = order.lines || [];
      if (lines.length < 2) return { name: order.itemName, more: "" };
      return {
        name: lines[0].itemName?.trim() || lines[0].sku?.trim() || order.sku,
        more: say(` and ${lines.length - 1} more`, ` 等 ${lines.length} 个物料`),
      };
    };
    const itemLabel = (order: SalesOrder) => {
      const { name, more } = itemParts(order);
      return `${name}${more}`;
    };
    return { copy, say, customerLabel, itemLabel, itemParts };
  }, [language]);
}

// An order is named by its document number; its stored id is never shown.
const orderNumberOf = (order: Pick<SalesOrder, "orderNumber" | "salesOrderId">) => order.orderNumber || order.salesOrderId;

// Quantities follow the workspace number locale.
function useQty() {
  const { formatNumber } = useI18n();
  return (value: number) => formatNumber(Number(value || 0));
}

// One page of the orders the filters select, read from the server: `total`
// counts every matching order in the workspace, not only the page.
function useOrderPage(filters: Record<string, string>, page: number, pageSize: number, enabled: boolean) {
  const query = useMemo(() => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value);
    params.set("offset", String((page - 1) * pageSize));
    params.set("limit", String(pageSize));
    return params.toString();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(filters), page, pageSize]);
  const [state, setState] = useState<{ orders: SalesOrder[]; total: number; loading: boolean; error: string }>({ orders: [], total: 0, loading: true, error: "" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setState((current) => ({ ...current, loading: true, error: "" }));
    apiJson<{ orders?: SalesOrder[]; total?: number }>(`/api/sales-demand/orders?${query}`)
      .then((payload) => {
        if (!alive) return;
        // A server without paging returns its whole list and no total; the
        // page is then cut from that list.
        const rows = payload.orders || [];
        const offset = (page - 1) * pageSize;
        const orders = rows.length > pageSize ? rows.slice(offset, offset + pageSize) : rows;
        setState({ orders, total: typeof payload.total === "number" ? payload.total : rows.length, loading: false, error: "" });
      })
      .catch(() => { if (alive) setState({ orders: [], total: 0, loading: false, error: LOAD_ERROR }); });
    return () => { alive = false; };
  }, [query, enabled, attempt, pageSize]);
  return { ...state, pages: Math.max(1, Math.ceil(state.total / pageSize)), retry: () => setAttempt((value) => value + 1) };
}

export default function SalesDemandPage({ initialView }: SalesDemandPageProps) {
  const location = useLocation();
  if (location.pathname === "/app/sales/orders" || location.pathname === "/app/sales/orders/new" || /^\/app\/sales\/orders\/[^/]+$/.test(location.pathname) || /^\/app\/sales\/shipments(\/[^/]+)?$/.test(location.pathname)) return <OutboundWorkbench />;
  if (initialView === "returns-new") return <Navigate to="/app/inventory/returns/requests/new?type=customer_return" replace />;
  if (initialView === "returns") return <ReturnList kind="requests" only="customer_return" />;
  // The order list is the sales order workbench list, read a page at a time.
  return initialView === "risks" ? <RiskView /> : <OutboundWorkbench />;
}

// One order at risk: a line with what is short and when it was promised, which
// opens in place to the lines that are short and where to go from here.
function RiskOrder({ order, open, onToggle }: { order: SalesOrder; open: boolean; onToggle: () => void }) {
  const { copy, say, customerLabel, itemLabel } = useSalesCopy();
  const { locale, language } = useI18n();
  const qty = useQty();
  // Each line with its own SKU and quantities: lines of different SKUs are
  // never added up. An order read without its lines keeps its own figures.
  const { shown, more, short, of } = riskLines(order);
  const color = riskColor[order.deliveryRiskLevel] || A.gray1;
  const small = "text-[12px] leading-[18px]";
  const figures = (ordered: number, reserved: number, fulfilled: number) => say(`${qty(ordered)} ordered · ${qty(reserved)} reserved · ${qty(fulfilled)} shipped`, `订购 ${qty(ordered)} · 预留 ${qty(reserved)} · 发货 ${qty(fulfilled)}`);
  const shortText = (value: number, unit?: string) => { const amount = unit ? `${qty(value)} ${unitLabel(unit, language, value)}` : qty(value); return say(`${amount} short`, `缺 ${amount}`); };
  const rows = shown.length
    ? shown.map((line, index) => ({ key: line.id || String(index), itemId: line.itemId || order.itemId, sku: line.sku || order.sku, name: line.itemName || "", ordered: Number(line.orderedQuantity || 0), reserved: Number(line.reservedQuantity || 0), fulfilled: Number(line.fulfilledQuantity || 0), short: lineShort(line), unit: line.unit }))
    : [{ key: "order", itemId: order.itemId, sku: order.sku, name: itemLabel(order), ordered: order.orderedQty, reserved: order.reservedQty, fulfilled: order.fulfilledQty, short: order.shortageQty, unit: undefined }];
  // What can fill the shortage is read when the order is opened, and again
  // each time, since stock and purchase orders move.
  const [cover, setCover] = useState<{ state: "loading" | "ready" | "failed"; value: OrderCover | null }>({ state: "loading", value: null });
  const id = order.salesOrderId;
  const asks = order.shortageQty > 0;
  useEffect(() => {
    if (!open || !asks) return;
    let alive = true;
    apiJson<OrderCover>(`/api/sales-demand/orders/${encodeURIComponent(id)}/cover`)
      .then((value) => { if (alive) setCover({ state: "ready", value }); })
      .catch(() => { if (alive) setCover({ state: "failed", value: null }); });
    return () => { alive = false; };
  }, [open, asks, id]);
  const fills = (lineId: string) => {
    const line = cover.value?.lines.find((row) => row.lineId === lineId);
    return line ? coverParts(line, { language, stockScope: cover.value!.stockScope, quantity: qty, day: (value) => formatCalendarDay(value, locale) }) : [];
  };
  const summary = short > 0 ? say(`${short} of ${of} ${of === 1 ? "line" : "lines"} short`, `${of} 行中 ${short} 行有缺口`) : order.shortageQty > 0 ? shortText(order.shortageQty) : riskReason(order, say, copy);
  return (
    <li className="fc-task" data-testid={`delivery-risk-${order.salesOrderId}`}>
      <div
        className="fc-task-line fc-task-plain"
        data-open={open ? "" : undefined}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a,button") || window.getSelection()?.toString()) return;
          onToggle();
        }}
      >
        <span className="fc-task-dot" style={{ color }} aria-hidden="true" />
        <div className="fc-task-text">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <EntityLink kind="sales_order" id={order.salesOrderId} className="text-sm font-medium text-blue-600 hover:underline">{orderNumberOf(order)}</EntityLink>
            <span className="text-[13px]" style={{ color: A.label }}>{customerLabel(order)}</span>
          </div>
          <div className={small} style={{ color: A.sub }}>{order.deliveryRiskLevel !== "high" && <><span className="font-medium" style={{ color }}>{copy(order.deliveryRiskLabel)}</span> · </>}{summary}</div>
        </div>
        <span className="fc-task-due" style={{ color: A.sub }}>{order.promisedDate ? say(`Promised ${formatCalendarDay(order.promisedDate, locale)}`, `承诺 ${formatCalendarDay(order.promisedDate, locale)}`) : copy("待确认")}</span>
        <button type="button" className="fc-task-more" aria-expanded={open} aria-label={open ? say("Hide the lines", "收起明细") : say("Show the lines", "展开明细")} onClick={onToggle} data-testid={`delivery-risk-open-${order.salesOrderId}`}>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </div>
      <Reveal open={open}>
        <div className="fc-task-under pb-3 pt-1">
          <p className={small} style={{ color: A.sub }} data-testid={`delivery-risk-reason-${order.salesOrderId}`}>{riskReason(order, say, copy)}</p>
          <ul className="mt-1 divide-y divide-slate-100" data-testid={`delivery-risk-lines-${order.salesOrderId}`}>
            {rows.map((line) => (
              <li key={line.key} className={`grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-1.5 sm:grid-cols-[minmax(0,1fr)_auto_96px] ${small}`} style={{ color: A.sub }}>
                <span className="truncate" title={line.name || undefined}><EntityLink kind="item" id={line.itemId}>{line.sku}</EntityLink>{line.name ? ` · ${line.name}` : ""}</span>
                <span className="tabular-nums max-sm:order-3 max-sm:col-span-2">{figures(line.ordered, line.reserved, line.fulfilled)}</span>
                <span className="text-right font-semibold tabular-nums" style={{ color: line.short > 0 ? A.red : A.gray2 }}>{line.short > 0 ? shortText(line.short, line.unit) : "—"}</span>
                {line.short > 0 && cover.state === "loading" && <span className="fc-skeleton col-span-full my-1 h-2.5 w-40 max-sm:order-4" aria-hidden="true" />}
                {line.short > 0 && fills(line.key).length > 0 && (
                  <span className="col-span-full max-sm:order-4" style={{ color: A.label }} data-testid={`delivery-risk-cover-${line.key}`}>
                    {fills(line.key).map((part, index) => (
                      <Fragment key={part.key}>{index > 0 ? " · " : ""}{part.before}{part.order && <EntityLink kind="purchase_order" id={part.order.id} number={part.order.number} />}{part.after}</Fragment>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {asks && cover.state === "failed" && <p className={`mt-1 ${small}`} style={{ color: A.sub }} data-testid={`delivery-risk-cover-failed-${id}`}>{say("Stock and purchase orders could not be read. Close the order and open it again.", "未能读取库存和采购订单，请收起后重新展开。")}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {cover.value?.canReserve && <Link to={`/app/sales/orders/${encodeURIComponent(id)}?step=reserve`} className={listButtonClass.primary} data-testid={`delivery-risk-reserve-${id}`}>{say("Reserve stock", "预留库存")}</Link>}
            <Link to={`/app/sales/orders/${encodeURIComponent(order.salesOrderId)}`} className={listButtonClass.secondary}>{more > 0 ? say(`View order, ${more} more ${more === 1 ? "line" : "lines"}`, `查看订单（还有 ${more} 行）`) : copy("查看订单")}</Link>
            {asks && cover.state !== "loading" && needsOrdering(cover.value) && <Link to="/app/inventory/reorder" className={listButtonClass.secondary} data-testid={`delivery-risk-reorder-${order.salesOrderId}`}>{say("Reorder list", "补货清单")}</Link>}
          </div>
        </div>
      </Reveal>
    </li>
  );
}

// Shipment risks: the orders at risk, a page at a time, the count said once.
// Sales totals and reserved stock have their own page, and quantities of
// different SKUs are never added up.
function RiskView() {
  const { copy, say } = useSalesCopy();
  const [open, setOpen] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const risks = useOrderPage({ risk: "true", sort: "risk" }, page, RISK_PAGE_SIZE, true);
  const waiting = risks.loading && !risks.orders.length;

  if (!risks.loading && !risks.error && risks.total === 0) return <NothingYet title={say("No orders at risk", "没有存在风险的订单")} detail={say("Orders short of stock or on hold show here.", "缺货或暂停的订单会显示在这里。")} testId="delivery-risk-empty" />;
  return (
    <ListCard title="" total={waiting || risks.error ? undefined : risks.total} testId="delivery-risk-list">
      <div className="sr-only"><SectionHeader title={copy("交付风险查询")} /></div>
      <p className="sr-only">{say("Shortage is what is not yet reserved or shipped. Open an order to see the stock and the purchase orders that can fill it.", "缺口指尚未预留或发货的数量。展开订单可查看能补上缺口的现货和在途采购。")}</p>
      {waiting || risks.error
        ? <ListStateBlock state={risks.error ? "error" : "loading"} title={risks.error ? copy(risks.error) : undefined} onRetry={risks.retry} />
        : (
          <div className="@container p-1.5">
            <ul className="fc-task-list" data-testid="delivery-risk-rows">
              {risks.orders.map((order) => <RiskOrder key={order.salesOrderId} order={order} open={open === order.salesOrderId} onToggle={() => setOpen(open === order.salesOrderId ? null : order.salesOrderId)} />)}
            </ul>
          </div>
        )}
      {risks.pages > 1 && <ListPager page={Math.min(page, risks.pages)} pageSize={RISK_PAGE_SIZE} total={risks.total} onPage={setPage} testId="sales-demand-pager" />}
    </ListCard>
  );
}
