import { ModalFooter } from "../../components/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { RecordNotesBody, useRecordNotes } from "../../components/record/RecordNotes";
import {
  AlertTriangle,
  CheckCircle2,
  PackageOpen,
  PauseCircle,
  Plus,
  ShoppingCart,
  Sparkles,
  Truck,
  X,
  FilePlus2,
} from "lucide-react";
import { toast } from "sonner";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { useRouteAvailability } from "../../app/routeAvailability";
import { ReturnAction, useMayReturn } from "../../components/business/ReturnAction";
import { POST_ON_ARRIVAL, usePostOnArrival } from "../../components/navigation/postOnArrival";
import { useReturnQuery } from "../../components/navigation/returnTo";
import { BackToListLink } from "../procurement/BackToListLink";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { CustomerPicker } from "./CustomerPicker";
import { foldReservationAudits, timelineSummary, type TimelineLookup } from "./outboundTimeline";
import {
  INVOICING_STATES,
  invoicingProgressText,
  invoicingState,
  lineShortfall,
  paymentTermsLabel,
  plainQuantity,
  quantityUnits,
  quantityWithUnit,
  smallerQuantity,
  unitsToPlain,
} from "./salesOrderFacts";
import { ApiError, apiJson } from "../../lib/api-client";
import { refusalText } from "../../lib/refusalText";
import { exportRowsToCsv } from "../../lib/data-export";
import { fetchAllListRows } from "../../lib/listExport";
import { useI18n } from "../../i18n/I18n";
import { workspaceCopy } from "../../i18n/workspaceCopy";
import { outboundEnglish } from "./outboundCopy";
import { outboundPreviewSentences, type OutboundPreviewLookup } from "./outboundPreviewText";
import { formatCalendarDay, formatLocaleAmount, formatQuantity, instantDayInTimeZone } from "../../lib/format";
import { formatInstantDay } from "../business-documents/documentFormat";
import { ItemPicker, type PickerItem } from "./ItemPicker";
import { movementTypeLabel } from "../../i18n/statusLabels";
import { unitLabel } from "../../i18n/unitLabels";
import { createSecureClientMutationId } from "../../lib/client-id";
import { useWorkspaceCurrency } from "../../lib/useWorkspaceCurrency";
import { COMMON_CURRENCIES, orderedCurrencyCodes } from "../../lib/currencyOptions";
import { BusinessEntityLink } from "../../components/business/BusinessEntityLink";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import {
  tableBodyTextClass,
  tableLinkClass,
  tableMinSmClass,
  tableScrollClass,
  tdNameClass,
  tdNowrapClass,
  tdNumericClass,
  tdNumericRightClass,
  thClass,
  thRightClass,
} from "../../components/ui/workbenchTable";
import { A, Field, FoldCard, FoldList, Modal, inputStyle } from "../../components/ui";
import { FormActionBar, FormHeader, FormLineCard, FormSection, focusFirstInvalid, formGridClass, useFormCopy } from "../../components/ui/formLayout";
import { FocusFirstField } from "../../components/ui/FocusFirstField";
import { useConfirm } from "../../components/ui/ConfirmDialog";
import { ActionableMetricCard } from "../../components/cards/ActionableMetricCard";
import { DataImportLink } from "../master-data/DataImportLink";
import { ExportButton, ListCard, ListSearchCard, NothingYet, RecordCell, RefreshButton, ResetButton, RowMenu, StatusChip, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef, rowMenuItemClass, statusToneOf, useActionClass, type StatusTone } from "../../components/ui/listLayout";
import { changeSentences, type OrderChanges } from "./orderChange";
import { ORDER_CHANGED_EVENT } from "../purchasing/orderChanged";
import { SalesOrderChangePanel } from "./SalesOrderChangePanel";
import { SalesOrderClosePanel } from "./SalesOrderClosePanel";
import { useLivePreview } from "./useLivePreview";
import { SALES_ORDER_CLOSE_REASONS } from "../../i18n/salesOrderCloseReasons";
import { ListPager, usePagedRows } from "../procurement/listPaging";
import { useBulkSteps } from "../../components/bulk/useBulkSteps";
import { SALES_ORDER_STAGES, daysLateText, daysPast, owedOn, salesOrderDaysLate, salesOrderStage, salesOrderStageHint } from "./salesOrderStatus";
import { nothingOwed, reserveAllPlan, salesOrderProgress, shipAllPlan, type ReserveAllPlan, type SalesProgressStep, type ShipAllLine } from "./outboundPlans";
import { LoadingRecord, LoadingLines } from "../../components/ui/loading";
import { ItemCell } from "../../components/business/ItemCell";

// The interface language for this render. OutboundWorkbench, the root of every
// page here, sets it from the i18n context before its children render. The
// <html lang> attribute is updated only after that render, so it is not used.
let activeLanguage = "en-US";
const copy = (label: string) =>
  activeLanguage === "en-US" ? outboundEnglish[label] || workspaceCopy(label, activeLanguage) : label;
const englishUi = () => activeLanguage === "en-US";
// New copy is written in English with its Chinese translation.
const say = (english: string, chinese: string) => (activeLanguage === "en-US" ? english : chinese);

type CancellationPreview = {
  allowed: boolean;
  blockingIssues: Array<{ code: string; message: string }>;
  shipmentImpacts: Array<{ shipmentId: string; shipmentNumber: string }>;
  reservationImpacts: Array<{ reservationId: string; sku: string; warehouseId: string; releasedQuantity: string }>;
  releasedQuantity: string;
};

type Order = {
  id: string;
  orderNumber: string;
  customerId?: string | null;
  customerName: string;
  promisedDate?: string | null;
  // When the order was placed (the seed keeps the source's order time).
  createdAt?: string | null;
  currency: string;
  workflowStatus: string;
  reservationStatus: string;
  fulfillmentStatus: string;
  version: number;
  updatedAt: string;
  // A finished order from the system used before: its day and number there.
  importedHistory?: boolean;
  importedNumber?: string | null;
  orderDate?: string | null;
  // Why what was left of the order was closed.
  remainderClose?: { reasonCode: string; note: string; closedAt: string | null } | null;
  totalLines?: number;
  orderedQuantity?: string;
  reservedQuantity?: string;
  fulfilledQuantity?: string;
  // How much of the order's shipped goods customer invoices bill; null for a
  // reader who may not read customer invoices (sales-order-workbench-service.mjs).
  invoicedQuantity?: string | null;
  // The list sends each order's lines, for its amount and unit.
  lines?: Array<Pick<Line, "orderedQuantity" | "unitPrice"> & { unit?: string | null }>;
};
type Line = {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  orderedQuantity: string;
  reservedQuantity: string;
  fulfilledQuantity: string;
  remainingToReserve: string | null;
  remainingToFulfill: string | null;
  // What was still open when the order was closed: it will not ship.
  closedQuantity?: string | null;
  unit: string;
  unitPrice?: string | null;
  // Billed by customer invoices that hold its shipments; null without
  // customer invoice access (outbound-workbench-read-service.mjs).
  invoicedQuantity?: string | null;
  version: number;
};
// A customer invoice on the order or shipment, for a reader who may read them.
type InvoiceRef = { id: string; invoiceNumber: string; status: string; paymentStatus?: string | null; outstandingAmount?: string | null; dueDate?: string | null; shipmentId: string };
type Balance = {
  id: string;
  warehouseId: string;
  location: string;
  locationKey: string;
  onHandQuantity: string;
  reservedQuantity: string;
  availableQuantity: string;
  actorScope: string;
  selectable: boolean;
};
type Reservation = {
  id: string;
  salesOrderLineId: string;
  sku?: string;
  warehouseId: string;
  location: string;
  reservedQuantity: string;
  allocatedQuantity: string;
  consumedQuantity: string;
  releasedQuantity: string;
  activeReservedQuantity: string;
  allocatableQuantity: string;
  status: string;
  version: number;
};
type Shipment = {
  id: string;
  shipmentNumber: string;
  workflowStatus: string;
  postingStatus: string;
  version: number;
  postedAt?: string | null;
  reversedAt?: string | null;
  reversalReason?: string | null;
  createdAt?: string | null;
};
type ReconciliationCheck = {
  status: string;
  rule: string;
  calculated: string;
  recorded: string;
  affectedEntity: { type: string; id: string };
  evidenceLinks?: Array<{ type: string; id: string }>;
};
type LifecycleCapability = {
  enabled: boolean;
  maturity?: string;
  databaseOnly?: boolean;
};
type SmartLink = {
  id: string;
  label: string;
  count?: number | null;
  targetRouteId: string;
  targetType: string;
  targetId: string | null;
  filter: Record<string, string>;
  enabled: boolean;
  unavailableReason?: string | null;
};
type Workbench = {
  dataSource: string;
  order: Order;
  lines: Line[];
  availability: Array<{
    salesOrderLineId: string;
    totalOnHand: string;
    totalReserved: string;
    totalAvailable: string;
    balances: Balance[];
  }>;
  reservations: Reservation[];
  shipments: Shipment[];
  // Null for a reader who may not read customer invoices.
  invoices?: InvoiceRef[] | null;
  movements: Array<{
    id: string;
    movementType: string;
    sku: string;
    itemName?: string | null;
    warehouseId?: string;
    location?: string;
    quantityIn: string;
    quantityOut: string;
    // The shipment the movement posted or reversed.
    sourceDocumentId?: string | null;
    occurredAt?: string | null;
  }>;
  scopeCoverage: {
    status: "full" | "partial";
    hiddenWarehouseFacts: boolean;
    limitationCodes: string[];
  };
  capabilities: Record<string, { enabled?: boolean }>;
  availableActions: Record<string, boolean | string | string[] | null>;
  smartLinks: SmartLink[];
  evidence: Array<{
    eventType: string;
    title: string;
    summary: string;
    occurredAt: string;
    entityType: string;
    entityId: string;
    commandExecutionId?: string | null;
    idempotencyKey?: string | null;
    // What a change to the order changed.
    changes?: OrderChanges;
  }>;
  reconciliation: {
    status: string;
    reasonCode?: string;
    checks: ReconciliationCheck[];
  };
  aiExplain: {
    conclusion: string;
    businessImpact: string;
    suggestedAction: string;
    limitations: string[];
    uncertainty: string;
  };
};
type Preview = {
  operation: string;
  allowed: boolean;
  blockingIssues: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
  normalizedPlan?: Record<string, unknown> | null;
  balanceImpacts: Array<Record<string, string>>;
  reservationImpacts: Array<Record<string, string>>;
  salesOrderLineImpacts: Array<Record<string, string>>;
  shipmentImpacts: Array<Record<string, string>>;
  factsToCreate: Record<string, unknown>;
};
type ShipmentWorkbench = {
  dataSource: string;
  shipment: Shipment & {
    salesOrderId: string;
    postedBy?: { name: string } | null;
    reversedBy?: { name: string } | null;
  };
  salesOrder: Order;
  lines: Array<{
    id: string;
    sku: string;
    itemName: string;
    requestedQuantity: string;
    postedQuantity: string;
    invoicedQuantity?: string | null;
    unit: string;
  }>;
  invoices?: InvoiceRef[] | null;
  // A customer invoice holds this shipment, so it can no longer be reversed.
  reversalBlockedByInvoice?: boolean;
  allocations: Array<{
    id: string;
    reservationId: string;
    sku?: string | null;
    warehouseId: string;
    location: string;
    quantity: string;
    status: string;
    movementLink?: string | null;
    reversalMovementLink?: string | null;
  }>;
  availableActions: {
    canCancel: boolean;
    canPost: boolean;
    canReverse: boolean;
    blockingReasonCodes: string[];
  };
  evidence: Workbench["evidence"];
  reconciliation: Workbench["reconciliation"];
  aiExplain: Workbench["aiExplain"];
  movements: Workbench["movements"];
};

const key = () =>
  createSecureClientMutationId("outbound");
const pretty: Record<string, string> = {
  "draft": "草稿",
  "confirmed": "已确认",
  "on_hold": "暂停",
  "ready": "待过账",
  "closed": "已关闭",
  "cancelled": "已取消",
  "unposted": "未过账",
  "posted": "已过账",
  "reversed": "已冲销",
  "not_reserved": "未预留",
  "partially_reserved": "部分预留",
  "fully_reserved": "已预留",
  "not_fulfilled": "未履约",
  "partially_fulfilled": "部分履约",
  "fully_fulfilled": "已履约",
  "matched": "一致",
  "mismatch": "不一致",
  "unavailable": "不可用",
  // Reservation and shipment allocation statuses.
  "active": "有效",
  "allocated": "已分配",
  "partially_allocated": "部分分配",
  "partially_consumed": "部分消耗",
  "consumed": "已消耗",
  "released": "已释放",
  "deallocated": "已取消分配",
};
const status = (value: string) => copy(pretty[value] || value);
// One status for a shipment: cancelled, else posted or reversed, else where
// the unposted draft stands. Both stored statuses stay as they are.
const shipmentStatus = (shipment: { workflowStatus: string; postingStatus: string }) =>
  shipment.workflowStatus === "cancelled"
    ? "cancelled"
    : shipment.postingStatus && shipment.postingStatus !== "unposted"
      ? shipment.postingStatus
      : shipment.workflowStatus;
// Records are named by their document numbers (SO-…, DN-…) or by what they
// hold (SKU, warehouse); stored ids, whole or shortened, are never shown.
//
// An order can have hundreds of lines, and each line its own reservation,
// movement and checks. A list repeated per line shows its first few rows and
// a "Show all" button, so the page stays readable and every row stays one
// click away.
const FEW_ROWS = 5;
function Collapsible({
  total,
  few = FEW_ROWS,
  testId,
  children,
}: {
  total: number;
  few?: number;
  testId?: string;
  children: (count: number) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const count = open ? total : Math.min(total, few);
  return (
    <>
      {children(count)}
      {total > few && (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500" data-testid={testId}>
          <span>{say(`Showing ${count} of ${total}`, `显示 ${count} / ${total} 条`)}</span>
          <button type="button" aria-expanded={open} className="font-semibold text-blue-600 hover:underline" onClick={() => setOpen(!open)}>
            {open ? say("Show fewer", "收起") : say(`Show all ${total}`, `显示全部 ${total} 条`)}
          </button>
        </div>
      )}
    </>
  );
}
// Where a line's available stock is, under the line's figure. One place holds
// all of it, so it is only named; with more places, or a total this reader may
// not see, each says how much it has.
function StockPlaces({ balances, total }: { balances: Balance[]; total: string | null | undefined }) {
  const place = usePlace();
  const all = balances.length === 1 && total != null;
  return (
    <div className="whitespace-normal text-xs text-slate-500">
      <Collapsible total={balances.length} few={3} testId="availability-show-all">
        {(count) => balances.slice(0, count).map((b) => (
          <div key={b.id} data-testid="availability-balance">
            {place(b.warehouseId, b.location)}
            {!all && <>: <span className="tabular-nums">{formatQuantity(b.availableQuantity)}</span></>}
            {!b.selectable && ` · ${say("view only, no access to this warehouse", "只读，无此仓库的操作权限")}`}
          </div>
        ))}
      </Collapsible>
    </div>
  );
}
// An order's own lines (an order can hold 169) draw 50 at a time with the
// shared pager; on a phone each line is a card, so all of them at once made
// the page tens of thousands of pixels tall.
const LINE_PAGE_SIZE = 50;
function PagedRows<T>({ rows, resetKey, testId, children }: { rows: T[]; resetKey: string; testId?: string; children: (pageRows: T[]) => React.ReactNode }) {
  const paged = usePagedRows(rows, LINE_PAGE_SIZE, resetKey);
  return (
    <>
      {children(paged.pageRows)}
      {rows.length > LINE_PAGE_SIZE && <ListPager page={paged.page} pageSize={LINE_PAGE_SIZE} total={rows.length} onPage={paged.setPage} testId={testId} />}
    </>
  );
}
const hasQuantity = (value?: string | null) => Number(value) > 0;
// A stored four-decimal value ("12.5000") as an exact count of ten-thousandths;
// null when there is no value.
const decimalUnits = (value?: string | null) => {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const units = BigInt(match[2]) * 10000n + BigInt(`${match[3] || ""}0000`.slice(0, 4));
  return match[1] ? -units : units;
};
const unitsText = (units: bigint) => {
  const absolute = units < 0n ? -units : units;
  return `${units < 0n ? "-" : ""}${absolute / 10000n}.${String(absolute % 10000n).padStart(4, "0")}`;
};
// The order total from its lines: ordered quantity times unit price, summed
// exactly and rounded to cents only for display. A line without a unit price
// is counted as unpriced, never as zero.
function orderTotal(lines: Array<Pick<Line, "orderedQuantity" | "unitPrice">>) {
  let total = 0n,
    priced = 0;
  for (const line of lines) {
    const price = decimalUnits(line.unitPrice),
      quantity = decimalUnits(line.orderedQuantity);
    if (price === null || quantity === null) continue;
    total += price * quantity;
    priced += 1;
  }
  // price × quantity is in 1e-8 units; 1e6 of them make a cent.
  const absolute = total < 0n ? -total : total,
    cents = (absolute + 500000n) / 1000000n;
  return { amount: (total < 0n ? -1 : 1) * (Number(cents) / 100), priced, unpriced: lines.length - priced };
}
// A warehouse by its name and its location, e.g. "Main Warehouse / A-01".
function usePlace() {
  const warehouseName = useWarehouseNames();
  return useCallback(
    (warehouseId?: string | null, location?: string | null) =>
      `${warehouseName(warehouseId) || "—"} / ${location || copy("默认库位")}`,
    [warehouseName],
  );
}
const reconciliationRuleLabels: Record<string, string> = {
  "available = onHand - reserved": "可用量 = 在手量 - 预留量",
  "reserved + fulfilled <= ordered": "预留量 + 已履约量不超过订购量",
  "reservation quantities reconcile": "预留的消耗、释放与分配不超过预留量",
  "posted quantity = posting movements - reversals": "发货过账数量与库存流水一致",
};
// What a check compared, in plain words. The server's two quantities are
// shown as they are; only the wording around them depends on the rule.
const reconciliationFacts = (check: { rule: string; calculated: string; recorded: string }) => {
  const c = formatQuantity(check.calculated),
    r = formatQuantity(check.recorded);
  switch (check.rule) {
    case "available = onHand - reserved":
      return say(`On hand minus reserved: ${c} · Recorded as available: ${r}`, `在手减预留：${c} · 记录的可用量：${r}`);
    case "reserved + fulfilled <= ordered":
      return say(`Reserved and shipped: ${c} of ${r} ordered`, `已预留和已发货：${c}，订购 ${r}`);
    case "reservation quantities reconcile":
      return say(`Used, released and allocated: ${c} of ${r} reserved`, `已消耗、已释放和已分配：${c}，预留 ${r}`);
    case "posted quantity = posting movements - reversals":
      return say(`Shipped by stock movements: ${c} · Posted on the shipment: ${r}`, `库存流水出库：${c} · 发货单过账：${r}`);
    default:
      return say(`Worked out: ${c} · Recorded: ${r}`, `计算结果：${c} · 记录：${r}`);
  }
};
const reconciliationRuleLabel = (value: string) =>
  reconciliationRuleLabels[value] ? copy(reconciliationRuleLabels[value]) : value;
// Timestamps follow the workspace locale and timezone.
function useStamp() {
  const { formatDateTime } = useI18n();
  return (value?: string | null) =>
    value && !Number.isNaN(new Date(value).getTime()) ? formatDateTime(value) : value || "—";
}
// The message for an error, kept in its source form and translated where it
// is shown, so it follows a language change made after the error occurred.
function message(error: unknown) {
  return errorMessage(error);
}
function errorMessage(error: unknown) {
  if (!(error instanceof ApiError)) return "网络连接失败，请检查连接后重试。";
  if (error.status === 401) return "登录已失效，请重新登录后读取销售订单。";
  if (error.status === 403) return "当前账号没有读取销售订单的权限。";
  if (error.status >= 500) return "销售订单服务暂时不可用，请稍后重试。";
  if (codeMessages[error.code || ""]) return codeMessages[error.code || ""];
  if (error.status === 404 || /_NOT_FOUND$/.test(error.code || "")) return "未找到该记录，可能已被删除。";
  if (error.status === 409) return "记录已被他人修改，请刷新后重试。";
  return "操作未完成，请刷新后重试。";
}
// A preview's blocking issue in the interface language: this page's words for
// its code, then the shared ones.
const issueMessage = (issue: { code: string; message: string }) =>
  codeMessages[issue.code] ? copy(codeMessages[issue.code]) : refusalText(issue, activeLanguage);
// Also what the order's card in the chat says (SalesOrderActionsCard.tsx).
export const outboundCodeText = (code: string | undefined, language: string): string | undefined => {
  const text = code ? codeMessages[code] : undefined;
  return text && language === "en-US" ? outboundEnglish[text] : text;
};
const codeMessages: Record<string, string> = {
  "PERMISSION_DENIED": "当前角色只能查看，不能执行此操作。",
  "WAREHOUSE_SCOPE_DENIED": "当前账号没有相关仓库权限。",
  "SALES_ORDER_ON_HOLD": "销售订单当前已暂停，不能执行发货过账。请先恢复订单。",
  "OUTBOUND_CAPABILITY_NOT_AVAILABLE":
    "当前销售订单写入能力未启用，页面保持只读。",
  "SALES_ORDER_VERSION_CONFLICT": "订单已发生变化，请核对后再试。",
  "SHIPMENT_VERSION_CONFLICT": "发货单已发生变化，请核对后再试。",
  "OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT":
    "库存已发生变化，请核对后再试。",
  "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD":
    "操作内容已改变，请重新开始该操作。",
  "COMMAND_EXECUTION_IN_PROGRESS": "该操作正在处理中，请稍后重试。",
  "RESERVATION_INSUFFICIENT_AVAILABLE": "可用库存不足，请调整数量。",
  "RESERVATION_OVER_ORDERED": "数量超过该订单行尚待预留的数量。",
  "SHIPMENT_RESERVATION_INSUFFICIENT": "预留数量不足，请调整数量。",
  "SHIPMENT_OVER_FULFILLMENT": "数量超过该订单行尚待发货的数量。",
  "SHIPMENT_REVERSAL_NOT_SAFE": "历史出库事实不一致，系统已阻止冲销。",
  // Shown both as a preview blocking issue and as a command error.
  "SHIPMENT_REVERSAL_BLOCKED_BY_INVOICE":
    "已有销售发票对此发货开票，不能再冲销。如需收回货物，请使用客户退货和贷项通知单。",
  "SHIPMENT_REVERSAL_BLOCKED_BY_RETURN":
    "已有客户退货基于此发货单，不能冲销。请先取消该退货；如退货已收货，先冲销其收货。",
  "SALES_ORDER_INVALID_STATE": "当前订单状态不允许此操作。",
  "SALES_ORDER_REMAINDER_CLOSED": "订单的剩余数量已关闭。如需冲销此发货，请先重新打开订单。",
  "SALES_ORDER_ITEM_INVALID": "订单物料与当前工作区基础资料不一致。",
  "SALES_ORDER_IMPORTED_HISTORY": "该订单已在原系统中完成，不能在此更改。请新建订单。",
  "SALES_ORDER_ALREADY_CLOSED": "订单已关闭，不能再修改。",
  "SALES_ORDER_CUSTOMER_NOT_FOUND": "该客户已停用，请选择其他客户。",
  "SALES_ORDER_CUSTOMER_REQUIRED": "请先为订单选择客户，再确认订单。",
  "SALES_ORDER_DRAFT_REVISION_INCOMPLETE": "修改期间订单明细已变化，请刷新页面后重新修改。",
  "SALES_ORDER_LINE_NOT_FOUND": "该行已不在订单上，请刷新页面。",
  "SALES_ORDER_NOTHING_SHIPPED": "该订单尚未发货，请改为取消订单。",
  "SALES_ORDER_PRICE_INVALID": "单价须为 0 或更高，最多四位小数。",
  "SALES_ORDER_PRICE_REQUIRED": "请先填写每一行的单价再确认订单；免费的物料填 0。",
  "SALES_ORDER_PROMISED_DATE_INVALID": "请重新选择承诺交期。",
  "SALES_ORDER_QUANTITY_INVALID": "数量须大于 0，最多四位小数。",
  "SALES_ORDER_REVISION_UNCHANGED": "尚未修改任何内容。",
  "SALES_ORDER_VALIDATION_FAILED": "请检查订单：需要客户和币种，每行需要物料、大于 0 的数量和不低于 0 的单价。",
};
const Section = ({
  title,
  children,
  id,
}: {
  title: string;
  children: React.ReactNode;
  id?: string;
}) => (
  <section
    id={id}
    className="scroll-mt-20 rounded-xl border bg-white p-4 shadow-sm"
  >
    <h2 className="mb-3 text-sm font-semibold text-slate-800">{title}</h2>
    {children}
  </section>
);
// An order's or a shipment's lines: the table fills its card, and its name is
// for screen readers, since the columns already say what it is.
const LinesCard = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="overflow-hidden rounded-xl border bg-white shadow-sm">
    <h2 className="sr-only">{title}</h2>
    {children}
  </section>
);
// "9 days late", in the red a late date has everywhere, on a line of its own.
const LateText = ({ days, testId }: { days: number; testId?: string }) => <span className="block text-[11px] font-medium text-red-700" data-testid={testId}>{say(...daysLateText(days))}</span>;
// One of the record's key facts in the header, as every record page shows
// them (OverviewFieldGrid): a grey label over its value, with an optional note.
// A link in a fact is a 36 px thumb target on a phone without moving its line.
const factLinkClass = "font-semibold text-blue-600 hover:underline max-sm:-my-2.5 max-sm:inline-flex max-sm:min-h-9 max-sm:items-center";
const factsClass = "mt-5 grid grid-cols-2 gap-x-4 gap-y-3";
const HeaderFact = ({
  label,
  children,
  note,
  tone = "default",
  testId,
}: {
  label: string;
  children: React.ReactNode;
  note?: React.ReactNode;
  tone?: "default" | "warning" | "muted";
  testId?: string;
}) => (
  <div className="min-w-0" data-testid={testId}>
    <dt className="fc-caption font-medium" style={{ color: A.gray2 }}>{label}</dt>
    <dd
      className={`mt-1 break-words text-xs tabular-nums ${
        tone === "warning" ? "font-semibold text-amber-700" : tone === "muted" ? "text-slate-500" : "font-semibold text-slate-800"
      }`}
    >
      {children}
    </dd>
    {note ? <dd className="fc-caption mt-0.5 leading-4 text-slate-500">{note}</dd> : null}
  </div>
);
// What can be done with a record beside its next step: a line of the menu
// behind the dots. An undo is red.
type HeaderAction = { testId: string; label: string; run: () => void; danger?: boolean };
const menuActions = (rows: HeaderAction[], disabled: boolean) =>
  rows.map((action) => (
    <button key={action.testId} type="button" className={`${rowMenuItemClass} ${action.danger ? "text-red-700" : ""}`} data-testid={action.testId} disabled={disabled} onClick={action.run}>{action.label}</button>
  ));
