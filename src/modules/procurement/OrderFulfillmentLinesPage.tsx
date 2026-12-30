import { useWorkspaceCopy } from "../../i18n/useWorkspaceCopy";
import { Fragment, useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { AlertTriangle, ChevronDown, ClipboardList, FileClock, Truck } from "lucide-react";
import { BusinessEntityLink } from "../../components/business/BusinessEntityLink";
import { A, Field, inputStyle } from "../../components/ui";
import { ActionableMetricCard } from "../../components/cards/ActionableMetricCard";
import { ListCard, ListSearchCard, ListStateRow, NothingYet, RecordCell, RefreshButton, ResetButton, StatusChip, listHeadRowStyle, listRowClass, listRowStyle, type StatusTone } from "../../components/ui/listLayout";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdNameClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { Reveal } from "../../components/motion/Motion";
import { POStatusPill } from "../purchasing/components/POStatusPill";
import { invoiceVarianceState, isCancelledInvoice, type StoryExceptions } from "../purchasing/components/purchaseOrderStory";
import { apiJson } from "../../lib/api-client";
import { useI18n } from "../../i18n/I18n";
import { formatLocaleAmount } from "../../lib/format";
import { invoiceLineVariance } from "../../domain/invoices/lineVariance";
import { earlierReceivedQuantity } from "../../domain/receiving/earlierReceived";
import { unitLabel } from "../../i18n/unitLabels";
import { procurementErrorText } from "./procurementErrors";
import { ListPager, usePagedRows } from "./listPaging";
import type {
  PurchaseOrder,
  PurchaseOrderLine,
  ReceivingDoc,
  ReceivingDocLine,
  SupplierInvoice,
  SupplierInvoiceLine,
} from "../../types/scm";
import { usePlaceState } from "../../components/navigation/usePlaceMemory";

type PurchaseOrderWorkbenchPayload = {
  purchaseOrders?: PurchaseOrder[];
  receivingDocs?: ReceivingDoc[];
  supplierInvoices?: SupplierInvoice[];
};

type ReceivingEvidence = { document: ReceivingDoc; line: ReceivingDocLine };
type InvoiceEvidence = { invoice: SupplierInvoice; line: SupplierInvoiceLine };

export type OrderFulfillmentLine = {
  id: string;
  lineNumber: number;
  poId: string;
  // The order's document number (its id for orders made before numbering).
  poNumber: string;
  poStatus: string;
  supplier: string;
  supplierId?: string;
  sku: string;
  itemName: string;
  unit: string;
  orderedQuantity: number;
  receivedQuantity: number;
  invoicedQuantity: number;
  remainingToReceive: number;
  receivedNotInvoiced: number;
  lineAmount: number;
  currency: string;
  receivingEvidence: ReceivingEvidence[];
  invoiceEvidence: InvoiceEvidence[];
  varianceAmount: number;
  // The difference still waits for a decision: not approved, nor matched within the tolerance.
  varianceOpen: boolean;
  status: "待收货" | "部分收货" | "已收待票" | "已完成" | "数量待复核" | "发票差异";
};

function number(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function unique<T>(values: T[]) {
  return [...new Set(values)];
}

function fulfillmentStatus(input: {
  ordered: number;
  received: number;
  invoiced: number;
  // Received before the order was imported: nothing here waits for its invoice.
  earlier: number;
  varianceOpen: boolean;
  // Invoiced beyond what was received, and not approved with its invoice.
  overInvoicedOpen: boolean;
}) {
  if (input.received > input.ordered || input.overInvoicedOpen)
    return "数量待复核" as const;
  if (input.received <= 0) return "待收货" as const;
  if (input.received < input.ordered) return "部分收货" as const;
  if (input.invoiced < input.received - input.earlier) return "已收待票" as const;
  if (input.varianceOpen) return "发票差异" as const;
  return "已完成" as const;
}

// The invoice's own status and how its match exceptions were decided, when read.
type InvoiceDecisions = SupplierInvoice & { workflowStatus?: string; matchExceptions?: StoryExceptions | null };
const storyOf = (invoice: InvoiceDecisions, hasVariance: boolean) => ({
  workflowStatus: invoice.workflowStatus,
  status: String(invoice.status || ""),
  matchStatus: String(invoice.matchStatus || ""),
  matchExceptions: invoice.matchExceptions ?? null,
  hasVariance,
});

export function buildOrderFulfillmentLines(
  payload: PurchaseOrderWorkbenchPayload,
): OrderFulfillmentLine[] {
  const receivingByPoLine = new Map<string, ReceivingEvidence[]>();
  for (const document of payload.receivingDocs || []) {
    for (const line of document.lines || []) {
      if (!line.poLineId) continue;
      receivingByPoLine.set(line.poLineId, [
        ...(receivingByPoLine.get(line.poLineId) || []),
        { document, line },
      ]);
    }
  }

  // A cancelled invoice bills nothing, as on the purchase order's page.
  const invoices = (payload.supplierInvoices || []).filter((invoice) => !isCancelledInvoice(storyOf(invoice, false)));
  const invoicesByPoLine = new Map<string, InvoiceEvidence[]>();
  for (const invoice of invoices) {
    for (const line of invoice.lines || []) {
      if (!line.poLine) continue;
      invoicesByPoLine.set(line.poLine, [
        ...(invoicesByPoLine.get(line.poLine) || []),
        { invoice, line },
      ]);
    }
  }

  return (payload.purchaseOrders || []).flatMap((order) =>
    (order.lines || []).map((line: PurchaseOrderLine, index) => {
      const ordered = number(line.quantityOrdered);
      const received = number(line.quantityReceived);
      const invoiceEvidence = invoicesByPoLine.get(line.poLineId) || [];
      const invoiced = invoiceEvidence.reduce(
        (sum, evidence) => sum + number(evidence.line.quantity),
        0,
      );
      const earlier = earlierReceivedQuantity((receivingByPoLine.get(line.poLineId) || []).map((evidence) => evidence.document), invoices, line.poLineId);
      // undecided: a difference on this invoice would still wait for a decision.
      const variances = invoiceEvidence.map((evidence) => ({
        amount: number(invoiceLineVariance(evidence.invoice, evidence.line, line.unitPrice)),
        undecided: ["open", "rejected"].includes(invoiceVarianceState(storyOf(evidence.invoice, true))),
      }));
      const variance = Math.round(variances.reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100;
      const varianceOpen = variances.some((entry) => entry.undecided && entry.amount !== 0);
      const overInvoicedOpen = invoiced > received && variances.some((entry) => entry.undecided);
      return {
        id: line.poLineId,
        lineNumber: index + 1,
        poId: order.po,
        poNumber: order.number || order.orderNumber || order.po,
        poStatus: order.status,
        supplier: order.supplier,
        supplierId: order.supplierId,
        sku: line.sku,
        itemName: line.itemName,
        unit: line.unit,
        orderedQuantity: ordered,
        receivedQuantity: received,
        invoicedQuantity: invoiced,
        remainingToReceive: line.closedAt ? 0 : Math.max(ordered - received, 0),
        receivedNotInvoiced: Math.max(received - earlier - invoiced, 0),
        lineAmount: number(line.unitPrice) * ordered,
        currency: line.currency || order.currency || "",
        receivingEvidence: receivingByPoLine.get(line.poLineId) || [],
        invoiceEvidence,
        varianceAmount: variance,
        varianceOpen,
        status: fulfillmentStatus({ ordered, received, invoiced, earlier, varianceOpen, overInvoicedOpen }),
      };
    }),
  );
}

// The unit as its label in the interface language ("30 pcs", "30 件").
function quantity(value: number, unit: string, locale: string, language: string) {
  return `${value.toLocaleString(locale)} ${unitLabel(unit, language, value)}`.trim();
}

function money(value: number, currency: string, locale: string) {
  return formatLocaleAmount(value, currency, locale, { maximumFractionDigits: 2 });
}

// Brand tones, as on the purchase order list: blue while goods are on the
// way, orange while a received line waits for its invoice, red when a person
// must review, teal once done.
const FULFILLMENT_TONE: Record<OrderFulfillmentLine["status"], StatusTone> = {
  "待收货": "info",
  "部分收货": "info",
  "已收待票": "warning",
  "数量待复核": "danger",
  "发票差异": "danger",
  "已完成": "success",
};

// Rows drawn at a time; the search and filters cover every line.
const PAGE_SIZE = 50;

const isClosedPo = (row: OrderFulfillmentLine) => ["cancelled", "closed", "已取消", "已关闭"].includes(row.poStatus);
const needsReview = (row: OrderFulfillmentLine) => row.varianceOpen || row.status === "数量待复核";

// The views the metric cards and the view filter share, kept in the address.
const VIEWS = ["open", "partial", "uninvoiced", "exceptions", "all"] as const;
type View = (typeof VIEWS)[number];
const inView: Record<View, (row: OrderFulfillmentLine) => boolean> = {
  open: (row) => row.status !== "已完成" && !isClosedPo(row),
  partial: (row) => row.status === "部分收货",
  uninvoiced: (row) => row.receivedNotInvoiced > 0,
  exceptions: needsReview,
  all: () => true,
};

function SupplierDisplay({ row }: { row: OrderFulfillmentLine }) {
  if (!row.supplierId) return <>{row.supplier || "—"}</>;
  return (
    <BusinessEntityLink entityType="supplier" entityId={row.supplierId} className="!font-normal">
      {row.supplier || row.supplierId}
    </BusinessEntityLink>
  );
}

function EvidenceLinks({ row, type }: { row: OrderFulfillmentLine; type: "receiving" | "invoice" }) {
  const ids = type === "receiving"
    ? unique(row.receivingEvidence.map((entry) => entry.document.grn).filter(Boolean))
    : unique(row.invoiceEvidence.map((entry) => entry.invoice.id).filter(Boolean));
  // A receipt is shown by its number (GRN-202611-0002); its id stays in the link.
  const receiptNumbers = new Map(row.receivingEvidence.map((entry) => [entry.document.grn, entry.document.documentNumber || entry.document.grn]));
  // A supplier invoice is shown by the supplier's invoice number (S21-7790), never its id.
  const invoiceNumbers = new Map(row.invoiceEvidence.map((entry) => [entry.invoice.id, entry.invoice.supplierInvoiceNumber || entry.invoice.invoiceNumber || entry.invoice.id]));
  if (ids.length === 0)
    return <span style={{ color: A.gray2 }}>—</span>;
  return (
    <div className="flex flex-wrap gap-x-2 gap-y-0.5 max-sm:gap-x-4 max-sm:gap-y-0">
      {ids.map((id) => (
        <BusinessEntityLink
          key={id}
          entityType={type === "receiving" ? "receiving_doc" : "supplier_invoice"}
          entityId={id}
          className="!font-medium max-sm:inline-flex max-sm:min-h-9 max-sm:items-center"
        >
          {type === "receiving" ? receiptNumbers.get(id) || id : invoiceNumbers.get(id) || id}
        </BusinessEntityLink>
      ))}
    </div>
  );
}

export function OrderFulfillmentLinesPage() {
  const copy = useWorkspaceCopy();
  const { locale, language } = useI18n();
  const say = (en: string, zh: string) => (language === "en-US" ? en : zh);
  const [payload, setPayload] = useState<PurchaseOrderWorkbenchPayload>({});
  const [state, setState] = useState<"loading" | "loaded" | "error">("loading");
  // The failed read, shown as a translated sentence.
  const [error, setError] = useState<unknown>(null);
  const [query, setQuery] = usePlaceState("query", "");
  const [supplier, setSupplier] = usePlaceState("supplier", "");
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedView = searchParams.get("view") as View | null;
  const view: View = requestedView && VIEWS.includes(requestedView) ? requestedView : "open";
  const setView = (next: View) => {
    const params = new URLSearchParams(searchParams);
    if (next === "open") params.delete("view"); else params.set("view", next);
    setSearchParams(params, { replace: true });
  };

  const load = useCallback(async () => {
    setState("loading");
    setError(null);
    try {
      setPayload(await apiJson<PurchaseOrderWorkbenchPayload>("/api/purchase-orders-workbench?view=lines"));
      setState("loaded");
    } catch (nextError) {
      setPayload({});
      setError(nextError);
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => buildOrderFulfillmentLines(payload), [payload]);
  const suppliers = useMemo(() => unique(rows.map((row) => row.supplier).filter(Boolean)).sort(), [rows]);
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (!inView[view](row)) return false;
      if (supplier && row.supplier !== supplier) return false;
      if (!normalized) return true;
      return [row.poNumber, row.poId, row.id, row.supplier, row.sku, row.itemName]
        .some((value) => String(value || "").toLowerCase().includes(normalized));
    });
  }, [query, rows, supplier, view]);

  // The cards count every line; the list draws one page of the lines that match.
  const counts = useMemo(() => Object.fromEntries(VIEWS.map((next) => [next, rows.filter(inView[next]).length])) as Record<View, number>, [rows]);
  const count = (next: View) => (state === "loaded" ? String(counts[next]) : "—");
  const { page, pageRows, setPage } = usePagedRows(filtered, PAGE_SIZE, `${view}|${supplier}|${query.trim().toLowerCase()}`);
  // The lines opened in place. One that was closed again stays drawn, so it can slide shut.
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setOpened((now) => ({ ...now, [id]: !now[id] }));
  // A click anywhere on the line but its links opens it, in place of the
  // list's own click, which would leave for the order.
  const clickRow = (event: MouseEvent, id: string) => {
    if ((event.target as HTMLElement).closest("a, button") || window.getSelection()?.toString()) return;
    event.stopPropagation();
    toggle(id);
  };
  const reset = () => {
    setQuery("");
    setSupplier("");
    setView("open");
  };
  const columns = 6;
  if (state === "loaded" && !rows.length) return (
    <div data-testid="procurement-order-fulfillment-lines">
      <NothingYet title={copy("当前工作区暂无采购订单行")} detail={say("The lines of your purchase orders are listed here.", "采购订单的各行会显示在这里。")} testId="order-lines-none" />
    </div>
  );

  return (
    <div className="space-y-5" data-testid="procurement-order-fulfillment-lines">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <ActionableMetricCard label={say("Open order lines", "未结订单行")} value={count("open")} description={say("Lines still to receive or invoice", "仍待收货或开票的订单行")} to="/app/procurement/order-lines" icon={ClipboardList} color={A.blue} />
        <ActionableMetricCard label={say("Partially received", "部分收货")} value={count("partial")} description={say("Some quantity has arrived", "已到货一部分")} to="/app/procurement/order-lines?view=partial" icon={Truck} color={A.blue} />
        <ActionableMetricCard label={say("Received, not invoiced", "已收未票")} value={count("uninvoiced")} description={say("Waiting for the supplier invoice", "等待采购发票")} to="/app/procurement/order-lines?view=uninvoiced" icon={FileClock} color={A.orange} />
        <ActionableMetricCard label={say("Review required", "需要复核")} value={count("exceptions")} description={say("Quantity or amount does not match", "数量或金额对不上")} to="/app/procurement/order-lines?view=exceptions" icon={AlertTriangle} color={A.red} />
      </div>

      <ListSearchCard
        title={say("Order line search", "订单行查询")}
        subtitle={say(
          "Each purchase order line with what was received and invoiced against it.",
          "每条采购订单行的收货和开票情况。",
        )}
        activeFilters={[view === "open" ? "" : view, supplier].filter(Boolean).length}
        actions={<>
          <ResetButton onClick={reset} />
          <RefreshButton onClick={() => void load()} />
        </>}
      >
        <Field label={say("Search", "搜索")}>
          <input
            aria-label={say("Search order lines", "搜索订单行")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={copy("搜索 PO、供应商、SKU 或物料")}
            style={inputStyle}
          />
        </Field>
        <Field label={say("View", "视图")}>
          <select aria-label={copy("履约视图")} value={view} onChange={(event) => setView(event.target.value as View)} style={inputStyle}>
            <option value="open">{copy("未结履约")}</option>
            <option value="partial">{say("Partially received", "部分收货")}</option>
            <option value="uninvoiced">{say("Received, not invoiced", "已收未票")}</option>
            <option value="exceptions">{copy("需要复核")}</option>
            <option value="all">{copy("全部订单行")}</option>
          </select>
        </Field>
        <Field label={say("Supplier", "供应商")}>
          <select aria-label={say("Supplier filter", "供应商筛选")} value={supplier} onChange={(event) => setSupplier(event.target.value)} style={inputStyle}>
            <option value="">{say("All suppliers", "全部供应商")}</option>
            {suppliers.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </Field>
      </ListSearchCard>

      <ListCard
        title={copy("采购订单行")}
        total={state === "loaded" ? filtered.length : undefined}
        shown={pageRows.length}
        testId="order-fulfillment-line-list"
      >
        <div className={tableScrollClass}>
          <table className={`w-full min-w-[600px] text-left sm:max-lg:[&_:is(th,td):not([colspan])]:!px-2 sm:max-lg:[&_:is(th,td):first-child:not([colspan])]:!pl-4 ${tableBodyTextClass}`}>
            <thead>
              <tr style={listHeadRowStyle}>
                <th className={`${thClass} w-[30%]`} style={{ color: A.gray1 }}>{copy("采购订单")}</th>
                <th className={`${thClass} w-[26%]`} style={{ color: A.gray1 }}>{copy("物料 / SKU")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{copy("已收")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{copy("待收")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{copy("已开票")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{say("Status", "状态")}</th>
              </tr>
            </thead>
            <tbody>
              {state === "loading" && <ListStateRow colSpan={columns} state="loading" />}
              {state === "error" && <ListStateRow colSpan={columns} state="error" title={copy("订单履约明细加载失败")} detail={procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"])} onRetry={() => void load()} />}
              {state === "loaded" && filtered.length === 0 && (
                <ListStateRow colSpan={columns} state="empty" title={copy("当前筛选条件下没有订单行")} detail={say("Choose All order lines or clear the search.", "可以切换到“全部订单行”或清除搜索条件。")} />
              )}
              {state === "loaded" && pageRows.map((row, index) => {
                const open = Boolean(opened[row.id]);
                const amount = (value: number) => quantity(value, row.unit, locale, language);
                const facts: Array<[string, ReactNode]> = [
                  [copy("PO 行金额"), money(row.lineAmount, row.currency, locale)],
                  [copy("已收未票"), amount(row.receivedNotInvoiced)],
                  [copy("金额差异"), <span className={row.varianceOpen ? "text-red-700" : ""}>{money(row.varianceAmount, row.currency, locale)}</span>],
                  [say("Receipts", "收货单"), <EvidenceLinks row={row} type="receiving" />],
                  [say("Supplier invoices", "采购发票"), <EvidenceLinks row={row} type="invoice" />],
                  [say("Order status", "订单状态"), <POStatusPill status={row.poStatus} />],
                ];
                return (
                  <Fragment key={row.id}>
                    <tr data-testid={`fulfillment-line-${row.id}`} className={`${listRowClass} cursor-pointer`} style={open ? undefined : listRowStyle(index, pageRows.length)} onClick={(event) => clickRow(event, row.id)}>
                      <td className={`${tdNameClass} w-[30%] min-w-[150px] max-w-0`}>
                        <RecordCell title={[row.poNumber, row.supplier].filter(Boolean).join(" · ")} under={[<SupplierDisplay key="supplier" row={row} />]} tail={say(`Line ${row.lineNumber}`, `第 ${row.lineNumber} 行`)}>
                          <BusinessEntityLink entityType="purchase_order" entityId={row.poId} number={row.poNumber} className={tableLinkClass} />
                        </RecordCell>
                      </td>
                      <td className={`${tdNameClass} w-[26%] min-w-[130px] max-w-0`}>
                        <RecordCell title={[row.itemName, row.sku].filter(Boolean).join(" · ")} under={[row.sku]}>{row.itemName || row.sku || "—"}</RecordCell>
                      </td>
                      <td className={tdNumericRightClass}>
                        <div>{amount(row.receivedQuantity)}</div>
                        <div className="text-xs font-normal" style={{ color: A.sub }}>{say(`of ${amount(row.orderedQuantity)}`, `订购 ${amount(row.orderedQuantity)}`)}</div>
                      </td>
                      <td className={`${tdNumericRightClass}${row.remainingToReceive > 0 ? " font-semibold" : ""}`} style={{ color: row.remainingToReceive > 0 ? A.label : A.gray2 }}>{amount(row.remainingToReceive)}</td>
                      <td className={tdNumericRightClass}>{amount(row.invoicedQuantity)}</td>
                      <td className={tdNowrapClass}>
                        <span className="flex items-center justify-between gap-2">
                          <StatusChip label={copy(row.status)} tone={FULFILLMENT_TONE[row.status]} />
                          <button type="button" className="-my-1 rounded-md p-1 hover:bg-slate-100 max-sm:p-2" onClick={() => toggle(row.id)} aria-expanded={open} aria-label={say(`Details of ${row.poNumber}, line ${row.lineNumber}`, `${row.poNumber} 第 ${row.lineNumber} 行明细`)} data-testid={`fulfillment-line-toggle-${row.id}`}>
                            <ChevronDown size={14} aria-hidden="true" className={`transition-[rotate] duration-200 ${open ? "rotate-180" : ""}`} style={{ color: A.gray1 }} />
                          </button>
                        </span>
                      </td>
                    </tr>
                    {row.id in opened && (
                      <tr data-testid={`fulfillment-line-detail-${row.id}`} style={open ? listRowStyle(index, pageRows.length) : undefined}>
                        <td colSpan={columns} className="!p-0">
                          <Reveal open={open}>
                            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-4 pb-4 pt-1 sm:grid-cols-3">
                              {facts.map(([label, value]) => (
                                <div key={label} className="min-w-0">
                                  <dt className="fc-caption font-medium">{label}</dt>
                                  <dd className="mt-1 break-words text-xs font-semibold" style={{ color: A.label }}>{value}</dd>
                                </div>
                              ))}
                            </dl>
                          </Reveal>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {state === "loaded" && <ListPager page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} testId="order-fulfillment-line-pager" />}
      </ListCard>
    </div>
  );
}
