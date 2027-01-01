import { invoiceVarianceCode, invoiceVarianceLabelKey, isNoInvoiceVariance } from "../../domain/procurement/variance-types";
import { useWorkspaceCopy } from "../../i18n/useWorkspaceCopy";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { RecordNotes } from "../../components/record/RecordNotes";
import { isOverdueOpen, todayChasesOrder } from "./lateOrders";
import { toast } from "sonner";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  PackageCheck,
  ShieldCheck,
  Truck,
} from "lucide-react";
import { ApiError, apiJson } from "../../lib/api-client";
import { useRouteAvailability } from "../../app/routeAvailability";
import { exportRowsToCsv } from "../../lib/data-export";
import { BusinessEntityLink } from "../../components/business/BusinessEntityLink";
import { ItemCell } from "../../components/business/ItemCell";
import { formatCalendarDay, formatCurrencyAmount, instantDayInTimeZone, todayInTimeZone } from "../../lib/format";
import { daysBetween } from "../procurement/workQueue";
import { typography } from "../../components/ui/typography";
import { DateRangeFilter, LinkedFilter } from "../../components/ui/listFilters";
import { usePriceHistoryCopy } from "../procurement/priceHistoryCopy";
import { PriceChange, formatUnitPrice, priceHistoryKey, usePriceHistory } from "../procurement/PriceHistoryFacts";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import { documentNumberFor, rememberDocumentNumbers, resolveDocumentNumbers, useDocumentNumber } from "../../lib/documentNumbers";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { SupplierOverrideFlag } from "../../components/procurement/SupplierOverrideReason";
import type { PurchaseOrder, PurchaseOrderLine, ReceivingDoc, SupplierInvoice } from "../../types/scm";
import {
  A,
  Card,
  DocumentHistoryPanel,
  Field,
  FoldCard,
  FoldList,
  inputStyle,
  RecoveryActions,
} from "../../components/ui";
import { ActionableMetricCard } from "../../components/cards/ActionableMetricCard";
import {
  DocumentShell,
  type OverviewField,
  type TimelineStep,
} from "../../components/document/DocumentShell";
import { poDelayedRisk } from "../../domain/contextual-ai";
import { invoiceLineVariance } from "../../domain/invoices/lineVariance";
import { earlierReceivedQuantity } from "../../domain/receiving/earlierReceived";
import { grnLinesOf } from "../../domain/receiving/helpers";
import { lineRemaining, lineStatusLabel, poLinesOf, poTotals, toNumber } from "../../domain/purchasing/helpers";
import type { WorkflowContext } from "../../lib/workflowContext";
import type { ActiveContext } from "../ai-assistant/Panel";
import {
  defaultPurchaseOrderWorkbenchFilters,
  filterPurchaseOrdersForWorkbench,
  purchaseOrderStatusCode,
  purchaseOrderStatusFilterOptions,
  type PurchaseOrderWorkbenchFilters,
} from "./filters";
import { POStatusPill, poStatusToneOf } from "./components/POStatusPill";
import { STATUS_TONE_COLORS } from "../../components/ui/statusTones";
import { ListPager, usePagedRows } from "../procurement/listPaging";
import { useBulkSteps } from "../../components/bulk/useBulkSteps";
import { copyToRequestPath } from "../purchase-requests/copyToRequest";
import { usePermissionSet } from "../../lib/usePermissionSet";

const PO_LIST_PAGE_SIZE = 50;
import {
  tableLinkClass,
  tableScrollClass,
  tdNameClass,
  tdNowrapClass,
  tdNumericRightClass,
  thClass,
  thRightClass,
  tableBodyTextClass,
  listTableCardsRef,
} from "../../components/ui/workbenchTable";
import { workspaceCopy } from "../../i18n/workspaceCopy";
import { DataImportLink } from "../master-data/DataImportLink";
import { ExportButton, ListCard, ListSearchCard, ListStateRow, NothingYet, RecordCell, listButtonClass, RefreshButton, ResetButton, RowMenu, StatusChip, metricGridClass, listHeadRowStyle, listRowClass, listRowStyle, rowMenuCellClass, rowMenuItemClass, statusToneOf, type StatusTone, RetryButton } from "../../components/ui/listLayout";
import { BackToListLink } from "../procurement/BackToListLink";
import { procurementErrorCode, procurementErrorText } from "../procurement/procurementErrors";
import { PurchaseOrderReceiveAction, PurchaseOrderWorkflowActions, poSecondaryButtonClass, receiveOrderPath, recordBillPath, usePurchaseOrderEntryRules } from "./components/PurchaseOrderWorkflowActions";
import { usePurchaseOrderChange } from "./components/PurchaseOrderChange";
import { ORDER_CHANGED_EVENT } from "./orderChanged";
import { PurchaseOrderRevisionHistory, PurchaseOrderRevisionSent, PurchaseOrderWaitingChange, useOrderRevisions } from "./components/PurchaseOrderRevisions";
import { PurchaseOrderDraftEdit } from "./components/PurchaseOrderDraftEdit";
import { PurchaseOrderPromiseDates } from "./components/PurchaseOrderPromiseDates";
import { PurchaseOrderEmailAction, useOrderEmail } from "./components/PurchaseOrderEmail";
import { PurchaseOrderLineClose, closableLineIds } from "./components/PurchaseOrderLineClose";
import { SupplierReplies } from "./supplierReply/SupplierReplies";
import { statusCodeLabel } from "../../i18n/statusLabels";
import {
  invoiceVarianceState,
  isCancelledInvoice,
  nextActionText,
  nextOpenAction,
  notInvoicedOf,
  paymentAmountsText,
  paymentDue,
  paymentStateLabel,
  paymentSummary,
  toComeText,
  toReceiveOf,
  type NextAction,
  type StoryExceptions,
  type StoryInvoice,
  type StoryLine,
  type StoryPayment,
  type StoryWords,
  type VarianceState,
} from "./components/purchaseOrderStory";
import { LoadingRecord } from "../../components/ui/loading";

// Read only when a late order's follow-up is opened.
const RecordDecision = React.lazy(() => import("../overview/RecordDecision"));

// The words this page adds to the shared workspace copy, in English: the
// receipt, invoice and match states of an order and the next steps before it
// is issued. Each state has one name, the one the order's own status uses
// (全部收货 / Fully received, as the "fully_received" status reads).
const PAGE_ENGLISH: Record<string, string> = {
  "尚无可匹配": "Nothing to match yet",
  "无需匹配": "No match needed",
  "等待审批": "Awaiting approval",
  "提交审批": "Submit it for approval",
  "订单已驳回，来源采购申请可重新下单": "Rejected; its purchase request can be ordered again",
  "订单已驳回，不再继续处理": "Rejected; this order goes no further",
  "全部收货": "Fully received",
  "部分开票": "Partly invoiced",
  "差异已批准": "Variance approved",
  "差异已驳回": "Variance rejected",
  "付款": "Payment",
  "开票": "Invoice",
};
const pageCopy = (label: string, language: string) => (language === "en-US" && PAGE_ENGLISH[label]) || workspaceCopy(label, language);
function usePageCopy() {
  const { language } = useI18n();
  return (label: string) => pageCopy(label, language);
}
// Statuses a PO reaches once issued (or received), with the legacy labels older rows carry.
const ISSUED_PO_STATUSES = new Set(["issued", "partially_received", "fully_received", "closed", "已发出", "部分到货", "已完成"]);

type PurchaseOrderViewMode = "list" | "detail";
type NavigateFn = (moduleId: string, focusTarget?: { entityType: string; entityId: string } | null, options?: { returnTo?: string; entityLabel?: string; returnContext?: WorkflowContext | null; source?: string }) => void;
type PurchaseOrderWorkbenchPayload = {
  purchaseOrders: PurchaseOrder[];
  receivingDocs: ReceivingDoc[];
  supplierInvoices: SupplierInvoice[];
  documentLinks: Array<Record<string, unknown>>;
  procurementFollowups: Array<Record<string, unknown>>;
  summary?: PurchaseOrderWorkbenchSummary;
};
// One order for the detail view (GET /api/purchase-orders-workbench/:id): the
// same records as the workbench, only those of this order.
type PurchaseOrderDetailPayload = Omit<PurchaseOrderWorkbenchPayload, "purchaseOrders" | "summary"> & {
  purchaseOrder: PurchaseOrder;
};
// Header figures from the server, using the report definitions of committed
// and open purchase orders. Committed value is one total per currency.
type PurchaseOrderWorkbenchSummary = {
  committedOrderCount: number;
  // Null when the role cannot read prices.
  committedValueByCurrency: Array<{ currency: string; amount: number; orderCount: number }> | null;
  openOrderCount: number;
  openPurchaseOrderIds: string[];
};
type ProcurementRuntimeFacts = {
  receivingDocs: ReceivingDoc[];
  supplierInvoices: SupplierInvoice[];
};

type PoEvidenceRow = {
  currency?: string;
  poLineId: string;
  // The line's position on the PO, shown instead of its internal id.
  lineNumber: number;
  itemId?: string;
  sourcePrLine: string;
  sourceRfqLine: string;
  sku: string;
  itemName: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  lineAmount: number;
  warehouse: string;
  requiredDate: string;
  promisedDate: string;
  receivedQty: number;
  remainingQty: number;
  invoicedQty: number;
  uninvoicedQty: number;
  status: string;
  risk: string;
  // The quantity that will not arrive because the line's remainder was closed, and why.
  closedQty: number;
  closeReason: string;
  supplierOverride?: PurchaseOrderLine["supplierOverride"];
};

type GrnEvidenceRow = {
  grn: string;
  // The GRN number people read (GRN-202611-0008); grn is the receipt's id.
  receiptNumber: string;
  // The receipt's state as a status code: posted, reversed, cancelled or its workflow status.
  receiptStatus: string;
  grnLineId: string;
  // The line's position on its receipt, shown instead of its id.
  grnLineNumber: number;
  po: string;
  poLineId: string;
  supplier: string;
  sku: string;
  // Accepted into stock; the rejected quantity is shown beside it.
  acceptedQty: number;
  rejectedQty: number;
  // The reason recorded on the receipt line for the rejected quantity, as entered.
  rejectionReason: string;
  unit: string;
  arrived: string;
  receiver: string;
  unitPrice: number;
  // The accepted quantity at the PO price, to the cent.
  lineAmount: number;
  status: string;
  qcStatus: string;
  // The invoice lines that name this receipt line; none when it is not invoiced yet.
  invoiceLineIds: string[];
};

type InvoiceEvidenceRow = {
  currency?: string;
  // The invoice's id (links and calls) and the number people read.
  invoiceNumber: string;
  displayNumber: string;
  invoiceLineId: string;
  // The line's position on its invoice, shown instead of its id.
  invoiceLineNumber: number;
  supplier: string;
  po: string;
  poLineId: string;
  // The receipt line the invoice line names, "" when it names none.
  grnLineId: string;
  sku: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  invoiceAmount: number;
  taxAmount: number;
  totalAmount: number;
  invoiceDate: string;
  dueDate: string;
  // The invoice's match state in the page's words (已匹配, 差异已批准, 价格差异 …).
  matchState: string;
  varianceType: string;
  varianceAmount: number;
  hasVariance: boolean;
  payment: StoryPayment | null;
  risk: string;
};

// One PO line against everything invoiced on it. Amounts are net of tax.
type MatchEvidenceRow = {
  poLineId: string;
  grnLineId: string;
  invoiceLineId: string;
  // The receipts and supplier invoices on this PO line (ids), in the order read.
  receiptIds: string[];
  invoiceIds: string[];
  // Invoice lines on this PO line beyond the first.
  moreInvoiceLines: number;
  poQty: number;
  receivedQty: number;
  invoiceQty: number;
  poUnitPrice: number;
  invoiceUnitPrice: number;
  // The invoiced quantity at the PO unit price.
  expectedAmount: number;
  invoiceAmount: number;
  taxAmount: number;
  // Invoiced beyond what was received (accepted); 0 when within it.
  qtyVariance: number;
  // (Invoice unit price - PO unit price) x invoiced quantity.
  priceVariance: number;
  // Invoiced amount - expected amount.
  amountVariance: number;
  // Ordered but not received yet: shown for information, never a variance.
  receivingGap: number;
  // Received but not invoiced yet: not a variance either.
  invoiceGap: number;
  status: string;
  // What to do about it, English first with its Chinese translation.
  suggestedAction: [string, string];
};

// The receipt, invoice, match and risk states this page derives, in the brand
// tones: gray not started, blue under way, teal done, orange waiting on
// someone or at risk, red for a variance or exception.
const EVIDENCE_TONES: Record<string, StatusTone> = {
  "未收货": "neutral", "待收货": "neutral", "部分收货": "info", "部分到货": "info", "已收货": "success", "全部收货": "success", "异常处理": "danger",
  "未开票": "neutral", "部分开票": "info", "已开票": "info", "已付款": "success", "发票差异": "danger",
  "缺少发票": "neutral", "缺少收货": "warning", "已匹配": "success", "差异已批准": "success", "差异已驳回": "danger", "待匹配": "neutral",
  "需人工复核": "warning", "已收未票": "warning", "已票未收": "warning",
  "低风险": "success", "无需收货": "neutral", "通过": "success", "质检中": "info", "质检异常": "danger",
  "尚无可匹配": "neutral", "无需匹配": "neutral", "已取消": "neutral",
};

function evidenceTone(status: string): StatusTone {
  return EVIDENCE_TONES[status] ?? (/差异/.test(status) ? "danger" : /风险/.test(status) ? "warning" : statusToneOf(status));
}

const evidenceTextColor = (status: string) => ["danger", "warning"].includes(evidenceTone(status)) ? STATUS_TONE_COLORS[evidenceTone(status)].color : A.sub;

// Match states the receipt and invoice words already tell, or that ask nothing.
const MATCH_SAYS_NOTHING_NEW = new Set(["尚无可匹配", "无需匹配", "缺少发票", "缺少收货", "已匹配", "待匹配", "差异已批准"]);

// A derived state as a chip, in the interface language of this render.
function EvidenceChip({ status }: { status: string }) {
  const copy = usePageCopy();
  return <StatusChip label={copy(status)} tone={evidenceTone(status)} />;
}
function statusChip(status: string) {
  return <EvidenceChip status={status} />;
}

// Copy written on this page: English first, with its Chinese translation.
type Say = (en: string, zh: string) => string;
function useSay(): Say {
  const { language } = useI18n();
  return (en, zh) => (language === "en-US" ? en : zh);
}

// A stored calendar day ("2026-12-01", or UTC midnight) as that day in the
// workspace locale ("Dec 1, 2026"), the format the promised dates use. Other
// text, such as a "missing" label, is returned as it is.
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?Z)?$/;
function useCalendarDay() {
  const { locale } = useI18n();
  return (value?: string | null) => {
    const text = String(value ?? "").trim();
    return CALENDAR_DAY.test(text) ? formatCalendarDay(text, locale) : text;
  };
}

// A line's internal id (a UUID, or LOCAL-DEMO-PO-001-LINE-001) means nothing
// to a person, so a line is named by its position on its document ("Line 1");
// the id stays in the tooltip for support.
function useLineName() {
  const say = useSay();
  return (position: number) => say(`Line ${position}`, `第 ${position} 行`);
}