const Badge = ({ value }: { value: string }) => (
  <StatusChip label={status(value)} tone={statusToneOf(value)} />
);
const Button = ({
  children,
  disabled,
  onClick,
  testId,
  ariaLabel,
  tone = "primary",
  dense = false,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  testId?: string;
  ariaLabel?: string;
  tone?: "primary" | "secondary" | "danger";
  dense?: boolean;
}) => (
  <button
    type="button"
    data-testid={testId}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={onClick}
    // A header button is 32 px on a wide screen and 36 px on a phone, a thumb target.
    className={dense && tone !== "danger"
      ? `${tone === "primary" ? listButtonClass.primary : listButtonClass.secondary} max-sm:h-9 disabled:cursor-not-allowed disabled:opacity-50`
      : `${tone === "primary" ? "bg-blue-600 text-white" : tone === "danger" ? "bg-red-600 text-white" : "border border-slate-200 bg-white text-slate-900 hover:bg-slate-50"} min-h-9 rounded-lg px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50`}
  >
    {children}
  </button>
);
// A text link (a document number, an SKU) as a 36 px thumb target on a phone;
// wider screens keep it inline.
const phoneTapClass = "max-sm:inline-flex max-sm:min-h-9 max-sm:items-center";
// "Create customer invoice" as a page's main action: the shared entry button
// (BillingEntryActions.tsx) is a secondary one. The same permission and route
// checks decide whether it shows; the invoice form takes the source from the address.
function useMayInvoice() {
  const permissions = usePermissionSet();
  const canOpenRoute = useRouteAvailability();
  return Boolean(permissions?.has("finance.customer_invoice.create")) && canOpenRoute("sales:invoice-new");
}
function InvoiceButton({ shipmentId, salesOrderId, primary }: { shipmentId?: string; salesOrderId?: string; primary: boolean }) {
  const navigate = useNavigate();
  const mayInvoice = useMayInvoice();
  const actionClass = useActionClass(`${primary ? listButtonClass.primary : listButtonClass.secondary} max-sm:h-9`);
  const source = shipmentId ? `shipment=${encodeURIComponent(shipmentId)}` : salesOrderId ? `salesOrder=${encodeURIComponent(salesOrderId)}` : "";
  if (!source || !mayInvoice) return null;
  return (
    <button
      type="button"
      data-testid="create-invoice"
      className={actionClass}
      onClick={() => navigate(`/app/sales/invoices/new?${source}`)}
    >
      <FilePlus2 size={14} />
      {say("Create customer invoice", "开销售发票")}
    </button>
  );
}
// A customer invoice's status in a sales page. "Issued" reads 已开具 for an
// invoice (a purchase order's "issued" is 已下达).
const INVOICE_STATUS: Record<string, [string, string]> = {
  draft: ["Draft", "草稿"],
  submitted: ["Submitted", "已提交"],
  approved: ["Approved", "已批准"],
  issued: ["Issued", "已开具"],
  disputed: ["Disputed", "有争议"],
  void: ["Void", "已作废"],
  voided: ["Void", "已作废"],
  cancelled: ["Cancelled", "已取消"],
  // An issued invoice reads where its payment stands, as on the invoice page.
  to_be_paid: ["To be paid", "待收款"],
  partially_settled: ["Partly paid", "部分付款"],
  settled: ["Paid", "已结清"],
  credited: ["Credited", "已全额贷记"],
};
const invoiceStatus = (invoice: Pick<InvoiceRef, "status" | "paymentStatus">) => {
  const code = invoice.status === "issued" && invoice.paymentStatus ? invoice.paymentStatus : invoice.status;
  return INVOICE_STATUS[code] ? say(...INVOICE_STATUS[code]) : code;
};
// One customer invoice as a link, with its status.
function InvoiceText({ invoice, fact = false }: { invoice: InvoiceRef; fact?: boolean }) {
  const back = useReturnQuery();
  return (
    <span className={`inline-flex items-center gap-x-1.5 ${fact ? "flex-wrap text-xs font-normal" : "text-sm"}`}>
      <Link to={`/app/sales/invoices/${encodeURIComponent(invoice.id)}${back()}`} className={`whitespace-nowrap ${fact ? factLinkClass : `${lineLinkClass} ${phoneTapClass}`}`} data-testid={`invoice-link-${invoice.id}`}>{invoice.invoiceNumber}</Link>
      <span className="text-xs text-slate-500">{invoiceStatus(invoice)}</span>
    </span>
  );
}
// A shipment's line: its number, the invoices that bill it, its status. On a
// phone the invoices stand under the number.
// What stands behind an order's or a shipment's figures: a line each, opened
// in place, one at a time.
type RecordRow = { id: string; title: string; line: string; body: React.ReactNode };
const countOf = (count: number, one: string, many: string) => say(`${formatQuantity(String(count))} ${count === 1 ? one : many}`, `${formatQuantity(String(count))} 条`);
const RecordRows = ({ records, open, setOpen }: { records: RecordRow[]; open: string; setOpen: (id: string) => void }) =>
  records.length ? (
    <FoldList data-testid="outbound-records">
      {records.map((record) => (
        <FoldCard
          key={record.id}
          data-testid={`record-${record.id}`}
          title={record.title}
          line={<span className="block truncate tabular-nums">{record.line}</span>}
          open={open === record.id}
          onToggle={() => setOpen(open === record.id ? "" : record.id)}
        >
          {record.body}
        </FoldCard>
      ))}
    </FoldList>
  ) : null;
const lineLinkClass = "text-sm font-medium tabular-nums text-blue-600 hover:underline";
const shipmentRowClass = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto]";
// The inventory movements or the audit log, filtered to this order.
function smartLinkPath(link: SmartLink) {
  const path = link.targetRouteId === "settings:audit" ? "/app/settings/audit" : "/app/inventory/movements";
  const query = new URLSearchParams(link.filter).toString();
  return `${path}${query ? `?${query}` : ""}`;
}

export default function OutboundWorkbench() {
  const { language } = useI18n();
  activeLanguage = language;
  const location = useLocation();
  const shipment = location.pathname.match(
    /^\/app\/sales\/shipments\/([^/]+)$/,
  );
  const order = location.pathname.match(/^\/app\/sales\/orders\/([^/]+)$/);
  if (location.pathname === "/app/sales/orders/new") return <OrderEntry />;
  if (location.pathname === "/app/sales/shipments") return <ShipmentList />;
  if (shipment) return <ShipmentDetail id={decodeURIComponent(shipment[1])} />;
  if (order) return <OrderDetail id={decodeURIComponent(order[1])} />;
  return <OrderList />;
}

// Fifty orders a page, as the purchase order list and the order evidence
// page show, so the same orders read the same number of pages on each.
const ORDER_LIST_PAGE_SIZE = 50;

