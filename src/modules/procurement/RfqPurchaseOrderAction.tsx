import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, FilePlus2 } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { A, Modal } from "../../components/ui";
import { useReturnQuery } from "../../components/navigation/returnTo";
import { listButtonClass, listHeadRowStyle, listRowClass, listRowStyle } from "../../components/ui/listLayout";
import { tableBodyTextClass, tdClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { ApiError } from "../../lib/api-client";
import { rememberDocumentNumbers, useDocumentNumber } from "../../lib/documentNumbers";
import { formatCalendarDay } from "../../lib/format";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { procurementApi } from "./procurementApi";
import { procurementErrorText, type ErrorPair } from "./procurementErrors";
import { rfqMoney, rfqQuantity } from "./rfqFormat";
import type { RfqPurchaseOrderPreview } from "./procurementTypes";

// Sourcing step 1: an RFQ with a recorded award, still collecting quotes,
// becomes its purchase order at the awarded quote's prices. The button opens
// the server's preview; nothing is created until Confirm. An RFQ that has
// an order links it.

/** Whether "Create purchase order" is offered: an awarded RFQ collecting quotes, for someone who may create orders. */
export const rfqOrderReady = (status: string | null | undefined, awarded: boolean, canCreate: boolean) =>
  canCreate && awarded && status === "collecting_quotes";

type Tr = (zh: string, en: string) => string;

const PREVIEW_FAILED: ErrorPair = ["The purchase order preview could not be loaded. Close this and try again.", "无法读取将生成的采购订单，请关闭后重试。"];
const CREATE_FAILED: ErrorPair = ["The purchase order could not be created. Try again.", "采购订单生成失败，请重试。"];

// Why the server would refuse the order. English shows the server's own
// sentence (it names the order or status), else the English here; Chinese
// says the same reason by its code.
const ISSUE_COPY: Record<string, ErrorPair> = {
  RFQ_NOT_AWARDED: ["Record the award before creating the purchase order.", "请先记录授标，再生成采购订单。"],
  DOWNSTREAM_OBJECT_ALREADY_EXISTS: ["A purchase order already exists for this RFQ or its purchase request.", "此询价单或其采购申请已有采购订单。"],
  INVALID_STATE_TRANSITION: ["Only an awarded RFQ collecting quotes, with an approved purchase request, can be ordered.", "当前状态不能生成采购订单：询价单须在收集报价中并已授标，采购申请须已批准。"],
  RFQ_LINE_NOT_QUOTED: ["The awarded quote has no price for an RFQ line.", "授标报价中有询价单行没有价格。"],
  RFQ_SOURCE_REQUEST_MISSING: ["This RFQ has no purchase request to order from.", "此询价单没有可用于下单的采购申请。"],
  SUPPLIER_NOT_FOUND: ["The awarded supplier is not an active supplier of this workspace.", "授标供应商不是本工作区的启用供应商。"],
};
const ISSUE_OTHER: ErrorPair = ["This RFQ cannot be turned into a purchase order right now.", "此询价单暂时不能生成采购订单。"];

function issueText(issue: { code?: string; message?: string }, language: string) {
  const pair = ISSUE_COPY[issue.code || ""] || ISSUE_OTHER;
  return language === "en-US" ? issue.message || pair[0] : pair[1];
}

// A refused POST (409) carries the same issue codes as the preview.
function createErrorText(reason: unknown, language: string) {
  if (reason instanceof ApiError && reason.code && reason.code in ISSUE_COPY) return issueText({ code: reason.code, message: reason.message }, language);
  return procurementErrorText(reason, language, CREATE_FAILED);
}

type PreviewState = { state: "loading" } | { state: "loaded"; value: RfqPurchaseOrderPreview } | { state: "error"; reason: unknown };

function Fact({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs" style={{ color: A.sub }}>{label}</div>
      <div className="mt-1 text-sm font-medium">{value}</div>
      {note && <div className="mt-1 text-[11px]" style={{ color: A.sub }}>{note}</div>}
    </div>
  );
}

type CreatedOrders = Array<{ id: string; number?: string }>;

function RfqPurchaseOrderDialog({ rfqId, rfqNumber, onClose, onCreated }: { rfqId: string; rfqNumber: string; onClose: () => void; onCreated?: (orders: CreatedOrders) => void }) {
  const { language, locale } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const navigate = useNavigate();
  const warehouseName = useWarehouseNames();
  const [preview, setPreview] = useState<PreviewState>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ reason: unknown } | null>(null);
  // One key per dialog: a second click or a retry after a lost reply makes no second order.
  const [idempotencyKey] = useState(() => globalThis.crypto.randomUUID());
  // Whether the awarded prices also go to the supplier's price list.
  const [savePrices, setSavePrices] = useState(false);

  useEffect(() => {
    let live = true;
    setPreview({ state: "loading" });
    procurementApi.previewRfqPurchaseOrder(rfqId)
      .then((value) => { if (live) setPreview({ state: "loaded", value }); })
      .catch((reason) => { if (live) setPreview({ state: "error", reason }); });
    return () => { live = false; };
  }, [rfqId]);

  const plan = preview.state === "loaded" ? preview.value : null;
  const issues = plan?.issues ?? [];
  const lines = plan?.orders.flatMap((order) => order.lines) ?? [];
  const priceChanges = issues.length ? [] : plan?.priceChanges ?? [];
  const ready = Boolean(plan) && issues.length === 0 && lines.length > 0;
  const day = (value: string | null) => (value ? formatCalendarDay(value, locale) : "—");

  const confirm = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await procurementApi.createRfqPurchaseOrder(rfqId, savePrices ? { idempotencyKey: `${idempotencyKey}:prices`, savePrices } : { idempotencyKey });
      const orders = result.createdPurchaseOrders || [];
      rememberDocumentNumbers("purchase_order", orders, (po) => [po.id, po.number]);
      const first = orders[0];
      if (onCreated) { onClose(); onCreated(orders); }
      else if (first?.id) navigate(`/app/procurement/orders/${encodeURIComponent(first.id)}`);
      else onClose();
    } catch (reason) {
      setFailure({ reason });
      setBusy(false);
    }
  };

  const columns: Array<[string, "right"?]> = [["SKU"], [tr("物料", "Item")], [tr("数量", "Quantity"), "right"], [tr("单价", "Unit price"), "right"], [tr("金额", "Amount"), "right"], [tr("交付日期", "Delivery date")]];
  return (
    <Modal open onClose={busy ? () => undefined : onClose} title={tr(`由询价单 ${rfqNumber} 生成采购订单？`, `Create a purchase order from RFQ ${rfqNumber}?`)} subtitle={tr("确认前不会创建任何内容。", "Nothing is created until you confirm.")} width={820} footer={(
      <>
        <button type="button" className={`${listButtonClass.secondary} disabled:opacity-60`} disabled={busy} onClick={onClose}>{tr("返回", "Go back")}</button>
        <button type="button" data-testid="rfq-po-confirm" className={`${listButtonClass.primary} disabled:cursor-not-allowed`} disabled={busy || !ready} onClick={() => void confirm()}>{busy ? tr("正在生成…", "Creating…") : tr("确认", "Confirm")}</button>
      </>
    )}>
      <div className="space-y-4" data-testid="rfq-po-preview">
        {preview.state === "loading" && <p className="text-xs" role="status" style={{ color: A.sub }}>{tr("正在读取将生成的采购订单…", "Loading the purchase order preview…")}</p>}
        {preview.state === "error" && <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800" role="alert" data-testid="rfq-po-preview-error"><AlertTriangle size={15} className="mt-0.5 shrink-0" />{procurementErrorText(preview.reason, language, PREVIEW_FAILED)}</div>}
        {plan && <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Fact label={tr("供应商", "Supplier")} value={plan.supplierName || plan.supplierId || "—"} note={plan.quotationRevisionNumber ? tr(`授标报价修订 ${plan.quotationRevisionNumber}`, `Awarded quote revision ${plan.quotationRevisionNumber}`) : undefined} />
            <Fact label={tr("询价单", "RFQ")} value={plan.rfqNumber || rfqNumber} />
            <Fact label={tr("采购申请", "Purchase request")} value={plan.purchaseRequestNumber || plan.purchaseRequestId || "—"} />
          </div>
          {plan.orders.length > 1 && <p className="text-xs" style={{ color: A.sub }}>{tr(`将按交付地点生成 ${plan.orders.length} 张采购订单。`, `This creates ${plan.orders.length} purchase orders, one for each delivery location.`)}</p>}
          {plan.orders.map((order, orderIndex) => (
            <div key={order.warehouseId || `order-${orderIndex}`} className="overflow-hidden rounded-lg border" style={{ borderColor: A.border }}>
              {plan.orders.length > 1 && <div className="border-b px-4 py-2 text-xs font-medium" style={{ borderColor: A.border }}>{tr("交付地点", "Delivery location")}: {warehouseName(order.warehouseId) || order.warehouseId || "—"}</div>}
              <div className="overflow-x-auto">
                <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
                  <thead><tr style={listHeadRowStyle}>{columns.map(([label, align]) => <th key={label} className={align === "right" ? thRightClass : thClass} style={{ color: A.gray1 }}>{label}</th>)}</tr></thead>
                  <tbody>{order.lines.map((line, index) => (
                    <tr key={line.rfqLineId} className={`${listRowClass} align-top`} style={listRowStyle(index, order.lines.length)} data-testid={`rfq-po-preview-line-${line.rfqLineId}`}>
                      <td className={`${tdClass} whitespace-nowrap`}>{line.sku || "—"}</td>
                      <td className={tdClass}>{line.itemName || "—"}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{rfqQuantity(line.quantity, locale)}{line.unit ? ` ${unitLabel(line.unit, language, Number(line.quantity))}` : ""}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{rfqMoney(line.unitPrice, plan.currency, locale)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{rfqMoney(line.amount, plan.currency, locale)}</td>
                      <td className="whitespace-nowrap px-4 py-3">{day(line.promisedDate || line.needByDate)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span style={{ color: A.sub }}>{plan.currency ? tr(`合计（${plan.currency}）`, `Total (${plan.currency})`) : tr("合计", "Total")}</span>
            <span className="font-semibold tabular-nums" data-testid="rfq-po-preview-total">{rfqMoney(plan.amount, plan.currency, locale)}</span>
          </div>
          <p className="text-xs" style={{ color: A.sub }} data-testid="rfq-po-preview-status">{plan.status === "approved"
            ? tr("订单随采购申请一并批准；发给供应商后在订单页标记为已下达。", "The order starts approved, as its purchase request was. Send it to the supplier, then mark it issued on its page.")
            : tr("订单以草稿开始，需经采购订单审批。", "The order starts as a draft and goes for purchase order approval.")}</p>
        </>}
        {priceChanges.length > 0 && plan && <label className="flex cursor-pointer items-start gap-2 text-[13px]" data-testid="rfq-po-save-prices">
          <input type="checkbox" className="mt-1" checked={savePrices} disabled={busy} onChange={(event) => setSavePrices(event.target.checked)} />
          <span className="min-w-0">
            <span className="font-medium" style={{ color: A.label }}>{tr(`同时更新 ${plan.supplierName || plan.supplierId} 的价格表`, `Also update ${plan.supplierName || plan.supplierId}'s price list`)}</span>
            {priceChanges.slice(0, 5).map((change) => <span key={change.itemId} className="block text-xs tabular-nums" style={{ color: A.sub }}>{change.sku || change.itemName || change.itemId}: {change.from ? `${rfqMoney(change.from.price, change.from.currency || plan.currency, locale)} → ` : ""}{rfqMoney(change.to.price, change.to.currency || plan.currency, locale)}</span>)}
            {priceChanges.length > 5 && <span className="block text-xs" style={{ color: A.sub }}>{tr(`另有 ${priceChanges.length - 5} 项`, `and ${priceChanges.length - 5} more`)}</span>}
          </span>
        </label>}
        {issues.length > 0 && <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800" role="alert" data-testid="rfq-po-preview-issue"><AlertTriangle size={15} className="mt-0.5 shrink-0" />{issueText(issues[0], language)}</div>}
        {failure && <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800" role="alert" data-testid="rfq-po-create-error"><AlertTriangle size={15} className="mt-0.5 shrink-0" />{createErrorText(failure.reason, language)}</div>}
      </div>
    </Modal>
  );
}

function OrderLink({ id, number, className }: { id: string; number?: string | null; className: string }) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const orderNumber = useDocumentNumber("purchase_order", id, number) || id;
  const returnQuery = useReturnQuery();
  return <Link className={className} data-testid="rfq-purchase-order-link" to={`/app/procurement/orders/${encodeURIComponent(id)}${returnQuery()}`}><ExternalLink size={13} />{tr(`采购订单 ${orderNumber}`, `Purchase order ${orderNumber}`)}</Link>;
}

export function RfqPurchaseOrderAction({ rfqId, rfqNumber, status, awarded, canCreate, linkedPoId, linkedPoNumber, linkedPoIds = [], linkClassName = listButtonClass.secondary, onCreated }: {
  rfqId: string;
  rfqNumber: string;
  status: string | null | undefined;
  awarded: boolean;
  canCreate: boolean;
  linkedPoId?: string | null;
  linkedPoNumber?: string | null;
  // Every order, when the award made one per warehouse.
  linkedPoIds?: string[];
  linkClassName?: string;
  // What follows a created order, in place of opening its page (the assistant's card).
  onCreated?: (orders: CreatedOrders) => void;
}) {
  const { language } = useI18n();
  const tr: Tr = (zh, en) => language === "en-US" ? en : zh;
  const [open, setOpen] = useState(false);
  const orderIds = [...new Set([linkedPoId, ...linkedPoIds])].filter((id): id is string => Boolean(id));
  const ready = rfqOrderReady(status, awarded, canCreate);
  if (!ready && !orderIds.length) return null;
  // Both when its order was cancelled and the RFQ can be ordered again.
  return (
    <>
      {ready && <button type="button" className={listButtonClass.primary} data-testid="rfq-create-po-button" onClick={() => setOpen(true)}><FilePlus2 size={14} />{tr("生成采购订单", "Create purchase order")}</button>}
      {orderIds.map((id) => <OrderLink key={id} id={id} number={id === linkedPoId ? linkedPoNumber : null} className={linkClassName} />)}
      {open && <RfqPurchaseOrderDialog rfqId={rfqId} rfqNumber={rfqNumber} onClose={() => setOpen(false)} onCreated={onCreated} />}
    </>
  );
}