// The order's lines as one table, a row per line: what was ordered, received
// and invoiced, the date expected, and the amount with its price. A row says
// only what is its own: a state every line shares is the order's, and is on
// the step line; a price is held against the last one only when it moved; what
// can be done to one line is behind its dots.
// Below 640 px the shared phone layout turns each row into a card.
// A second chip only when the line needs attention beyond its status: billed
// before receipt, or received and not yet billed.
const LINE_ATTENTION_RISKS = new Set(["已票未收风险", "已收未票风险"]);
function PurchaseOrderLineCards({ rows, currency, sourceInHeader, priceHistory, closeAction }: { rows: PoEvidenceRow[]; currency?: string; sourceInHeader: boolean; priceHistory?: (line: PoEvidenceRow) => React.ReactNode; closeAction?: (line: PoEvidenceRow, quantity: string) => React.ReactNode }) {
  const copy = useWorkspaceCopy();
  const say = useSay();
  const day = useCalendarDay();
  const { formatNumber, language, locale } = useI18n();
  if (!rows.length) {
    return <Card className="p-8 text-center text-xs" style={{ color: A.gray2 }}>{copy("当前采购订单没有明细行。")}</Card>;
  }
  // The warehouse shows per line only when the lines go to different places.
  const warehouses = new Set(rows.map((line) => line.warehouse).filter(Boolean));
  const oneState = rows.every((line) => line.status === rows[0].status);
  const qty = (value: number, unit: string) => `${formatNumber(value)} ${unitLabel(unit, language, value)}`;
  const count = (value: number) => <div style={value ? undefined : { color: A.gray2 }}>{formatNumber(value)}</div>;
  const source = (line: PoEvidenceRow) => [
    line.sourcePrLine && line.sourcePrLine !== "无采购申请" ? `${say("From", "来自")} ${line.sourcePrLine}` : "",
    line.sourceRfqLine && line.sourceRfqLine !== "未经询价" ? `${say("Quoted in", "询价")} ${line.sourceRfqLine}` : "",
  ].filter(Boolean).join(" · ");
  // Lines from the one request or RFQ: the header names it.
  const oneSource = sourceInHeader && new Set(rows.map(source)).size === 1;
  const headers = [
    [say("Item", "物料"), "left"], [say("Ordered", "订购"), "right"], [say("Received", "已收"), "right"],
    [say("Invoiced", "已开票"), "right"], [say("Expected", "预计到货"), "left"], [say("Amount", "金额"), "right"],
  ] as const;
  return (
    <Card className="overflow-hidden p-0">
      <div className={tableScrollClass} data-testid="po-line-cards" ref={listTableCardsRef}>
        <table className={`w-full min-w-[600px] ${tableBodyTextClass}`}>
          <thead><tr style={listHeadRowStyle}>{headers.map(([label, align]) => <th key={label} className={align === "right" ? thRightClass : thClass} style={{ color: A.gray1 }}>{label}</th>)}{closeAction && <th className="w-12" aria-label={copy("更多")} />}</tr></thead>
          <tbody>
            {rows.map((line, index) => {
              const fmt = (value: number) => formatCurrencyAmount(value, line.currency || currency);
              const from = oneSource ? "" : source(line);
              return (
                <tr key={line.poLineId} className={`${listRowClass} align-top`} style={listRowStyle(index, rows.length)}>
                  <td className="min-w-[160px] px-4 py-3">
                    <ItemCell sku={line.sku} name={line.itemName} itemId={line.itemId} skuTitle={line.poLineId} skuTestId="po-line-name" under={from}>
                      {line.supplierOverride ? <div className="mt-1"><SupplierOverrideFlag override={line.supplierOverride} testId="po-line-supplier-override" /></div> : null}
                      {warehouses.size > 1 && line.warehouse ? <div className="mt-0.5 text-xs" style={{ color: A.sub }}>{say("To", "送至")} {line.warehouse}</div> : null}
                      {priceHistory?.(line)}
                    </ItemCell>
                  </td>
                  <td className={tdNumericRightClass}>{qty(line.quantity, line.unit)}</td>
                  <td className={tdNumericRightClass}>
                    {count(line.receivedQty)}
                    {line.remainingQty > 0 && line.receivedQty > 0 ? <div className="text-[11px]" style={{ color: A.sub }}>{say(`${formatNumber(line.remainingQty)} to come`, `还差 ${formatNumber(line.remainingQty)}`)}</div> : null}
                    {line.closedQty > 0 ? <div className="text-[11px]" style={{ color: A.sub }} data-testid="po-line-closed-remainder">{say(`${formatNumber(line.closedQty)} closed`, `已关闭 ${formatNumber(line.closedQty)}`)}</div> : null}
                  </td>
                  <td className={tdNumericRightClass}>{count(line.invoicedQty)}</td>
                  <td className={tdNowrapClass}>
                    <div>{day(line.promisedDate)}</div>
                    {line.requiredDate && line.requiredDate !== line.promisedDate ? <div className="text-[11px]" style={{ color: A.sub }}>{say("Needed", "需求")} {day(line.requiredDate)}</div> : null}
                    <div className="mt-1 flex flex-col items-start gap-1 empty:hidden max-sm:flex-row max-sm:flex-wrap max-sm:items-center">
                      {oneState ? null : statusChip(line.status)}
                      {LINE_ATTENTION_RISKS.has(line.risk) ? <StatusChip label={copy(line.risk)} tone={evidenceTone(line.risk)} /> : null}
                      {line.closedQty > 0 && line.closeReason ? <div className="max-w-[120px] whitespace-normal break-words text-[11px]" style={{ color: A.sub }} data-testid="po-line-close-reason">{line.closeReason}</div> : null}
                    </div>
                  </td>
                  <td className={tdNumericRightClass}>
                    <div className="font-semibold">{fmt(line.lineAmount)}</div>
                    {/* Up to 4 decimals when the price has them, so quantity × price is the amount (fresh walk 11/18). */}
                    <div className="text-[11px]" style={{ color: A.sub }}>{say(`${formatUnitPrice(line.unitPrice, line.currency || currency, locale)} each`, `单价 ${formatUnitPrice(line.unitPrice, line.currency || currency, locale)}`)}</div>
                  </td>
                  {closeAction && <td className={rowMenuCellClass}>{closeAction(line, qty(line.remainingQty, line.unit))}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function safeText(value: unknown, fallback = "待补齐") {
  const text = String(value ?? "").trim();
  return text || fallback;
}

// Null when the role cannot see prices or the order has no amount, so the
// page shows a dash rather than $0.00.
const amountsHidden = (record?: { restrictedFields?: string[] } | null) => Boolean(record?.restrictedFields?.includes("amounts"));
const amountOrNull = (value: unknown) => (value === null || value === undefined || value === "" ? null : Number(value));

function poAmount(po?: PurchaseOrder | null): number | null {
  if (!po || amountsHidden(po)) return null;
  const totals = poTotals(po);
  return amountOrNull(po.totalAmount || totals.totalAmount || po.amount);
}

function poLineAmount(line: { quantityOrdered?: number; unitPrice?: number }, po?: PurchaseOrder | null) {
  const direct = toNumber(line.quantityOrdered) * toNumber(line.unitPrice);
  if (direct > 0) return direct;
  const lines = poLinesOf(po);
  const totalQty = lines.reduce((sum, item) => sum + toNumber(item.quantityOrdered), 0);
  const total = poAmount(po) ?? 0;
  return totalQty ? Math.round(total * (toNumber(line.quantityOrdered) / totalQty)) : total;
}

function unitPriceForLine(line: { quantityOrdered?: number; unitPrice?: number; poLineId?: string }, po: PurchaseOrder | null | undefined, facts: ProcurementRuntimeFacts) {
  const direct = toNumber(line.unitPrice);
  if (direct > 0) return direct;
  const invoiceLine = facts.supplierInvoices.flatMap(invoiceLinesOf)
    .find((item) => item.poLine === line.poLineId);
  if (invoiceLine?.unitPrice) return toNumber(invoiceLine.unitPrice);
  const qty = toNumber(line.quantityOrdered);
  return qty ? poLineAmount(line, po) / qty : 0;
}

const invoiceLinesOf = (invoice: SupplierInvoice) => (Array.isArray(invoice.lines) ? invoice.lines : []);

// What the PO detail read adds to a supplier invoice
// (purchaseOrderInvoiceProgress in server/repositories/db-procurement-read-repository.mjs),
// with the supplier's own invoice number the read model carries.
type PoInvoice = SupplierInvoice & {
  supplierInvoiceNumber?: string;
  workflowStatus?: string;
  // The quantity invoiced on each PO line, for the list, whose read has no invoice lines.
  poLineQuantities?: Record<string, number>;
  matchExceptions?: StoryExceptions | null;
  payment?: StoryPayment | null;
};
const poInvoice = (invoice: SupplierInvoice) => invoice as PoInvoice;
// The number people read: the supplier's invoice number, else the record's id.
const invoiceNumberOf = (invoice: SupplierInvoice) => poInvoice(invoice).supplierInvoiceNumber || invoice.invoiceNumber;

// Every supplier invoice of the order, cancelled ones too (the invoice table lists them).
function invoicesForPo(poId: string | undefined, facts: ProcurementRuntimeFacts) {
  return facts.supplierInvoices.filter((invoice) => invoice.relatedPo === poId);
}

// The match statuses that say an invoice has a variance.
const VARIANCE_MATCH_STATUSES = new Set(["差异待处理", "exception", "variance"]);
function storyInvoice(invoice: SupplierInvoice): StoryInvoice {
  const extras = poInvoice(invoice);
  return {
    workflowStatus: extras.workflowStatus,
    status: String(invoice.status || ""),
    matchStatus: String(invoice.matchStatus || ""),
    hasVariance: !isNoInvoiceVariance(invoice.varianceType) || Math.abs(toNumber(invoice.varianceAmount)) >= 0.005 || VARIANCE_MATCH_STATUSES.has(String(invoice.matchStatus || "")),
    quantityVariance: invoiceVarianceCode(invoice.varianceType) === "quantity_variance" || invoiceLinesOf(invoice).some((line) => invoiceVarianceCode(line.varianceType) === "quantity_variance"),
    matchExceptions: extras.matchExceptions ?? null,
    // null: read, no payable; undefined: the read does not say (the PO list).
    payment: extras.payment,
    paid: Boolean(invoice.paid),
    dueDate: invoice.dueDate,
  };
}
const varianceStateOf = (invoice: SupplierInvoice): VarianceState => invoiceVarianceState(storyInvoice(invoice));

// The invoices that count: a cancelled one is no longer matched or owed.
function activeInvoicesForPo(poId: string | undefined, facts: ProcurementRuntimeFacts) {
  return invoicesForPo(poId, facts).filter((invoice) => !isCancelledInvoice(storyInvoice(invoice)));
}
// Whether the read says what each invoice bills on each PO line: its lines,
// or on the PO list (whose read leaves the lines out) the quantities by line.
const invoiceLinesRead = (invoices: SupplierInvoice[]) => invoices.every((invoice) => Array.isArray(invoice.lines) || Boolean(poInvoice(invoice).poLineQuantities));

// An invoice line counts on the PO line it names; one that names none counts
// on the PO line with its SKU when only one has it, else on the only line of
// a single-line PO.
function invoiceLineOnPoLine(invoiceLine: { poLine?: string; sku?: string }, line: { poLineId: string; sku?: string }, lines: Array<{ poLineId: string; sku?: string }>) {
  if (invoiceLine.poLine) return invoiceLine.poLine === line.poLineId;
  const bySku = lines.filter((candidate) => candidate.sku && candidate.sku === invoiceLine.sku);
  return bySku.length === 1 ? bySku[0].poLineId === line.poLineId : lines.length === 1;
}

// The order's lines for its story: ordered, received (accepted) and invoiced
// on its active supplier invoices.
function storyLines(po: PurchaseOrder, facts: ProcurementRuntimeFacts): StoryLine[] {
  const lines = poLinesOf(po);
  const invoices = activeInvoicesForPo(po.po, facts);
  const invoiceLines = invoices.flatMap(invoiceLinesOf);
  // On the PO list the invoices come without lines, with their quantities by PO line.
  const listQuantities = invoices.filter((invoice) => !Array.isArray(invoice.lines)).map((invoice) => poInvoice(invoice).poLineQuantities || {});
  return lines.map((line) => ({
    ordered: toNumber(line.quantityOrdered),
    accepted: toNumber(line.quantityReceived),
    invoiced: invoiceLines.filter((invoiceLine) => invoiceLineOnPoLine(invoiceLine, line, lines)).reduce((sum, invoiceLine) => sum + toNumber(invoiceLine.quantity), 0)
      + listQuantities.reduce((sum, quantities) => sum + toNumber(quantities[line.poLineId]), 0),
    unit: String(line.unit || po.unit || ""),
    earlier: earlierReceived(po, facts, line.poLineId),
    closed: Boolean(line.closedAt),
  }));
}

// StoryLine.earlier, on one line or on the whole order.
function earlierReceived(po: PurchaseOrder, facts: ProcurementRuntimeFacts, poLineId?: string) {
  return earlierReceivedQuantity(grnsForPo(po.po, facts), activeInvoicesForPo(po.po, facts), poLineId);
}

function grnsForPo(poId: string | undefined, facts: ProcurementRuntimeFacts) {
  return facts.receivingDocs.filter((doc) => doc.po === poId);
}

// One name per receipt state, as the order's own status says it: 未收货 Not
// received, 部分收货 Partially received, 全部收货 Fully received.
function receivedStatus(po: PurchaseOrder, facts: ProcurementRuntimeFacts) {
  const totals = poTotals(po);
  const grns = grnsForPo(po.po, facts);
  if (grns.some((doc) => doc.status === "异常处理")) return "异常处理";
  if (totals.totalOrderedQty > 0 && totals.totalReceivedQty >= totals.totalOrderedQty) return "全部收货";
  // Nothing left to arrive once the remainder of every short line is closed.
  const lines = poLinesOf(po);
  if (totals.totalReceivedQty > 0 && lines.some((line) => line.closedAt) && lines.every((line) => lineRemaining(line) <= 0)) return "全部收货";
  if (totals.totalReceivedQty > 0) return "部分收货";
  return "未收货";
}

// The supplier invoices' state: none yet, a variance still to decide, less
// invoiced than ordered (than received, once the order is closed), or all
// invoiced. Payment is a stage of its own (paymentSummary).
function invoiceStatus(po: PurchaseOrder, facts: ProcurementRuntimeFacts) {
  const invoices = activeInvoicesForPo(po.po, facts);
  if (!invoices.length) return "未开票";
  if (invoices.some((invoice) => ["open", "rejected"].includes(varianceStateOf(invoice)))) return "发票差异";
  if (notInvoicedOnPo(po, facts)) return "部分开票";
  return "已开票";
}

// Match statuses that say an invoice matched without a variance.
const MATCHED_INVOICE_STATUSES = new Set(["自动匹配", "已解决", "matched", "已匹配"]);
function matchStatus(po: PurchaseOrder, facts: ProcurementRuntimeFacts) {
  if (purchaseOrderStatusCode(po.status) === "cancelled") return "无需匹配";
  const invoices = activeInvoicesForPo(po.po, facts);
  const grns = grnsForPo(po.po, facts);
  // An invoice is missing only once goods have arrived; before that (an order
  // awaiting approval, or issued and not received) there is nothing to match.
  if (!invoices.length) return grns.some((grn) => !grn.importedHistory) || poTotals(po).totalReceivedQty - earlierReceived(po, facts) > MATCH_QTY_EPSILON ? "缺少发票" : "尚无可匹配";
  if (!grns.length || grns.some((doc) => doc.status === "待收货" || doc.status === "质检中")) return "缺少收货";
  const states = invoices.map((invoice) => ({ invoice, state: varianceStateOf(invoice) }));
  // A variance still waiting on a decision, by its type.
  const open = states.find((entry) => entry.state === "open");
  if (open) {
    const label = invoiceVarianceLabelKey(open.invoice.varianceType);
    return label && label !== "无差异" ? label : "需人工复核";
  }
  if (states.some((entry) => entry.state === "rejected")) return "差异已驳回";
  // An invoice with no variance that has not been matched yet.
  if (states.some(({ invoice, state }) => state === "none" && !MATCHED_INVOICE_STATUSES.has(String(invoice.matchStatus || "")) && !["matched", "approved"].includes(poInvoice(invoice).workflowStatus || ""))) return "待匹配";
  // Every exception approved: the match is settled, with its variance accepted.
  if (states.some((entry) => entry.state === "approved")) return "差异已批准";
  return "已匹配";
}

// What the order still has to invoice, by the invoice status's rule (ordered,
// or received once the order is closed); null when all of it is invoiced, or
// when the read does not say what each invoice bills.
function notInvoicedOnPo(po: PurchaseOrder, facts: ProcurementRuntimeFacts) {
  const invoices = activeInvoicesForPo(po.po, facts);
  if (!invoiceLinesRead(invoices)) return null;
  return notInvoicedOf(storyLines(po, facts), ["closed", "cancelled"].includes(purchaseOrderStatusCode(po.status)));
}

// Every line of the order is on its active supplier invoices: there is nothing
// left to record a supplier invoice for (UI review 7b, finding 4).
function fullyInvoiced(po: PurchaseOrder, facts: ProcurementRuntimeFacts) {
  const invoices = activeInvoicesForPo(po.po, facts);
  return invoices.length > 0 && poLinesOf(po).length > 0 && invoiceLinesRead(invoices) && !notInvoicedOnPo(po, facts);
}

// Paid only once the whole order is invoiced and paid: paid invoices on part
// of the order read partly paid, with what was ordered and what is not invoiced.
function paymentOf(po: PurchaseOrder, facts: ProcurementRuntimeFacts) {
  const invoices = activeInvoicesForPo(po.po, facts);
  return paymentSummary(invoices.map(storyInvoice), { ordered: poAmount(po), notInvoiced: notInvoicedOnPo(po, facts) });
}

// The version of an order the supplier has that it was not sent. One with
// everything received counts: its last change may have taken goods off it.
const unsentRevision = (po: PurchaseOrder) => Boolean(po.revisionNumber) && po.revisionSent === false && ["issued", "partially_received", "fully_received"].includes(purchaseOrderStatusCode(po.status));

// The next action, from what is left. Before the supplier has the order it
// waits on its approver or on being issued; after that, see nextOpenAction.
type PoAction = NextAction | { kind: "change_waiting" } | { kind: "send_revision"; number: number } | { kind: "cancelled" } | { kind: "submit" } | { kind: "awaiting_approval" } | { kind: "rejected"; fromRequest: boolean } | { kind: "issue" };
function nextActionForPo(po: PurchaseOrder, facts: ProcurementRuntimeFacts): PoAction {
  const code = purchaseOrderStatusCode(po.status);
  if (code === "cancelled") return { kind: "cancelled" };
  if (code === "draft") return { kind: "submit" };
  if (code === "pending_approval") return { kind: "awaiting_approval" };
  if (code === "rejected") return { kind: "rejected", fromRequest: Boolean(po.sourceRequest) };
  // A change to the order waits for its approver.
  if (po.pendingChange) return { kind: "change_waiting" };
  // Approved but not issued: the supplier does not have it yet, so nothing
  // can arrive; it is sent first (decision V5).
  if (code === "approved") return { kind: "issue" };
  // The supplier still works from the order before the last change.
  if (unsentRevision(po)) return { kind: "send_revision", number: po.revisionNumber || 0 };
  const invoices = activeInvoicesForPo(po.po, facts);
  return nextOpenAction({
    // A closed or fully received order has nothing more to receive.
    receivable: !["closed", "fully_received", "completed"].includes(code),
    lines: storyLines(po, facts),
    invoices: invoices.map(storyInvoice),
    invoiceLinesKnown: invoiceLinesRead(invoices),
  });
}

// An order's due day by Today's rule (the server's dueDay: the earliest open
// line's promised day), else its expected arrival (design audit V-B-02).
const dueOf = (order: PurchaseOrder) => order.dueDay || order.eta;

function poActionText(action: PoAction, words: StoryWords) {
  const pick = (pair: [string, string]) => (words.language === "en-US" ? pair[0] : pair[1]);
  switch (action.kind) {
    case "cancelled": return pick(["Order cancelled; no receipt required", "订单已取消，无需收货"]);
    case "submit": return pick(["Submit it for approval", "提交审批"]);
    case "awaiting_approval": return pick(["Awaiting approval", "等待审批"]);
    // A rejected PO cannot be revised (that is OC8); its request is approved
    // again once none of its orders is open (design audit L1-09).
    case "rejected": return pick(action.fromRequest ? ["Rejected; its purchase request can be ordered again", "订单已驳回，来源采购申请可重新下单"] : ["Rejected; this order goes no further", "订单已驳回，不再继续处理"]);
    case "change_waiting": return pick(["A change is waiting for approval", "变更等待审批"]);
    case "send_revision": return pick([`Send Rev ${action.number} to the supplier, then mark it sent`, `将第 ${action.number} 版发给供应商，然后标记为已发送`]);
    // The words of the Mark as issued button and its note.
    case "issue": return pick(["Send the PO to the supplier, then mark it issued", "将采购订单发给供应商，然后标记为已下达"]);
    default: return nextActionText(action, words);
  }
}

// Quantities, numbers and money in the interface language, for the story's sentences.
function storyWords(language: string, formatNumber: (value: number) => string, currency?: string): StoryWords {
  return {
    language,
    quantity: (value, unit) => `${formatNumber(value)} ${unitLabel(unit, language, value)}`.trim(),
    number: formatNumber,
    money: (value) => formatCurrencyAmount(value, currency),
  };
}

// The order's five stages in plain words, with exactly one marked current: the
// first stage not finished. A stage is finished only once the one before it is
// (a match or payment of part of the order is not the order's); its note still
// says how far it got. A stage with a problem (a receipt exception, a variance
// to decide) shows as a warning instead.
function poTimeline(po: PurchaseOrder, facts: ProcurementRuntimeFacts, day: (value?: string | null) => string, words: StoryWords, { issuedDay, notIssued, today }: { issuedDay?: string; notIssued: string; today: string }): TimelineStep[] {
  const code = purchaseOrderStatusCode(po.status);
  const receipt = receivedStatus(po, facts);
  const invoice = invoiceStatus(po, facts);
  const match = matchStatus(po, facts);
  const payment = paymentOf(po, facts);
  const placed = !NOT_ISSUED_PO_STATUSES.has(po.status) && !NOT_ISSUED_PO_STATUSES.has(code);
  const received = receipt === "全部收货" || (code === "closed" && receipt !== "异常处理");
  const invoiced = invoice === "已开票";
  const settledMatch = ["已匹配", "差异已批准", "无需匹配"].includes(match);
  const waitingMatch = ["缺少发票", "缺少收货", "尚无可匹配", "待匹配"].includes(match);
  const english = words.language === "en-US";
  // Part of it arrived: how much is still to come. The status beside the
  // number already says "Partially received".
  const toCome = receipt === "部分收货" ? toReceiveOf(storyLines(po, facts)) : null;
  // What is owed, and by when; red only once that day has passed.
  const due = paymentDue(activeInvoicesForPo(po.po, facts).map(storyInvoice));
  const daysLate = due && today ? daysBetween(due.day, today) : 0;
  const paymentNote = <>
    {paymentAmountsText(payment, words) || paymentStateLabel(payment.state, words.language)}
    {due && (daysLate > 0
      ? <span className="block font-medium text-red-700" data-testid="po-payment-due">{english ? (daysLate === 1 ? "1 day late" : `${words.number(daysLate)} days late`) : `逾期 ${words.number(daysLate)} 天`}</span>
      : <span className="block" data-testid="po-payment-due">{english ? (due.more ? "First due " : "Due ") : due.more ? "最早到期 " : "到期 "}{day(due.day)}</span>)}
  </>;
  const steps: Array<{ label: string; done: boolean; warning?: boolean; helper: React.ReactNode }> = [
    { label: "下单", done: placed, helper: placed ? day(issuedDay || po.orderDate || po.created) : notIssued },
    { label: "收货", done: received, warning: receipt === "异常处理", helper: toCome ? toComeText(toCome, words) : receipt },
    // "开票" / "Invoice": short enough for one line on a phone with five steps.
    { label: "开票", done: invoiced, warning: invoice === "发票差异", helper: invoice },
    { label: "三单匹配", done: invoiced && settledMatch, warning: !settledMatch && !waitingMatch, helper: match },
    { label: "付款", done: invoiced && payment.state === "paid", helper: paymentNote },
  ];
  const current = code === "cancelled" ? -1 : steps.findIndex((step) => !step.done);
  return steps.map((step, index) => ({
    label: step.label,
    status: step.done ? "done" : step.warning ? "warning" : index === current ? "current" : "pending",
    helper: step.helper,
  }));
}

// Statuses before the order reaches the supplier: its lines wait on the order,
// not on a receipt.
const NOT_ISSUED_PO_STATUSES = new Set(["draft", "pending_approval", "approved", "rejected", "草稿", "待审批", "已审批", "已驳回"]);

// A line's receipt state from its quantities, in the words the order's status
// uses: 未收货, 部分收货, 全部收货 (a closed line says so).
function lineReceiptStatus(status: string | undefined, ordered: number, received: number) {
  if (status === "closed") return lineStatusLabel(status);
  if (ordered > 0 && received >= ordered) return "全部收货";
  if (received > 0) return "部分收货";
  return "未收货";
}

// The number people read; the id (po) stays in links and calls.
function purchaseOrderNumber(order: PurchaseOrder) {
  return documentNumberFor("purchase_order", order.po, order.number || order.orderNumber);
}

// sourceNumbers: the source request's and RFQ's document numbers, shown in place of their ids.
function buildPoLineRows(po: PurchaseOrder, facts: ProcurementRuntimeFacts, sourceNumbers: { request?: string; rfq?: string } = {}): PoEvidenceRow[] {
  const cancelled = ["cancelled", "已取消"].includes(po.status);
  const notIssued = NOT_ISSUED_PO_STATUSES.has(String(po.status));
  const lines = poLinesOf(po);
  const invoiceLines = activeInvoicesForPo(po.po, facts).flatMap(invoiceLinesOf);
  return lines.map((line, index) => {
    const invoiceQty = invoiceLines
      .filter((invoiceLine) => invoiceLineOnPoLine(invoiceLine, line, lines))
      .reduce((sum, invoiceLine) => sum + toNumber(invoiceLine.quantity), 0);
    const ordered = toNumber(line.quantityOrdered);
    const received = toNumber(line.quantityReceived);
    const remaining = lineRemaining(line);
    const unitPrice = unitPriceForLine(line, po, facts);
    return {
      poLineId: line.poLineId,
      lineNumber: index + 1,
      itemId: line.itemId,
      currency: line.currency || po.currency,
      sourcePrLine: line.sourcePurchaseRequestNumber || (po.sourceRequest ? sourceNumbers.request || po.sourceRequest : "无采购申请"),
      sourceRfqLine: po.sourceRfq ? sourceNumbers.rfq || po.sourceRfq : "未经询价",
      sku: safeText(line.sku, po.sourceSku || "SKU 待补齐"),
      itemName: safeText(line.itemName, po.sourceName || "物料名称待补齐"),
      quantity: ordered,
      unit: safeText(line.unit, po.unit || ""),
      unitPrice,
      lineAmount: poLineAmount(line, po),
      warehouse: String(line.warehouseId || po.warehouseId || ""),
      requiredDate: safeText(line.requiredDate || po.eta, "需求日期待补齐"),
      promisedDate: safeText(line.promisedDate || po.eta, "预计到货待补齐"),
      receivedQty: received,
      remainingQty: remaining,
      invoicedQty: invoiceQty,
      uninvoicedQty: Math.max(0, ordered - invoiceQty),
      status: cancelled ? "已取消" : notIssued ? String(po.status) : lineReceiptStatus(line.status, ordered, received),
      // No receipt risk before the order is issued: nothing is due yet.
      risk: cancelled ? "无需收货" : notIssued ? "" : remaining > 0 && invoiceQty > received ? "已票未收风险" : remaining > 0 ? "未收货风险" : invoiceQty < received ? "已收未票风险" : "低风险",
      closedQty: line.closedAt ? Math.max(0, ordered - received) : 0,
      closeReason: String(line.closeReason || ""),
      supplierOverride: line.supplierOverride || null,
    };
  });
}

// The placeholder for a receipt or invoice line that names no PO line.
const MISSING_PO_LINE = "采购订单行待补齐";

// A receipt's state as a status code the shared labels know: posted or
// reversed once it is, cancelled, else where its workflow stands.
type PoReceipt = ReceivingDoc & { workflowStatus?: string; postingStatus?: string };
function receiptStatusCode(grn: ReceivingDoc) {
  const { postingStatus, workflowStatus } = grn as PoReceipt;
  if (postingStatus === "posted" || postingStatus === "reversed") return postingStatus;
  if (workflowStatus === "cancelled") return "cancelled";
  return workflowStatus || postingStatus || String(grn.status || "");
}
// The GRN number people read; the id when the receipt has none.
const receiptNumberOf = (grn: ReceivingDoc) => grn.documentNumber || grn.grn;

const roundCents = (value: number) => Math.round(value * 100) / 100;

function buildGrnRows(po: PurchaseOrder, facts: ProcurementRuntimeFacts): GrnEvidenceRow[] {
  const poLines = poLinesOf(po);
  const invoiceLines = activeInvoicesForPo(po.po, facts).flatMap(invoiceLinesOf);
  return grnsForPo(po.po, facts).flatMap((grn) => {
    const lines = grnLinesOf(grn);
    return lines.map((line, index) => {
      const poLine = poLines.find((item) => item.poLineId === line.poLineId) || poLines[index] || poLines[0];
      const grnLineId = safeText(line.grnLineId, `${grn.grn}-L${String(index + 1).padStart(3, "0")}`);
      // An invoice line belongs to a receipt line only when it names it.
      const invoicedOn = invoiceLines.filter((invoiceLine) => invoiceLine.grnLine && invoiceLine.grnLine === line.grnLineId);
      // The order's price when the goods were received (it may have changed since).
      const unitPrice = toNumber(line.orderUnitPrice) || unitPriceForLine(poLine || {}, po, facts);
      const rejectedQty = toNumber(line.rejectedQty);
      // Accepted into stock: what the PO line counts as received and what is
      // invoiced against. A line recorded with neither (older rows) counts
      // what arrived.
      const acceptedQty = toNumber(line.acceptedQty) || (rejectedQty ? 0 : toNumber(line.receivedQty));
      const stored = (Array.isArray(grn.lines) ? grn.lines[index] : undefined) as Record<string, unknown> | undefined;
      return {
        grn: grn.grn,
        receiptNumber: receiptNumberOf(grn),
        receiptStatus: receiptStatusCode(grn),
        grnLineId,
        grnLineNumber: index + 1,
        po: po.po,
        poLineId: safeText(line.poLineId || poLine?.poLineId, MISSING_PO_LINE),
        supplier: grn.supplier,
        sku: safeText(line.sku || poLine?.sku, "SKU 待补齐"),
        acceptedQty,
        rejectedQty,
        rejectionReason: String(stored?.rejectionReason ?? "").trim(),
        unit: safeText(line.unit || poLine?.unit, ""),
        arrived: grn.arrived,
        receiver: safeText(grn.receiver, "收货人待补齐"),
        unitPrice,
        lineAmount: roundCents(unitPrice * acceptedQty),
        status: grn.status,
        qcStatus: rejectedQty > 0 ? "质检异常" : grn.status === "质检中" ? "质检中" : "通过",
        invoiceLineIds: invoicedOn.map((invoiceLine) => invoiceLine.lineId),
      };
    });
  });
}

// An invoice's match state in the page's words: its variance waiting on a
// decision (by type), decided (approved or rejected), matched, or not matched yet.
function invoiceMatchState(invoice: SupplierInvoice) {
  if (isCancelledInvoice(storyInvoice(invoice))) return "已取消";
  const state = varianceStateOf(invoice);
  if (state === "open") {
    const label = invoiceVarianceLabelKey(invoice.varianceType);
    return label && label !== "无差异" ? label : "需人工复核";
  }
  if (state === "rejected") return "差异已驳回";
  if (state === "approved") return "差异已批准";
  return MATCHED_INVOICE_STATUSES.has(String(invoice.matchStatus || "")) || ["matched", "approved"].includes(poInvoice(invoice).workflowStatus || "") ? "已匹配" : "待匹配";
}

function buildInvoiceRows(po: PurchaseOrder, facts: ProcurementRuntimeFacts): InvoiceEvidenceRow[] {
  return invoicesForPo(po.po, facts).flatMap((invoice) => {
    const story = storyInvoice(invoice);
    // An invoice recorded without lines shows as one line; it names no
    // receipt line, so it is linked to none.
    const invoiceLines = invoiceLinesOf(invoice).length ? invoiceLinesOf(invoice) : [{
      lineId: `${invoice.invoiceNumber}-SUMMARY`,
      sku: po.sourceSku || "",
      name: po.sourceName || "",
      poLine: po.lines?.[0]?.poLineId,
      grnLine: "",
      quantity: po.received || 0,
      unit: po.lines?.[0]?.unit || "",
      unitPrice: po.lines?.[0]?.unitPrice || 0,
      taxRate: 0,
      taxAmount: invoice.tax || 0,
      lineSubtotal: invoice.subtotal || invoice.total || 0,
      lineTotal: invoice.total || 0,
      varianceType: invoice.varianceType,
      varianceAmount: invoice.varianceAmount,
    }];
    const single = invoiceLines.length === 1;
    const differences = invoiceLines.map((line) => invoiceLineVariance(invoice, line, (po.lines || []).find((entry) => entry.poLineId === line.poLine)?.unitPrice));
    // The lines the invoice's difference comes from carry it. When no line shows
    // one (a quantity difference, or prices hidden), each names its type only.
    const located = differences.some(Boolean);
    return invoiceLines.map((line, index) => {
      const varianceAmount = differences[index] || (single ? toNumber(invoice.varianceAmount) : 0);
      const typed = isNoInvoiceVariance(line.varianceType) && (varianceAmount || !located) ? invoice.varianceType : line.varianceType;
      return {
      currency: invoice.currency,
      invoiceNumber: invoice.invoiceNumber,
      displayNumber: invoiceNumberOf(invoice),
      invoiceLineId: line.lineId,
      invoiceLineNumber: index + 1,
      supplier: invoice.supplier,
      po: invoice.relatedPo,
      poLineId: safeText(line.poLine, MISSING_PO_LINE),
      grnLineId: String(line.grnLine || ""),
      sku: safeText(line.sku, "SKU 待补齐"),
      quantity: toNumber(line.quantity),
      unit: safeText(line.unit, ""),
      unitPrice: toNumber(line.unitPrice),
      invoiceAmount: toNumber(line.lineSubtotal),
      taxAmount: toNumber(line.taxAmount),
      totalAmount: toNumber(line.lineTotal),
      invoiceDate: invoice.invoiceDate,
      dueDate: invoice.dueDate,
      matchState: invoiceMatchState(invoice),
      varianceType: invoiceVarianceLabelKey(typed),
      varianceAmount,
      hasVariance: story.hasVariance && !isNoInvoiceVariance(typed),
      payment: story.payment ?? null,
      risk: isNoInvoiceVariance(typed) ? "低风险" : "需人工复核",
      };
    });
  });
}

// Below a cent (or a ten-thousandth of a unit) a difference is rounding.
const MATCH_MONEY_EPSILON = 0.005;
const MATCH_QTY_EPSILON = 0.00005;

// The match checks only what was invoiced: its price against the PO, and its
// quantity against what was received. An open receiving gap (ordered, not yet
// received) and a received quantity not yet invoiced are not variances.
function matchStatusForLine(row: Omit<MatchEvidenceRow, "status" | "suggestedAction">) {
  // "尚未收货" / "尚未开票" are the placeholders for a line with no receipt or invoice yet.
  const received = row.receivedQty > MATCH_QTY_EPSILON;
  const hasReceipt = Boolean(row.grnLineId) && !row.grnLineId.includes("待补齐") && row.grnLineId !== "尚未收货";
  const invoiced = row.invoiceQty > MATCH_QTY_EPSILON || (Boolean(row.invoiceLineId) && !row.invoiceLineId.includes("待补齐") && row.invoiceLineId !== "尚未开票");
  if (!invoiced) return received ? "已收未票" : hasReceipt ? "缺少发票" : "缺少收货";
  if (row.qtyVariance > MATCH_QTY_EPSILON) return received ? "数量差异" : "已票未收";
  if (Math.abs(row.priceVariance) >= MATCH_MONEY_EPSILON) return "价格差异";
  if (Math.abs(row.amountVariance) >= MATCH_MONEY_EPSILON) return "金额差异";
  return "已匹配";
}

const NOTHING_TO_DO: [string, string] = ["Nothing to do", "无需处理"];
const LINE_VARIANCE_STATUSES = new Set(["数量差异", "价格差异", "金额差异"]);
function suggestedActionForStatus(status: string, invoiceGap = 0): [string, string] {
  if (status === "缺少收货") return ["Record the receipt", "登记收货"];
  if (status === "缺少发票" || status === "已收未票") return ["Record the supplier invoice", "录入采购发票"];
  if (status === "已票未收" || status === "数量差异") return ["Review the receipt", "复核收货记录"];
  if (status === "价格差异" || status === "金额差异") return ["Review the supplier invoice", "复核采购发票"];
  if (status === "差异已驳回") return ["Ask the supplier for a corrected invoice", "请供应商更正发票"];
  // Matched so far; the rest of what was received is still to be invoiced.
  if (invoiceGap > MATCH_QTY_EPSILON) return ["Record the supplier invoice for the rest", "为其余数量录入采购发票"];
  return NOTHING_TO_DO;
}

function buildMatchRows(po: PurchaseOrder, facts: ProcurementRuntimeFacts): MatchEvidenceRow[] {
  const grnRows = buildGrnRows(po, facts);
  const activeIds = new Set(activeInvoicesForPo(po.po, facts).map((invoice) => invoice.invoiceNumber));
  const invoiceRows = buildInvoiceRows(po, facts).filter((row) => activeIds.has(row.invoiceNumber));
  const invoices = new Map(invoicesForPo(po.po, facts).map((invoice) => [invoice.invoiceNumber, invoice]));
  const poLines = buildPoLineRows(po, facts);
  // An invoice line without a PO line reference counts on the PO line with its
  // SKU when only one has it, else on the only line of a single-line PO.
  const onLine = (row: InvoiceEvidenceRow, line: PoEvidenceRow) => {
    if (row.poLineId !== MISSING_PO_LINE) return row.poLineId === line.poLineId;
    const bySku = poLines.filter((candidate) => candidate.sku === row.sku);
    return bySku.length === 1 ? bySku[0] === line : poLines.length === 1;
  };
  return poLines.map((line) => {
    const grnLines = grnRows.filter((row) => row.poLineId === line.poLineId);
    const invoiceLines = invoiceRows.filter((row) => onLine(row, line));
    // Received is what was accepted on the PO line; the receipt lines only
    // stand in when the PO line has none recorded.
    const receivedQty = line.receivedQty > 0 || !grnLines.length ? line.receivedQty : grnLines.reduce((sum, row) => sum + row.acceptedQty, 0);
    const invoiceQty = invoiceLines.reduce((sum, row) => sum + row.quantity, 0);
    const invoiceAmount = invoiceLines.reduce((sum, row) => sum + row.invoiceAmount, 0);
    // Each invoice line against the order's price when its goods were received.
    const priceOf = (row: InvoiceEvidenceRow) => grnLines.find((receipt) => receipt.grnLineId === row.grnLineId)?.unitPrice || line.unitPrice;
    const expectedAmount = invoiceLines.reduce((sum, row) => sum + row.quantity * priceOf(row), 0);
    const earlier = earlierReceived(po, facts, line.poLineId);
    const invoiceIds = [...new Set(invoiceLines.map((row) => row.invoiceNumber))];
    const base = {
      poLineId: line.poLineId,
      grnLineId: grnLines[0]?.grnLineId || "尚未收货",
      invoiceLineId: invoiceLines[0]?.invoiceLineId || "尚未开票",
      receiptIds: [...new Set(grnLines.map((row) => row.grn))],
      invoiceIds,
      moreInvoiceLines: Math.max(0, invoiceLines.length - 1),
      poQty: line.quantity,
      receivedQty,
      invoiceQty,
      poUnitPrice: invoiceLines.length === 1 ? priceOf(invoiceLines[0]) : invoiceQty ? expectedAmount / invoiceQty : line.unitPrice,
      invoiceUnitPrice: invoiceLines.length === 1 ? invoiceLines[0].unitPrice : invoiceQty ? invoiceAmount / invoiceQty : 0,
      expectedAmount,
      invoiceAmount,
      taxAmount: invoiceLines.reduce((sum, row) => sum + row.taxAmount, 0),
      qtyVariance: Math.max(0, invoiceQty - receivedQty),
      priceVariance: invoiceLines.reduce((sum, row) => sum + (row.unitPrice - priceOf(row)) * row.quantity, 0),
      amountVariance: invoiceAmount - expectedAmount,
      receivingGap: Math.max(0, line.quantity - receivedQty),
      invoiceGap: Math.max(0, receivedQty - earlier - invoiceQty),
    };
    // Everything received so far came in with the import: no invoice is missing.
    let status = earlier > 0 && !invoiceLines.length && base.invoiceGap <= MATCH_QTY_EPSILON ? "尚无可匹配" : matchStatusForLine(base);
    // A variance on the line is settled once each invoice that carries one
    // had its exceptions approved; rejected, it waits on a corrected invoice.
    if (LINE_VARIANCE_STATUSES.has(status)) {
      const states = invoiceIds.map((id) => invoices.get(id)).filter((invoice): invoice is SupplierInvoice => Boolean(invoice)).map(varianceStateOf).filter((state) => state !== "none");
      if (states.includes("rejected")) status = "差异已驳回";
      else if (states.length && states.every((state) => state === "approved")) status = "差异已批准";
    }
    return { ...base, status, suggestedAction: suggestedActionForStatus(status, base.invoiceGap) };
  });
}

function dataLimitations() {
  return [
    "当前仅基于工作区内 PR、询价单、PO、GRN 和发票记录判断。",
    "部分收货记录或发票记录可能尚未完整读取。",
    "当前不执行真实收货、库存过账、发票过账或付款。",
    "三单匹配结论仅用于内部复核，需业务负责人确认。",
    "应计和未开票金额仅为协同可见性，不形成会计分录。",
  ];
}


const STEP_COLORS: Record<TimelineStep["status"], string> = { done: A.success, current: A.blue, warning: A.orange, blocked: A.red, pending: A.gray3 };

// The order's progress as equal-width steps: a dot on a line, its label and
// note below, so long labels and dates wrap within their own step.
function PoProgress({ steps }: { steps: TimelineStep[] }) {
  const copy = usePageCopy();
  return (
    <Card className="p-4 max-sm:px-2" data-testid="po-progress">
      {/* Five steps fit a phone: no sideways scroll, the labels wrap. */}
      <div>
        <ol className="grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
          {steps.map((step, index) => {
            const color = STEP_COLORS[step.status];
            const next = steps[index + 1];
            return (
              <li key={step.label} className="relative text-center sm:px-2" aria-current={step.status === "current" ? "step" : undefined}>
                {next ? <span aria-hidden className="absolute left-1/2 top-[7px] h-0.5 w-full" style={{ background: next.status === "pending" ? A.gray4 : color }} /> : null}
                <span aria-hidden className="relative mx-auto block h-4 w-4 rounded-full" style={{ background: color, boxShadow: `0 0 0 3px ${color}22` }} />
                <div className="mt-2 text-xs font-semibold leading-4" style={{ color: step.status === "pending" ? A.gray1 : A.label }}>{copy(step.label)}</div>
                {step.helper ? <div className="fc-caption mt-0.5 break-words leading-4" style={{ color: A.gray2 }}>{typeof step.helper === "string" ? copy(step.helper) : step.helper}</div> : null}
              </li>
            );
          })}
        </ol>
      </div>
    </Card>
  );
}

// The order's receipts, its supplier invoices and their match. The lines above
// already say what was received and invoiced, so each is a name and one line
// about it; its lines open under them on a click, when something in them needs
// someone, or when a link on the page points here.
function EvidenceFold({ title, line, startOpen = false, reveal, testId, children }: { title: string; line: React.ReactNode; startOpen?: boolean; reveal: boolean; testId: string; children?: React.ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  useEffect(() => { if (reveal) setOpen(true); }, [reveal]);
  return <FoldCard title={title} line={line} open={open} onToggle={() => setOpen(!open)} toggleTestId={`${testId}-toggle`} data-testid={`${testId}-fold`}>{children}</FoldCard>;
}

// Receipt, invoice and match lines: fixed columns that fit a 750 px window.
// Below 640 px each row is a card (listTableCardsRef): the first column names
// it, the status column sits beside it, the other cells follow with their
// column names.
type EvidenceColumn<T> = { key: string; label: string; width: number; align?: "right"; render: (row: T) => React.ReactNode };
const evidenceHeadClass = `px-3 py-2.5 align-bottom ${typography.tableHeader}`;
function EvidenceTable<T>({ columns, rows, rowKey, testId }: { columns: EvidenceColumn<T>[]; rows: T[]; rowKey: (row: T, index: number) => string; testId: string }) {
  const minWidth = columns.reduce((sum, column) => sum + column.width, 0);
  return (
    <div className="-mx-5 -mb-5" style={{ borderTop: `0.5px solid ${A.border}` }} data-testid={testId}>
      <div className={tableScrollClass} ref={listTableCardsRef}>
        <table className={`w-full table-fixed text-left ${tableBodyTextClass}`} style={{ minWidth }}>
          <colgroup>{columns.map((column) => <col key={column.key} style={{ width: column.width }} />)}</colgroup>
          <thead>
            <tr style={listHeadRowStyle}>
              {columns.map((column) => (
                <th key={column.key} scope="col" className={`${evidenceHeadClass} ${column.align === "right" ? "text-right" : "text-left"}`} style={{ color: A.gray1 }}>{column.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowKey(row, rowIndex)} className={listRowClass} style={listRowStyle(rowIndex, rows.length)}>
                {columns.map((column) => (
                  <td key={column.key} className={`px-3 py-2.5 align-top ${column.align === "right" ? "text-right tabular-nums" : ""}`} style={{ color: A.label }}>{column.render(row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// A second line under a cell's main value.
function Sub({ children }: { children: React.ReactNode }) {
  return <div className="mt-0.5 text-[11px] leading-4" style={{ color: A.sub }}>{children}</div>;
}

// At least 36 px tall on a phone, where they are tapped (UI review 7b, finding 7).
const relatedLinkClass = `inline-flex items-center ${typography.denseButton} text-blue-600 hover:underline rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-200 max-sm:min-h-9`;
// A receipt or invoice number in the evidence tables: a link-sized button,
// 36 px tall on a phone.
const evidenceLinkClass = "max-sm:inline-flex max-sm:min-h-9 max-sm:items-center";

// The list's filters from the address. A status the list does not offer
// (or a legacy Chinese one) is read as its code, else as All.
function filtersFromAddress(searchParams: URLSearchParams): PurchaseOrderWorkbenchFilters {
  const status = purchaseOrderStatusCode(searchParams.get("status") || "全部");
  return {
    ...defaultPurchaseOrderWorkbenchFilters,
    search: searchParams.get("q") || searchParams.get("po") || "",
    supplier: searchParams.get("supplier") || "",
    skuOrItem: searchParams.get("item") || "",
    status: (purchaseOrderStatusFilterOptions as readonly string[]).includes(status) ? status : "全部",
    source: searchParams.get("source") || "全部",
    owner: searchParams.get("owner") || "",
    etaFrom: searchParams.get("etaFrom") || "",
    etaTo: searchParams.get("etaTo") || "",
  };
}

export default function PurchasingOrdersPage({
  focus,
  onNavigate,
  onActiveContextChange,
}: {
  focus?: { entityType: string; entityId: string; focusArea?: "exception" | "receiving" | "invoice" | "inventory" | "evidence" | "receiving-invoice-variance"; at: number } | null;
  onNavigate?: NavigateFn;
  onActiveContextChange?: (context: ActiveContext | null) => void;
}) {
  const copy = usePageCopy();
  const priceCopy = usePriceHistoryCopy();
  const { t, timezone, language, formatNumber, workspaceToday } = useI18n();
  const say = useSay();
  const day = useCalendarDay();
  // "供应商" alone is the Suppliers module name; a column holds one supplier.
  const supplierLabel = language === "en-US" ? "Supplier" : "供应商";
  const receiptInvoiceLabel = language === "en-US" ? "Receipt / invoice" : "收货 / 发票";
  const warehouseName = useWarehouseNames();
  const canOpenRoute = useRouteAvailability();
  const permissions = usePermissionSet();
  const location = useLocation();
  const routerNavigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const detailIdFromUrl = location.pathname.match(/^\/app\/procurement\/orders\/([^/]+)$/)?.[1];
  const canonicalDetailId = detailIdFromUrl ? decodeURIComponent(detailIdFromUrl) : "";
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [receivingRecords, setReceivingRecords] = useState<ReceivingDoc[]>([]);
  const [invoiceRecords, setInvoiceRecords] = useState<SupplierInvoice[]>([]);
  const [summary, setSummary] = useState<PurchaseOrderWorkbenchSummary | null>(null);
  const [loading, setLoading] = useState(true);
  // The address the data on the page was read for: the list ("") or one
  // order's id. The list's orders carry only the line fields the list uses,
  // so the detail never draws from them, and neither view shows the other's
  // data for the moment between a navigation and its read.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const loadedForAddress = loadedFor === canonicalDetailId;
  // The failed read, shown as a translated sentence (its code in the tooltip).
  const [loadError, setLoadError] = useState<{ error: unknown } | null>(null);
  const filtersInAddress = useMemo(() => filtersFromAddress(searchParams), [searchParams.toString()]);
  const [filters, setFilters] = useState<PurchaseOrderWorkbenchFilters>(filtersInAddress);
  useEffect(() => {
    setFilters((current) => (JSON.stringify(current) === JSON.stringify(filtersInAddress) ? current : filtersInAddress));
  }, [filtersInAddress]);
  const [selectedId, setSelectedId] = useState(canonicalDetailId);
  const viewMode: PurchaseOrderViewMode = canonicalDetailId ? "detail" : "list";
  const [highlightedArea, setHighlightedArea] = useState("");
  // The late order whose follow-up to the supplier is open on its page.
  const [followingUp, setFollowingUp] = useState("");
  const fulfillmentFocusRef = useRef<HTMLElement | null>(null);
  const facts = useMemo<ProcurementRuntimeFacts>(() => ({
    receivingDocs: receivingRecords,
    supplierInvoices: invoiceRecords,
  }), [receivingRecords, invoiceRecords]);

  const loadWorkbench = React.useCallback(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    // The detail reads only its order, with that order's receipts and
    // invoices; the list reads every order.
    const read: Promise<PurchaseOrderWorkbenchPayload> = canonicalDetailId
      ? apiJson<PurchaseOrderDetailPayload>(`/api/purchase-orders-workbench/${encodeURIComponent(canonicalDetailId)}`)
        .then(({ purchaseOrder, ...rest }) => ({ ...rest, purchaseOrders: purchaseOrder ? [purchaseOrder] : [] }))
      : apiJson<PurchaseOrderWorkbenchPayload>("/api/purchase-orders-workbench?view=list");
    read
      .then((data) => {
        if (!alive) return;
        rememberDocumentNumbers("purchase_order", data.purchaseOrders, (order) => [order.po, order.number || order.orderNumber]);
        setOrders(data.purchaseOrders || []);
        setReceivingRecords(data.receivingDocs || []);
        setInvoiceRecords(data.supplierInvoices || []);
        setSummary(data.summary || null);
        // The address may name the order by its number; the page keeps its id.
        setSelectedId(canonicalDetailId ? data.purchaseOrders?.[0]?.po || canonicalDetailId : "");
        setLoadedFor(canonicalDetailId);
      })
      .catch((error) => {
        if (!alive) return;
        setOrders([]);
        setReceivingRecords([]);
        setInvoiceRecords([]);
        setSummary(null);
        setLoadedFor(canonicalDetailId);
        // An order that is not there (or not in this workspace) is "not
        // found", not a failed read.
        if (canonicalDetailId && error instanceof ApiError && error.status === 404) return;
        setLoadError({ error });
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [canonicalDetailId]);

  useEffect(() => loadWorkbench(), [loadWorkbench]);
  // A change saved in the assistant beside the page shows here too.
  useEffect(() => {
    const reread = () => { loadWorkbench(); };
    window.addEventListener(ORDER_CHANGED_EVENT, reread);
    return () => window.removeEventListener(ORDER_CHANGED_EVENT, reread);
  }, [loadWorkbench]);

  useEffect(() => {
    setSelectedId(canonicalDetailId);
  }, [canonicalDetailId]);

  useEffect(() => {
    if (loading || !loadedForAddress || viewMode !== "detail" || focus?.entityType !== "purchase_order" || focus.entityId !== selectedId || !focus.focusArea) return;
    const area = focus.focusArea === "evidence" ? "receiving-invoice-variance" : focus.focusArea || "receiving-invoice-variance";
    setHighlightedArea(area);
    const target = fulfillmentFocusRef.current;
    const frame = window.requestAnimationFrame(() => target?.scrollIntoView({ behavior: "smooth", block: "start" }));
    const timer = window.setTimeout(() => setHighlightedArea(""), 5000);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [focus?.at, focus?.entityId, focus?.entityType, focus?.focusArea, loading, loadedForAddress, selectedId, viewMode]);

  // "open" is the report definition: committed and still to receive.
  const openOrderIds = useMemo(() => (summary ? new Set(summary.openPurchaseOrderIds || []) : undefined), [summary]);
  // Overdue: open, with an expected arrival before today in the workspace timezone.
  // The same day and due day as "N days late" below (design audit B3, V-B-02).
  const overdueOnly = searchParams.get("overdue") === "true";
  const overdueOpen = (order: PurchaseOrder) => isOverdueOpen(Boolean(openOrderIds?.has(order.po)), dueOf(order) ? String(dueOf(order)) : null, workspaceToday);
  const setOverdueOnly = (on: boolean) => {
    const params = new URLSearchParams(searchParams);
    if (on) params.set("overdue", "true"); else params.delete("overdue");
    setSearchParams(params, { replace: true });
  };
  // Every filter but Overdue; the overdue line counts within these, so its
  // number is what "Show only these" shows.
  const supplierInAddress = searchParams.get("supplier");
  const matchingOtherFilters = filterPurchaseOrdersForWorkbench(orders, filters, openOrderIds).filter((order) => !supplierInAddress || order.supplier === supplierInAddress);
  const filtered = overdueOnly ? matchingOtherFilters.filter(overdueOpen) : matchingOtherFilters;
  // The open orders past their expected arrival among those the other filters
  // match; the line above the list offers them (product review 2026-11-20).
  const overdueCount = matchingOtherFilters.filter(overdueOpen).length;
  // One page of the list is drawn, as on the other long lists; search and
  // filters run over every order, and a new search starts at page 1.
  const paged = usePagedRows(filtered, PO_LIST_PAGE_SIZE, searchParams.toString());
  const entryRules = usePurchaseOrderEntryRules();
  // Tick several orders and submit, approve or mark them issued in one go.
  const bulk = useBulkSteps<PurchaseOrder>({
    rows: viewMode === "list" ? orders : [],
    pageRows: viewMode === "list" ? paged.pageRows : [],
    idOf: (order) => order.po,
    lineOf: (order) => ({ name: purchaseOrderNumber(order), detail: order.supplier, amount: poAmount(order), currency: order.currency }),
    stepOf: entryRules.nextStep,
    noun: { one: "order", many: "orders", zh: "张采购订单" },
    money: formatCurrencyAmount,
    send: (order, step) => apiJson(`/api/procurement/orders/${encodeURIComponent(order.po)}/${step}`, { method: "POST", body: JSON.stringify({ expectedVersion: order.version, reason: "" }) }),
    reasonOf: (error) => procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"]),
    reload: loadWorkbench,
    testId: "po-bulk",
  });
  const selectedPO = loadedForAddress ? orders.find((order) => order.po === selectedId) ?? null : null;
  const selectedPOTotals = poTotals(selectedPO);
  // People read document numbers; the ids stay in links and calls.
  const selectedPONumber = selectedPO ? purchaseOrderNumber(selectedPO) : "";
  const sourceRequestNumber = useDocumentNumber("purchase_request", selectedPO?.sourceRequest, selectedPO?.prNumber);
  const sourceRfqNumber = useDocumentNumber("rfq", selectedPO?.sourceRfq, selectedPO?.rfqNumber);
  // The breadcrumb names the order by its number, not the id in the address.
  useDetailCrumb(viewMode === "detail" ? selectedPONumber : null);
  const lineName = useLineName();
  // The receipt, invoice and match tables name a line by its SKU, as the line
  // cards do, with its position only when the order has that SKU twice; a
  // placeholder ("not received yet") is translated, and an id the page cannot
  // place is shown as it is.
  const poLineLabel = (id: string) => {
    const lines = poLinesOf(selectedPO);
    const position = lines.findIndex((line) => line.poLineId === id);
    if (position < 0) return copy(id);
    const { sku } = lines[position];
    if (!sku) return lineName(position + 1);
    return lines.filter((line) => line.sku === sku).length > 1 ? `${sku} · ${lineName(position + 1)}` : sku;
  };
  // The receipt's number for one of its lines, never its id; "" for a line the
  // page cannot place.
  const receiptLineLabel = (id: string) => {
    const grn = receivingRecords.find((record) => grnLinesOf(record).some((line) => line.grnLineId === id));
    return grn ? receiptNumberOf(grn) : "";
  };
  // A line id for a tooltip: none for the "no receipt / invoice yet"
  // placeholders (尚未收货, 尚未开票, 待补齐), which are markers, not ids.
  const lineIdTitle = (id: string) => (!id || /尚未|待补齐/.test(id) ? undefined : id);
  // The supplier's invoice number for one of its lines, never the record's id.
  const invoiceLineLabel = (id: string) => {
    const invoice = invoiceRecords.find((record) => invoiceLinesOf(record).some((line) => line.lineId === id));
    return invoice ? invoiceNumberOf(invoice) : "";
  };
  // The numbers of receipts and supplier invoices, by id.
  const receiptNumberFor = (id: string) => {
    const grn = receivingRecords.find((doc) => doc.grn === id);
    return grn ? receiptNumberOf(grn) : id;
  };
  const invoiceNumberFor = (id: string) => {
    const invoice = invoiceRecords.find((record) => record.invoiceNumber === id);
    return invoice ? invoiceNumberOf(invoice) : id;
  };
  // A status code (posted, cancelled …) in the interface language.
  const codeLabel = (code: string) => statusCodeLabel(code, language) || copy(code);
  // Quantities, numbers and money for the order's story sentences.
  const words = (currency?: string) => storyWords(language, formatNumber, currency);
  // Earlier PO prices for each line's item, unit and currency, in one
  // request. The server leaves this PO out and, once it is issued, every PO
  // dated after it. Display only.
  // A fully invoiced order offers no supplier invoice entry.
  const selectedPOFullyInvoiced = selectedPO ? fullyInvoiced(selectedPO, facts) : false;
  const orderRevisions = useOrderRevisions(selectedPO?.po || "", selectedPO?.version, Boolean(selectedPO?.revisionCount || selectedPO?.pendingChange));
  const orderEmail = useOrderEmail(selectedPO?.po || "", selectedPO?.version, Boolean(selectedPO) && (purchaseOrderStatusCode(selectedPO?.status || "") === "approved" || unsentRevision(selectedPO!)));
  const orderChange = usePurchaseOrderChange({ poId: selectedPO?.po || "", number: selectedPONumber, status: purchaseOrderStatusCode(selectedPO?.status || ""), changePending: Boolean(selectedPO?.pendingChange), onChanged: loadWorkbench });
  // Which rows of the list may offer Receive and Record supplier invoice.
  // Open orders whose expected arrival is before today in the workspace's timezone.
  // The workspace's day from the server, as Today counts from (design audit B3).
  const today = workspaceToday;
  const daysPastDue = (order: PurchaseOrder) => {
    const due = dueOf(order);
    if (!today || !due) return 0;
    const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${String(due).slice(0, 10)}T00:00:00Z`)) / 86_400_000);
    return Number.isFinite(days) && days > 0 ? days : 0;
  };
  const daysLate = (order: PurchaseOrder) => summary?.openPurchaseOrderIds?.includes(order.po) ? daysPastDue(order) : 0;
  const poLineHistoryKeys = new Map((viewMode === "detail" && selectedPO?.lines ? selectedPO.lines : []).map((line) => [line.poLineId, priceHistoryKey({ itemId: line.itemId, unit: line.unit, currency: line.currency || selectedPO?.currency })]));
  const poPriceHistory = usePriceHistory([...poLineHistoryKeys.values()], { excludePurchaseOrderId: selectedPO?.po });
  const sourceOptions = Array.from(new Set(orders.map((order) => order.source || "manual"))).sort();
  const statusOptions = purchaseOrderStatusFilterOptions;
  const statusOptionLabel = (status: string) => status === "open" ? say("Open (still to receive)", "未结（仍待收货）") : copy(status);

  useEffect(() => {
    if (viewMode === "list" && selectedId) setSelectedId("");
  }, [selectedId, viewMode]);

  useEffect(() => {
    if (viewMode !== "detail" || !selectedPO) {
      onActiveContextChange?.(null);
      return;
    }
    onActiveContextChange?.({
      module: "procurement",
      entityType: "purchase_order",
      entityId: selectedPO.po,
      entityLabel: `${selectedPONumber} · ${selectedPO.supplier}`,
      view: "orders",
    });
    return () => onActiveContextChange?.(null);
  }, [viewMode, selectedPO?.po, selectedPONumber, selectedPO?.supplier, onActiveContextChange]);

  const committedValue = summary?.committedValueByCurrency || [];
  const committedHidden = Boolean(summary) && summary?.committedValueByCurrency === null;
  const invoiceExceptions = orders.filter((order) => invoiceStatus(order, facts) === "发票差异").length;
  // Orders whose match needs a person: not those matched, waiting for an
  // invoice, or with nothing to match yet.
  const matchExceptions = orders.filter((order) => !["已匹配", "差异已批准", "待匹配", "缺少发票", "尚无可匹配", "无需匹配"].includes(matchStatus(order, facts))).length;

  function updateFilters(patch: Partial<PurchaseOrderWorkbenchFilters>) {
    setFilters((current) => ({ ...current, ...patch }));
    const queryKeys: Record<keyof PurchaseOrderWorkbenchFilters, string> = { search: "q", supplier: "supplier", skuOrItem: "item", status: "status", source: "source", owner: "owner", etaFrom: "etaFrom", etaTo: "etaTo" };
    const params = new URLSearchParams(searchParams);
    if (patch.search !== undefined) params.delete("po");
    for (const [key, value] of Object.entries(patch) as Array<[keyof PurchaseOrderWorkbenchFilters, string]>) {
      if (!value || value === "全部") params.delete(queryKeys[key]); else params.set(queryKeys[key], value);
    }
    setSearchParams(params, { replace: true });
  }

  function resetFilters() {
    setFilters(defaultPurchaseOrderWorkbenchFilters);
    setSearchParams({}, { replace: true });
  }

  function returnToList() {
    routerNavigate("/app/procurement/orders");
  }

  async function exportCsv() {
    if (filtered.length === 0) {
      toast.warning(copy("暂无可导出的数据"));
      return;
    }
    // Document numbers, not internal ids, in the file.
    const [requestNumbers, rfqNumbers] = await Promise.all([
      resolveDocumentNumbers("purchase_request", filtered.filter((order) => !order.prNumber).map((order) => order.sourceRequest)),
      resolveDocumentNumbers("rfq", filtered.filter((order) => !order.rfqNumber).map((order) => order.sourceRfq)),
    ]);
    // Headers and values in the interface language, as the list shows
    // them; the status as its chip words it (design audit U-03).
    exportRowsToCsv("purchase-order-evidence-export.csv", filtered.map((order) => ({
      [say("PO number", "采购订单号")]: purchaseOrderNumber(order),
      // A combined order lists each of its requests.
      [say("Source PR", "来源采购申请")]: (order.sourceRequestIds?.length ?? 0) > 1 ? (order.sourceRequestIds || []).map((id, index) => order.sourceRequestNumbers?.[index] || id).join(", ") : order.sourceRequest ? order.prNumber || requestNumbers.get(order.sourceRequest) || order.sourceRequest : "",
      [say("Source RFQ", "来源询价单")]: order.sourceRfq ? order.rfqNumber || rfqNumbers.get(order.sourceRfq) || order.sourceRfq : "",
      [say("Supplier", "供应商")]: order.supplier,
      [say("Status", "状态")]: statusCodeLabel(purchaseOrderStatusCode(order.status), language) || copy(order.status),
      [say("Buyer", "采购负责人")]: order.owner,
      [say("Lines", "行数")]: poTotals(order).lineCount,
      [say("Order amount", "订单金额")]: poAmount(order),
      [say("Currency", "币种")]: order.currency || "",
      [say("Expected arrival", "预计到货")]: order.eta,
      [say("Receipt status", "收货状态")]: copy(receivedStatus(order, facts)),
      [say("Invoice status", "发票状态")]: copy(invoiceStatus(order, facts)),
      [say("Three-way match", "三单匹配状态")]: copy(matchStatus(order, facts)),
      [say("Next step", "下一步")]: poActionText(nextActionForPo(order, facts), words(order.currency)),
    })), timezone);
    toast.success(copy("当前结果已导出"));
  }

  function navigateOrderWithReturn(order: PurchaseOrder, moduleId: string, focusTarget?: { entityType: string; entityId: string } | null, label?: string) {
    const returnContext: WorkflowContext = {
      sourceModule: "procurement",
      sourceEntityType: "purchase_order",
      sourceEntityId: order.po,
      sourceRoute: "procurement:orders",
      sourceLabel: purchaseOrderNumber(order),
      returnLabel: `返回采购订单 ${purchaseOrderNumber(order)}`,
    };
    onNavigate?.(moduleId, focusTarget || null, {
      returnTo: "procurement:orders",
      entityLabel: label || purchaseOrderNumber(order),
      returnContext,
      source: "purchaseOrderEvidence",
    });
  }

  function navigateWithReturn(moduleId: string, focusTarget?: { entityType: string; entityId: string } | null, label?: string) {
    if (!selectedPO) return;
    navigateOrderWithReturn(selectedPO, moduleId, focusTarget, label);
  }

  // The day the PO was issued to the supplier, in the workspace timezone.
  // "Issue date not recorded" only for a PO that was issued; a PO not issued
  // yet, or received straight from approval, says so instead. An imported order
  // shows the day it was placed; FlowChain never issued it.
  const issueDateField = (po: PurchaseOrder) => {
    const day = instantDayInTimeZone(po.issuedAt, timezone);
    const value = day
      || (!ISSUED_PO_STATUSES.has(String(po.status)) ? priceCopy("notIssued")
        : String(po.status) !== "issued" && po.receivingBaseStatus === "approved" ? priceCopy("notIssuedInFlowChain")
          : priceCopy("issueDateNotRecorded"));
    return { label: priceCopy("issued"), value };
  };

  const detailContent = selectedPO && (() => {
    const fmt = (value: number | null) => formatCurrencyAmount(value, selectedPO.currency);
    const hideAmounts = amountsHidden(selectedPO);
    const poLines = buildPoLineRows(selectedPO, facts, { request: sourceRequestNumber, rfq: sourceRfqNumber }).map((row) => ({ ...row, warehouse: warehouseName(row.warehouse) }));
    const closableLines = closableLineIds(String(selectedPO.status || ""), permissions?.has("procurement.purchase_order.reject") ? poLines : []);
    const grnRows = buildGrnRows(selectedPO, facts);
    const invoiceRows = buildInvoiceRows(selectedPO, facts);
    const matchRows = buildMatchRows(selectedPO, facts);
    const invoices = invoicesForPo(selectedPO.po, facts);
    const grns = grnsForPo(selectedPO.po, facts);
    const delayRisk = poDelayedRisk(
      selectedPO.eta,
      selectedPO.status,
      selectedPOTotals.totalOrderedQty - poLines.reduce((sum, line) => sum + line.closedQty, 0),
      selectedPOTotals.totalReceivedQty,
    );
    // A closed, cancelled or fully received order has nothing left to arrive.
    const delayed = delayRisk.delayed && !["cancelled", "closed", "fully_received", "已取消", "已关闭", "已完成"].includes(String(selectedPO.status));
    // Today chases an issued or partly received order that is open and due
    // before the workspace day; only then does the page point there.
    // An order opened by its address comes without the list's open orders: it
    // is open while something is left to receive.
    const stillOpen = openOrderIds ? openOrderIds.has(selectedPO.po) : delayRisk.openQty > 0;
    const chasedOnToday = todayChasesOrder(purchaseOrderStatusCode(selectedPO.status), stillOpen, dueOf(selectedPO) ? String(dueOf(selectedPO)) : null, workspaceToday);
    // Late to arrive: said under the expected arrival. How much is still to
    // come is on the step line, under receiving.
    const lateBy = daysPastDue(selectedPO);
    const delayNote = <span className="block font-medium text-red-700" data-testid="po-late-note">{lateBy > 0
      ? say(lateBy === 1 ? "1 day late" : `${formatNumber(lateBy)} days late`, `逾期 ${formatNumber(lateBy)} 天`)
      : say("Some lines are late", "有逾期行")}</span>;
    const issued = issueDateField(selectedPO);
    const openReceipt = (grnId: string) => navigateWithReturn("procurement:receiving", { entityType: "receiving_doc", entityId: grnId }, grnId);
    const canOpenInvoice = canOpenRoute("procurement:bills");
    const openInvoice = (invoiceNumber: string) => navigateWithReturn("procurement:bills", { entityType: "supplier_invoice", entityId: invoiceNumber }, invoiceNumber);
    // Links to the records this order came from, one of its facts; those it led
    // to are lines of the list under the order.
    // A combined order links each of its requests.
    const combinedRequests = (selectedPO.sourceRequestIds || []).map((id, index) => ({ id, number: selectedPO.sourceRequestNumbers?.[index] || id }));
    const relatedLinks = [
      ...(combinedRequests.length > 1 ? combinedRequests.map((entry) => ({
        key: `source-pr-${entry.id}`,
        number: entry.number,
        label: `${say("Source PR", "来源采购申请")} ${entry.number}`,
        onClick: () => navigateWithReturn("procurement:requests", { entityType: "purchase_request", entityId: entry.id }, entry.number),
      })) : selectedPO.sourceRequest ? [{
        key: "source-pr",
        number: sourceRequestNumber,
        label: `${say("Source PR", "来源采购申请")} ${sourceRequestNumber}`,
        onClick: () => navigateWithReturn("procurement:requests", { entityType: "purchase_request", entityId: selectedPO.sourceRequest }, sourceRequestNumber),
      }] : []),
      ...(selectedPO.sourceRfq ? [{
        key: "source-rfq",
        number: sourceRfqNumber,
        label: `${say("Source RFQ", "来源询价单")} ${sourceRfqNumber}`,
        onClick: () => navigateWithReturn("procurement:rfq", { entityType: "rfq", entityId: selectedPO.sourceRfq }, sourceRfqNumber),
      }] : []),
    ];
    // Beside the workflow buttons: the supplier's invoice, which can arrive
    // before or after the goods (none once every line is invoiced), and the
    // order as a document to print or save, which the buyer sends. One is in
    // the row when it comes next, the document of an order or a change still to
    // send or the invoice of a received one; at any other time it is in the menu.
    const receivable = entryRules.canReceive(selectedPO.status);
    const approved = purchaseOrderStatusCode(selectedPO.status) === "approved";
    const notYetApproved = ["draft", "pending_approval"].includes(purchaseOrderStatusCode(selectedPO.status));
    // The same items again: an order starts from a request.
    const copyPath = canOpenRoute("procurement:requests") && permissions?.has("procurement.purchase_request.create")
      ? copyToRequestPath((selectedPO.lines || []).map((line) => ({ itemId: line.itemId || line.sku, quantity: line.quantityOrdered, unit: line.unit, supplierId: line.supplierId || selectedPO.supplier })))
      : null;
    const otherSteps = [
      ...(entryRules.canRecordBill(selectedPO.status) && !selectedPOFullyInvoiced ? [{ testId: "record-bill", label: say("Record supplier invoice", "录入采购发票"), to: recordBillPath(selectedPO.po), shown: !receivable && !approved, next: true }] : []),
      ...(canOpenRoute("procurement:order-document") ? [{ testId: "po-open-document", label: t("documents.openPo"), to: `/app/procurement/orders/${encodeURIComponent(selectedPO.po)}/document`, shown: approved || unsentRevision(selectedPO) || !(receivable || notYetApproved), next: false }] : []),
      ...(copyPath ? [{ testId: "po-copy", label: say("Copy to new request", "复制为新申请"), to: copyPath, shown: false, next: false }] : []),
    ];
    const stepsShown = otherSteps.filter((step) => step.shown);
    const stepsInMenu = otherSteps.filter((step) => !step.shown);
    const orderWords = words(selectedPO.currency);
    // One line under the buttons: what to do next, unless the status, the
    // blue button, the waiting change or the payment says it already.
    const next = nextActionForPo(selectedPO, facts);
    const buttonSaysIt = (next.kind === "receive" && (next.started || receivable)) || (Boolean(orderEmail) && (next.kind === "issue" || next.kind === "send_revision")) || (next.kind === "invoice_rest" && stepsShown.some((step) => step.testId === "record-bill"));
    const nextAction = buttonSaysIt || ["submit", "awaiting_approval", "cancelled", "change_waiting", "pay"].includes(next.kind) ? "" : poActionText(next, orderWords);
    const issuedDay = instantDayInTimeZone(selectedPO.issuedAt, timezone);
    const overviewFields: OverviewField[] = [
      // The supplier stands under the number.
      { label: copy("采购负责人"), value: selectedPO.owner },
      ...(selectedPO.importedNumber ? [{ label: say("Earlier number", "原单号"), value: selectedPO.importedNumber }, { label: say("Order date", "下单日期"), value: day(selectedPO.orderDate) }, { label: say("Imported", "导入日期"), value: day(selectedPO.created) }] : issuedDay && day(selectedPO.created) === day(issuedDay) ? [] : [{ label: copy("创建日期"), value: day(selectedPO.created) }]),
      // The day it was issued, or that it is not yet, is on the step line
      // ("Order placed"); here only why an order past that step has no day.
      ...(selectedPO.importedNumber || issuedDay || NOT_ISSUED_PO_STATUSES.has(purchaseOrderStatusCode(selectedPO.status)) ? [] : [{ label: issued.label, value: day(issued.value) }]),
      // A late order says so here, not in a field of its own (owner 12/26).
      // The follow-up to the supplier, the one drafted on Today, opens on this
      // page, under the header.
      { label: copy("预计到货"), value: day(selectedPO.eta), helper: !delayed ? undefined : chasedOnToday ? <>{delayNote}{" "}<button type="button" aria-expanded={followingUp === selectedPO.po} onClick={() => setFollowingUp(followingUp === selectedPO.po ? "" : selectedPO.po)} className="text-left ![font-size:inherit] font-medium text-blue-600 hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center" data-testid="po-late-follow-up">{say("Follow up with the supplier", "催供应商")}</button></> : delayNote },
      { label: copy("目标仓库"), value: poLines[0]?.warehouse || warehouseName(selectedPO.warehouseId) || copy("目标仓库待补齐") },
      { label: copy("订单金额"), value: fmt(poAmount(selectedPO)) },
      // How far receiving, invoicing, matching and payment got is on the step
      // line below, and only there.
      ...(relatedLinks.length ? [{ label: say("From", "来源单据"), value: <span className="flex flex-wrap gap-x-3 gap-y-1">{relatedLinks.map((link) => <button key={link.key} type="button" aria-label={link.label} onClick={link.onClick} className={relatedLinkClass}>{link.number}</button>)}</span> }] : []),
    ];
    const lineLabel = poLineLabel;
    const qty = (value: number, unit: string) => `${formatNumber(value)} ${unitLabel(unit, language, value)}`;
    // A few document numbers, each kept on one line, then how many more.
    const someNumbers = (numbers: string[]) => <>
      {numbers.slice(0, 2).map((number, index) => <React.Fragment key={number}>{index ? ", " : ""}<span className="whitespace-nowrap">{number}</span></React.Fragment>)}
      {numbers.length > 2 ? ` ${say(`+${formatNumber(numbers.length - 2)} more`, `等 ${formatNumber(numbers.length)} 张`)}` : null}
    </>;
    const grnColumns: EvidenceColumn<GrnEvidenceRow>[] = [
      { key: "grn", label: say("Receipt", "收货单"), width: 190, render: (row) => <>
        <button type="button" className={`${tableLinkClass} ${evidenceLinkClass} whitespace-nowrap text-blue-600`} onClick={() => openReceipt(row.grn)} data-testid="po-receipt-number">{row.receiptNumber}</button>
        <Sub><span title={lineIdTitle(row.grnLineId)}>{lineLabel(row.poLineId)}</span></Sub>
      </> },
      // Accepted into stock, with what was rejected beside it.
      { key: "receivedQty", label: copy("收货数量"), width: 110, align: "right", render: (row) => <span data-testid="po-receipt-quantity">
        <span className="whitespace-nowrap">{qty(row.acceptedQty, row.unit)}</span>
        {row.rejectedQty > 0 ? <> <span className="whitespace-nowrap">{say(`(${formatNumber(row.rejectedQty)} rejected)`, `（拒收 ${formatNumber(row.rejectedQty)}）`)}</span></> : null}
      </span> },
      { key: "arrived", label: copy("收货日期"), width: 120, render: (row) => <>
        <div className="whitespace-nowrap">{day(row.arrived) || "—"}</div>
        <Sub>{copy(row.receiver)}</Sub>
      </> },
      // The accepted quantity at the PO price, to the cent.
      { key: "lineAmount", label: copy("行金额"), width: 110, align: "right", render: (row) => <>
        <div className="whitespace-nowrap" data-testid="po-receipt-amount">{fmt(hideAmounts ? null : amountOrNull(row.lineAmount))}</div>
        <Sub><span className="whitespace-nowrap">{fmt(hideAmounts ? null : amountOrNull(row.unitPrice))} / {unitLabel(row.unit, language, 1)}</span></Sub>
      </> },
      { key: "status", label: copy("收货状态"), width: 160, render: (row) => <>
        <StatusChip label={codeLabel(row.receiptStatus)} tone={statusToneOf(row.receiptStatus)} />
        {/* A line that passed says nothing about it. */}
        {row.qcStatus !== "通过" ? <Sub>{say("QC: ", "质检：")}{copy(row.qcStatus)}</Sub> : null}
        {/* The rejected quantity with the reason recorded on the receipt, and the way to it. */}
        {row.rejectedQty > 0 ? <Sub>
          <span data-testid="po-receipt-rejection">{say(`${formatNumber(row.rejectedQty)} rejected: `, `拒收 ${formatNumber(row.rejectedQty)}：`)}{row.rejectionReason || say("no reason recorded", "未记录原因")}</span>
          {" · "}<button type="button" className={`${evidenceLinkClass} text-blue-600 hover:underline`} onClick={() => openReceipt(row.grn)}>{say("View receipt", "查看收货单")}</button>
        </Sub> : null}
        {/* The supplier invoice lines that name this receipt line, by number. */}
        <Sub><span className="break-words" title={row.invoiceLineIds.length ? lineIdTitle(row.invoiceLineIds[0]) : undefined} data-testid="po-receipt-invoice">{row.invoiceLineIds.length
          ? <>{invoiceLineLabel(row.invoiceLineIds[0])}{row.invoiceLineIds.length > 1 ? say(` +${formatNumber(row.invoiceLineIds.length - 1)} more`, ` 等 ${formatNumber(row.invoiceLineIds.length)} 行`) : ""}</>
          : say("Not invoiced yet", "尚未开票")}</span></Sub>
      </> },
    ];
    const invoiceColumns: EvidenceColumn<InvoiceEvidenceRow>[] = [
      { key: "invoice", label: say("Supplier invoice", "采购发票"), width: 190, render: (row) => <>
        {canOpenInvoice
          ? <button type="button" className={`${tableLinkClass} ${evidenceLinkClass} whitespace-nowrap text-blue-600`} onClick={() => openInvoice(row.invoiceNumber)} data-testid="po-invoice-number">{row.displayNumber}</button>
          : <span className="whitespace-nowrap font-medium" style={{ color: A.blue }} data-testid="po-invoice-number">{row.displayNumber}</span>}
        <Sub><span title={lineIdTitle(row.invoiceLineId)}>{lineLabel(row.poLineId)}</span></Sub>
        <Sub><span title={lineIdTitle(row.grnLineId)}>{say("Receipt: ", "收货：")}{receiptLineLabel(row.grnLineId) || say("not linked", "未关联")}</span></Sub>
      </> },
      { key: "quantity", label: copy("开票数量"), width: 110, align: "right", render: (row) => <>
        <div className="whitespace-nowrap">{qty(row.quantity, row.unit)}</div>
        <Sub><span className="whitespace-nowrap">@ {formatCurrencyAmount(row.unitPrice, row.currency)}</span></Sub>
      </> },
      { key: "invoiceAmount", label: copy("发票金额"), width: 140, align: "right", render: (row) => {
        // What is paid on this invoice, once it is approved for payment.
        const paid = paymentSummary([{ hasVariance: false, payment: row.payment }]);
        const paidText = paymentAmountsText(paid, storyWords(language, formatNumber, row.currency));
        return <>
          <div className="whitespace-nowrap font-medium">{formatCurrencyAmount(row.invoiceAmount, row.currency)}</div>
          {/* Without tax the amount is the total. */}
          {row.taxAmount ? <Sub><span className="whitespace-nowrap">{copy("税额")} {formatCurrencyAmount(row.taxAmount, row.currency)}</span></Sub> : null}
          {row.taxAmount ? <Sub><span className="whitespace-nowrap">{say("Total", "合计")} {formatCurrencyAmount(row.totalAmount, row.currency)}</span></Sub> : null}
          {/* "Paid", or what is paid and still open; the state alone when amounts are hidden. */}
          {paid.state !== "none" ? <Sub><span data-testid="po-invoice-payment">{paid.state === "paid" || !paidText ? paymentStateLabel(paid.state, language) : paidText}</span></Sub> : null}
        </>;
      } },
      { key: "invoiceDate", label: copy("发票日期"), width: 120, render: (row) => <>
        <div className="whitespace-nowrap">{day(row.invoiceDate) || "—"}</div>
        <Sub><span className="whitespace-nowrap">{say("Due", "到期")} {day(row.dueDate) || "—"}</span></Sub>
      </> },
      { key: "matchStatus", label: copy("匹配状态"), width: 130, render: (row) => <>
        {statusChip(row.matchState)}
        {row.hasVariance ? <Sub>{copy(row.varianceType)}{row.varianceAmount ? <> · <span className="whitespace-nowrap">{formatCurrencyAmount(row.varianceAmount, row.currency)}</span></> : null}</Sub> : null}
      </> },
    ];
    // Price and amount differences only mean something once the line is invoiced.
    const invoiced = (row: MatchEvidenceRow) => row.invoiceQty > 0 || !["尚未开票", ""].includes(row.invoiceLineId);
    const waiting = (row: MatchEvidenceRow) => row.status === "缺少收货" && row.receivedQty === 0 && !invoiced(row);
    const matchMoney = (value: number) => fmt(hideAmounts ? null : value);
    // A variance with its sign: +$200.00 over the PO price, -$50.00 under it.
    const signedMoney = (value: number) => (hideAmounts ? fmt(null) : `${value >= MATCH_MONEY_EPSILON ? "+" : ""}${fmt(Math.abs(value) < MATCH_MONEY_EPSILON ? 0 : value)}`);
    const matchColumns: EvidenceColumn<MatchEvidenceRow>[] = [
      // The line with every receipt and supplier invoice on it, by number.
      { key: "poLine", label: say("PO line", "采购订单行"), width: 160, render: (row) => <>
        <div className="whitespace-nowrap">{lineLabel(row.poLineId)}</div>
        <Sub><span data-testid="po-match-receipts">{row.receiptIds.length ? <>{say(row.receiptIds.length > 1 ? "Receipts: " : "Receipt: ", "收货：")}{someNumbers(row.receiptIds.map(receiptNumberFor))}</> : say("Receipt: none yet", "收货：尚无")}</span></Sub>
        <Sub><span data-testid="po-match-invoices">{row.invoiceIds.length ? <>{say(row.invoiceIds.length > 1 ? "Invoices: " : "Invoice: ", "发票：")}{someNumbers(row.invoiceIds.map(invoiceNumberFor))}</> : say("Invoice: none yet", "发票：尚无")}</span></Sub>
      </> },
      { key: "quantity", label: say("Quantity", "数量"), width: 150, render: (row) => <>
        <div className="whitespace-nowrap">{say("Ordered", "订购")} {formatNumber(row.poQty)}</div>
        <div className="whitespace-nowrap">{say("Received", "已收")} {formatNumber(row.receivedQty)}</div>
        <div className="whitespace-nowrap">{say("Invoiced", "已开票")} {formatNumber(row.invoiceQty)}</div>
        {/* Still to receive on the order: information, not a match variance. */}
        {row.receivingGap > 0 ? <Sub>{say(`${formatNumber(row.receivingGap)} still to receive`, `仍待收货 ${formatNumber(row.receivingGap)}`)}</Sub> : null}
        {row.qtyVariance > 0
          ? <Sub>{say(`${formatNumber(row.qtyVariance)} more than received`, `超出已收 ${formatNumber(row.qtyVariance)}`)}</Sub>
          : row.invoiceGap > 0 && invoiced(row) ? <Sub>{say(`${formatNumber(row.invoiceGap)} received, not invoiced`, `已收未开票 ${formatNumber(row.invoiceGap)}`)}</Sub> : null}
      </> },
      { key: "unitPrice", label: copy("单价"), width: 110, align: "right", render: (row) => <>
        <div className="whitespace-nowrap">{say("PO", "订单")} {matchMoney(row.poUnitPrice)}</div>
        <div className="whitespace-nowrap">{say("Invoice", "发票")} {invoiced(row) ? matchMoney(row.invoiceUnitPrice) : "—"}</div>
      </> },
      // The invoiced quantity at the PO price against what was invoiced, net
      // of tax, and the difference when there is one.
      { key: "amount", label: say("Amount (net)", "金额（不含税）"), width: 140, align: "right", render: (row) => invoiced(row) ? <>
        <div className="whitespace-nowrap">{say("Expected", "应开")} {matchMoney(row.expectedAmount)}</div>
        <div className="whitespace-nowrap">{say("Invoiced", "发票")} {matchMoney(row.invoiceAmount)}</div>
        {Math.abs(row.amountVariance) >= MATCH_MONEY_EPSILON ? <div className="whitespace-nowrap font-semibold">{copy("金额差异")} {signedMoney(row.amountVariance)}</div> : null}
        {Math.abs(row.priceVariance) >= MATCH_MONEY_EPSILON ? <Sub><span className="whitespace-nowrap">{say("Price", "价格")} {signedMoney(row.priceVariance)}</span></Sub> : null}
        {row.taxAmount ? <Sub><span className="whitespace-nowrap">{copy("税额")} {matchMoney(row.taxAmount)}</span></Sub> : null}
      </> : "—" },
      // A line with nothing received and nothing invoiced is simply waiting:
      // gray, not the orange of a receipt missing behind an invoice.
      { key: "status", label: copy("匹配状态"), width: 130, render: (row) => waiting(row) ? <>
        <StatusChip label={copy("未收货")} tone="neutral" />
      </> : <>
        {statusChip(row.status)}
        {row.suggestedAction[0] !== NOTHING_TO_DO[0] ? <Sub>{say(...row.suggestedAction)}</Sub> : null}
      </> },
    ];

    // Nothing received and nothing invoiced: the match reads as one sentence.
    const nothingToMatch = grnRows.length === 0 && invoiceRows.length === 0;
    // Each part in one line: which record, or how many, and how much.
    const noneYet = say("None yet", "暂无");
    const units = new Set(grnRows.map((row) => row.unit));
    const rejected = grnRows.reduce((sum, row) => sum + row.rejectedQty, 0);
    const receiptsLine = [
      grns.length === 1 ? receiptNumberOf(grns[0]) : say(`${formatNumber(grns.length)} receipts`, `${formatNumber(grns.length)} 张`),
      units.size === 1 ? qty(grnRows.reduce((sum, row) => sum + row.acceptedQty, 0), grnRows[0].unit) : "",
      rejected > 0 ? say(`${formatNumber(rejected)} rejected`, `拒收 ${formatNumber(rejected)}`) : "",
      grns.length === 1 ? day(grns[0].arrived) : "",
    ].filter(Boolean).join(" · ");
    const invoiceCurrencies = new Set(invoiceRows.map((row) => row.currency));
    const invoicesLine = [
      invoices.length === 1 ? invoiceNumberOf(invoices[0]) : say(`${formatNumber(invoices.length)} invoices`, `${formatNumber(invoices.length)} 张`),
      invoiceCurrencies.size === 1 && !hideAmounts ? formatCurrencyAmount(roundCents(invoiceRows.reduce((sum, row) => sum + row.totalAmount, 0)), invoiceRows[0].currency) : "",
    ].filter(Boolean).join(" · ");
    // "Matched" when every line is; else how many are what.
    const matchCounts = [...matchRows.reduce((counts, row) => { const label = copy(waiting(row) ? "未收货" : row.status); return counts.set(label, (counts.get(label) || 0) + 1); }, new Map<string, number>())];
    const matchLine = matchCounts.length === 1 ? matchCounts[0][0] : matchCounts.map(([label, count]) => `${label} ${formatNumber(count)}`).join(" · ");
    const matchNeedsReview = matchRows.some((row) => LINE_VARIANCE_STATUSES.has(row.status) || row.status === "已票未收" || row.status === "差异已驳回");

    // The order's number is the heading with its status beside it; "Purchase
    // order · supplier" under it; the next steps sit in the same header card.
    return (
      <div className="space-y-3">
      <BackToListLink list="orders" />
      <DocumentShell
        title={selectedPONumber}
        moduleLabel={say("Purchase order", "采购订单")}
        status={selectedPO.status}
        statusTone={poStatusToneOf(selectedPO.status)}
        subtitle={selectedPO.supplier}
        note={nextAction && <p className="mt-1 text-xs" style={{ color: A.sub }} data-testid="po-next-action">{nextAction}</p>}
        actions={<div data-testid="po-header-actions">
          {/* The step that moves the order on is the one blue button; what can
              wait is behind the dots. */}
          <div className="flex flex-wrap items-center gap-2 min-[700px]:justify-end">
            <PurchaseOrderReceiveAction poId={selectedPO.po} status={selectedPO.status} />
            <PurchaseOrderWorkflowActions poId={selectedPO.po} number={selectedPONumber} status={selectedPO.status} version={selectedPO.version} canApprove={selectedPO.canApprove === true} onChanged={loadWorkbench} email={orderEmail === null ? null : typeof orderEmail === "string" ? orderEmail : <PurchaseOrderEmailAction poId={selectedPO.po} number={selectedPONumber} email={orderEmail} onChanged={loadWorkbench} />} menu={orderChange.item || stepsInMenu.length > 0 ? <>
              {orderChange.item}
              {stepsInMenu.map((step) => <button key={step.testId} type="button" data-testid={step.testId} onClick={() => routerNavigate(step.to)} className={rowMenuItemClass}>{step.label}</button>)}
            </> : null}>
              <PurchaseOrderDraftEdit poId={selectedPO.po} number={selectedPONumber} status={selectedPO.status} version={selectedPO.version} onChanged={loadWorkbench} />
              {unsentRevision(selectedPO) && <PurchaseOrderRevisionSent poId={selectedPO.po} number={selectedPONumber} version={selectedPO.version} revisionNumber={selectedPO.revisionNumber || 0} onChanged={loadWorkbench} />}
              {stepsShown.map((step) => <button key={step.testId} type="button" data-testid={step.testId} onClick={() => routerNavigate(step.to)} className={step.next ? listButtonClass.primary : poSecondaryButtonClass}>{step.label}</button>)}
            </PurchaseOrderWorkflowActions>
          </div>
          {orderChange.dialog}
        </div>}
        facts={overviewFields}
        factsTestId="po-overview"
      >
        {chasedOnToday && followingUp === selectedPO.po && <Card className="p-5"><React.Suspense fallback={<div className="min-h-24" />}>
          <RecordDecision decisionKey={`purchase_order_overdue:${selectedPO.po}`} title={say("Follow up with the supplier", "催供应商")} onClose={() => setFollowingUp("")} />
        </React.Suspense></Card>}

        <PurchaseOrderWaitingChange order={orderRevisions} number={selectedPONumber} onChanged={loadWorkbench} />

        <PoProgress steps={poTimeline(selectedPO, facts, day, orderWords, { issuedDay, notIssued: priceCopy("notIssued"), today })} />

        <div>
          {/* The columns say what they are, so the name is for a screen reader. */}
          <h2 className="sr-only">{say("PO line items", "采购订单明细行")}</h2>
          <PurchaseOrderLineCards
            rows={poLines}
            currency={selectedPO.currency}
            sourceInHeader={relatedLinks.length > 0}
            closeAction={closableLines.size ? (line, quantity) => closableLines.has(line.poLineId) ? <PurchaseOrderLineClose poId={selectedPO.po} version={selectedPO.version} lineId={line.poLineId} item={line.sku} quantity={quantity} onChanged={loadWorkbench} /> : null : undefined}
            priceHistory={(line) => poLineHistoryKeys.get(line.poLineId) ? <PriceChange unitPrice={hideAmounts ? null : line.unitPrice} history={poPriceHistory.histories.get(poLineHistoryKeys.get(line.poLineId) || "")} state={poPriceHistory.state} testId={`po-line-price-history-${line.poLineId}`} excludesThisOrder supplierId={selectedPO.supplierId} /> : null}
          />
        </div>

        <FoldList data-testid="po-records">
        <RecordNotes type="purchase_order" id={selectedPO.po} />
        {/* Read again when the order changes, as recording a supplier reply's dates does. */}
        <PurchaseOrderPromiseDates key={`${selectedPO.po}:${selectedPO.version ?? ""}`} poId={selectedPO.po} onChanged={loadWorkbench} />
        <PurchaseOrderRevisionHistory order={orderRevisions} />
        <SupplierReplies orderId={selectedPO.po} orderStatus={String(selectedPO.status || "")} entry="order" onRecorded={loadWorkbench} />

        {/* Nothing received or invoiced yet: the step line above says so. */}
        {(!nothingToMatch || highlightedArea) && <section
          ref={fulfillmentFocusRef}
          data-testid="po-fulfillment-focus"
          data-focus-highlight={highlightedArea === "receiving-invoice-variance" || highlightedArea === "receiving" || highlightedArea === "invoice" || highlightedArea === "exception" ? "true" : "false"}
          className="scroll-mt-20 divide-y divide-slate-100 transition-colors duration-300"
          style={highlightedArea && highlightedArea !== "evidence" ? { background: "rgba(37,99,235,0.06)" } : undefined}
        >
          {highlightedArea && highlightedArea !== "evidence" ? (
            <div className="px-5 py-3">
              <div className="text-xs font-semibold" style={{ color: A.label }}>{copy("AI 已定位：收货、发票差异与建议下一步")}</div>
              <div className="mt-1 text-[11px] leading-5" style={{ color: A.gray1 }}>
                {copy(receivedStatus(selectedPO, facts))} · {copy(invoiceStatus(selectedPO, facts))}{copy("· 建议：")}{poActionText(next, orderWords)}
              </div>
            </div>
          ) : null}
        {!nothingToMatch && <>
        <EvidenceFold key={`receipts:${selectedPO.po}`} testId="po-receipt-lines" title={say("Receipts", "收货")} line={grnRows.length ? receiptsLine : noneYet} reveal={Boolean(highlightedArea)}>
          {grnRows.length > 0 && <EvidenceTable testId="po-receipt-lines" rows={grnRows} rowKey={(row) => `${row.grn}:${row.grnLineId}`} columns={grnColumns} />}
        </EvidenceFold>
        <EvidenceFold key={`invoices:${selectedPO.po}`} testId="po-invoice-lines" title={say("Supplier invoices", "采购发票")} line={invoiceRows.length ? invoicesLine : noneYet} reveal={Boolean(highlightedArea)}>
          {invoiceRows.length > 0 && <EvidenceTable testId="po-invoice-lines" rows={invoiceRows} rowKey={(row) => `${row.invoiceNumber}:${row.invoiceLineId}`} columns={invoiceColumns} />}
        </EvidenceFold>
        <EvidenceFold key={`match:${selectedPO.po}:${matchNeedsReview}`} testId="po-match-lines" title={copy("三单匹配")} line={matchLine} startOpen={matchNeedsReview} reveal={Boolean(highlightedArea)}>
          <EvidenceTable testId="po-match-lines" rows={matchRows} rowKey={(row) => row.poLineId} columns={matchColumns} />
        </EvidenceFold>
        </>}
        </section>}

        <DocumentHistoryPanel
          title={copy("变更记录")}
          entityType="purchaseOrder"
          entityId={selectedPO.po}
          refreshKey={selectedPO.lastAuditId || selectedPO.auditTrailIds?.join(",") || selectedPO.status}
        />
        </FoldList>
      </DocumentShell>
      </div>
    );
  })();

  // Only the first read of an address shows the loading card; Refresh and an
  // action's re-read keep the page on screen (design audit U-15).
  if (!loadedForAddress) {
    return <LoadingRecord back={<BackToListLink list="orders" />} label={copy("正在加载采购订单…")} testId="po-loading-state" />;
  }

  if (loadError) {
    return (
      <Card className="p-12 text-center" data-testid="po-error-state">
        <div className="text-sm font-semibold" style={{ color: A.label }}>{copy("采购订单加载失败")}</div>
        <div className="mt-2 text-xs" style={{ color: A.sub }} title={procurementErrorCode(loadError.error)}>{procurementErrorText(loadError.error, language, ["Try again in a moment.", "请稍后重试。"])}</div>
        <RetryButton onClick={() => loadWorkbench()} label={copy("重试")} />
      </Card>
    );
  }

  if (viewMode === "detail") {
    return (
      <div className="space-y-5">
        {selectedPO ? detailContent : (
          <Card className="flex flex-wrap items-center justify-center gap-3 p-8 text-center text-xs" style={{ color: A.gray2 }}>
            {copy("未找到采购订单。")}
            <RecoveryActions actions={[{ key: "po-list", label: copy("返回采购订单"), onClick: returnToList, kind: "list" }]} />
          </Card>
        )}
      </div>
    );
  }

  // No order yet: one card that says where orders come from, and the import.
  if (!orders.length) {
    return (
      <NothingYet title={say("No purchase orders yet", "暂无采购订单")} detail={say("A purchase order is created from an approved purchase request.", "采购订单由已批准的采购申请生成。")} testId="purchase-orders-none">
        <DataImportLink named type="open-purchase-orders" className={listButtonClass.secondary} />
        <Link to="/app/procurement/requests" className={listButtonClass.primary}>{copy("采购申请")}</Link>
      </NothingYet>
    );
  }

  return (
    <div className="space-y-5">
      <div className={metricGridClass}>
        <ActionableMetricCard label={copy("已承诺采购订单金额")} value={!summary ? "—" : committedHidden ? copy("受限") : committedValue.length === 0 ? formatCurrencyAmount(0, "") : committedValue.map((row) => formatCurrencyAmount(row.amount, row.currency)).join(" · ")} description={loading ? copy("加载中") : `${summary?.committedOrderCount ?? 0} ${copy("张已承诺订单（已批准、已下达或已收货）")}`} to="/app/procurement/orders" icon={FileText} color={A.blue} />
        <ActionableMetricCard label={copy("未结采购订单")} value={summary ? String(summary.openOrderCount) : "—"} description={copy("已承诺且仍有待收数量")} to="/app/procurement/orders?status=open" icon={Truck} color={A.orange} />
        <ActionableMetricCard label={copy("发票差异")} value={String(invoiceExceptions)} description={copy("采购与财务共同复核")} to="/app/procurement/bills?matchStatus=variance" icon={AlertCircle} color={A.red} />
        <ActionableMetricCard label={copy("匹配复核")} value={String(matchExceptions)} description={copy("查看三单匹配异常")} to="/app/procurement/three-way-match?result=variance" icon={ShieldCheck} color={A.orange} />
      </div>

      <ListSearchCard
        title={copy("采购订单查询")}
        subtitle={say("Search POs, source PRs and RFQs, suppliers, receipts, invoices, and match status", "查询采购订单、来源采购申请和询价单、供应商、收货、发票和三单匹配状态")}
        activeFilters={(["supplier", "skuOrItem", "status", "source", "owner"] as const).filter((key) => filters[key] !== defaultPurchaseOrderWorkbenchFilters[key]).length + (filters.etaFrom || filters.etaTo ? 1 : 0)}
        actions={<>
          <ResetButton onClick={resetFilters} />
          <RefreshButton onClick={() => loadWorkbench()} />
          <ExportButton onClick={exportCsv} />
          <DataImportLink type="open-purchase-orders" className={listButtonClass.secondary} />
        </>}
      >
        <Field label={say("PO number, supplier, item or buyer", "采购订单号、供应商、物料或负责人")}>
          <input value={filters.search} onChange={(event) => updateFilters({ search: event.target.value })}
            placeholder={say("PO, supplier, item or buyer", "单号、供应商、物料或负责人")} style={inputStyle} />
        </Field>
        <Field label={copy("状态")}>
          <select value={filters.status} onChange={(event) => updateFilters({ status: event.target.value })}
            style={inputStyle}>
            {statusOptions.map((status) => <option key={status} value={status}>{statusOptionLabel(status)}</option>)}
          </select>
        </Field>
        {(sourceOptions.length > 1 || filters.source !== "全部") && <Field label={copy("来源")}>
          <select value={filters.source} onChange={(event) => updateFilters({ source: event.target.value })}
            style={inputStyle}>
            <option value="全部">{copy("全部")}</option>
            {sourceOptions.map((source) => (
              <option key={source} value={source}>{copy(source === "forecast" ? "预测" : source === "manual" ? "手工" : source)}</option>
            ))}
          </select>
        </Field>}
        <DateRangeFilter label={copy("预计到货")} from={filters.etaFrom} to={filters.etaTo} today={workspaceToday || ""}
          onChange={(etaFrom, etaTo) => updateFilters({ etaFrom, etaTo })} testId="po-list-eta" />
        {filters.supplier ? <LinkedFilter label={supplierLabel} value={filters.supplier} onRemove={() => updateFilters({ supplier: "" })} testId="po-list-linked-supplier" /> : null}
        {filters.skuOrItem ? <LinkedFilter label={say("Item", "物料")} value={filters.skuOrItem} onRemove={() => updateFilters({ skuOrItem: "" })} testId="po-list-linked-item" /> : null}
        {filters.owner ? <LinkedFilter label={copy("采购负责人")} value={filters.owner} onRemove={() => updateFilters({ owner: "" })} testId="po-list-linked-owner" /> : null}
      </ListSearchCard>

      {/* The overdue filter was reachable only from report links and showed no
          chip; this line says when it is on and offers it when it is not. */}
      {overdueOnly ? (
        <p className="text-sm" style={{ color: A.sub }} data-testid="po-list-overdue-only">
          {say("Showing only open orders past their expected arrival.", "只显示已过预计到货日期的未结采购订单。")}{" "}
          <button type="button" className="font-medium text-blue-600 hover:underline" onClick={() => setOverdueOnly(false)}>{say("Show all orders", "显示全部订单")}</button>
        </p>
      ) : overdueCount > 0 ? (
        <p className="text-sm" style={{ color: A.sub }} data-testid="po-list-overdue-offer">
          {overdueCount === 1
            ? say("1 open order is past its expected arrival.", "有 1 张未结采购订单已过预计到货日期。")
            : say(`${formatNumber(overdueCount)} open orders are past their expected arrival.`, `有 ${formatNumber(overdueCount)} 张未结采购订单已过预计到货日期。`)}{" "}
          <button type="button" className="font-medium text-blue-600 hover:underline" onClick={() => setOverdueOnly(true)}>{say("Show only these", "只看这些")}</button>
        </p>
      ) : null}

      <ListCard title={copy("采购订单列表")} total={filtered.length} shown={paged.pageRows.length} all={orders.length}>
        <div className={tableScrollClass}>
          {/* The order's number with its supplier and buyer under it takes the
              room the other columns leave, so the list fits a narrow window. */}
          <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`} data-testid="po-list-table">
            <thead>
              <tr style={listHeadRowStyle}>
                <th className={`${thClass} w-[40%]`} style={{ color: A.gray1 }}>{bulk.headTick}{say("PO number", "采购订单号")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{copy("状态")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{copy("金额")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{say("Expected", "预计到货")}</th>
                <th className={`${thClass} max-lg:!whitespace-normal`} style={{ color: A.gray1 }}>{receiptInvoiceLabel}</th>
                <th aria-label={copy("操作")} />
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && <ListStateRow colSpan={6} state="empty" title={copy("当前工作区没有符合条件的采购订单。")} />}
              {paged.pageRows.map((order, index) => {
                const firstGrn = grnsForPo(order.po, facts)[0];
                const firstInvoice = invoicesForPo(order.po, facts)[0];
                const late = daysLate(order);
                const received = receivedStatus(order, facts);
                const match = matchStatus(order, facts);
                // The match in place of the invoice's state when it says more.
                const invoiced = MATCH_SAYS_NOTHING_NEW.has(match) ? invoiceStatus(order, facts) : match;
                const menuItemClass = "w-full rounded px-2 py-1.5 text-left text-xs hover:bg-slate-50 max-sm:min-h-9";
                return (
                  <tr key={order.po} className={listRowClass} style={listRowStyle(index, paged.pageRows.length)}>
                    <td className={`${tdNameClass} w-[40%] min-w-[168px] max-w-0`}>
                      <div className="flex items-center">
                        {bulk.tick(order)}
                        <RecordCell title={[order.supplier, order.owner].filter(Boolean).join(" · ")} under={[order.supplier, order.owner]}>
                          <BusinessEntityLink entityType="purchase_order" entityId={order.po} number={purchaseOrderNumber(order)} className={tableLinkClass} />
                        </RecordCell>
                      </div>
                    </td>
                    <td className={tdNowrapClass}><POStatusPill status={order.status} /></td>
                    <td className={`${tdNumericRightClass} font-semibold`} style={{ color: A.label }}>{formatCurrencyAmount(poAmount(order), order.currency)}</td>
                    {/* An open order past its expected arrival reads red, with how many days late. */}
                    <td className={tdNowrapClass} style={{ color: late ? A.red : A.sub }}>
                      <div className={late ? "font-medium" : undefined}>{order.eta ? day(order.eta) : "—"}</div>
                      {late ? <div className="mt-0.5" data-testid={`po-late-${order.po}`}><StatusChip label={say(late === 1 ? "1 day late" : `${formatNumber(late)} days late`, `逾期 ${formatNumber(late)} 天`)} tone="danger" /></div> : null}
                    </td>
                    <td className={tdNowrapClass}>
                      {/* What came in and what was billed, in words; colour only where someone has to look. */}
                      <div style={{ color: evidenceTextColor(received) }}>{copy(received)}</div>
                      <div className="text-xs" style={{ color: evidenceTextColor(invoiced) }}>{copy(invoiced)}</div>
                    </td>
                    <td className={rowMenuCellClass}>
                      <div className="inline-flex">
                        <RowMenu label={copy("更多")} testId={`po-row-more-${order.po}`}>
                          {/* What can be done next on the order, by the detail page's rules, then where to look. */}
                          {entryRules.canReceive(order.status) && <button type="button" data-testid={`po-row-receive-${order.po}`} onClick={() => routerNavigate(receiveOrderPath(order.po))} className={`${menuItemClass} font-semibold text-blue-700`}>{say("Receive", "收货")}</button>}
                          {entryRules.canRecordBill(order.status) && !fullyInvoiced(order, facts) && <button type="button" data-testid={`po-row-record-bill-${order.po}`} onClick={() => routerNavigate(recordBillPath(order.po))} className={menuItemClass}>{say("Record supplier invoice", "录入采购发票")}</button>}
                          {firstGrn && <button type="button" onClick={() => navigateOrderWithReturn(order, "procurement:receiving", { entityType: "receiving_doc", entityId: firstGrn.grn }, receiptNumberOf(firstGrn))} className={menuItemClass}>{copy("查看收货单")}</button>}
                          {firstInvoice && canOpenRoute("procurement:bills") && <button type="button" onClick={() => navigateOrderWithReturn(order, "procurement:bills", { entityType: "supplier_invoice", entityId: firstInvoice.invoiceNumber }, invoiceNumberOf(firstInvoice))} className={menuItemClass}>{copy("查看采购发票")}</button>}
                          {canOpenRoute("procurement:match") && (firstGrn || firstInvoice) && <button type="button" onClick={() => routerNavigate(`/app/procurement/three-way-match?q=${encodeURIComponent(purchaseOrderNumber(order))}`)} className={menuItemClass}>{copy("查看三单匹配")}</button>}
                          {order.sourceRequest && <button type="button" onClick={() => navigateOrderWithReturn(order, "procurement:requests", { entityType: "purchase_request", entityId: order.sourceRequest }, documentNumberFor("purchase_request", order.sourceRequest, order.prNumber))} className={menuItemClass}>{say("View source PR", "查看来源采购申请")}</button>}
                          {order.sourceRfq && <button type="button" onClick={() => navigateOrderWithReturn(order, "procurement:rfq", { entityType: "rfq", entityId: order.sourceRfq }, documentNumberFor("rfq", order.sourceRfq, order.rfqNumber))} className={menuItemClass}>{say("View source RFQ", "查看来源询价单")}</button>}
                        </RowMenu>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {bulk.bar()}
        <ListPager page={paged.page} pageSize={PO_LIST_PAGE_SIZE} total={filtered.length} onPage={paged.setPage} testId="po-list-pager" />
      </ListCard>
      {bulk.dialog}

    </div>
  );
}