function OrderList() {
  const workspace = useWorkspaceCurrency();
  const { locale, workspaceToday } = useI18n();
  const [params, setParams] = useSearchParams(),
    [data, setData] = useState<{
      orders: Order[];
      total: number;
      page: number;
      pageSize: number;
      dataSource: string;
      // The currencies the workspace's orders use.
      currencies?: string[];
      capabilities: { salesOrderLifecycle: LifecycleCapability };
    } | null>(null),
    [error, setError] = useState(""),
    [counts, setCounts] = useState<Record<string, number | null>>({});
  const value = (name: string, fallback = "") => params.get(name) || fallback;
  const page = Math.max(1, Number(value("page", "1")) || 1),
    pageSize = ORDER_LIST_PAGE_SIZE;
  const update = (changes: Record<string, string | number>) => {
    const next = new URLSearchParams(params);
    for (const [name, raw] of Object.entries(changes)) {
      const v = String(raw);
      if (!v || v === "all") next.delete(name);
      else next.set(name, v);
    }
    setParams(next);
  };
  const load = useCallback(async () => {
    setError("");
    try {
      const query = new URLSearchParams(params);
      query.set("page", String(page));
      query.set("pageSize", String(pageSize));
      query.set("sort", value("sort", "updatedAt"));
      query.set("direction", value("direction", "desc"));
      const result = await apiJson<{
        orders: Order[];
        total: number;
        page: number;
        pageSize: number;
        dataSource: string;
        currencies?: string[];
        capabilities: { salesOrderLifecycle: LifecycleCapability };
      }>(`/api/sales/orders?${query}`);
      const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
      if (page > totalPages) {
        update({ page: totalPages });
        return;
      }
      setData(result);
    } catch (e) {
      setData(null);
      setError(message(e));
    }
  }, [params.toString(), page]);
  useEffect(() => {
    void load();
  }, [load]);
  // The cards count every order on the server; the list shows one page.
  const loadCounts = useCallback(async () => {
    const read = (key: string, filter: string) =>
      apiJson<{ total: number }>(`/api/sales/orders?pageSize=1&${filter}`)
        .then((result) => [key, result.total] as const)
        .catch(() => [key, null] as const);
    setCounts(Object.fromEntries(await Promise.all(Object.entries(ORDER_CARDS).map(([key, card]) => read(key, card.filter)))));
  }, []);
  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);
  const filterNames = ["workflowStatus", "reservationStatus", "fulfillmentStatus", "currency"],
    activeFilters = ["status", "currency"].filter((name) => params.get(name)).length;
  const filtered = ["search", "status", ...filterNames, ...Object.keys(DEMAND_FILTERS)].some((name) => params.get(name));
  // Every order the filters match, page after page from the server, worded
  // as the list shows it (product review 2026-11-20, item 30).
  const exportOrders = async () => {
    const filters = new URLSearchParams(params);
    filters.delete("page");
    filters.set("sort", value("sort", "updatedAt"));
    filters.set("direction", value("direction", "desc"));
    const { rows: all, total: matching, truncated } = await fetchAllListRows<Order>("/api/sales/orders", filters, { itemsKey: "orders" });
    const number = (value?: string | null) => (value === null || value === undefined || value === "" ? "" : Number(value));
    await exportRowsToCsv("sales-orders-export.csv", all.map((row) => {
      const lines = row.lines || [];
      const total = lines.length ? orderTotal(lines) : null;
      // The totals add up the lines' quantities: in one unit, or "mixed".
      const units = [...new Set(lines.map((line) => String(line.unit || "").trim()).filter(Boolean))];
      return {
        [say("Sales order", "销售订单")]: row.orderNumber,
        [say("Customer", "客户")]: row.customerName || "",
        [say("Status", "状态")]: say(...SALES_ORDER_STAGES[salesOrderStage(row)].label),
        // The priced lines' amount, as the list shows it; the lines not priced say so.
        [say("Amount", "金额")]: total?.priced ? total.amount : "",
        [say("Lines not priced", "未定价行")]: total ? total.unpriced : "",
        [say("Currency", "币种")]: row.currency || "",
        // A calendar day, as the list shows it (stored at a fixed UTC time).
        [say("Promised date", "承诺日期")]: row.promisedDate ? String(row.promisedDate).slice(0, 10) : "",
        [say("Ordered", "订购数量")]: number(row.orderedQuantity),
        [say("Reserved", "已预留")]: number(row.reservedQuantity),
        [say("Fulfilled", "已履约")]: number(row.fulfilledQuantity),
        [say("Unit", "单位")]: units.length > 1 ? say("Mixed", "多种单位") : units[0] || "",
        [say("Lines", "行数")]: row.totalLines ?? "",
      };
    }), workspace.timezone || undefined);
    // Cut at the export's limit: say how many of how many.
    if (truncated) toast.warning(say(`Exported the first ${all.length} of ${matching} orders. Narrow the filters to export the rest.`, `已导出 ${matching} 张订单中的前 ${all.length} 张。请缩小筛选范围以导出其余订单。`));
  };
  // An order's amount, from its lines as read: ordered quantity × unit price.
  const amountCell = (row: Order) => {
    const lines = row.lines || [];
    if (!lines.length) return "—";
    const total = orderTotal(lines);
    if (!total.priced) return <span className="font-normal" style={{ color: A.sub }}>{say("Not priced", "未定价")}</span>;
    return (
      <>
        {formatLocaleAmount(total.amount, row.currency, locale, { maximumFractionDigits: 2 })}
        {total.unpriced > 0 && (
          <div className="text-[11px] font-normal text-amber-700">
            {say(`${total.unpriced} ${total.unpriced === 1 ? "line" : "lines"} not priced`, `${total.unpriced} 行未定价`)}
          </div>
        )}
      </>
    );
  };
  // Tick several drafts and confirm them in one go, by the order page's own rule.
  const permissions = usePermissionSet();
  const bulk = useBulkSteps<Order>({
    rows: data?.orders || [],
    pageRows: data?.orders || [],
    idOf: (row) => row.id,
    lineOf: (row) => {
      const total = orderTotal(row.lines || []);
      return { name: row.orderNumber, detail: row.customerName, amount: total.priced && !total.unpriced ? total.amount : null, currency: row.currency };
    },
    stepOf: (row) => (data?.capabilities.salesOrderLifecycle.enabled && permissions?.has("sales_order.submit") && row.workflowStatus === "draft" && !row.importedHistory && row.lines?.length ? "confirm" : null),
    noun: { one: "order", many: "orders", zh: "张销售订单" },
    money: (amount, currency) => formatLocaleAmount(amount, currency, locale, { maximumFractionDigits: 2 }),
    send: (row, step) => apiJson(`/api/sales/orders/${encodeURIComponent(row.id)}/${step}`, { method: "POST", body: JSON.stringify({ expectedOrderVersion: row.version, idempotencyKey: key() }) }),
    reasonOf: (error) => copy(message(error)),
    reload: () => Promise.all([load(), loadCounts()]),
    testId: "so-bulk",
  });
  // How far the order's shipped goods are invoiced, with the counts in the
  // order's unit when its lines share one. Nothing for an order that has not
  // shipped, or for a reader who may not read customer invoices (the server
  // sends no figure then).
  const { language } = useI18n();
  const invoicingCell = (row: Order) => {
    if (row.invoicedQuantity === null || row.invoicedQuantity === undefined) return null;
    const state = invoicingState(row.fulfilledQuantity, row.invoicedQuantity),
      units = [...new Set((row.lines || []).map((line) => line.unit).filter(Boolean))];
    if (state === "nothing_shipped") return null;
    return (
      <span
        className={INVOICING_STATES[state].tone === "warning" ? "text-amber-700" : "text-slate-500"}
        title={state === "partly_invoiced" ? invoicingProgressText(row.fulfilledQuantity, row.invoicedQuantity, units.length === 1 ? units[0] : null, language) : undefined}
      >
        {say(...INVOICING_STATES[state].label)}
      </span>
    );
  };
  // The currencies the workspace's orders use; before the server lists them,
  // the workspace currency and the currencies on this page.
  const currencyOptions = orderedCurrencyCodes(
    workspace.currency,
    data?.currencies?.length ? data.currencies : [workspace.currency, ...(data?.orders || []).map((row) => row.currency)].filter(Boolean),
    value("currency"),
  );
  // The delivery-risk filters the Delivery risk page opens the list with,
  // each shown as a chip that removes it.
  const demandFilters = Object.entries(DEMAND_FILTERS).flatMap(([name, labels]) => {
    const label = labels[value(name)];
    return label ? [{ name, label: say(...label) }] : [];
  });
  // No order yet: one card with the ways to the first one.
  if (data && !error && !filtered && !data.total) return (
    <div data-testid="outbound-order-list">
      <NothingYet title={say("No sales orders yet", "暂无销售订单")} detail={data.capabilities.salesOrderLifecycle.enabled ? undefined : copy("销售订单当前为只读，不能新建或更改。")} testId="sales-orders-none">
        <DataImportLink named type="sales-order-history" className={listButtonClass.secondary} />
        {data.capabilities.salesOrderLifecycle.enabled && (
          <Link to="/app/sales/orders/new" className={listButtonClass.primary}>
            <Plus size={13} />
            {copy("新建销售订单")}
          </Link>
        )}
      </NothingYet>
    </div>
  );
  return (
    <div className="space-y-5" data-testid="outbound-order-list">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Object.entries(ORDER_CARDS).map(([key, card]) => (
          <ActionableMetricCard
            key={key}
            label={say(...card.label)}
            value={counts[key] === undefined || counts[key] === null ? "—" : String(counts[key])}
            description={say(...card.note)}
            to={`/app/sales/orders${card.filter ? `?${card.filter}` : ""}`}
            icon={card.icon}
            color={card.color}
          />
        ))}
      </div>
      {data && !data.capabilities.salesOrderLifecycle.enabled && (
        <div role="status" className="rounded-lg bg-slate-100 p-3 text-sm text-slate-700">
          {copy("销售订单当前为只读，不能新建或更改。")}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {copy(error)}
        </div>
      )}
      <ListSearchCard
        title={copy("销售订单查询")}
        subtitle={copy("查询订单、客户、库存预留、履约状态和承诺交期。")}
        activeFilters={activeFilters}
        actions={<>
          <ResetButton onClick={() => setParams({})} />
          <RefreshButton onClick={() => void load()} />
          <ExportButton onClick={() => void exportOrders()} />
          <DataImportLink type="sales-order-history" className={listButtonClass.secondary} />
          {data?.capabilities.salesOrderLifecycle.enabled && (
            <Link to="/app/sales/orders/new" className={`${listButtonClass.primary} max-sm:h-9`}>
              <Plus size={13} />
              {copy("新建销售订单")}
            </Link>
          )}
        </>}
      >
        <Field label={copy("搜索")}>
          <input
            aria-label={copy("搜索销售订单")}
            value={value("search")}
            onChange={(e) => update({ search: e.target.value, page: 1 })}
            style={inputStyle}
            placeholder={copy("订单号、客户或物料")}
          />
        </Field>
        <Field label={copy("状态")}>
          <select
            aria-label={copy("状态")}
            style={inputStyle}
            value={value("status")}
            onChange={(e) => update({ status: e.target.value, page: 1 })}
          >
            <option value="">{copy("全部")}</option>
            {ORDER_STATUS_CHOICES.map((choice) => <option key={choice} value={choice}>{say(...orderStatusName(choice))}</option>)}
            {value("status") === "unshipped" && <option value="unshipped">{say(...orderStatusName("unshipped"))}</option>}
          </select>
        </Field>
        {(currencyOptions.length > 1 || value("currency")) ? <Field label={copy("币种")}>
          <select
            aria-label={copy("币种筛选")}
            style={inputStyle}
            value={value("currency")}
            onChange={(e) => update({ currency: e.target.value, page: 1 })}
          >
            <option value="">{copy("全部")}</option>
            {currencyOptions.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </Field> : null}
        <Field label={copy("排序")}>
          <select
            aria-label={copy("订单排序")}
            style={inputStyle}
            value={`${value("sort", "updatedAt")}:${value("direction", "desc")}`}
            onChange={(e) => {
              const [sort, direction] = e.target.value.split(":");
              update({ sort, direction, page: 1 });
            }}
          >
            <option value="updatedAt:desc">{copy("更新时间（新到旧）")}</option>
            <option value="updatedAt:asc">{copy("更新时间（旧到新）")}</option>
            <option value="promisedDate:asc">{copy("承诺交期（升序）")}</option>
            <option value="promisedDate:desc">{copy("承诺交期（降序）")}</option>
            <option value="orderNumber:asc">{copy("订单号（升序）")}</option>
            <option value="orderNumber:desc">{copy("订单号（降序）")}</option>
          </select>
        </Field>
      </ListSearchCard>
      <ListCard
        title={say("Sales order list", "销售订单列表")}
        total={data?.total}
        shown={data?.orders.length}
        right={demandFilters.length ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="sales-order-demand-filters">
            <span className="text-xs" style={{ color: A.sub }}>{say("Filtered by", "筛选条件")}</span>
            {demandFilters.map((filter) => (
              <button
                type="button"
                key={filter.name}
                onClick={() => update({ [filter.name]: "", page: 1 })}
                aria-label={say(`Remove filter: ${filter.label}`, `移除筛选：${filter.label}`)}
                className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
              >
                {filter.label}
                <X size={12} aria-hidden />
              </button>
            ))}
          </div>
        ) : undefined}
      >
        <div className={tableScrollClass}>
          {/* The order's number with its customer under it takes the room the
              other columns leave, so the list fits a narrow window. */}
          <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
            <thead>
              <tr style={listHeadRowStyle}>
                <th className={`${thClass} w-[40%]`} style={{ color: A.gray1 }}>{bulk.headTick}{copy("订单号")}</th>
                {/* The order's one status, the first line of a phone card. */}
                <th className={thClass} style={{ color: A.gray1 }} data-card-status="">{copy("状态")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{copy("订单金额")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{copy("承诺交期")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{say("Shipped / invoiced", "发货 / 开票")}</th>
              </tr>
            </thead>
            <tbody>
              {data?.orders.map((row, index) => {
                const stage = salesOrderStage(row),
                  hint = salesOrderStageHint(row, stage),
                  late = salesOrderDaysLate(row, workspaceToday);
                return (
                <tr key={row.id} className={listRowClass} style={listRowStyle(index, data.orders.length)}>
                  <td className={`${tdNameClass} w-[40%] min-w-[156px] max-w-0`}>
                    <div className="flex items-center">
                      {bulk.tick(row)}
                      <RecordCell title={row.customerName} under={[row.importedHistory ? <span key="imported">{say(`Imported ${row.importedNumber}`, `已导入 ${row.importedNumber}`)}</span> : null, row.customerName]}>
                        <BusinessEntityLink entityType="sales_order" entityId={row.id} number={row.orderNumber} className={`${tableLinkClass} ${phoneTapClass}`}>
                          {row.orderNumber}
                        </BusinessEntityLink>
                      </RecordCell>
                    </div>
                  </td>
                  <td className={tdNowrapClass} data-testid={`sales-order-status-${row.id}`}>
                    <StatusChip label={say(...SALES_ORDER_STAGES[stage].label)} tone={SALES_ORDER_STAGES[stage].tone} />
                    {hint && <div className="mt-1 text-[11px]" style={{ color: A.sub }}>{say(...hint)}</div>}
                  </td>
                  <td className={`${tdNumericRightClass} font-semibold`} style={{ color: A.label }}>{amountCell(row)}</td>
                  <td className={tdNowrapClass} style={{ color: row.promisedDate ? A.label : A.sub }}>
                    {row.promisedDate ? formatCalendarDay(row.promisedDate, locale) : say("Not set", "未设置")}
                    {late > 0 && <LateText days={late} testId={`sales-order-late-${row.id}`} />}
                  </td>
                  {/* What went out and what was billed, in words; colour only where someone has to look. */}
                  <td className={tdNowrapClass}>
                    <div className="tabular-nums">{say(`${formatQuantity(row.fulfilledQuantity)} of ${formatQuantity(row.orderedQuantity)}`, `${formatQuantity(row.fulfilledQuantity)} / ${formatQuantity(row.orderedQuantity)}`)}</div>
                    <div className="text-xs" data-testid={`sales-order-invoicing-${row.id}`}>{invoicingCell(row)}</div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
          {/* Outside the table body: an empty or failed read leaves no rows. */}
          {data && data.orders.length === 0 && (
            <div className="px-4 py-12 text-center text-sm" style={{ color: A.sub }}>
              {copy("暂无符合当前筛选条件的正式销售订单。")}
              {filtered && (
                <button
                  className="ml-2 font-semibold text-blue-600"
                  onClick={() => setParams({})}
                >
                  {copy("清除筛选")}
                </button>
              )}
            </div>
          )}
        </div>
        {bulk.bar()}
        {data && (
          <ListPager page={data.page || page} pageSize={data.pageSize || pageSize} total={data.total} onPage={(next) => update({ page: next })} testId="sales-order-list-pager" />
        )}
      </ListCard>
      {bulk.dialog}
    </div>
  );
}

// The filters the Delivery risk page's figures open the list with
// (src/modules/sales/Page.tsx), by parameter and value: the server selects
// the same orders those figures count (db-sales-order-read-repository.mjs).
const DEMAND_FILTERS: Record<string, Record<string, [string, string]>> = {
  risk: {
    "true": ["At risk of late delivery", "有交付风险"],
    "blocked": ["Blocked (on hold)", "已阻塞（已暂停）"],
    "high": ["High risk", "高风险"],
  },
  shortage: { "true": ["Short of stock", "存在缺口"] },
  reserved: { "true": ["Stock reserved", "已预留库存"] },
  overdue: { "true": ["Overdue", "已逾期"] },
  // The list once had a filter for each stored status: a link saved then
  // still narrows it, and says so here.
  workflowStatus: { draft: ["Draft", "草稿"], confirmed: ["Confirmed", "已确认"], on_hold: ["On hold", "暂停"], closed: ["Closed", "已关闭"], cancelled: ["Cancelled", "已取消"] },
  reservationStatus: { not_reserved: ["Nothing reserved", "未预留"], partially_reserved: ["Partly reserved", "部分预留"], fully_reserved: ["Fully reserved", "全部预留"] },
  fulfillmentStatus: { not_fulfilled: ["Nothing shipped", "未发货"], partially_fulfilled: ["Partly shipped", "部分发货"], fully_fulfilled: ["Shipped in full", "全部发货"] },
};

// The status filter: the statuses the rows show, in the order an order goes
// through them, with the ones the card above counts together first.
const ORDER_STATUS_CHOICES = ["to_fulfill", "draft", "confirmed", "partially_reserved", "ready_to_ship", "partially_fulfilled", "fully_fulfilled", "on_hold", "closed", "cancelled"];
const orderStatusName = (choice: string): [string, string] => {
  if (choice === "to_fulfill") return ["To fulfill", "待履约"];
  if (choice === "unshipped") return ["Still to ship", "未发完"];
  return SALES_ORDER_STAGES[choice as keyof typeof SALES_ORDER_STAGES].label;
};

// The four counts above the list, each a filter of the list.
const ORDER_CARDS: Record<string, { label: [string, string]; note: [string, string]; filter: string; icon: React.ElementType; color: string }> = {
  all: { label: ["Sales orders", "销售订单"], note: ["Every order in this workspace", "当前工作区的全部订单"], filter: "", icon: ShoppingCart, color: A.blue },
  toFulfill: { label: ["To fulfill", "待履约"], note: ["Confirmed, nothing shipped yet", "已确认，尚未发货"], filter: "status=to_fulfill", icon: PackageOpen, color: A.orange },
  partial: { label: ["Partly fulfilled", "部分履约"], note: ["Some lines shipped, some open", "部分已发货，部分未发"], filter: "status=partially_fulfilled", icon: Truck, color: A.purple },
  onHold: { label: ["On hold", "暂停"], note: ["Paused until released", "暂停中，待恢复"], filter: "status=on_hold", icon: PauseCircle, color: A.red },
};

type EntryItem = { id: string; sku: string; name: string; unit?: string };
type EntryCustomer = {
  id: string;
  code: string;
  name: string;
  currency: string | null;
  paymentTerms: string | null;
  country?: string | null;
  address?: string | null;
};
type EntryData = {
  // The items the form starts with: the first matches and a draft's own
  // items. Others are searched as they are typed (ItemPicker).
  items: EntryItem[];
  itemsMore?: boolean;
  customers?: EntryCustomer[];
  // More customers than the form loads (10,000); the field says so.
  customersTruncated?: boolean;
  capabilities: { salesOrderLifecycle: LifecycleCapability };
};
type DraftLine = { key: string; itemId: string; quantity: string; unitPrice: string };

const draftLine = (itemId = "", quantity = "1", unitPrice = ""): DraftLine => ({
  key: key(),
  itemId,
  quantity,
  unitPrice,
});
// Every line needs an item, a quantity above 0 and a unit price (0 for free
// goods), because an order without prices could never be invoiced.
const linesReady = (lines: DraftLine[]) =>
  lines.length > 0 &&
  lines.every((line) => line.itemId && Number(line.quantity) > 0 && line.unitPrice.trim() !== "");
const linesPayload = (lines: DraftLine[]) =>
  lines.map(({ itemId, quantity, unitPrice }) => ({
    itemId,
    quantity: quantity.trim(),
    unitPrice: unitPrice.trim(),
  }));
// A promised date is a calendar day. It is stored at 12:00 UTC like the other
// business dates, so it reads as the same day in every timezone.
const promisedDay = (value?: string | null) => (value ? String(value).slice(0, 10) : "");
const promisedValue = (day: string) => (day ? `${day}T12:00:00.000Z` : null);

// The customer an order is for, chosen from Customers. A new workspace with no
// customers is sent to add or import them first.
function CustomerField({
  customers,
  value,
  onChange,
  ariaLabel,
  required = false,
  error,
}: {
  customers: EntryCustomer[];
  value: string;
  onChange: (customer: EntryCustomer | null) => void;
  ariaLabel: string;
  required?: boolean;
  error?: string;
}) {
  const chosen = customers.find((customer) => customer.id === value);
  if (!customers.length)
    return (
      <div className="text-sm" data-testid="sales-order-no-customers">
        {say("Customer", "客户")}
        <p className="mt-1 text-slate-600">
          {say(
            "No customers yet. Add or import your customers, then place the order.",
            "还没有客户。请先新增或导入客户，再录入订单。",
          )}{" "}
          <Link className="underline" to="/app/master-data/customers">
            {say("Customers", "客户")}
          </Link>
          {" · "}
          <Link className="underline" to="/app/master-data/import">
            {say("Import data", "导入数据")}
          </Link>
        </p>
      </div>
    );
  // Typed and searched: a workspace can hold a thousand customers
  // (CustomerPicker.tsx). Under it, the chosen customer's number, payment
  // terms in words ("Net 30 days") and currency.
  return (
    <CustomerPicker
      customers={customers}
      value={value}
      onChange={onChange}
      label={say("Customer", "客户")}
      ariaLabel={ariaLabel}
      required={required}
      error={error}
    >
      {chosen && (
        <span className="flex flex-wrap gap-x-2 text-xs text-slate-500" data-testid="sales-order-customer-facts">
          <span>{say(`Customer number ${chosen.code}`, `客户编号 ${chosen.code}`)}</span>
          {chosen.paymentTerms && (
            <span data-testid="sales-order-customer-terms">
              {say(`Payment terms: ${paymentTermsLabel(chosen.paymentTerms, "en-US")}`, `付款条款：${paymentTermsLabel(chosen.paymentTerms, "zh-CN")}`)}
            </span>
          )}
        </span>
      )}
    </CustomerPicker>
  );
}

// The stock available now for each item on the order form, summed over the
// stock balances the user can see (GET /api/inventory/balances, which applies
// the warehouse scope). Read once per item; an item whose stock cannot be read
// (no inventory access) is left out, so the form says nothing about it.
function useItemAvailability(itemIds: string[]) {
  const [available, setAvailable] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const wanted = [...new Set(itemIds.filter(Boolean))].sort().join("|");
  useEffect(() => {
    for (const itemId of wanted ? wanted.split("|") : []) {
      if (asked.current.has(itemId)) continue;
      asked.current.add(itemId);
      apiJson<{ balances?: Array<{ availableQuantity?: string | number | null }> }>(
        `/api/inventory/balances?itemId=${encodeURIComponent(itemId)}&pageSize=200`,
      )
        .then((result) => {
          const total = (result.balances || []).reduce((sum, row) => sum + (quantityUnits(String(row.availableQuantity ?? "0")) ?? 0n), 0n);
          setAvailable((current) => ({ ...current, [itemId]: unitsToPlain(total) }));
        })
        .catch(() => {});
    }
  }, [wanted]);
  return available;
}

type LineIssues = { itemId?: string; quantity?: string; unitPrice?: string };
// The order's lines: item, quantity and unit price, one card each. `issues`
// holds each line's messages, by line key, once a save was refused.
function OrderLinesField({
  items,
  lines,
  currency,
  onChange,
  issues = {},
}: {
  items: EntryItem[];
  lines: DraftLine[];
  currency: string;
  onChange: (lines: DraftLine[]) => void;
  issues?: Record<string, LineIssues>;
}) {
  const update = (lineKey: string, change: Partial<DraftLine>) =>
    onChange(lines.map((line) => (line.key === lineKey ? { ...line, ...change } : line)));
  // The items chosen in the search, so their names and units show beside the
  // items the form started with.
  const [picked, setPicked] = useState<PickerItem[]>([]);
  const known: PickerItem[] = [...items, ...picked];
  const availability = useItemAvailability(lines.map((line) => line.itemId));
  return (
    <div className="space-y-3" data-testid="sales-order-lines">
      {lines.map((line, index) => {
        const unit = known.find((item) => item.id === line.itemId)?.unit || undefined;
        const n = String(index + 1);
        const issue = issues[line.key] || {};
        // The stock the line can draw on now, from the warehouses this user
        // can see; nothing is said when it cannot be read.
        const available = line.itemId ? availability[line.itemId] : undefined;
        const wanted = quantityUnits(line.quantity.trim()),
          have = available ? quantityUnits(available) : null;
        const shortNow = have !== null && wanted !== null && wanted > have;
        return (
          <FormLineCard
            key={line.key}
            label={say(`Line ${n}`, `第 ${n} 行`)}
            only={lines.length === 1}
            remove={{
              label: say(`Remove line ${n}`, `删除第 ${n} 行`),
              disabled: lines.length === 1,
              onClick: () => onChange(lines.filter((other) => other.key !== line.key)),
            }}
            testId={`sales-order-line-${n}`}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr_1fr]">
              <ItemPicker
                label={say("Item", "物料")}
                ariaLabel={say(`Item, line ${n}`, `物料（第 ${n} 行）`)}
                required
                error={issue.itemId}
                value={line.itemId}
                known={known}
                onChange={(item) => {
                  if (item && !known.some((entry) => entry.id === item.id)) setPicked((current) => [...current, item]);
                  update(line.key, { itemId: item?.id || "" });
                }}
              />
              <Field label={unit ? say(`Quantity (${unitLabel(unit, "en-US")})`, `数量（${unitLabel(unit, "zh-CN")}）`) : say("Quantity", "数量")} required error={issue.quantity}>
                <input
                  aria-label={say(`Quantity, line ${n}`, `数量（第 ${n} 行）`)}
                  inputMode="decimal"
                  style={inputStyle}
                  value={line.quantity}
                  onChange={(e) => update(line.key, { quantity: e.target.value })}
                />
              </Field>
              <Field label={currency ? say(`Unit price (${currency})`, `单价（${currency}）`) : say("Unit price", "单价")} required error={issue.unitPrice}>
                <input
                  aria-label={say(`Unit price, line ${n}`, `单价（第 ${n} 行）`)}
                  inputMode="decimal"
                  style={inputStyle}
                  value={line.unitPrice}
                  onChange={(e) => update(line.key, { unitPrice: e.target.value })}
                />
              </Field>
            </div>
            {available !== undefined && (
              <p
                className={`mt-2 text-xs ${shortNow ? "text-amber-700" : "text-slate-500"}`}
                data-testid={`sales-order-line-available-${n}`}
              >
                {shortNow
                  ? say(
                      `Only ${quantityWithUnit(available, unit, "en-US")} available now. The order can still be saved; reserve the rest when stock arrives.`,
                      `当前仅可用 ${quantityWithUnit(available, unit, "zh-CN")}。订单仍可保存，其余数量待到货后再预留。`,
                    )
                  : say(`${quantityWithUnit(available, unit, "en-US")} available now`, `当前可用 ${quantityWithUnit(available, unit, "zh-CN")}`)}
              </p>
            )}
          </FormLineCard>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={`${listButtonClass.secondary} max-sm:h-9`} data-testid="sales-order-add-line" onClick={() => onChange([...lines, draftLine()])}>
          <Plus size={13} />
          {say("Add line", "添加行")}
        </button>
        <span className="text-xs text-slate-500">
          {say(
            "A unit price is needed to invoice the customer. Enter 0 for free goods.",
            "开销售发票需要单价。赠品请填 0。",
          )}
        </span>
      </div>
    </div>
  );
}

// What the order is refused without, field by field: the rules of
// linesReady and the customer and currency checks, so the client refuses
// nothing it accepted before.
function entryIssues(customerId: string, currency: string, lines: DraftLine[]) {
  const header = {
    customer: customerId ? "" : say("Choose a customer.", "请选择客户。"),
    currency: currency.trim() ? "" : say("Choose a currency.", "请选择币种。"),
  };
  const byLine: Record<string, LineIssues> = {};
  for (const line of lines) {
    const issue: LineIssues = {
      ...(line.itemId ? {} : { itemId: say("Choose an item.", "请选择物料。") }),
      ...(Number(line.quantity) > 0 ? {} : { quantity: say("Enter a quantity above 0.", "请输入大于 0 的数量。") }),
      ...(line.unitPrice.trim() !== "" ? {} : { unitPrice: say("Enter a unit price. Use 0 for free goods.", "请输入单价，赠品填 0。") }),
    };
    if (Object.keys(issue).length) byLine[line.key] = issue;
  }
  return { header, byLine, any: Boolean(header.customer || header.currency || Object.keys(byLine).length || !lines.length) };
}

function OrderEntry() {
  const nav = useNavigate(),
    [entry, setEntry] = useState<EntryData | null>(null),
    [customerId, setCustomerId] = useState(""),
    [currency, setCurrency] = useState(""),
    [promised, setPromised] = useState(""),
    [lines, setLines] = useState<DraftLine[]>(() => [draftLine()]),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    // A save was refused for missing fields: their messages show, and go as
    // each field is filled.
    [checked, setChecked] = useState(false);
  const intent = useRef({ fingerprint: "", idempotencyKey: "" }),
    inFlight = useRef(false),
    formRef = useRef<HTMLDivElement>(null);
  const workspace = useWorkspaceCurrency();
  const formCopy = useFormCopy();
  const issues = entryIssues(customerId, currency, lines);
  const customers = entry?.customers || [];
  // The workspace's currencies: its own, those its customers trade in and the
  // common ones, the workspace currency first (currencyOptions.ts).
  const currencyOptions = orderedCurrencyCodes(
    workspace.currency,
    [workspace.currency, ...customers.map((customer) => customer.currency || ""), ...COMMON_CURRENCIES].filter(Boolean),
    currency,
  );
  // Prefill the workspace currency; a chosen customer's recorded currency
  // replaces it, and the user can still choose another.
  useEffect(() => {
    if (workspace.currency) setCurrency((current) => current || workspace.currency);
  }, [workspace.currency]);
  function chooseCustomer(customer: EntryCustomer | null) {
    setCustomerId(customer?.id || "");
    if (customer?.currency) setCurrency(customer.currency);
  }
  // "New sales order" on a customer's page opens the form for that customer
  // (?customerId=…). Only an active customer this reader can see is chosen:
  // the entry data lists exactly those; any other value is ignored.
  const [searchParams] = useSearchParams();
  const presetCustomer = searchParams.get("customerId") || "";
  // "Copy to new order" (?from=…): the earlier order's customer, items,
  // quantities and prices, with no date; each is checked again on saving.
  const copiedFrom = searchParams.get("from") || "";
  useEffect(() => {
    const read = async () => {
      const source = copiedFrom
        ? await apiJson<{ order: Order; lines: Line[] }>(`/api/sales/orders/${encodeURIComponent(copiedFrom)}/workbench`)
        : null;
      const itemIds = (source?.lines || []).map((line) => line.itemId).filter(Boolean).join(",");
      const data = await apiJson<EntryData>(itemIds ? `/api/sales/order-entry-data?${new URLSearchParams({ itemIds })}` : "/api/sales/order-entry-data");
      if (source) {
        const known = new Set(data.items.map((item) => item.id));
        const kept = source.lines.filter((line) => known.has(line.itemId));
        const customer = (data.customers || []).find((row) => row.id === source.order.customerId);
        if (customer) setCustomerId(customer.id);
        if (source.order.currency) setCurrency(source.order.currency);
        if (kept.length) setLines(kept.map((line) => draftLine(line.itemId, plainQuantity(line.orderedQuantity), line.unitPrice == null ? "" : plainQuantity(line.unitPrice))));
        if (kept.length < source.lines.length) toast(say("Items no longer sold were left out.", "已停售的物料没有带入。"));
      }
      setEntry(data);
    };
    read().catch((e) => setError(message(e)));
  }, [copiedFrom]);
  const presetApplied = useRef(false);
  useEffect(() => {
    if (!entry || presetApplied.current || !presetCustomer) return;
    presetApplied.current = true;
    const customer = (entry.customers || []).find((row) => row.id === presetCustomer || row.code === presetCustomer);
    if (customer) chooseCustomer(customer);
  }, [entry, presetCustomer]);
  async function save() {
    if (inFlight.current) return;
    if (issues.any) {
      setChecked(true);
      setError("");
      focusFirstInvalid(formRef.current);
      return;
    }
    // No order number: the server assigns SO-YYYYMM-NNNN when the draft is saved.
    const body = {
      customerId,
      currency,
      promisedDate: promisedValue(promised),
      lines: linesPayload(lines),
    };
    const fingerprint = JSON.stringify(body);
    if (intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, idempotencyKey: key() };
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await apiJson<{ order: Order }>("/api/sales/orders", {
        method: "POST",
        body: JSON.stringify({ ...body, idempotencyKey: intent.current.idempotencyKey }),
      });
      intent.current = { fingerprint: "", idempotencyKey: "" };
      toast.success(say(`Sales order ${result.order.orderNumber} saved as a draft`, `销售订单 ${result.order.orderNumber} 已保存为草稿`));
      nav(`/app/sales/orders/${encodeURIComponent(result.order.id)}`);
    } catch (e) {
      setError(message(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  const capability = entry?.capabilities.salesOrderLifecycle;
  if (!entry || !capability)
    return error
      ? <div role="alert" className="p-10 text-center" data-testid="sales-order-entry-loading">{copy(error)}</div>
      : <LoadingRecord testId="sales-order-entry-loading" />;
  if (!capability.enabled)
    return (
      <div className="max-w-4xl space-y-4" data-testid="sales-order-entry-readonly">
        <div role="status" className="rounded-lg bg-slate-100 p-4 text-slate-700">
          {copy("当前销售订单写入能力未启用，页面保持只读。")}
        </div>
        <Link className="text-blue-700 underline" to="/app/sales/orders">
          {copy("返回销售订单列表")}
        </Link>
      </div>
    );
  const shown = checked ? issues : { header: { customer: "", currency: "" }, byLine: {}, any: false };
  return (
    <div ref={formRef} className="space-y-5" data-testid="sales-order-entry">
      <FocusFirstField />
      {/* The page's h1 already says "New sales order". */}
      <FormSection title={say("Order details", "订单信息")} quiet>
        <div className={formGridClass}>
          {/* Two columns wide, so the chosen customer's whole name shows. */}
          <div className="sm:col-span-2">
            <CustomerField
              customers={customers}
              value={customerId}
              onChange={chooseCustomer}
              ariaLabel={say("Customer", "客户")}
              required
              error={shown.header.customer}
            />
          </div>
          <Field label={copy("币种")} required error={shown.header.currency}>
            <select
              aria-label={copy("币种")}
              style={inputStyle}
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              <option value="">{say("Choose a currency", "选择币种")}</option>
              {currencyOptions.map((code) => (
                <option key={code} value={code}>{code}</option>
              ))}
            </select>
            {workspace.status === "unavailable" && !currency && (
              <span className="block text-xs text-amber-700">
                {say("Could not load the workspace currency. Choose one.", "工作区币种加载失败，请选择币种。")}
              </span>
            )}
          </Field>
          <Field label={say("Promised date", "承诺交期")}>
            <input
              type="date"
              aria-label={say("Promised date", "承诺交期")}
              style={inputStyle}
              value={promised}
              onChange={(e) => setPromised(e.target.value)}
            />
          </Field>
        </div>
      </FormSection>
      <FormSection title={say("Lines", "订单行")}>
        <OrderLinesField items={entry.items} lines={lines} currency={currency} onChange={setLines} issues={shown.byLine} />
      </FormSection>
      <FormActionBar
        onCancel={() => nav("/app/sales/orders")}
        submit={{ label: say("Save draft", "保存草稿"), onClick: () => void save(), busy: saving, testId: "create-sales-order" }}
        message={shown.any ? formCopy("checkFields") : error ? copy(error) : null}
        messageTestId="sales-order-entry-errors"
      />
    </div>
  );
}

function OrderDetail({ id }: { id: string }) {
  const navigate = useNavigate(),
    mayInvoice = useMayInvoice(),
    // Whoever may post a shipment creates and posts it in one go.
    mayPostShipment = Boolean(usePermissionSet()?.has("shipment.post")),
    back = useReturnQuery();
  // A shipment opened from here goes back to this order.
  const shipmentPath = (shipmentId: string) => `/app/sales/shipments/${encodeURIComponent(shipmentId)}${back()}`;
  const warehouseName = useWarehouseNames();
  const place = usePlace();
  const stamp = useStamp();
  const { locale, language, timezone, workspaceToday } = useI18n();
  const dialog = useConfirm();
  const [data, setData] = useState<Workbench | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [intent, setIntent] = useState(""),
    // The "Change order" dialog, which is its own (SalesOrderChangePanel).
    [changing, setChanging] = useState(false),
    // The record line that is open, one at a time.
    [openRecord, setOpenRecord] = useState(""),
    [intentKey, setIntentKey] = useState(""),
    [selectedLineId, setSelectedLineId] = useState(""),
    [selectedBalanceId, setSelectedBalanceId] = useState(""),
    [selectedReservationId, setSelectedReservationId] = useState(""),
    [quantity, setQuantity] = useState("1"),
    // Typed by the person, in their own words: no prefilled reason, which
    // would be taken before the interface language is known.
    [reason, setReason] = useState(""),
    // A dialog field's message, shown under it.
    [fieldIssue, setFieldIssue] = useState<DialogIssue>({}),
    [editCustomerId, setEditCustomerId] = useState(""),
    [editPromised, setEditPromised] = useState(""),
    [editLines, setEditLines] = useState<DraftLine[]>([]),
    [editEntry, setEditEntry] = useState<EntryData | null>(null),
    // The number the server gave the shipment draft just saved.
    [createdShipmentNumber, setCreatedShipmentNumber] = useState(""),
    // Reserving or shipping the whole order: the plan the dialog shows and sends.
    [bulk, setBulk] = useState<{ reserve?: ReserveAllPlan; ship?: ShipAllLine[] } | null>(null),
    [saving, setSaving] = useState(false);
  const notes = useRecordNotes("sales_order", data?.order.id || "");
  const lifecycleIntents = useRef<Record<string, string>>({}),
    inFlight = useRef(false),
    dialogRef = useRef<HTMLDivElement>(null);
  // The breadcrumb names the order by its number, not by the id in the address.
  useDetailCrumb(data?.order.orderNumber);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(
        await apiJson(`/api/sales/orders/${encodeURIComponent(id)}/workbench`),
      );
    } catch (e) {
      setError(message(e));
    } finally {
      setLoading(false);
    }
  }, [id]);
  useEffect(() => {
    void refresh();
    // A change saved in the assistant beside the page shows here too.
    const reread = () => void refresh();
    window.addEventListener(ORDER_CHANGED_EVENT, reread);
    return () => window.removeEventListener(ORDER_CHANGED_EVENT, reread);
  }, [refresh]);
  // ?step=reserve, from the Delivery risk page: the order opens with its
  // Reserve step, when this reader can take it. Asked once, then the address
  // is the order's own again.
  const [params, setParams] = useSearchParams(),
    reserveAsked = params.get("step") === "reserve";
  useEffect(() => {
    if (!reserveAsked || !data) return;
    const rest = new URLSearchParams(params);
    rest.delete("step");
    setParams(rest, { replace: true });
    if (!data.availableActions.canReserve) return;
    const lineIds = [...new Set(reserveAllPlan(data.lines, data.availability).allocations.map((row) => row.salesOrderLineId))];
    start(lineIds.length > 1 ? "reserve_all" : "reserve");
    if (lineIds.length === 1) chooseLine(lineIds[0], "reserve");
  }, [reserveAsked, data]);
  const selectedLine = data?.lines.find((row) => row.id === selectedLineId),
    selectable = data?.availability
      .find((row) => row.salesOrderLineId === selectedLineId)
      ?.balances.find((row) => row.id === selectedBalanceId && row.selectable),
    releasable = data?.reservations.find(
      (row) =>
        row.id === selectedReservationId &&
        row.allocatableQuantity !== "0.0000",
    );
  // The lines with something still to reserve or to ship; one whose figure
  // this person may not read stays.
  const linesToDo = (forIntent: string) => (data?.lines || []).filter((line) => {
    const left = forIntent === "shipment" ? line.remainingToFulfill : line.remainingToReserve;
    return left == null || hasQuantity(left);
  });
  function start(next: string) {
    setIntent(next);
    setCreatedShipmentNumber("");
    setIntentKey(key());
    setSelectedLineId("");
    setSelectedBalanceId("");
    setSelectedReservationId("");
    setError("");
    setFieldIssue({});
    setReason("");
    setBulk(null);
    // The whole order (design audit L4-08): every open line reserved in one
    // request, or one shipment for everything reserved.
    if (next === "reserve_all" && data) setBulk({ reserve: reserveAllPlan(data.lines, data.availability) });
    if (next === "ship_all" && data) setBulk({ ship: shipAllPlan(data.lines, data.reservations) });
    if (next === "edit" && data) {
      setSelectedLineId(data.lines[0]?.id || "");
      setEditCustomerId(data.order.customerId || "");
      setEditPromised(promisedDay(data.order.promisedDate));
      setEditLines(data.lines.map((line) => draftLine(line.itemId, plainQuantity(line.orderedQuantity), line.unitPrice == null ? "" : plainQuantity(line.unitPrice))));
      // The draft's own items come with the entry data, whatever their place in the catalogue.
      apiJson<EntryData>(`/api/sales/order-entry-data?${new URLSearchParams({ itemIds: data.lines.map((line) => line.itemId).filter(Boolean).join(",") }).toString()}`)
        .then(setEditEntry)
        .catch((e) => setError(message(e)));
    }
    // With only one line left to do, or one reservation to release, it is chosen.
    const left = linesToDo(next);
    if ((next === "reserve" || next === "shipment") && left.length === 1)
      chooseLine(left[0].id, next);
    if (next === "release" && data) {
      const open = data.reservations.filter((row) => hasQuantity(row.allocatableQuantity));
      if (open.length === 1) chooseReservation(open[0].id);
    }
  }
  // What a line can have reserved from a balance: what it still needs, but no
  // more than the balance has available. As typed, without trailing zeros.
  const reservable = (line: Line, balance?: Balance) =>
    balance
      ? smallerQuantity(hasQuantity(line.remainingToReserve) ? line.remainingToReserve : null, balance.availableQuantity)
      : hasQuantity(line.remainingToReserve)
        ? plainQuantity(line.remainingToReserve)
        : "1";
  // Choosing a line picks its only usable balance (to reserve) or its only
  // open reservation (to ship), and fills in the quantity the line still needs,
  // as far as the stock allows.
  function chooseLine(lineId: string, forIntent = intent) {
    setSelectedLineId(lineId);
    setSelectedBalanceId("");
    setSelectedReservationId("");
    setFieldIssue({});
    setIntentKey(key());
    const line = data?.lines.find((row) => row.id === lineId);
    if (!data || !line) return;
    if (forIntent === "reserve") {
      const usable =
        data.availability
          .find((row) => row.salesOrderLineId === lineId)
          ?.balances.filter((row) => row.selectable) || [];
      if (usable.length === 1) setSelectedBalanceId(usable[0].id);
      setQuantity(reservable(line, usable.length === 1 ? usable[0] : undefined));
    } else if (forIntent === "shipment") {
      const open = data.reservations.filter(
        (row) => row.salesOrderLineId === lineId && hasQuantity(row.allocatableQuantity),
      );
      if (open.length === 1) {
        setSelectedReservationId(open[0].id);
        setQuantity(plainQuantity(open[0].allocatableQuantity));
      } else setQuantity(hasQuantity(line.remainingToFulfill) ? plainQuantity(line.remainingToFulfill) : "1");
    }
  }
  // A balance to reserve from: the quantity becomes what it can give the line.
  function chooseBalance(balanceId: string) {
    setSelectedBalanceId(balanceId);
    setFieldIssue({});
    setIntentKey(key());
    const line = data?.lines.find((row) => row.id === selectedLineId),
      balance = data?.availability
        .find((row) => row.salesOrderLineId === selectedLineId)
        ?.balances.find((row) => row.id === balanceId);
    if (line && balance) setQuantity(reservable(line, balance));
  }
  // A reservation's quantity still free to ship or release.
  function chooseReservation(reservationId: string) {
    setSelectedReservationId(reservationId);
    setFieldIssue({});
    setIntentKey(key());
    const reservation = data?.reservations.find((row) => row.id === reservationId);
    if (reservation && hasQuantity(reservation.allocatableQuantity))
      setQuantity(plainQuantity(reservation.allocatableQuantity));
  }
  async function lifecycle(action: "confirm" | "hold" | "resume" | "reopen") {
    if (!data || inFlight.current) return;
    const fingerprint = `${action}:${data.order.version}`;
    lifecycleIntents.current[fingerprint] ||= key();
    inFlight.current = true;
    setSaving(true);
    try {
      await apiJson(`/api/sales/orders/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
        body: JSON.stringify({
          expectedOrderVersion: data.order.version,
          idempotencyKey: lifecycleIntents.current[fingerprint],
        }),
      });
      delete lifecycleIntents.current[fingerprint];
      const number = data.order.orderNumber;
      toast.success(
        action === "confirm"
          ? say(`Sales order ${number} confirmed`, `销售订单 ${number} 已确认`)
          : action === "hold"
            ? say(`Sales order ${number} put on hold`, `销售订单 ${number} 已暂停`)
            : action === "reopen"
              ? say(`Sales order ${number} reopened`, `销售订单 ${number} 已重新打开`)
            : say(`Sales order ${number} resumed`, `销售订单 ${number} 已恢复`),
      );
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  // Putting an order on hold stops reserving and shipping, so it is confirmed
  // first, as cancelling is.
  async function holdOrder() {
    if (!data || inFlight.current) return;
    const confirmed = await dialog.confirm({
      title: say(`Put ${data.order.orderNumber} on hold?`, `暂停订单 ${data.order.orderNumber}？`),
      description: say(
        "Stock can't be reserved or shipped for this order until you resume it.",
        "恢复订单前，不能为此订单预留库存或发货。",
      ),
      confirmLabel: say("Put on hold", "暂停订单"),
      cancelLabel: say("Keep open", "不暂停"),
      testId: "hold-order-dialog",
    });
    if (confirmed) await lifecycle("hold");
  }
  // An order closed for the rest, open again: what was closed can be reserved
  // and shipped.
  async function reopenOrder() {
    if (!data || inFlight.current) return;
    const confirmed = await dialog.confirm({
      title: say(`Reopen ${data.order.orderNumber}?`, `重新打开订单 ${data.order.orderNumber}？`),
      description: say("The closed quantity can be reserved and shipped again.", "已关闭的数量可以再次预留和发货。"),
      confirmLabel: say("Reopen order", "重新打开"),
      cancelLabel: say("Keep closed", "保持关闭"),
      testId: "reopen-order-dialog",
    });
    if (confirmed) await lifecycle("reopen");
  }
  async function reviseDraft() {
    if (!data || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await apiJson(`/api/sales/orders/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedOrderVersion: data.order.version,
          idempotencyKey: intentKey,
          revisionMode: "replace_all",
          expectedLineIds: data.lines.map((line) => line.id),
          // An order placed before customers were chosen keeps its name
          // until someone picks the customer.
          header: {
            ...(editCustomerId ? { customerId: editCustomerId } : { customerName: data.order.customerName }),
            currency: data.order.currency,
            promisedDate: promisedValue(editPromised),
          },
          lines: linesPayload(editLines),
        }),
      });
      setIntent("");
      toast.success(say(`Changes to ${data.order.orderNumber} saved`, `${data.order.orderNumber} 的修改已保存`));
      await refresh();
    } catch (e) {
      setError(message(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  // The unit of the line a dialog acts on, and a quantity in it ("44 pcs").
  const dialogLine = () =>
    selectedLine || (releasable ? data?.lines.find((line) => line.id === releasable.salesOrderLineId) : undefined);
  const inUnit = (value: string | null | undefined, lang: string) => quantityWithUnit(value, dialogLine()?.unit, lang);
  // More than the stock there, more than the line still needs, or more than the
  // reservation holds: said under the quantity as it is typed. The server's own
  // rules, told sooner; it checks them again.
  function tooMuch(): string | undefined {
    const wanted = quantityUnits(quantity.trim());
    if (wanted === null) return undefined;
    if (intent === "reserve" && selectedLine && selectable) {
      const available = quantityUnits(selectable.availableQuantity) ?? 0n,
        open = selectedLine.remainingToReserve == null ? null : quantityUnits(selectedLine.remainingToReserve),
        where = place(selectable.warehouseId, selectable.location);
      if (wanted > available)
        return available > 0n
          ? say(
              `Only ${inUnit(selectable.availableQuantity, "en-US")} available at ${where}. Reserve that much or less.`,
              `${where} 仅可用 ${inUnit(selectable.availableQuantity, "zh-CN")}，请预留不超过此数量。`,
            )
          : say(`Nothing is available at ${where}.`, `${where} 没有可用库存。`);
      if (open !== null && wanted > open)
        return say(
          `This line needs only ${inUnit(selectedLine.remainingToReserve, "en-US")} more reserved.`,
          `该订单行只需再预留 ${inUnit(selectedLine.remainingToReserve, "zh-CN")}。`,
        );
    }
    if ((intent === "release" || intent === "shipment") && releasable && wanted > (quantityUnits(releasable.allocatableQuantity) ?? 0n))
      return intent === "release"
        ? say(`Only ${inUnit(releasable.allocatableQuantity, "en-US")} of this reservation can be released.`, `该预留最多可释放 ${inUnit(releasable.allocatableQuantity, "zh-CN")}。`)
        : say(`Only ${inUnit(releasable.allocatableQuantity, "en-US")} of this reservation is free to ship.`, `该预留可发货的数量为 ${inUnit(releasable.allocatableQuantity, "zh-CN")}。`);
    return undefined;
  }
  const quantityWanted = () => (quantityUnits(quantity.trim()) ?? 0n) > 0n;
  // What is still missing when the action is clicked, each said under its field.
  function dialogIssues(): DialogIssue {
    if (intent === "cancel") return reason.trim() ? {} : { reason: say("Enter why the order is cancelled.", "请输入取消原因。") };
    if (intent !== "reserve" && intent !== "release" && intent !== "shipment") return {};
    return {
      line: intent !== "release" && !selectedLine ? say("Choose an order line.", "请选择订单行。") : undefined,
      balance: intent === "reserve" && selectedLine && !selectable ? say("Choose where the stock is.", "请选择库存所在的库位。") : undefined,
      reservation: (intent === "release" || selectedLine) && intent !== "reserve" && !releasable ? say("Choose a reservation.", "请选择预留记录。") : undefined,
      quantity: quantityWanted() ? tooMuch() : say("Enter a quantity above 0.", "请输入大于 0 的数量。"),
      reason: intent === "release" && !reason.trim() ? say("Enter why the stock is released.", "请输入释放原因。") : undefined,
    };
  }
  // What the open dialog is about to do: where the server says what it will do,
  // where it is done, and the body of both.
  function dialogRequest(): { look: string; save: string; body: Record<string, unknown> } | null {
    if (intent === "cancel") return { look: "cancel-preview", save: "cancel", body: {} };
    if (intent === "reserve_all" && bulk?.reserve?.allocations.length)
      return { look: "reservations/preview", save: "reservations/reserve", body: { allocations: bulk.reserve.allocations } };
    // One shipment, one number, for every line with stock reserved.
    if (intent === "ship_all" && bulk?.ship?.length) return { look: "shipments/preview", save: "shipments", body: { lines: bulk.ship } };
    if (!quantityWanted() || tooMuch()) return null;
    if (intent === "reserve" && selectedLine && selectable)
      return {
        look: "reservations/preview",
        save: "reservations/reserve",
        body: { allocations: [{ salesOrderLineId: selectedLine.id, warehouseId: selectable.warehouseId, location: selectable.location, quantity }] },
      };
    if (intent === "release" && releasable)
      return {
        look: "reservations/release-preview",
        save: "reservations/release",
        body: { releases: [{ reservationId: releasable.id, quantity, expectedReservationVersion: releasable.version }] },
      };
    // The server assigns the shipment number (DN-YYYYMM-NNNN) on save.
    if (intent === "shipment" && selectedLine && releasable && releasable.salesOrderLineId === selectedLine.id)
      return {
        look: "shipments/preview",
        save: "shipments",
        body: { lines: [{ salesOrderLineId: selectedLine.id, allocations: [{ reservationId: releasable.id, quantity }] }] },
      };
    return null;
  }
  const asking = data ? dialogRequest() : null;
  const live = useLivePreview<Preview | CancellationPreview>(data && asking && [id, data.order.version, asking], () =>
    apiJson(`/api/sales/orders/${encodeURIComponent(id)}/${asking!.look}`, {
      method: "POST",
      body: JSON.stringify(intent === "release" ? { ...asking!.body, reason: REASON_TO_COME } : asking!.body),
    }),
  );
  const preview = intent === "cancel" ? null : (live.preview as Preview | null),
    cancelPreview = intent === "cancel" ? (live.preview as CancellationPreview | null) : null,
    // Only an answer about what the dialog holds now can refuse it.
    refused = live.current && live.preview?.allowed === false,
    dialogError = error || (live.problem ? message(live.problem) : "");
  // One click: the server is asked what will happen unless it has just said so,
  // and the action runs when it allows it. A shipment to post at once opens on
  // its own page with what the posting changes.
  async function execute(postNext = false) {
    if (!data || inFlight.current) return;
    const issue = dialogIssues();
    setFieldIssue(issue);
    if (Object.values(issue).some(Boolean)) {
      focusFirstInvalid(dialogRef.current);
      return;
    }
    if (!asking) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      // Refused, or not to be read: the dialog says why.
      const plan = await live.read().catch(() => null);
      if (!plan?.allowed) return;
      const body: Record<string, unknown> = {
        ...asking.body,
        ...(intent === "release" || intent === "cancel" ? { reason: reason.trim() } : {}),
        idempotencyKey: intentKey,
        expectedOrderVersion: data.order.version,
      };
      const result = await apiJson<{ shipment?: { id?: string; shipmentNumber?: string } }>(
        `/api/sales/orders/${encodeURIComponent(id)}/${asking.save}`,
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      );
      if (postNext && result?.shipment?.id) {
        // What was chosen here is saved: the window closes, so leaving asks nothing.
        setIntent("");
        navigate(shipmentPath(result.shipment.id), POST_ON_ARRIVAL);
        return;
      }
      const shipmentNumber = asking.save === "shipments" ? result?.shipment?.shipmentNumber || "" : "";
      setCreatedShipmentNumber(shipmentNumber);
      const sku = dialogLine()?.sku || "";
      const bulkLines = intent === "ship_all" ? bulk?.ship?.length || 0 : new Set((bulk?.reserve?.allocations || []).map((row) => row.salesOrderLineId)).size;
      toast.success(
        intent === "cancel"
          ? say(`Sales order ${data.order.orderNumber} cancelled`, `销售订单 ${data.order.orderNumber} 已取消`)
          : intent === "reserve_all"
          ? say(`Stock reserved on ${bulkLines} ${bulkLines === 1 ? "line" : "lines"}`, `已为 ${bulkLines} 行预留库存`)
          : intent === "ship_all"
            ? say(`Shipment ${shipmentNumber} created with ${bulkLines} lines`, `已创建发货单 ${shipmentNumber}，共 ${bulkLines} 行`)
            : intent === "reserve"
          ? say(`Reserved ${inUnit(quantity, "en-US")} of ${sku}`, `已预留 ${sku} ${inUnit(quantity, "zh-CN")}`)
          : intent === "release"
            ? say(`Released ${inUnit(quantity, "en-US")} of ${sku}`, `已释放 ${sku} ${inUnit(quantity, "zh-CN")}`)
            : say(`Shipment ${shipmentNumber} created`, `已创建发货单 ${shipmentNumber}`),
      );
      setIntent("");
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await refresh();
        live.forget();
      }
      setError(message(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  if (loading)
    return <LoadingRecord back={<BackToListLink list="sales-orders" />} label={copy("正在读取正式订单…")} />;
  if (!data)
    return (
      <div role="alert" className="rounded-lg bg-red-50 p-5 text-red-700">
        {copy(error)}
      </div>
    );
  // A fully shipped order has nothing left to reserve, hold or ship; a
  // cancelled or closed one neither. The page offers only what the order
  // still needs.
  const shippedInFull = data.order.fulfillmentStatus === "fully_fulfilled",
    ended = ["cancelled", "closed"].includes(data.order.workflowStatus),
    openToReserve = data.lines.some((line) => line.remainingToReserve == null || hasQuantity(line.remainingToReserve));
  const a: Workbench["availableActions"] = {
    ...data.availableActions,
    canReserve: Boolean(data.availableActions.canReserve) && openToReserve && !shippedInFull,
    canHold: Boolean(data.availableActions.canHold) && !shippedInFull,
  };
  const lineOptions = linesToDo(intent),
    reservationOptions = data.reservations.filter(
      (row) =>
        (!selectedLineId || row.salesOrderLineId === selectedLineId) &&
        row.allocatableQuantity !== "0.0000",
    ),
    balanceOptions =
      data.availability.find((row) => row.salesOrderLineId === selectedLineId)
        ?.balances || [];
  const reservationFacts = (reservationId: string) => {
    const reservation = data.reservations.find((row) => row.id === reservationId);
    if (!reservation) return undefined;
    const line = data.lines.find((row) => row.id === reservation.salesOrderLineId);
    return {
      warehouseId: reservation.warehouseId,
      location: reservation.location,
      sku: reservation.sku || line?.sku,
      unit: line?.unit,
    };
  };
  const previewLookup: OutboundPreviewLookup = {
    place,
    reservation: reservationFacts,
    line: (lineId) => data.lines.find((row) => row.id === lineId),
    unit: (sku) => data.lines.find((row) => row.sku === sku)?.unit,
  };
  // The timeline reads each row by its kind (outboundTimeline.ts): a
  // reservation by where it is, a movement's SKU as written, quantities with
  // their unit.
  const timelineLookup: TimelineLookup = {
    language,
    reservation: (reservationId) => {
      const reservation = reservationFacts(reservationId);
      return reservation ? { place: place(reservation.warehouseId, reservation.location), unit: reservation.unit } : undefined;
    },
    warehouse: (warehouseId) => warehouseName(warehouseId) || undefined,
    unitForSku: (sku) => data.lines.find((row) => row.sku === sku)?.unit,
    change: (changes) => changeSentences(changes, {
      english: language === "en-US",
      quantity: (value, unit) => quantityWithUnit(value, unit, language),
      money: (value) => formatLocaleAmount(Number(value), data.order.currency, locale, { maximumFractionDigits: 4 }),
      day: (value) => formatCalendarDay(value, locale),
    }),
  };
  const unitOf = (lineId?: string) => data.lines.find((row) => row.id === lineId)?.unit;
  const qtyIn = (value: string | null | undefined, lineId?: string) => quantityWithUnit(value, unitOf(lineId), language);
  // A dialog's options lead with the figure that decides the choice, so a
  // phone's narrow dropdown still shows it; the line under each dropdown
  // gives the chosen option's other figures.
  const lineOptionText = (x: Line) =>
    intent === "shipment"
      ? `${x.sku} · ${say("To ship", "待发货")} ${x.remainingToFulfill == null ? copy("受限") : qtyIn(x.remainingToFulfill, x.id)} · ${x.itemName}`
      : `${x.sku} · ${say("To reserve", "待预留")} ${x.remainingToReserve == null ? copy("受限") : qtyIn(x.remainingToReserve, x.id)} · ${x.itemName}`;
  const reservationOptionText = (x: Reservation) =>
    `${data.lines.length > 1 && x.sku ? `${x.sku} · ` : ""}${say("Free", "可用")} ${qtyIn(x.allocatableQuantity, x.salesOrderLineId)} · ${place(x.warehouseId, x.location)}`;
  const balanceOptionText = (x: Balance) =>
    `${say("Available", "可用")} ${qtyIn(x.availableQuantity, selectedLineId)} · ${place(x.warehouseId, x.location)}${x.selectable ? "" : ` · ${say("No access to this warehouse", "无此仓库的操作权限")}`}`;
  // The chosen option's other figures, under its dropdown: what the option says
  // already, and what is zero, is left out.
  const figure = (label: string, quantity: string, lineId?: string) => (hasQuantity(quantity) ? `${label} ${lineId ? qtyIn(quantity, lineId) : formatQuantity(quantity)}` : "");
  const figures = (...rows: string[]) => rows.filter(Boolean).join(" · ");
  const chosenLineFacts = selectedLine
    ? figures(
        figure(say("Ordered", "订购"), selectedLine.orderedQuantity, selectedLine.id),
        figure(say("Reserved", "已预留"), selectedLine.reservedQuantity),
        figure(say("Shipped", "已发货"), selectedLine.fulfilledQuantity),
      )
    : "";
  const chosenBalance = balanceOptions.find((row) => row.id === selectedBalanceId);
  const chosenBalanceFacts = chosenBalance
    ? figures(figure(say("On hand", "在手"), chosenBalance.onHandQuantity), figure(say("Reserved", "已预留"), chosenBalance.reservedQuantity))
    : "";
  const chosenReservation = data.reservations.find((row) => row.id === selectedReservationId);
  const chosenReservationFacts = chosenReservation
    ? figures(
        figure(say("On shipments", "已分配到发货单"), chosenReservation.allocatedQuantity),
        figure(say("Shipped", "已发货"), chosenReservation.consumedQuantity),
        figure(say("Released", "已释放"), chosenReservation.releasedQuantity),
      )
    : "";
  // Lines that need more than the stock they can draw on: the shortage the
  // order page names, with where to replenish it.
  const shortLines = ended || shippedInFull
    ? []
    : data.lines.flatMap((line) => {
        const available = data.availability.find((row) => row.salesOrderLineId === line.id)?.totalAvailable;
        const short = lineShortfall(line.remainingToReserve, available);
        return short ? [{ line, short }] : [];
      });
  // Customer invoices on the order, when the reader may read them; how much of
  // what was shipped they bill.
  const invoices = data.invoices ?? null,
    invoicedUnits = data.lines.reduce((sum, line) => sum + (quantityUnits(line.invoicedQuantity) ?? 0n), 0n),
    shippedUnits = data.lines.reduce((sum, line) => sum + (quantityUnits(line.fulfilledQuantity) ?? 0n), 0n),
    invoicing = invoices === null ? null : invoicingState(unitsToPlain(shippedUnits), unitsToPlain(invoicedUnits));
  const closeDialog = () => {
    setIntent("");
    setError("");
    setFieldIssue({});
    setBulk(null);
  };
  const shownIssue: DialogIssue = { ...fieldIssue, quantity: fieldIssue.quantity || tooMuch() };
  const invalid = (field: keyof DialogIssue) => (shownIssue[field] ? { "aria-invalid": true, "aria-describedby": issueId(field) } : {});
  // A refusal about quantities says how much there is (the server's
  // message names no figure).
  const availabilityIssue = (issue: { code: string }) => {
    if (issue.code === "RESERVATION_INSUFFICIENT_AVAILABLE" && selectable)
      return say(
        `Available at ${place(selectable.warehouseId, selectable.location)}: ${inUnit(selectable.availableQuantity, "en-US")}.`,
        `${place(selectable.warehouseId, selectable.location)} 可用：${inUnit(selectable.availableQuantity, "zh-CN")}。`,
      );
    if (issue.code === "RESERVATION_OVER_ORDERED" && selectedLine?.remainingToReserve != null)
      return say(`Still to reserve on this line: ${inUnit(selectedLine.remainingToReserve, "en-US")}.`, `该订单行待预留：${inUnit(selectedLine.remainingToReserve, "zh-CN")}。`);
    if ((issue.code === "SHIPMENT_RESERVATION_INSUFFICIENT" || issue.code === "SHIPMENT_OVER_FULFILLMENT") && releasable)
      return say(`Free on this reservation: ${inUnit(releasable.allocatableQuantity, "en-US")}.`, `该预留可用：${inUnit(releasable.allocatableQuantity, "zh-CN")}。`);
    return "";
  };
  // Reserving and shipping the whole order, offered when more than one line
  // would use it (design audit L4-08); the one-line dialogs stay beside them.
  const reserveAll = reserveAllPlan(data.lines, data.availability),
    shipAll = shipAllPlan(data.lines, data.reservations),
    canReserveAll = Boolean(a.canReserve) && new Set(reserveAll.allocations.map((row) => row.salesOrderLineId)).size > 1,
    canShipAll = Boolean(a.canCreateShipment) && shipAll.length > 1;
  const roleViewOnly = ((a.blockingReasonCodes as string[]) || []).includes("PERMISSION_DENIED");
  // A shipment drafted but not posted: posting it on its own page comes next.
  const draftShipment = data.order.workflowStatus !== "on_hold" && !roleViewOnly
    ? data.shipments.find((shipment) => shipment.workflowStatus !== "cancelled" && shipment.postingStatus === "unposted")
    : undefined;
  // What moves the order on, the next step first: that one is the page's blue
  // button, and what else can be done is in the menu behind the dots.
  const steps = [
    a.canConfirm && { testId: "confirm-sales-order", label: copy("确认订单"), run: () => void lifecycle("confirm") },
    a.canResume && { testId: "resume-sales-order", label: copy("恢复"), run: () => void lifecycle("resume") },
    draftShipment && { testId: "open-draft-shipment", label: say(`Open shipment ${draftShipment.shipmentNumber}`, `打开发货单 ${draftShipment.shipmentNumber}`), run: () => navigate(shipmentPath(draftShipment.id)) },
    canShipAll && { testId: "open-ship-all", label: say("Ship all reserved", "发货全部已预留"), run: () => start("ship_all") },
    a.canCreateShipment && { testId: "open-shipment-draft", label: copy("创建发货草稿"), run: () => start("shipment") },
    canReserveAll && { testId: "open-reserve-all", label: say("Reserve all lines", "预留全部订单行"), run: () => start("reserve_all") },
    a.canReserve && { testId: "open-reserve", label: copy("预留库存"), run: () => start("reserve") },
  ].filter(Boolean) as HeaderAction[];
  const [nextStep, ...otherSteps] = steps;
  // An invoice covers shipped goods, so it waits for a posted shipment; it is
  // the next step once nothing else is, and is not offered once everything
  // shipped is invoiced.
  const canInvoice = mayInvoice && data.shipments.some((shipment) => shipment.postingStatus === "posted") && invoicing !== "invoiced";
  const moreActions = [
    ...otherSteps,
    a.canChange && { testId: "open-change-order", label: say("Change order", "修改订单"), run: () => setChanging(true) },
    a.canRelease && { testId: "open-release", label: copy("释放预留"), run: () => start("release") },
    a.canCopy && { testId: "copy-sales-order", label: say("Copy to new order", "复制为新订单"), run: () => navigate(`/app/sales/orders/new?${new URLSearchParams({ from: id })}`) },
    a.canHold && { testId: "hold-sales-order", label: copy("暂停订单"), run: () => void holdOrder() },
    a.canCloseRemainder && { testId: "open-close-order", label: say("Close remainder", "关闭剩余"), run: () => start("close") },
    a.canCancel && { testId: "open-cancel-order", label: say("Cancel order", "取消订单"), danger: true, run: () => start("cancel") },
  ].filter(Boolean) as HeaderAction[];
  // The order total and quantities for the header, from the lines as read.
  const total = orderTotal(data.lines),
    money = (value: number) =>
      formatLocaleAmount(value, data.order.currency, locale, { maximumFractionDigits: 2 }),
    lineUnits = [...new Set(data.lines.map((line) => line.unit).filter(Boolean))],
    orderedUnits = data.lines.reduce((sum, line) => sum + (decimalUnits(line.orderedQuantity) ?? 0n), 0n),
    orderedText = formatQuantity(unitsText(orderedUnits));
  // The invoices that bill each shipment stand on its line; one whose shipment
  // this reader cannot see has a line of its own.
  const otherInvoices = (invoices || []).filter((invoice) => !data.shipments.some((shipment) => shipment.id === invoice.shipmentId));
  // Why nothing can be reserved, when the reason is this reader's access.
  const noWarehouseAccess = !data.reservations.length && ["confirmed", "partially_fulfilled"].includes(data.order.workflowStatus) && !a.canReserve
    && ((a.blockingReasonCodes as string[]) || []).includes("WAREHOUSE_SCOPE_DENIED");
  // A reservation's line, for its SKU; a movement's shipment, for its number.
  const lineSku = (lineId: string) => data.lines.find((line) => line.id === lineId)?.sku || "—",
    shipmentNumbers = new Map(data.shipments.map((shipment) => [shipment.id, shipment.shipmentNumber]));
  const balanceRows = data.availability.flatMap((row) =>
      row.balances.map((balance) => ({ lineId: row.salesOrderLineId, sku: lineSku(row.salesOrderLineId), balance })),
    ),
    // Only an order still to be reserved or shipped says where its stock is.
    listsPlaces = !shippedInFull && !ended;
  // What a fulfillment check is about: an order line, a stock balance, a
  // reservation or a shipment, by SKU, place or number.
  const checkSubject = (check: ReconciliationCheck) => {
    const id = check.affectedEntity.id;
    if (check.affectedEntity.type === "SalesOrderLine") return lineSku(id);
    if (check.affectedEntity.type === "InventoryBalance") {
      const found = balanceRows.find((row) => row.balance.id === id);
      return found ? `${found.sku} · ${place(found.balance.warehouseId, found.balance.location)}` : "—";
    }
    if (check.affectedEntity.type === "InventoryReservation") {
      const reservation = data.reservations.find((row) => row.id === id);
      return reservation ? `${reservation.sku || lineSku(reservation.salesOrderLineId)} · ${place(reservation.warehouseId, reservation.location)}` : "—";
    }
    const shipmentId = check.evidenceLinks?.find((link) => link.type === "shipment")?.id;
    return (shipmentId && shipmentNumbers.get(shipmentId)) || say("Shipment line", "发货行");
  };
  // What the whole-order dialog lists: each reservation or allocation by SKU,
  // place and quantity.
  const bulkRows =
    intent === "ship_all"
      ? (bulk?.ship || []).flatMap((line) =>
          line.allocations.map((allocation) => {
            const reservation = reservationFacts(allocation.reservationId);
            return {
              key: allocation.reservationId,
              sku: reservation?.sku || lineSku(line.salesOrderLineId),
              where: reservation ? place(reservation.warehouseId, reservation.location) : "—",
              quantity: allocation.quantity,
              lineId: line.salesOrderLineId,
            };
          }),
        )
      : (bulk?.reserve?.allocations || []).map((row, index) => ({
          key: `${row.salesOrderLineId}-${index}`,
          sku: lineSku(row.salesOrderLineId),
          where: place(row.warehouseId, row.location),
          quantity: row.quantity,
          lineId: row.salesOrderLineId,
        }));
  const linesLeftUnshipped = data.lines.filter(
    (line) => hasQuantity(line.remainingToFulfill) && !(bulk?.ship || []).some((row) => row.salesOrderLineId === line.id),
  ).length;
  const stage = salesOrderStage(data.order),
    stageHint = salesOrderStageHint(data.order, stage);
  // The order's steps (design audit L7-42), each with a short note.
  const billing = (invoices || []).filter((invoice) => !["draft", "cancelled", "void", "voided"].includes(invoice.status)),
    unpaid = billing.filter((invoice) => !nothingOwed(invoice)),
    owed = owedOn(unpaid),
    postedDays = data.shipments.filter((shipment) => shipment.postingStatus === "posted").map((shipment) => shipment.postedAt || "").sort();
  const progress = salesOrderProgress({ workflowStatus: data.order.workflowStatus, lines: data.lines, invoicing, invoices });
  const stepDone = (key: SalesProgressStep["key"]) => progress.find((step) => step.key === key)?.status === "done";
  // The day an imported order was placed is a calendar day, in no timezone.
  const orderDay = data.order.orderDate
    ? formatCalendarDay(data.order.orderDate, locale)
    : data.order.createdAt
      ? formatInstantDay(data.order.createdAt, locale, timezone)
      : "";
  // What is left to ship, while the order is with the warehouse: one total when
  // the lines share a unit, else how many lines. Nothing when this reader
  // sees only some of the warehouses.
  const open = ["confirmed", "on_hold"].includes(data.order.workflowStatus) && data.lines.every((line) => line.remainingToFulfill != null) ? data.lines.filter((line) => hasQuantity(line.remainingToFulfill)) : [];
  const toShip: React.ReactNode = !open.length
    ? ""
    : lineUnits.length === 1
      ? <>{say("", "待发货 ")}<span className="whitespace-nowrap">{formatQuantity(unitsText(open.reduce((sum, line) => sum + (decimalUnits(line.remainingToFulfill || "0") ?? 0n), 0n)))} {unitLabel(lineUnits[0], language, 2)}</span>{say(" to ship", "")}</>
      : say(`${open.length} ${open.length === 1 ? "line" : "lines"} to ship`, `${open.length} 行待发货`);
  const daysLate = salesOrderDaysLate(data.order, workspaceToday),
    paymentLate = daysPast(owed.due, workspaceToday);
  // The step line says the day it was ordered, unless it says where a draft, a
  // held or a cancelled order stands.
  const dayOnStep = !data.order.importedHistory && !["draft", "cancelled", "on_hold"].includes(data.order.workflowStatus);
  const progressNotes: Record<string, React.ReactNode> = {
    ordered:
      data.order.workflowStatus === "draft"
        ? say("Draft", "草稿")
        : data.order.workflowStatus === "cancelled"
          ? say("Cancelled", "已取消")
          : data.order.workflowStatus === "on_hold"
            ? say("On hold", "已暂停")
            : orderDay,
    reserved: stepDone("reserved") ? say("Reserved", "已预留") : status(data.order.reservationStatus),
    // What is left, else the day the last of it went out.
    shipped: toShip || (stepDone("shipped") && postedDays.length ? formatInstantDay(postedDays[postedDays.length - 1], locale, timezone) : status(data.order.fulfillmentStatus)),
    invoiced: invoicing === null ? "—" : say(...INVOICING_STATES[invoicing].label),
    paid:
      invoices === null
        ? "—"
        : stepDone("paid")
          ? say("Paid", "已收款")
          : unpaid.length
            ? <>
                {owed.amount === null
                  ? say(`${unpaid.length} ${unpaid.length === 1 ? "invoice" : "invoices"} to be paid`, `${unpaid.length} 张发票待收款`)
                  : say(`${money(owed.amount)} to be paid`, `待收 ${money(owed.amount)}`)}
                {paymentLate > 0
                  ? <LateText days={paymentLate} testId="sales-order-payment-late" />
                  : owed.due && <span className="block" data-testid="sales-order-payment-due">{owed.more ? say("First due ", "最早到期 ") : say("Due ", "到期 ")}{formatCalendarDay(owed.due, locale)}</span>}
              </>
            : "",
  };
  // A note adds to its step's name: a finished step does not say its name
  // again, and an order not shipped yet says so once, under Shipped.
  for (const key of ["reserved", "invoiced", "paid"] as const) if (stepDone(key)) progressNotes[key] = "";
  if (invoicing === "invoiced" && !stepDone("invoiced")) progressNotes.invoiced = say("All shipped so far", "已发货部分已开票");
  if (invoicing === "nothing_shipped") progressNotes.invoiced = "";
  if (invoicing === "partly_invoiced") progressNotes.invoiced = invoicingProgressText(unitsToPlain(shippedUnits), unitsToPlain(invoicedUnits), lineUnits.length === 1 ? lineUnits[0] : null, language);
  const events = foldReservationAudits(data.evidence),
    lastEvent = events[events.length - 1];
  const linkTo = (type: string, extra: Record<string, string> = {}) => {
    const link = data.smartLinks.find((row) => row.targetType === type && row.enabled);
    return link ? smartLinkPath({ ...link, filter: { ...extra, ...link.filter } }) : "";
  };
  const movementsPath = linkTo("inventory_movement"),
    // The audit log names the order it is filtered to by its number.
    auditPath = linkTo("audit", { entityLabel: data.order.orderNumber });
  // What stands behind the order's figures: a line each, opened in place.
  const records: RecordRow[] = [
    ...(notes.hidden ? [] : [{ id: "notes-row", title: say("Notes", "备注"), line: notes.lineWhen(openRecord === "notes-row"), body: <RecordNotesBody record={notes} /> }]),
    ...(data.reservations.length ? [{
      id: "reservations",
      title: copy("预留记录"),
      line: countOf(data.reservations.length, "reservation", "reservations"),
      body: (
        <Collapsible total={data.reservations.length} testId="reservations-show-all">
          {(count) => (
            <Table
              rows={data.reservations.slice(0, count).map((x) => [
                x.sku || lineSku(x.salesOrderLineId),
                [warehouseName(x.warehouseId), x.location].filter(Boolean).join(" / "),
                formatQuantity(x.reservedQuantity),
                formatQuantity(x.allocatedQuantity),
                formatQuantity(x.consumedQuantity),
                formatQuantity(x.releasedQuantity),
                formatQuantity(x.allocatableQuantity),
                status(x.status),
              ])}
              numeric={[2, 3, 4, 5, 6]}
              quiet={[3, 4, 5, 6]}
              headers={[
                "SKU",
                copy("仓库"),
                copy("预留量"),
                copy("已分配"),
                copy("已消耗"),
                copy("已释放"),
                copy("可释放"),
                copy("状态"),
              ]}
            />
          )}
        </Collapsible>
      ),
    }] : []),
    ...(data.movements.length ? [{
      id: "movements",
      title: say("Stock movements", "库存流水"),
      line: countOf(data.movements.length, "movement", "movements"),
      body: (
        <>
          <Collapsible total={data.movements.length} testId="movements-show-all">
            {(count) => (
              <Table
                rows={data.movements.slice(0, count).map((x) => [
                  (x.sourceDocumentId && shipmentNumbers.get(x.sourceDocumentId)) || "—",
                  x.sku,
                  warehouseName(x.warehouseId),
                  formatQuantity(x.quantityIn),
                  formatQuantity(x.quantityOut),
                  movementTypeLabel(x.movementType, activeLanguage),
                ])}
                numeric={[3, 4]}
                quiet={[3, 4]}
                headers={[say("Shipment", "发货单"), "SKU", copy("仓库"), copy("入"), copy("出"), copy("类型")]}
              />
            )}
          </Collapsible>
          {movementsPath && <Link to={movementsPath} data-testid="order-movements-link" className={`mt-3 inline-block ${lineLinkClass}`}>{say("Open in inventory", "在库存中查看")}</Link>}
        </>
      ),
    }] : []),
    ...(lastEvent ? [{
      id: "timeline",
      title: say("Timeline", "时间线"),
      line: `${copy(lastEvent.title)} · ${stamp(lastEvent.occurredAt)}`,
      body: (
        <>
          <Timeline rows={events} lookup={timelineLookup} />
          {auditPath && <Link to={auditPath} data-testid="order-audit-link" className={`mt-3 inline-block ${lineLinkClass}`}>{copy("审计记录")}</Link>}
        </>
      ),
    }] : []),
  ];
  // The dots stand beside the page's buttons, or beside the number when there are none.
  const hasMainAction = Boolean(nextStep || canInvoice || a.canEditDraft || a.canReopen),
    menu = (moreActions.length > 0 || (nextStep && canInvoice)) && (
      <RowMenu label={say("More", "更多")} testId="sales-order-more">
        {nextStep && canInvoice && <InvoiceButton salesOrderId={id} primary={false} />}
        {menuActions(moreActions, saving)}
      </RowMenu>
    );
  return (
    <div className="space-y-4" data-testid="outbound-order-workbench">
      {/* With a dialog open, what went wrong is said in the dialog. */}
      {error && !intent && (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">
          {copy(error)}
        </div>
      )}
      {createdShipmentNumber && (
        <div
          role="status"
          className="rounded-lg bg-green-50 p-3 text-green-800"
          data-testid="shipment-created-number"
        >
          {say(`Shipment ${createdShipmentNumber} created.`, `已创建发货单 ${createdShipmentNumber}。`)}
        </div>
      )}
      {data.scopeCoverage.status === "partial" && (
        <div
          role="status"
          className="text-sm text-slate-700"
        >
          {copy("当前页面仅显示你有权查看的仓库数据，部分库存或履约事实已隐藏。")}
        </div>
      )}
      {((a.blockingReasonCodes as string[]) || []).includes(
        "OUTBOUND_CAPABILITY_NOT_AVAILABLE",
      ) && (
        <div
          role="status"
          className="rounded-lg bg-slate-100 p-3 text-slate-700"
        >
          {copy("当前销售订单写入能力未启用，页面保持只读。")}
        </div>
      )}
      <BackToListLink list="sales-orders" />
      <section className="fc-record-head rounded-xl border bg-white p-5" data-testid="sales-order-header">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="fc-page-title">{data.order.orderNumber}</h1>
          {/* One status, as the order list shows it; the steps below say how
              far reserving, shipping, invoicing and payment have got (design
              audit L7-42: three statuses side by side). */}
          <div className="flex flex-wrap items-center gap-2" data-testid="sales-order-statuses">
            <StatusChip label={say(...SALES_ORDER_STAGES[stage].label)} tone={SALES_ORDER_STAGES[stage].tone} />
            {stageHint && <span className="text-xs text-slate-500">{say(...stageHint)}</span>}
          </div>
          {!hasMainAction && menu && <span className="ml-auto">{menu}</span>}
        </div>
        <p className="mt-1 text-xs text-slate-500" data-testid="sales-order-customer">
          {say("Sales order", "销售订单")} · {data.order.customerId && data.order.customerName
            ? <BusinessEntityLink entityType="customer" entityId={data.order.customerId}>{data.order.customerName}</BusinessEntityLink>
            : data.order.customerName || "—"}
        </p>
        {data.order.importedHistory && (
          <p className="mt-1 text-xs text-slate-500" data-testid="sales-order-imported">
            {say(`Imported history · earlier number ${data.order.importedNumber}`, `导入的历史订单 · 原单号 ${data.order.importedNumber}`)}
          </p>
        )}
        {data.order.remainderClose && (
          <p className="mt-1 text-xs text-slate-500" data-testid="sales-order-close-reason">
            {[
              data.order.remainderClose.closedAt ? formatInstantDay(data.order.remainderClose.closedAt, locale, timezone) : "",
              SALES_ORDER_CLOSE_REASONS[data.order.remainderClose.reasonCode] ? say(...SALES_ORDER_CLOSE_REASONS[data.order.remainderClose.reasonCode]) : "",
              data.order.remainderClose.note,
            ].filter(Boolean).join(" · ")}
          </p>
        )}
        <div className="fc-record-actions mt-3 flex flex-wrap items-center gap-2 empty:hidden" data-testid="sales-order-actions">
          {nextStep && <Button dense testId={nextStep.testId} disabled={saving} onClick={nextStep.run}>{nextStep.label}</Button>}
          {!nextStep && canInvoice && <InvoiceButton salesOrderId={id} primary />}
          {a.canEditDraft && (
            <Button dense tone="secondary" testId="open-edit" disabled={saving} onClick={() => start("edit")}>
              {copy("编辑草稿")}
            </Button>
          )}
          {a.canReopen && (
            <Button dense tone="secondary" testId="reopen-sales-order" disabled={saving} onClick={() => void reopenOrder()}>
              {say("Reopen order", "重新打开")}
            </Button>
          )}
          {hasMainAction && menu}
        </div>
        {/* What is short is on its line below; here only that it is, and where to buy it. */}
        {shortLines.length > 0 && (
          <p role="status" className="mt-2 text-xs text-slate-600" data-testid="sales-order-shortage">
            {say(
              `${shortLines.length === 1 ? "1 line is" : `${shortLines.length} lines are`} short of stock.`,
              `${shortLines.length} 行库存不足。`,
            )}{" "}
            <Link to="/app/inventory/reorder" className={`font-medium text-blue-600 hover:underline ${phoneTapClass}`}>{say("Reorder list", "补货清单")}</Link>
          </p>
        )}
        {noWarehouseAccess && <p className="mt-2 text-xs text-slate-500" data-testid="sales-order-no-access">{copy(codeMessages.WAREHOUSE_SCOPE_DENIED)}</p>}
        {/* The order version is an internal edit counter, so it is not shown. */}
        <dl
          data-testid="sales-order-facts"
          className={`${factsClass} ${data.order.importedHistory ? "sm:grid-cols-5" : dayOnStep ? "sm:grid-cols-3" : "sm:grid-cols-4"}`}
        >
          <HeaderFact
            testId="sales-order-total"
            label={say("Order total", "订单总额")}
            tone={data.lines.length && total.unpriced ? "warning" : "default"}
            note={
              !data.lines.length
                ? ""
                : !total.priced
                  ? say("No line has a unit price yet.", "订单行尚无单价。")
                  : total.unpriced
                    ? say(
                        `${total.unpriced} of ${data.lines.length} lines ${total.unpriced === 1 ? "has" : "have"} no unit price · Priced lines ${money(total.amount)}`,
                        `${data.lines.length} 行中有 ${total.unpriced} 行没有单价 · 已定价行 ${money(total.amount)}`,
                      )
                    : ""
            }
          >
            {!data.lines.length
              ? "—"
              : !total.priced
                ? say("Not priced", "未定价")
                : total.unpriced
                  ? say("Incomplete", "不完整")
                  : money(total.amount)}
          </HeaderFact>
          <HeaderFact label={say("Lines", "订单行")}>
            {[
              say(`${data.lines.length} ${data.lines.length === 1 ? "line" : "lines"}`, `${data.lines.length} 行`),
              lineUnits.length === 1 ? `${orderedText} ${unitLabel(lineUnits[0], language, 2)}` : "",
            ].filter(Boolean).join(" · ")}
          </HeaderFact>
          {/* The order date (design audit L7-43), when the step line does not say it. */}
          {!dayOnStep && <HeaderFact label={say("Order date", "下单日期")}>{orderDay || "—"}</HeaderFact>}
          <HeaderFact label={say("Promised date", "承诺交期")} tone={data.order.promisedDate ? "default" : "muted"} note={daysLate > 0 && <LateText days={daysLate} testId="sales-order-late" />}>
            {data.order.promisedDate ? formatCalendarDay(data.order.promisedDate, locale) : say("Not set", "未设置")}
          </HeaderFact>
          {/* An imported order last changed on the day of its last shipment;
              for the others the timeline names the last event. */}
          {data.order.importedHistory && <HeaderFact label={say("Last shipped", "最后发货日期")}>{formatCalendarDay(data.order.updatedAt.slice(0, 10), locale)}</HeaderFact>}
        </dl>
      </section>
      {/* An imported order was reserved, invoiced and paid in the other system,
          if at all: the header already says all that is known here. */}
      {!data.order.importedHistory && <SalesOrderProgress steps={progress} notes={progressNotes} />}
      <LinesCard title={copy("订单行与库存可用性")}>
        {/* On a phone each line is a card: the SKU, item and unit price, then
            each quantity with its label (workbenchTable.ts). */}
        <PagedRows rows={data.lines} resetKey={data.order.id} testId="sales-order-lines-pager">{(pageLines) => (
        <div className="overflow-x-auto" ref={listTableCardsRef} data-testid="sales-order-lines-table">
          <table className={`w-full min-w-[600px] ${tableBodyTextClass}`}>
            <thead>
              <tr style={listHeadRowStyle}>
                {[
                  say("Item", "物料"),
                  copy("订购"),
                  copy("已预留"),
                  copy("已履约"),
                  // Invoiced: for a reader who may read customer invoices.
                  ...(invoices ? [say("Invoiced", "已开票")] : []),
                  copy("可用量"),
                ].map((x, index) => (
                  <th className={index === 0 ? thClass : thRightClass} style={{ color: A.sub }} key={x}>
                    {x}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageLines.map((line, lineIndex) => {
                const av = data.availability.find(
                  (x) => x.salesOrderLineId === line.id,
                );
                const short = shortLines.find((entry) => entry.line.id === line.id)?.short;
                // What is still to do stands under what is done, when there is
                // any; "Limited" for a reader who sees only some warehouses.
                const left = (value: string | null | undefined, words: (amount: string) => string) => value == null ? copy("受限") : hasQuantity(value) ? words(formatQuantity(value)) : "";
                const cells: Array<[string | null | undefined, string]> = [
                  [line.orderedQuantity, ""],
                  [line.reservedQuantity, left(line.remainingToReserve, (amount) => say(`${amount} to reserve`, `待预留 ${amount}`))],
                  [line.fulfilledQuantity, left(line.remainingToFulfill, (amount) => say(`${amount} to ship`, `待发货 ${amount}`))],
                  ...(invoices ? [[line.invoicedQuantity ?? "0", ""] as [string, string]] : []),
                  [av?.totalAvailable, av && hasQuantity(av.totalReserved) ? say(`${formatQuantity(av.totalOnHand)} on hand, ${formatQuantity(av.totalReserved)} reserved`, `在手 ${formatQuantity(av.totalOnHand)}，已预留 ${formatQuantity(av.totalReserved)}`) : ""],
                ];
                return (
                  <tr className={listRowClass} style={listRowStyle(lineIndex, pageLines.length)} key={line.id}>
                    <td className="px-4 py-3">
                      <ItemCell sku={line.sku} name={line.itemName} itemId={line.itemId} />
                      <div
                        className={`text-xs ${line.unitPrice == null ? "text-amber-700" : "text-slate-500"}`}
                        data-testid="sales-order-line-price"
                      >
                        {line.unitPrice == null
                          ? say("No unit price, cannot be invoiced", "未定价，无法开票")
                          : `${say("Unit price", "单价")} ${formatLocaleAmount(Number(line.unitPrice), data.order.currency, locale, { maximumFractionDigits: 4 })}`}
                      </div>
                      {hasQuantity(line.closedQuantity) && (
                        <div className="text-xs text-slate-500" data-testid="sales-order-line-closed">
                          {say(`Closed: ${qtyIn(line.closedQuantity, line.id)} will not ship`, `已关闭：${qtyIn(line.closedQuantity, line.id)}不再发货`)}
                        </div>
                      )}
                      {short && (
                        <div className="text-xs font-medium text-amber-700" data-testid="sales-order-line-short">
                          {say(`Short by ${qtyIn(short, line.id)}`, `缺 ${qtyIn(short, line.id)}`)}
                        </div>
                      )}
                    </td>
                    {cells.map(([value, under], i) => (
                      <td className={tdNumericRightClass} key={i}>
                        {value == null ? "—" : i === cells.length - 1 && av?.balances.length ? (
                          <Link to={`/app/inventory/stock?${new URLSearchParams({ sku: line.sku })}`} className={tableLinkClass} data-testid="line-stock-link" title={say("Open in inventory", "在库存中查看")}>{formatQuantity(value)}</Link>
                        ) : formatQuantity(value)}
                        {under && <div className="text-xs" style={{ color: A.sub }}>{under}</div>}
                        {i === cells.length - 1 && listsPlaces && av && <StockPlaces balances={av.balances} total={av.totalAvailable} />}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        )}</PagedRows>
        {listsPlaces && roleViewOnly && balanceRows.length > 0 && (
          <p className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500" data-testid="availability-view-only">{say("View only: your role cannot reserve or ship.", "只读：当前角色不能预留或发货。")}</p>
        )}
      </LinesCard>
      {(data.shipments.length > 0 || otherInvoices.length > 0) && (
        <Section id="shipments" title={invoices === null ? copy("发货单") : say("Shipments and invoices", "发货与发票")}>
          <Collapsible total={data.shipments.length}>
            {(count) => (
              <ul className="divide-y divide-slate-100">
                {data.shipments.slice(0, count).map((x) => {
                  const billed = (invoices || []).filter((invoice) => invoice.shipmentId === x.id);
                  return (
                    <li key={x.id} className={shipmentRowClass}>
                      <Link data-testid={`shipment-${x.id}`} className={`${lineLinkClass} ${phoneTapClass}`} to={shipmentPath(x.id)}>
                        {x.shipmentNumber}
                      </Link>
                      <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500 max-sm:order-last max-sm:col-span-2" data-testid={invoices ? `shipment-invoices-${x.id}` : undefined}>
                        {billed.length
                          ? billed.map((invoice) => <InvoiceText invoice={invoice} key={invoice.id} />)
                          : invoices && x.postingStatus === "posted" ? say("Not invoiced", "未开票") : null}
                      </span>
                      <Badge value={shipmentStatus(x)} />
                    </li>
                  );
                })}
                {otherInvoices.map((invoice) => (
                  <li key={invoice.id} className={shipmentRowClass}>
                    <span className="text-sm text-slate-500">{say("Other shipment", "其他发货单")}</span>
                    <InvoiceText invoice={invoice} />
                  </li>
                ))}
              </ul>
            )}
          </Collapsible>
        </Section>
      )}
      <RecordRows records={records} open={openRecord} setOpen={setOpenRecord} />
      {/* The consistency check shows only when there is something to act on: a
          mismatch, or a scope too narrow to confirm the whole order. A matched
          order needs no "all checks match" panel (design audit L7-44). */}
      {(data.reconciliation.status === "mismatch" || data.reconciliation.reasonCode === "PARTIAL_WAREHOUSE_SCOPE") && <Section id="reconciliation" title={copy("履约一致性检查")}>
        <div className="mb-2 flex items-center gap-2">
          {data.reconciliation.status === "mismatch" ? <AlertTriangle size={17} className="text-red-600" /> : <CheckCircle2 size={17} className="text-teal-600" />}
          <Badge value={data.reconciliation.status} />
        </div>
        {data.reconciliation.reasonCode === "PARTIAL_WAREHOUSE_SCOPE" && (
          <p className="mb-2 text-sm text-amber-700">
            {copy("完整订单对账无法在当前权限范围内确认。")}
          </p>
        )}
        <ReconciliationRules checks={data.reconciliation.checks} subject={checkSubject} />
      </Section>}
      {changing && (
        <SalesOrderChangePanel
          order={data.order}
          lines={data.lines}
          errorText={(cause) => copy(message(cause))}
          onClose={() => setChanging(false)}
          onSaved={() => {
            setChanging(false);
            toast.success(say(`Changed ${data.order.orderNumber}`, `已修改 ${data.order.orderNumber}`));
            void refresh();
          }}
          onStale={(cause) => {
            setChanging(false);
            void refresh().then(() => setError(message(cause)));
          }}
        />
      )}
      {intent && (
        <ActionDialog
          title={
            intent === "cancel"
              ? say("Cancel sales order", "取消销售订单")
              : intent === "close"
              ? say("Close what is left of this order?", "关闭该订单的剩余数量？")
              : intent === "edit"
              ? copy("编辑销售订单草稿")
              : intent === "reserve_all"
                ? say("Reserve all lines", "预留全部订单行")
              : intent === "ship_all"
                ? say("Ship all reserved stock", "发货全部已预留库存")
              : intent === "reserve"
                ? say("Reserve inventory", "预留库存")
                : intent === "release"
                  ? say("Release reservation", "释放预留")
                  : say("Create shipment draft", "创建发货草稿")
          }
          onClose={closeDialog}
          innerRef={dialogRef}
        >
          {intent === "cancel" ? (
            <div data-testid="cancel-order-panel">
              {cancelPreview ? (
                <WillHappen testId="cancel-order-preview" allowed={cancelPreview.allowed} current={live.current} issues={cancelPreview.blockingIssues}>
                  {cancellationSentences(cancelPreview).map((sentence) => <p className="mt-1" key={sentence}>{sentence}</p>)}
                </WillHappen>
              ) : (
                !dialogError && <Checking />
              )}
              <ReasonField
                label={say("Reason for cancelling", "取消原因")}
                testId="cancel-order-reason"
                placeholder={say("For example: the customer no longer needs it", "例如：客户不再需要")}
                value={reason}
                issue={fieldIssue.reason}
                onChange={(next) => { setReason(next); setFieldIssue({}); setIntentKey(key()); }}
              />
              <DialogProblem text={dialogError} />
              <ModalFooter>
                <Button tone="secondary" disabled={saving} onClick={closeDialog}>
                  {say("Keep order", "不取消")}
                </Button>
                <Button testId="confirm-cancel-order" tone="danger" disabled={refused || saving} onClick={() => void execute()}>
                  {saving ? say("Cancelling…", "正在取消…") : say("Cancel order", "取消订单")}
                </Button>
              </ModalFooter>
            </div>
          ) : intent === "close" ? (
            <SalesOrderClosePanel
              order={data.order}
              language={language}
              issueText={issueMessage}
              errorText={(cause) => copy(message(cause))}
              onClose={closeDialog}
              onClosed={() => {
                closeDialog();
                toast.success(say(`What was left of ${data.order.orderNumber} is closed`, `销售订单 ${data.order.orderNumber} 的剩余数量已关闭`));
                void refresh();
              }}
              onStale={(cause) => {
                closeDialog();
                void refresh().then(() => setError(message(cause)));
              }}
            />
          ) : intent === "reserve_all" || intent === "ship_all" ? (
            <div data-testid={intent === "ship_all" ? "ship-all-panel" : "reserve-all-panel"}>
              {intent === "ship_all" && (
                <p className="mb-3 text-sm text-slate-600">
                  {say(
                    `One shipment for everything reserved and not yet on a shipment: ${bulk?.ship?.length || 0} lines.`,
                    `为已预留且尚未发货的库存创建一张发货单，共 ${bulk?.ship?.length || 0} 行。`,
                  )}
                </p>
              )}
              <ul className="space-y-1 text-sm" data-testid="bulk-plan">
                {bulkRows.map((row) => (
                  <li key={row.key} className="flex flex-wrap items-center justify-between gap-x-3 rounded-lg bg-slate-50 px-3 py-1.5">
                    <span className="font-medium text-slate-700">{row.sku}</span>
                    <span className="text-slate-500">{row.where}</span>
                    <span className="tabular-nums">{qtyIn(row.quantity, row.lineId)}</span>
                  </li>
                ))}
              </ul>
              {intent === "reserve_all" && (bulk?.reserve?.short.length || 0) > 0 && (
                <p className="mt-2 text-xs text-amber-700" data-testid="reserve-all-short">
                  {(bulk?.reserve?.short || [])
                    .map((row) =>
                      say(
                        `${lineSku(row.salesOrderLineId)}: ${qtyIn(row.quantity, row.salesOrderLineId)} more than the stock you may use.`,
                        `${lineSku(row.salesOrderLineId)}：比你可操作的库存多 ${qtyIn(row.quantity, row.salesOrderLineId)}。`,
                      ),
                    )
                    .join(" ")}
                </p>
              )}
              {intent === "ship_all" && linesLeftUnshipped > 0 && (
                <p className="mt-2 text-xs text-slate-500">
                  {say(
                    `${linesLeftUnshipped} ${linesLeftUnshipped === 1 ? "line has" : "lines have"} nothing reserved to ship and ${linesLeftUnshipped === 1 ? "is" : "are"} left for a later shipment.`,
                    `${linesLeftUnshipped} 行没有可发货的预留，留待之后发货。`,
                  )}
                </p>
              )}
              {preview ? (
                <PreviewView preview={preview} current={live.current} lookup={previewLookup} explain={availabilityIssue} />
              ) : (
                !dialogError && <Checking />
              )}
              <DialogProblem text={dialogError} />
              <ModalFooter>
                <Button tone="secondary" testId="outbound-dialog-cancel" disabled={saving} onClick={closeDialog}>
                  {say("Cancel", "取消")}
                </Button>
                <Button
                  tone={intent === "ship_all" && mayPostShipment ? "secondary" : undefined}
                  testId={intent === "ship_all" ? "confirm-ship-all" : "confirm-reserve-all"}
                  disabled={refused || saving}
                  onClick={() => void execute()}
                >
                  {saving ? copy("处理中…") : intent === "ship_all" ? say("Create shipment", "创建发货单") : say("Reserve", "确认预留")}
                </Button>
                {intent === "ship_all" && mayPostShipment && (
                  <Button testId="confirm-ship-all-post" disabled={refused || saving} onClick={() => void execute(true)}>
                    {say("Create and post", "创建并过账")}
                  </Button>
                )}
              </ModalFooter>
            </div>
          ) : intent === "edit" ? (
            <>
              {!editEntry ? (
                <LoadingLines lines={6} />
              ) : (
                <div className="space-y-3" data-testid="sales-order-edit-form">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <CustomerField
                      customers={editEntry.customers || []}
                      value={editCustomerId}
                      onChange={(customer) => {
                        setEditCustomerId(customer?.id || "");
                        setIntentKey(key());
                      }}
                      ariaLabel={say("Edit customer", "编辑客户")}
                    />
                    <label className="text-sm">
                      {say("Promised date (optional)", "承诺交期（可选）")}
                      <input
                        type="date"
                        aria-label={say("Edit promised date", "编辑承诺交期")}
                        className="mt-1 w-full rounded-lg border p-2"
                        value={editPromised}
                        onChange={(e) => {
                          setEditPromised(e.target.value);
                          setIntentKey(key());
                        }}
                      />
                    </label>
                  </div>
                  {!editCustomerId && (
                    <p className="text-xs text-amber-700">
                      {say(
                        `This order was entered for "${data.order.customerName}". Choose the customer from Customers to link it.`,
                        `该订单录入的客户为“${data.order.customerName}”。请从客户中选择以建立关联。`,
                      )}
                    </p>
                  )}
                  <OrderLinesField
                    items={editEntry.items}
                    lines={editLines}
                    currency={data.order.currency}
                    onChange={(next) => {
                      setEditLines(next);
                      setIntentKey(key());
                    }}
                  />
                </div>
              )}
              <DialogProblem text={dialogError} />
              <ModalFooter>
                <Button tone="secondary" disabled={saving} onClick={closeDialog}>
                  {say("Cancel", "取消")}
                </Button>
                <Button disabled={saving || !editEntry || !linesReady(editLines)} onClick={() => void reviseDraft()}>
                  {saving ? copy("保存中…") : copy("保存修订")}
                </Button>
              </ModalFooter>
            </>
          ) : (
            <>
              {(intent === "reserve" || intent === "shipment") && (
                <Field label={copy("订单行")}>
                  <select
                    aria-label={copy("销售订单行")}
                    {...invalid("line")}
                    style={inputStyle}
                    value={selectedLineId}
                    onChange={(e) => chooseLine(e.target.value)}
                  >
                    <option value="">{copy("请选择订单行")}</option>
                    {lineOptions.map((x) => (
                      <option value={x.id} key={x.id}>
                        {lineOptionText(x)}
                      </option>
                    ))}
                  </select>
                  {chosenLineFacts && (
                    <span className="mt-1 block text-xs text-slate-500" data-testid="dialog-line-facts">{chosenLineFacts}</span>
                  )}
                  <FieldIssue field="line" text={fieldIssue.line} />
                </Field>
              )}
              {intent === "reserve" && (
                <div className="mt-3 first:mt-0"><Field label={copy("仓库 / 库位")}>
                  <select
                    aria-label={copy("库存余额")}
                    {...invalid("balance")}
                    style={inputStyle}
                    value={selectedBalanceId}
                    onChange={(e) => chooseBalance(e.target.value)}
                  >
                    <option value="">{copy("请选择库存余额")}</option>
                    {balanceOptions.map((x) => (
                      <option disabled={!x.selectable} value={x.id} key={x.id}>
                        {balanceOptionText(x)}
                      </option>
                    ))}
                  </select>
                  {chosenBalanceFacts && (
                    <span className="mt-1 block text-xs text-slate-500" data-testid="dialog-balance-facts">{chosenBalanceFacts}</span>
                  )}
                  <FieldIssue field="balance" text={fieldIssue.balance} />
                </Field></div>
              )}
              {(intent === "release" || intent === "shipment") && (
                <div className="mt-3 first:mt-0"><Field label={copy("预留记录")}>
                  <select
                    aria-label={copy("预留记录")}
                    {...invalid("reservation")}
                    style={inputStyle}
                    value={selectedReservationId}
                    onChange={(e) => chooseReservation(e.target.value)}
                  >
                    <option value="">{copy("请选择预留记录")}</option>
                    {reservationOptions.map((x) => (
                      <option value={x.id} key={x.id}>
                        {reservationOptionText(x)}
                      </option>
                    ))}
                  </select>
                  {chosenReservationFacts && (
                    <span className="mt-1 block text-xs text-slate-500" data-testid="dialog-reservation-facts">{chosenReservationFacts}</span>
                  )}
                  <FieldIssue field="reservation" text={fieldIssue.reservation} />
                </Field></div>
              )}
              <div className="mt-3 first:mt-0"><Field label={dialogLine()?.unit ? say(`Quantity (${unitLabel(dialogLine()?.unit, "en-US")})`, `数量（${unitLabel(dialogLine()?.unit, "zh-CN")}）`) : copy("数量")}>
                <input
                  aria-label={copy("交易数量")}
                  inputMode="decimal"
                  {...invalid("quantity")}
                  style={inputStyle}
                  value={quantity}
                  onChange={(e) => {
                    setQuantity(e.target.value);
                    setFieldIssue({});
                    setIntentKey(key());
                  }}
                />
                <FieldIssue field="quantity" text={shownIssue.quantity} />
              </Field></div>
              {intent === "release" && (
                <ReasonField
                  label={copy("释放原因")}
                  placeholder={say("For example: the customer changed the date", "例如：客户改了交期")}
                  value={reason}
                  issue={fieldIssue.reason}
                  onChange={(next) => { setReason(next); setFieldIssue({}); setIntentKey(key()); }}
                />
              )}
              {preview ? (
                <PreviewView preview={preview} current={live.current} lookup={previewLookup} explain={availabilityIssue} />
              ) : (
                asking && !dialogError && <Checking />
              )}
              <DialogProblem text={dialogError} />
              {/* Buttons on the right, the action last (formLayout.tsx). */}
              <ModalFooter>
                <Button tone="secondary" testId="outbound-dialog-cancel" disabled={saving} onClick={closeDialog}>
                  {say("Cancel", "取消")}
                </Button>
                <Button
                  tone={intent === "shipment" && mayPostShipment ? "secondary" : undefined}
                  testId="confirm-outbound-action"
                  disabled={refused || saving}
                  onClick={() => void execute()}
                >
                  {saving
                    ? copy("处理中…")
                    : intent === "reserve"
                      ? say("Reserve", "确认预留")
                      : intent === "release"
                        ? say("Release", "确认释放")
                        : say("Create shipment draft", "创建发货草稿")}
                </Button>
                {intent === "shipment" && mayPostShipment && (
                  <Button testId="confirm-outbound-action-post" disabled={refused || saving} onClick={() => void execute(true)}>
                    {say("Create and post", "创建并过账")}
                  </Button>
                )}
              </ModalFooter>
            </>
          )}
        </ActionDialog>
      )}
      {dialog.element}
    </div>
  );
}

// The order's steps, as the purchase order page shows its own (design audit
// L7-42): a dot on a line for each, its label and a note below.
const PROGRESS_LABELS: Record<SalesProgressStep["key"], [string, string]> = {
  ordered: ["Ordered", "下单"],
  reserved: ["Reserved", "预留"],
  shipped: ["Shipped", "发货"],
  invoiced: ["Invoiced", "开票"],
  paid: ["Paid", "收款"],
};
const PROGRESS_COLORS: Record<SalesProgressStep["status"], string> = { done: A.success, current: A.blue, warning: A.orange, pending: A.gray3 };
function SalesOrderProgress({ steps, notes }: { steps: SalesProgressStep[]; notes: Record<string, React.ReactNode> }) {
  return (
    <section className="rounded-xl border bg-white p-4" data-testid="sales-order-progress">
      {/* Five steps fit a phone: no sideways scroll, the notes wrap. */}
      <ol className="grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((step, index) => {
          const color = PROGRESS_COLORS[step.status],
            next = steps[index + 1];
          return (
            <li
              key={step.key}
              className="relative px-1 text-center sm:px-2"
              aria-current={step.status === "current" ? "step" : undefined}
              data-testid={`sales-order-step-${step.key}`}
              data-status={step.status}
            >
              {next ? <span aria-hidden className="absolute left-1/2 top-[7px] h-0.5 w-full" style={{ background: next.status === "pending" ? A.gray4 : color }} /> : null}
              <span aria-hidden className="relative mx-auto block h-4 w-4 rounded-full" style={{ background: color, boxShadow: `0 0 0 3px ${color}22` }} />
              <div className="mt-2 text-xs font-semibold leading-4" style={{ color: step.status === "pending" ? A.gray1 : A.label }}>
                {say(...PROGRESS_LABELS[step.key])}
              </div>
              {notes[step.key] ? <div className="mt-0.5 break-words text-[11px] leading-4" style={{ color: A.gray2 }}>{notes[step.key]}</div> : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// One row of the shipment list (outbound-workbench-read-service.mjs).
type ShipmentRow = {
  id: string;
  shipmentNumber: string;
  salesOrderId: string;
  salesOrderNumber: string | null;
  customerName: string | null;
  workflowStatus: string;
  postingStatus: string;
  createdAt: string | null;
  postedAt: string | null;
  reversedAt: string | null;
  lineCount: number;
  skus: string[];
  // Null when the lines are in different units.
  quantity: string | null;
  unit: string | null;
  warehouseIds: string[];
};
const SHIPMENT_LIST_PAGE_SIZE = 50;
// The four counts above the list, each a status filter of it.
const SHIPMENT_CARDS: Record<string, { label: [string, string]; note: [string, string]; icon: React.ElementType; color: string }> = {
  all: { label: ["Shipments", "发货单"], note: ["Every shipment you can see", "你可查看的全部发货单"], icon: Truck, color: A.blue },
  to_post: { label: ["To post", "待过账"], note: ["Drafts: stock has not left yet", "草稿：库存尚未出库"], icon: PackageOpen, color: A.orange },
  posted: { label: ["Posted", "已过账"], note: ["Stock has left the warehouse", "库存已出库"], icon: CheckCircle2, color: A.success },
  reversed: { label: ["Reversed", "已冲销"], note: ["Posted, then reversed", "过账后已冲销"], icon: AlertTriangle, color: A.red },
};
const SHIPMENT_TONE: Record<string, StatusTone> = { posted: "success", ready: "info", draft: "neutral", reversed: "warning", cancelled: "neutral" };

// Every shipment, newest first, a page at a time (design audit L4-28, L7-25):
// the sales delivery page was frozen, so there was no list of them. Shipments
// are drafted from the sales order; this list only reads.
function ShipmentList() {
  const { locale, timezone, language } = useI18n();
  const warehouseName = useWarehouseNames();
  const [params, setParams] = useSearchParams(),
    [data, setData] = useState<{ shipments: ShipmentRow[]; total: number; page: number; pageSize: number; counts?: Record<string, number> } | null>(null),
    [error, setError] = useState("");
  const value = (name: string) => params.get(name) || "";
  const page = Math.max(1, Number(value("page") || "1") || 1);
  const update = (changes: Record<string, string | number>) => {
    const next = new URLSearchParams(params);
    for (const [name, raw] of Object.entries(changes)) {
      const v = String(raw);
      if (!v || v === "all") next.delete(name);
      else next.set(name, v);
    }
    setParams(next);
  };
  const load = useCallback(async () => {
    setError("");
    try {
      const query = new URLSearchParams();
      for (const name of ["search", "status", "salesOrderId"]) if (params.get(name)) query.set(name, params.get(name) || "");
      query.set("page", String(page));
      query.set("pageSize", String(SHIPMENT_LIST_PAGE_SIZE));
      const result = await apiJson<{ shipments: ShipmentRow[]; total: number; page: number; pageSize: number; counts?: Record<string, number> }>(`/api/sales/shipments?${query}`);
      const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
      if (page > pages) {
        update({ page: pages });
        return;
      }
      setData(result);
    } catch (e) {
      setData(null);
      setError(message(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.toString(), page]);
  useEffect(() => {
    void load();
  }, [load]);
  const filtered = ["search", "status", "salesOrderId"].some((name) => params.get(name));
  const day = (value?: string | null) => (value ? formatInstantDay(value, locale, timezone) : "—");
  // Every shipment the filters match, page after page from the server,
  // worded as the list shows it (design audit U-14).
  const exportShipments = async () => {
    const filters = new URLSearchParams();
    for (const name of ["search", "status", "salesOrderId"]) if (params.get(name)) filters.set(name, params.get(name) || "");
    const { rows: all } = await fetchAllListRows<ShipmentRow>("/api/sales/shipments", filters, { itemsKey: "shipments" });
    const dayOf = (value?: string | null) => (value ? instantDayInTimeZone(value, timezone) : "");
    await exportRowsToCsv("shipments-export.csv", all.map((row) => ({
      [say("Shipment", "发货单")]: row.shipmentNumber,
      [say("Sales order", "销售订单")]: row.salesOrderNumber || "",
      [say("Customer", "客户")]: row.customerName || "",
      [say("Status", "状态")]: status(shipmentStatus(row)),
      [say("Lines", "发货行")]: row.lineCount,
      [say("SKUs", "SKU")]: row.skus.join(", "),
      [say("Quantity", "数量")]: row.quantity ?? "",
      [say("Unit", "单位")]: row.quantity == null ? "" : row.unit || "",
      [say("Warehouse", "仓库")]: row.warehouseIds.map((warehouseId) => warehouseName(warehouseId)).join(", "),
      [say("Created", "创建日期")]: dayOf(row.createdAt),
      [say("Posted", "过账日期")]: dayOf(row.postedAt),
      [say("Reversed", "冲销日期")]: dayOf(row.reversedAt),
    })), timezone);
  };
  const count = (key: string) => (data?.counts && typeof data.counts[key] === "number" ? String(data.counts[key]) : "—");
  if (data && !error && !filtered && !data.total) return (
    <div data-testid="shipment-list">
      <NothingYet title={say("No shipments yet", "暂无发货单")} detail={say("A shipment is drafted from a confirmed sales order with stock reserved.", "发货单从已确认并已预留库存的销售订单创建。")} testId="shipment-list-empty">
        <Link to="/app/sales/orders" className={listButtonClass.primary}>{say("Sales orders", "销售订单")}</Link>
      </NothingYet>
    </div>
  );
  return (
    <div className="space-y-5" data-testid="shipment-list">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Object.entries(SHIPMENT_CARDS).map(([key, card]) => (
          <ActionableMetricCard
            key={key}
            label={say(...card.label)}
            value={count(key)}
            description={say(...card.note)}
            to={`/app/sales/shipments${key === "all" ? "" : `?status=${key}`}`}
            icon={card.icon}
            color={card.color}
          />
        ))}
      </div>
      {error && (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {copy(error)}
        </div>
      )}
      <ListSearchCard
        title={say("Find shipments", "发货单查询")}
        subtitle={say("By shipment, sales order, customer or SKU. Shipments are drafted from the sales order.", "按发货单号、销售订单、客户或 SKU 查询。发货单从销售订单创建。")}
        activeFilters={value("status") ? 1 : 0}
        actions={<>
          <ResetButton onClick={() => setParams({})} />
          <RefreshButton onClick={() => void load()} />
          <ExportButton onClick={() => void exportShipments()} />
        </>}
      >
        <Field label={say("Search", "搜索")}>
          <input
            aria-label={say("Search shipments", "搜索发货单")}
            value={value("search")}
            onChange={(e) => update({ search: e.target.value, page: 1 })}
            style={inputStyle}
            placeholder={say("Shipment, order, customer or SKU", "发货单号、订单、客户或 SKU")}
          />
        </Field>
        <Field label={say("Status", "状态")}>
          <select
            aria-label={say("Shipment status filter", "发货单状态筛选")}
            style={inputStyle}
            value={value("status")}
            onChange={(e) => update({ status: e.target.value, page: 1 })}
          >
            <option value="">{say("All statuses", "全部状态")}</option>
            <option value="to_post">{say("To post", "待过账")}</option>
            <option value="posted">{say("Posted", "已过账")}</option>
            <option value="reversed">{say("Reversed", "已冲销")}</option>
            <option value="cancelled">{say("Cancelled", "已取消")}</option>
          </select>
        </Field>
      </ListSearchCard>
      <ListCard title={say("Shipment list", "发货单列表")} total={data?.total} shown={data?.shipments.length}>
        <div className={tableScrollClass} ref={listTableCardsRef}>
          <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
            <thead>
              <tr style={listHeadRowStyle}>
                <th className={`${thClass} w-[40%]`} style={{ color: A.gray1 }}>{say("Shipment", "发货单")}</th>
                {/* The shipment's one status, the first line of a phone card. */}
                <th className={thClass} style={{ color: A.gray1 }} data-card-status="">{say("Status", "状态")}</th>
                <th className={thRightClass} style={{ color: A.gray1 }}>{say("Quantity", "数量")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{say("Posted", "过账日期")}</th>
                <th className={thClass} style={{ color: A.gray1 }}>{say("Warehouse", "仓库")}</th>
              </tr>
            </thead>
            <tbody>
              {data?.shipments.map((row, index) => {
                const state = shipmentStatus(row);
                return (
                  <tr key={row.id} className={listRowClass} style={listRowStyle(index, data.shipments.length)} data-testid={`shipment-row-${row.id}`}>
                    <td className={`${tdNameClass} w-[40%] min-w-[156px] max-w-0`}>
                      <RecordCell
                        title={[row.salesOrderNumber, row.customerName].filter(Boolean).join(" · ")}
                        under={[
                          row.salesOrderNumber && <Link key="order" to={`/app/sales/orders/${encodeURIComponent(row.salesOrderId)}`} className="hover:text-blue-600 hover:underline">{row.salesOrderNumber}</Link>,
                          row.customerName,
                        ]}
                      >
                        <Link to={`/app/sales/shipments/${encodeURIComponent(row.id)}`} className={`${tableLinkClass} text-blue-600 ${phoneTapClass}`}>
                          {row.shipmentNumber}
                        </Link>
                      </RecordCell>
                    </td>
                    <td className={tdNowrapClass}>
                      <StatusChip label={status(state)} tone={SHIPMENT_TONE[state] || "neutral"} />
                    </td>
                    <td className={tdNumericRightClass}>
                      <div>{row.quantity == null ? "—" : quantityWithUnit(row.quantity, row.unit, language)}</div>
                      <div className="text-xs" style={{ color: A.sub }} title={row.skus.join(", ")}>{say(`${row.lineCount} ${row.lineCount === 1 ? "line" : "lines"}`, `${row.lineCount} 行`)}</div>
                    </td>
                    <td className={tdNowrapClass}>
                      {row.postingStatus === "reversed"
                        ? say(`Reversed ${day(row.reversedAt)}`, `${day(row.reversedAt)} 冲销`)
                        : row.postedAt
                          ? day(row.postedAt)
                          : <span style={{ color: A.sub }}>{say(`Created ${day(row.createdAt)}`, `${day(row.createdAt)} 创建`)}</span>}
                    </td>
                    <td className="min-w-[110px] max-w-[180px] whitespace-normal px-4 py-3">{row.warehouseIds.map((warehouseId) => warehouseName(warehouseId)).join(", ") || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {/* Outside the table body: an empty or failed read leaves no rows. */}
          {data && data.shipments.length === 0 && (
            <div className="px-4 py-12 text-center text-sm" style={{ color: A.sub }} data-testid="shipment-list-empty">
              {say("No shipments match these filters.", "没有符合筛选条件的发货单。")}
              {filtered && (
                <button className="ml-2 font-semibold text-blue-600" onClick={() => setParams({})}>
                  {say("Clear filters", "清除筛选")}
                </button>
              )}
            </div>
          )}
        </div>
        {data && (
          <ListPager page={data.page || page} pageSize={data.pageSize || SHIPMENT_LIST_PAGE_SIZE} total={data.total} onPage={(next) => update({ page: next })} testId="shipment-list-pager" />
        )}
      </ListCard>
    </div>
  );
}

function ShipmentDetail({ id }: { id: string }) {
  const mayReturn = useMayReturn("shipment"),
    mayInvoice = useMayInvoice(),
    back = useReturnQuery();
  const stamp = useStamp();
  const warehouseName = useWarehouseNames();
  const place = usePlace();
  const { language, timezone } = useI18n();
  const [data, setData] = useState<ShipmentWorkbench | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [intent, setIntent] = useState(""),
    [intentKey, setIntentKey] = useState(""),
    // Typed by the person: no prefilled reason, which would be taken before
    // the interface language is known.
    [reason, setReason] = useState(""),
    [reasonIssue, setReasonIssue] = useState(""),
    [openRecord, setOpenRecord] = useState(""),
    [saving, setSaving] = useState(false);
  const inFlight = useRef(false),
    dialogRef = useRef<HTMLDivElement>(null);
  // The breadcrumb names the shipment by its number (DN-…), not "Shipment workbench".
  useDetailCrumb(data?.shipment.shipmentNumber);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(
        await apiJson(
          `/api/sales/shipments/${encodeURIComponent(id)}/workbench`,
        ),
      );
    } catch (e) {
      setError(message(e));
    } finally {
      setLoading(false);
    }
  }, [id]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Each dialog is one confirmation: what the server says will move is read as
  // it opens. Reversing and cancelling also ask for a reason.
  function start(x: string) {
    setIntent(x);
    setIntentKey(key());
    setReason("");
    setReasonIssue("");
    setError("");
  }
  function close() {
    setIntent("");
    setReasonIssue("");
    setError("");
  }
  // "Create and post" on the order brings the person here to look and confirm.
  usePostOnArrival(Boolean(data?.availableActions.canPost), () => start("post"));
  const live = useLivePreview<Preview>(data && intent && [id, data.shipment.version, intent], () =>
    apiJson(`/api/sales/shipments/${encodeURIComponent(id)}/${intent}-preview`, {
      method: "POST",
      body: JSON.stringify(intent === "post" ? {} : { reason: REASON_TO_COME }),
    }),
  );
  const refused = live.current && live.preview?.allowed === false,
    dialogError = error || (live.problem ? message(live.problem) : "");
  async function execute() {
    if (!data || inFlight.current) return;
    if (intent !== "post" && !reason.trim()) {
      setReasonIssue(
        intent === "reverse"
          ? say("Enter why the shipment is reversed.", "请输入冲销原因。")
          : say("Enter why the draft is cancelled.", "请输入取消原因。"),
      );
      focusFirstInvalid(dialogRef.current);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      // Refused, or not to be read: the dialog says why.
      const plan = await live.read().catch(() => null);
      if (!plan?.allowed) return;
      await apiJson(
        `/api/sales/shipments/${encodeURIComponent(id)}/${intent}`,
        {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey: intentKey,
            expectedShipmentVersion: data.shipment.version,
            ...(intent === "post" ? {} : { reason: reason.trim() }),
          }),
        },
      );
      const number = data.shipment.shipmentNumber;
      toast.success(
        intent === "post"
          ? say(`Shipment ${number} posted`, `发货单 ${number} 已过账`)
          : intent === "reverse"
            ? say(`Shipment ${number} reversed`, `发货单 ${number} 已冲销`)
            : say(`Shipment draft ${number} cancelled`, `发货草稿 ${number} 已取消`),
      );
      setIntent("");
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await refresh();
        live.forget();
      }
      setError(message(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  if (loading)
    return <LoadingRecord back={<BackToListLink list="shipments" />} label={copy("正在读取发货单…")} />;
  if (!data) return <div role="alert">{copy(error)}</div>;
  // A reservation on this shipment by its warehouse and location; its SKU and
  // unit are known when the shipment has one line.
  const onlyLine = data.lines.length === 1 ? data.lines[0] : undefined;
  const reservationFacts = (reservationId: string) => {
    const allocation = data.allocations.find((row) => row.reservationId === reservationId);
    return allocation
      ? { warehouseId: allocation.warehouseId, location: allocation.location, sku: onlyLine?.sku, unit: onlyLine?.unit }
      : undefined;
  };
  const previewLookup: OutboundPreviewLookup = {
    place,
    reservation: reservationFacts,
    unit: (sku) => data.lines.find((row) => row.sku === sku)?.unit,
  };
  const unitForSku = (sku: string) => data.lines.find((row) => row.sku === sku)?.unit;
  const timelineLookup: TimelineLookup = {
    language,
    reservation: (reservationId) => {
      const reservation = reservationFacts(reservationId);
      return reservation ? { place: place(reservation.warehouseId, reservation.location), unit: reservation.unit } : undefined;
    },
    warehouse: (warehouseId) => warehouseName(warehouseId) || undefined,
    unitForSku,
  };
  // This shipment's own events and stock movements; the order's other
  // shipments are on their own pages.
  const movementIds = new Set(data.movements.map((row) => row.id));
  const timeline = foldReservationAudits(
    data.evidence.filter((row) => row.entityId === data.shipment.id || movementIds.has(row.entityId)),
  );
  // An allocation's stock movements by when they were recorded, not by id.
  const movementTime = (movementId?: string | null) => {
    if (!movementId) return "—";
    const movement = data.movements.find((row) => row.id === movementId);
    return movement?.occurredAt ? stamp(movement.occurredAt) : say("Recorded", "已记录");
  };
  const posted = data.shipment.postingStatus === "posted",
    reversed = data.shipment.postingStatus === "reversed";
  // The shipment's one date: when it was reversed, posted or created.
  const dateFact = reversed && data.shipment.reversedAt
    ? { label: say("Reversed", "冲销时间"), value: stamp(data.shipment.reversedAt) }
    : data.shipment.postedAt
      ? { label: say("Posted", "过账时间"), value: stamp(data.shipment.postedAt) }
      : { label: say("Created", "创建时间"), value: data.shipment.createdAt ? stamp(data.shipment.createdAt) : "—" };
  // Goods that left after the day the order was promised for.
  const lateBy = posted && data.shipment.postedAt ? daysPast(data.salesOrder.promisedDate, instantDayInTimeZone(data.shipment.postedAt, timezone)) : 0;
  const warehouses = [...new Set(data.allocations.map((row) => place(row.warehouseId, row.location)))];
  // How much of the posted goods customer invoices bill, for a reader who
  // may read customer invoices.
  const invoices = data.invoices ?? null;
  const postedUnits = data.lines.reduce((sum, line) => sum + (quantityUnits(line.postedQuantity) ?? 0n), 0n),
    invoicedUnits = data.lines.reduce((sum, line) => sum + (quantityUnits(line.invoicedQuantity) ?? 0n), 0n);
  const invoicing = invoices === null || !posted ? null : invoicingState(unitsToPlain(postedUnits), unitsToPlain(invoicedUnits));
  // A shipment a customer invoice holds can no longer be reversed (the
  // server refuses it), so the page offers the invoice instead.
  const invoicedAlready = Boolean(data.reversalBlockedByInvoice);
  const canReverse = data.availableActions.canReverse && !invoicedAlready;
  // Reversing is an undo, and so is cancelling the draft: red, in the menu.
  const undo = [
    data.availableActions.canCancel && { testId: "open-cancel-shipment", label: copy("取消草稿"), danger: true, run: () => start("cancel") },
    canReverse && { testId: "open-reverse", label: copy("冲销发货"), danger: true, run: () => start("reverse") },
  ].filter(Boolean) as HeaderAction[];
  const canInvoice = posted && (invoicing ? invoicing !== "invoiced" : !invoicedAlready);
  const lineUnits = [...new Set(data.lines.map((line) => line.unit).filter(Boolean))];
  const lastEvent = timeline[timeline.length - 1];
  const records: RecordRow[] = [
    ...(data.allocations.length || data.movements.length ? [{
      id: "movements",
      title: say("Stock movements", "分配与库存流水"),
      line: data.movements.length ? countOf(data.movements.length, "movement", "movements") : countOf(data.allocations.length, "allocation", "allocations"),
      body: (
        <>
          <Collapsible total={data.allocations.length} testId="allocations-show-all">
            {(count) => (
              <Table
                headers={[
                  "SKU",
                  copy("仓库"),
                  copy("数量"),
                  copy("状态"),
                  copy("出库流水"),
                  copy("冲销流水"),
                ]}
                numeric={[2]}
                quiet={[4, 5]}
                rows={data.allocations.slice(0, count).map((x) => [
                  x.sku || onlyLine?.sku || "—",
                  [warehouseName(x.warehouseId), x.location].filter(Boolean).join(" / "),
                  formatQuantity(x.quantity),
                  status(x.status),
                  movementTime(x.movementLink),
                  movementTime(x.reversalMovementLink),
                ])}
              />
            )}
          </Collapsible>
          <Collapsible total={data.movements.length} testId="shipment-movements-show-all">
            {(count) =>
              data.movements.slice(0, count).map((x) => {
                // What moved, in words: goods out on posting, back in on a reversal.
                const out = quantityUnits(x.quantityOut) ?? 0n;
                const moved = quantityWithUnit(out > 0n ? x.quantityOut : x.quantityIn, unitForSku(x.sku), language);
                return (
                  <div className="mt-2 text-xs text-slate-600" data-testid="shipment-movement" key={x.id}>
                    {movementTypeLabel(x.movementType, activeLanguage)} · {x.sku} · {x.itemName} · {place(x.warehouseId, x.location)} ·{" "}
                    {out > 0n ? say(`${moved} shipped out`, `出库 ${moved}`) : say(`${moved} back in stock`, `退回库存 ${moved}`)}
                  </div>
                );
              })
            }
          </Collapsible>
        </>
      ),
    }] : []),
    ...(lastEvent ? [{
      id: "timeline",
      title: say("Timeline", "时间线"),
      line: `${copy(lastEvent.title)} · ${stamp(lastEvent.occurredAt)}`,
      body: <Timeline rows={timeline} lookup={timelineLookup} />,
    }] : []),
  ];
  // One quantity a line while all of them were posted and invoiced, or none:
  // the header says which. A column of its own only where they differ.
  const differs = (amount: (line: (typeof data.lines)[number]) => unknown) =>
    data.lines.some((line) => Number(amount(line) || 0) !== Number(line.requestedQuantity)) && data.lines.some((line) => Number(amount(line) || 0) !== 0);
  const postedDiffers = differs((line) => line.postedQuantity), invoicedDiffers = Boolean(invoices) && differs((line) => line.invoicedQuantity);
  // The dots stand beside the page's button, or beside the number when there is none.
  const hasMainAction = Boolean(data.availableActions.canPost || (canInvoice && mayInvoice)),
    menu = (undo.length > 0 || (posted && mayReturn)) && (
      <RowMenu label={say("More", "更多")} testId="shipment-more">
        {posted && <ReturnAction shipmentId={id} />}
        {menuActions(undo, saving)}
        {/* Why there is no Reverse here, where it is looked for. */}
        {posted && invoicedAlready && data.availableActions.canReverse && (
          <p className="px-3 py-2 text-xs text-slate-500" data-testid="shipment-reverse-blocked">{say("Invoiced, so it cannot be reversed.", "已开票，不能再冲销。")}</p>
        )}
      </RowMenu>
    );
  return (
    <div className="space-y-4" data-testid="shipment-workbench">
      {/* With a dialog open, what went wrong is said in the dialog. */}
      {error && !intent && (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-red-700">
          {copy(error)}
        </div>
      )}
      <BackToListLink list="shipments" />
      <section className="fc-record-head rounded-xl border bg-white p-5" data-testid="shipment-header">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="fc-page-title">{data.shipment.shipmentNumber}</h1>
          <div className="flex flex-wrap items-center gap-2" data-testid="shipment-status">
            <Badge value={shipmentStatus(data.shipment)} />
            {/* Invoiced in full is said by the invoice named below. */}
            {invoicing && !(invoicing === "invoiced" && invoices?.length) && (
              <span data-testid="shipment-invoicing-chip">
                <StatusChip label={say(...INVOICING_STATES[invoicing].label)} tone={INVOICING_STATES[invoicing].tone} />
              </span>
            )}
          </div>
          {!hasMainAction && menu && <span className="ml-auto">{menu}</span>}
        </div>
        <p className="mt-1 text-xs text-slate-500" data-testid="shipment-customer">
          {say("Shipment", "发货单")} · {data.salesOrder.customerName || "—"}
        </p>
        {/* Posting is a draft's next step, and invoicing the goods a posted
            shipment's; what undoes the shipment is in the menu. */}
        <div className="fc-record-actions mt-3 flex flex-wrap items-center gap-2 empty:hidden" data-testid="shipment-actions">
          {data.availableActions.canPost && (
            <Button dense testId="open-post" onClick={() => start("post")}>
              {copy("过账发货")}
            </Button>
          )}
          {canInvoice && <InvoiceButton shipmentId={id} primary />}
          {hasMainAction && menu}
        </div>
        {/* The shipment version is an internal edit counter, so it is not shown. */}
        <dl data-testid="shipment-facts" className={`${factsClass} ${invoices?.length ? "sm:grid-cols-4" : "sm:grid-cols-3"}`}>
          <HeaderFact label={say("Sales order", "销售订单")} testId="shipment-sales-order">
            <Link
              className={factLinkClass}
              to={`/app/sales/orders/${encodeURIComponent(data.shipment.salesOrderId)}${back()}`}
            >
              {data.salesOrder.orderNumber}
            </Link>
          </HeaderFact>
          <HeaderFact label={say("Ships from", "发货仓库")} testId="shipment-warehouse">
            {warehouses.length ? warehouses.join(", ") : "—"}
          </HeaderFact>
          <HeaderFact label={dateFact.label} testId="shipment-date" note={lateBy > 0 && <LateText days={lateBy} testId="shipment-late" />}>
            {dateFact.value}
          </HeaderFact>
          {invoices && invoices.length > 0 && (
            <HeaderFact label={say("Customer invoice", "销售发票")} testId="shipment-invoices">
              <span className="flex flex-wrap gap-2">
                {invoices.map((invoice) => <InvoiceText invoice={invoice} fact key={invoice.id} />)}
              </span>
            </HeaderFact>
          )}
        </dl>
        {reversed && data.shipment.reversalReason && (
          <p className="mt-3 text-xs text-slate-500" data-testid="shipment-reversal-reason">
            {say(`Reversal reason: ${data.shipment.reversalReason}`, `冲销原因：${data.shipment.reversalReason}`)}
          </p>
        )}
        {posted && data.availableActions.blockingReasonCodes.includes("SALES_ORDER_REMAINDER_CLOSED") && !invoicedAlready && (
          <p className="mt-3 text-xs text-slate-500" data-testid="shipment-reverse-order-closed">
            {copy(codeMessages.SALES_ORDER_REMAINDER_CLOSED)}
          </p>
        )}
      </section>
      <LinesCard title={copy("发货行")}>
        <Table
          headers={[say("Item", "物料"), postedDiffers || invoicedDiffers ? copy("请求数量") : say("Quantity", "数量"), ...(postedDiffers ? [copy("已过账")] : []), ...(invoicedDiffers ? [say("Invoiced", "已开票")] : [])]}
          rows={data.lines.map((x) => [
            <ItemCell key="item" sku={x.sku} name={x.itemName} />,
            `${formatQuantity(x.requestedQuantity)} ${unitLabel(x.unit, language, Number(x.requestedQuantity))}`,
            ...(postedDiffers ? [formatQuantity(x.postedQuantity)] : []),
            ...(invoicedDiffers ? [formatQuantity(x.invoicedQuantity ?? "0")] : []),
          ])}
          numeric={[1, 2, 3]}
        />
        {invoicing === "partly_invoiced" && (
          <p className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500" data-testid="shipment-invoicing-progress">
            {invoicingProgressText(unitsToPlain(postedUnits), unitsToPlain(invoicedUnits), lineUnits.length === 1 ? lineUnits[0] : null, language)}
          </p>
        )}
      </LinesCard>
      <RecordRows records={records} open={openRecord} setOpen={setOpenRecord} />
      {/* As on the order's page, the check shows only when there is something
          to act on: a mismatch, or a scope too narrow to confirm it. */}
      {(data.reconciliation.status === "mismatch" || data.reconciliation.reasonCode === "PARTIAL_WAREHOUSE_SCOPE") && <Section title={copy("履约一致性检查")}>
        <div className="flex items-center gap-2">
          <Badge value={data.reconciliation.status} />
          <span className="text-sm">{copy(data.aiExplain.conclusion)}</span>
        </div>
      </Section>}
      {intent && (
        <ActionDialog
          title={
            intent === "post"
              ? say("Post shipment", "发货过账确认")
              : intent === "reverse"
                ? say("Reverse shipment", "发货冲销确认")
                : say("Cancel shipment draft", "取消发货草稿")
          }
          onClose={close}
          innerRef={dialogRef}
        >
          {live.preview ? (
            <PreviewView preview={live.preview} current={live.current} lookup={previewLookup} />
          ) : (
            !dialogError && <Checking />
          )}
          {intent !== "post" && (
            <ReasonField
              label={copy("操作原因")}
              placeholder={
                intent === "reverse"
                  ? say("For example: wrong items picked", "例如：拣错了货")
                  : say("For example: the customer asked to wait", "例如：客户要求暂缓发货")
              }
              value={reason}
              issue={reasonIssue}
              onChange={(next) => { setReason(next); setReasonIssue(""); setIntentKey(key()); }}
            />
          )}
          <DialogProblem text={dialogError} />
          {/* Buttons on the right, the action last (formLayout.tsx). */}
          <ModalFooter>
            <Button tone="secondary" testId="shipment-dialog-cancel" disabled={saving} onClick={close}>
              {intent === "cancel" ? say("Keep draft", "保留草稿") : say("Cancel", "取消")}
            </Button>
            <Button
              testId="confirm-shipment-action"
              tone={intent === "reverse" ? "danger" : "primary"}
              disabled={refused || saving}
              onClick={() => void execute()}
            >
              {saving
                ? copy("处理中…")
                : intent === "post"
                  ? say("Post shipment", "过账发货")
                  : intent === "reverse"
                    ? say("Reverse shipment", "冲销发货")
                    : say("Cancel shipment draft", "取消发货草稿")}
            </Button>
          </ModalFooter>
        </ActionDialog>
      )}
    </div>
  );
}

function Table({
  headers,
  rows,
  numeric = [],
  quiet = [],
}: {
  headers: string[];
  rows: Array<Array<React.ReactNode>>;
  numeric?: number[];
  /** Columns left out while every row has nothing in them. */
  quiet?: number[];
}) {
  const kept = headers.map((_, j) => j).filter((j) => !(quiet.includes(j) && rows.length > 0 && rows.every((row) => ["0", "—", ""].includes(String(row[j])))));
  // On a phone each row is a card (workbenchTable.ts): the first column names
  // the record, a "Status" column sits beside it, the rest are labelled.
  return (
    <div className={tableScrollClass} ref={listTableCardsRef}>
      <table className={`w-full min-w-[600px] ${tableBodyTextClass}`}>
        <thead>
          <tr style={{ ...listHeadRowStyle, color: A.sub }}>
            {kept.map((j) => (
              <th className={numeric.includes(j) ? thRightClass : thClass} key={headers[j]}>
                {headers[j]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr className={listRowClass} style={listRowStyle(i, rows.length)} key={i}>
              {/* A long item name wraps; a number never does. */}
              {kept.map((j) => (
                <td className={numeric.includes(j) ? tdNumericRightClass : j === 0 && (typeof row[j] === "object" || String(row[j]).length > 24) ? "min-w-[156px] whitespace-normal px-4 py-3" : tdNumericClass} key={j}>
                  {row[j]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p className="p-4 text-sm text-slate-500">{copy("暂无记录。")}</p>}
    </div>
  );
}
// The fulfillment checks run once per balance, line, reservation and shipment
// line, so a long order has hundreds. Each rule is one row saying how many of
// its checks match, with the ones that do not listed under it; a rule checked
// once shows its two figures.
function ReconciliationRules({
  checks,
  subject,
}: {
  checks: ReconciliationCheck[];
  subject: (check: ReconciliationCheck) => string;
}) {
  const rules = new Map<string, ReconciliationCheck[]>();
  for (const check of checks) rules.set(check.rule, [...(rules.get(check.rule) || []), check]);
  return (
    <>
      {[...rules].map(([rule, rows]) => {
        const mismatched = rows.filter((row) => row.status === "mismatch");
        const ruleStatus = mismatched.length ? "mismatch" : rows.every((row) => row.status === "matched") ? "matched" : rows[0].status;
        return (
          <div className="border-t py-2 text-xs" key={rule} data-testid="reconciliation-rule">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium text-slate-800">{reconciliationRuleLabel(rule)}</span>
              <Badge value={ruleStatus} />
              <span className="tabular-nums text-slate-500">
                {rows.length === 1
                  ? reconciliationFacts(rows[0])
                  : mismatched.length
                    ? say(`${mismatched.length} of ${rows.length} checks do not match`, `${rows.length} 项检查中 ${mismatched.length} 项不一致`)
                    : say(`${rows.length} checks, all match`, `${rows.length} 项检查全部一致`)}
              </span>
            </div>
            {rows.length > 1 && mismatched.length > 0 && (
              <Collapsible total={mismatched.length}>
                {(count) => (
                  <ul className="mt-1 space-y-0.5">
                    {mismatched.slice(0, count).map((row) => (
                      <li className="tabular-nums text-slate-600" key={`${row.affectedEntity.type}-${row.affectedEntity.id}`}>
                        {subject(row)} · {reconciliationFacts(row)}
                      </li>
                    ))}
                  </ul>
                )}
              </Collapsible>
            )}
          </div>
        );
      })}
    </>
  );
}
// The workbench API builds reservation and movement timeline titles when it is
// read (they are not stored); they are translated here like its other labels.
// Each summary is read by the kind of record it describes (outboundTimeline.ts):
// a reservation by its warehouse and location, a movement's SKU as written and
// its quantity with its unit; audit summaries are shown as recorded. Nothing
// is guessed from how a part looks, so an SKU of digits stays an SKU.
//
// One posting reserves, allocates and ships every line of an order, so a long
// order's timeline repeats each event once per line. A run of three or more
// of the same event is one row with its count and time span, opened to list
// the events one by one.
const RUN = 3;
function Timeline({
  rows,
  lookup,
}: {
  rows: Workbench["evidence"];
  lookup: TimelineLookup;
}) {
  const stamp = useStamp();
  const summary = (row: Workbench["evidence"][number]) => timelineSummary(row, lookup);
  const runs: Array<Workbench["evidence"]> = [];
  for (const row of rows) {
    const last = runs[runs.length - 1];
    if (last && last[0].eventType === row.eventType && last[0].title === row.title) last.push(row);
    else runs.push([row]);
  }
  const event = (x: Workbench["evidence"][number], key: string) => (
    <div className="text-sm" key={key}>
      <div className="font-semibold">{copy(x.title)}</div>
      <div className="text-xs text-slate-500">
        {stamp(x.occurredAt)}
        {x.summary && x.summary !== x.title ? ` · ${summary(x)}` : ""}
      </div>
      {x.changes && lookup.change && (
        <ul className="mt-0.5 text-xs text-slate-600" data-testid="order-change-lines">
          {lookup.change(x.changes).map((sentence) => <li key={sentence}>{sentence}</li>)}
        </ul>
      )}
    </div>
  );
  return (
    <div className="space-y-2" data-testid="outbound-timeline">
      {runs.flatMap((run, r) => {
        if (run.length < RUN) return run.map((x, i) => event(x, `${r}-${i}-${x.entityId}`));
        const first = stamp(run[0].occurredAt),
          last = stamp(run[run.length - 1].occurredAt);
        return [
          <details className="text-sm" key={`run-${r}`} data-testid="outbound-timeline-run">
            <summary className="cursor-pointer list-none">
              <span className="font-semibold">{copy(run[0].title)}</span>
              <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                {say(`${run.length} records`, `${run.length} 条记录`)}
              </span>
              <span className="block text-xs text-slate-500">
                {first === last ? first : `${first} – ${last}`} · <span className="text-blue-600">{say("Show each", "逐条查看")}</span>
              </span>
            </summary>
            <div className="ml-4 mt-2 space-y-2">
              <Collapsible total={run.length} few={10}>
                {(count) => run.slice(0, count).map((x, i) => event(x, `${r}-${i}-${x.entityId}`))}
              </Collapsible>
            </div>
          </details>,
        ];
      })}
      {!rows.length && <p className="text-sm text-slate-500">{copy("暂无证据事件。")}</p>}
    </div>
  );
}
// A preview changes nothing and says the same whatever the reason is; the
// server only wants one there. The action itself sends the person's own words.
const REASON_TO_COME = "-";
type DialogIssue = { line?: string; balance?: string; reservation?: string; quantity?: string; reason?: string };
const issueId = (field: keyof DialogIssue) => `outbound-${field}-error`;
const FieldIssue = ({ field, text }: { field: keyof DialogIssue; text?: string }) =>
  text ? <span id={issueId(field)} className="mt-1 block text-xs text-red-600" data-testid={issueId(field)}>{text}</span> : null;
// What went wrong while a dialog is open, said in the dialog.
const DialogProblem = ({ text }: { text: string }) =>
  text ? <p role="alert" className="mt-3 text-sm text-red-700">{copy(text)}</p> : null;
const Checking = () => <p className="mt-3 text-sm text-slate-500">{say("Checking…", "正在核对…")}</p>;
function ReasonField({ label, value, issue, placeholder, testId, onChange }: { label: string; value: string; issue?: string; placeholder: string; testId?: string; onChange: (next: string) => void }) {
  return (
    <div className="mt-3 first:mt-0"><Field label={copy("原因")} required>
      <input
        data-testid={testId}
        aria-label={label}
        placeholder={placeholder}
        aria-invalid={issue ? true : undefined}
        aria-describedby={issue ? issueId("reason") : undefined}
        style={inputStyle}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <FieldIssue field="reason" text={issue} />
    </Field></div>
  );
}
// What an action will do, or why it can't be done. Paler while a newer answer
// is on its way.
function WillHappen({ allowed, current, issues, explain, testId, children }: {
  allowed: boolean;
  current: boolean;
  issues: Array<{ code: string; message: string }>;
  // A sentence after a blocking issue, with the figures it is about.
  explain?: (issue: { code: string; message: string }) => string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <div data-testid={testId} aria-live="polite" aria-busy={!current} className={`mt-3 text-sm transition-opacity duration-150 first:mt-0 ${current ? "" : "opacity-50"}`}>
      {!allowed && !issues.length && <p className="text-red-700">{say("This can't be done", "无法执行")}</p>}
      {issues.map((x, i) => (
        <div className="mt-1 text-red-700" key={`${x.code}-${i}`} data-testid="outbound-preview-issue">
          {issueMessage(x)}
          {explain?.(x) ? ` ${explain(x)}` : ""}
        </div>
      ))}
      {children}
    </div>
  );
}
// The server's preview in plain sentences (outboundPreviewText.ts).
function PreviewView({ preview, current, lookup, explain }: {
  preview: Preview;
  current: boolean;
  lookup: OutboundPreviewLookup;
  explain?: (issue: { code: string; message: string }) => string;
}) {
  return (
    <WillHappen testId="outbound-preview-result" allowed={preview.allowed} current={current} issues={preview.blockingIssues} explain={explain}>
      {outboundPreviewSentences(activeLanguage, preview, lookup).map((sentence, i) => (
        <p className="mt-1" data-testid="outbound-preview-sentence" key={i}>
          {sentence}
        </p>
      ))}
    </WillHappen>
  );
}
// What cancelling an order undoes.
function cancellationSentences(plan: CancellationPreview): string[] {
  if (!plan.allowed) return [];
  const drafts = plan.shipmentImpacts.length;
  const sentences = [
    hasQuantity(plan.releasedQuantity) && say(`Releases the stock reserved for this order (${formatQuantity(plan.releasedQuantity)}).`, `释放该订单已预留的库存（${formatQuantity(plan.releasedQuantity)}）。`),
    drafts > 0 && say(`Cancels ${drafts} unposted ${drafts === 1 ? "shipment" : "shipments"}.`, `取消 ${drafts} 张未过账的发货单。`),
  ].filter(Boolean) as string[];
  return sentences.length ? sentences : [say("Nothing is reserved or shipped for this order.", "该订单没有预留，也没有发货。")];
}
// The shared dialog (components/ui Modal), wide enough for a form of two columns.
function ActionDialog({ title, children, onClose, innerRef }: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  innerRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <Modal open form onClose={onClose} title={title} width={576}>
      <div ref={innerRef}>{children}</div>
    </Modal>
  );
}
