import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { A } from "../../../../components/ui";
import { RetryButton, StatusChip, listButtonClass } from "../../../../components/ui/listLayout";
import { ApiError, apiJson } from "../../../../lib/api-client";
import { apiErrorText } from "../../../../lib/apiErrorText";
import { formatLocaleAmount } from "../../../../lib/format";
import { createSecureClientMutationId } from "../../../../lib/client-id";
import { useWarehouseNames } from "../../../../lib/useWarehouseNames";
import { Notice, TwoStepAction } from "../../../finance/FinanceControls";
import { ORDER_CHANGED_EVENT } from "../../../purchasing/orderChanged";
import { outboundCodeText } from "../../../sales/OutboundWorkbench";
import { reserveAllPlan, shipAllPlan } from "../../../sales/outboundPlans";
import { quantityWithUnit } from "../../../sales/salesOrderFacts";
import { SALES_ORDER_STAGES, salesOrderStage } from "../../../sales/salesOrderStatus";
import { RefChip, usePartCopy, type Navigate, type PartCopy } from "./partKit";
import type { PartRef } from "./types";

// The order as its page reads it (GET /api/sales/orders/:id/workbench).
type Order = {
  order: { id: string; customerName?: string | null; promisedDate?: string | null; currency: string; workflowStatus: string; reservationStatus: string; fulfillmentStatus: string; version: number };
  lines: Array<{ id: string; sku: string; unit: string; orderedQuantity: string; unitPrice?: string | null; remainingToReserve: string | null }>;
  availability: Array<{ salesOrderLineId: string; balances: Array<{ id: string; warehouseId: string; location: string; availableQuantity: string; selectable: boolean }> }>;
  reservations: Array<{ id: string; salesOrderLineId: string; warehouseId: string; location: string; allocatableQuantity: string }>;
  shipments: Array<{ id: string; shipmentNumber: string; workflowStatus: string; postingStatus: string }>;
  availableActions: { canConfirm?: boolean; canReserve?: boolean; canCreateShipment?: boolean };
};
type Shipment = {
  shipment: { id: string; shipmentNumber: string; version: number };
  lines: Array<{ sku: string; unit: string }>;
  allocations: Array<{ id: string; sku?: string | null; warehouseId: string; location: string; quantity: string }>;
  availableActions: { canPost?: boolean };
};
type Row = { key: string; sku: string; where: string; quantity: string };

// A long order shows its first lines; one or two more are not worth a click.
const ROWS_SHOWN = 5;
const isLong = (rows: Row[]) => rows.length > ROWS_SHOWN + 2;

// What a step takes: each item, where it is, and how much.
function Rows({ rows, copy }: { rows: Row[]; copy: PartCopy }) {
  const [opened, setOpened] = useState(false);
  const all = opened || !isLong(rows);
  return (
    <>
      <ul className="space-y-1">
        {(all ? rows : rows.slice(0, ROWS_SHOWN)).map((row) => (
          <li key={row.key} data-testid="ai-v2-sales-row" className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="min-w-0"><span className="font-medium" style={{ color: A.label }}>{row.sku}</span>{row.where ? <span className="text-[12px]" style={{ color: A.sub }}> {row.where}</span> : null}</span>
            <span className="tabular-nums" style={{ color: A.label }}>{row.quantity}</span>
          </li>
        ))}
      </ul>
      {!all ? <button type="button" className="min-h-9 text-[12px] font-medium hover:underline" style={{ color: A.blue }} onClick={() => setOpened(true)}>{copy.t("ai.v2.sales.showAll", { count: rows.length })}</button> : null}
    </>
  );
}

function Step({ testId, title, children }: { testId: string; title: string; children: ReactNode }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-2.5" data-testid={testId}>
      <p className="font-medium" style={{ color: A.label }}>{title}</p>
      {children}
    </div>
  );
}

// A shipment waiting to be posted, as its page reads it: what leaves which
// warehouse. Posting takes the goods out of stock, so it asks once more.
function ShipmentStep({ id, number, copy, place, onDone, onStale, initial = null }: {
  id: string; number: string; copy: PartCopy; place: (warehouseId: string, location: string) => string;
  onDone: () => void; onStale: () => void; initial?: Shipment | null;
}) {
  const [shipment, setShipment] = useState<Shipment | null>(initial);
  const base = `/api/sales/shipments/${encodeURIComponent(id)}`;
  useEffect(() => {
    let alive = true;
    apiJson<Shipment>(`${base}/workbench`).then((next) => { if (alive) setShipment(next); }, () => undefined);
    return () => { alive = false; };
  }, [base]);
  const unitOf = (sku?: string | null) => shipment?.lines.find((line) => line.sku === sku)?.unit || (shipment?.lines.length === 1 ? shipment.lines[0].unit : null);
  return (
    <Step testId="ai-v2-sales-post-step" title={copy.t("ai.v2.sales.toPost", { shipment: number })}>
      {shipment ? <Rows copy={copy} rows={shipment.allocations.map((row) => ({ key: row.id, sku: row.sku || shipment.lines[0]?.sku || "—", where: place(row.warehouseId, row.location), quantity: quantityWithUnit(row.quantity, unitOf(row.sku), copy.language) }))} /> : null}
      {shipment?.availableActions.canPost ? (
        <TwoStepAction label={copy.t("ai.v2.sales.post")} testId="ai-v2-sales-post" note={copy.t("ai.v2.sales.postNote")} previewUrl={`${base}/post-preview`} runUrl={`${base}/post`} payload={() => ({ expectedShipmentVersion: shipment.shipment.version })} issueText={(code) => outboundCodeText(code, copy.language)} onDone={() => { toast.success(copy.t("ai.v2.sales.posted", { shipment: number })); onDone(); }} onStale={onStale} />
      ) : shipment ? <p className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.sales.postElsewhere")}</p> : null}
    </Step>
  );
}

// The steps that bring the order to its customer, each with the user's own
// click and checked again by the server: confirm the draft, reserve every open
// line from the stock this user may use, put what is reserved on one shipment,
// and post it. The order is read again after each. Changing, holding and
// cancelling stay on its page.
export default function SalesOrderActionsCard({ orderRef, onNavigate, initial = null, initialShipment = null }: {
  orderRef: PartRef;
  onNavigate?: Navigate;
  // The order and its shipment to start with (tests render the card so).
  initial?: Order | null;
  initialShipment?: Shipment | null;
}) {
  const copy = usePartCopy();
  const warehouse = useWarehouseNames();
  const [data, setData] = useState<Order | null>(initial);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const base = `/api/sales/orders/${encodeURIComponent(orderRef.id)}`;
  const load = useCallback(() => {
    setFailed(false);
    void apiJson<Order>(`${base}/workbench`).then((next) => { if (alive.current) setData(next); }, () => { if (alive.current) setFailed(true); });
  }, [base]);
  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);
  // After a step: the order here, and on its page when that is open beside.
  const reread = () => { load(); window.dispatchEvent(new Event(ORDER_CHANGED_EVENT)); };
  const done = (text: string) => { toast.success(text); reread(); };
  const confirmOrder = async () => {
    if (!data) return;
    setConfirming(true);
    setError("");
    try {
      await apiJson(`${base}/confirm`, { method: "POST", body: JSON.stringify({ expectedOrderVersion: data.order.version, idempotencyKey: createSecureClientMutationId("outbound") }) });
      done(copy.t("ai.v2.sales.confirmed", { order: orderRef.label }));
    } catch (cause) {
      if (alive.current) setError(outboundCodeText(cause instanceof ApiError ? cause.code : undefined, copy.language) || apiErrorText(cause, copy.language, ["The order was not confirmed. Try again.", "订单未确认，请重试。"]));
      if (cause instanceof ApiError && cause.status === 409) load();
    } finally {
      if (alive.current) setConfirming(false);
    }
  };

  const place = (warehouseId: string, location: string) => [warehouse(warehouseId), location].filter(Boolean).join(" / ");
  const lineOf = (id: string) => data?.lines.find((line) => line.id === id);
  const amountOf = (lineId: string, quantity: string) => quantityWithUnit(quantity, lineOf(lineId)?.unit, copy.language);
  const stage = data ? salesOrderStage(data.order) : null;
  const reserve = data?.order.workflowStatus === "confirmed" ? reserveAllPlan(data.lines, data.availability) : null;
  const ship = data?.availableActions.canCreateShipment ? shipAllPlan(data.lines, data.reservations) : [];
  const toPost = (data?.shipments || []).filter((row) => row.workflowStatus === "ready" && row.postingStatus === "unposted");
  const canReserve = Boolean(data?.availableActions.canReserve && reserve?.allocations.length);
  const payload = (rest: Record<string, unknown>) => () => ({ expectedOrderVersion: data?.order.version, ...rest });
  const issueText = (code?: string) => outboundCodeText(code, copy.language);
  const nothing = data && !data.availableActions.canConfirm && !canReserve && !ship.length && !toPost.length;
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.label }}>
        <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.sales.title")}</span>
        <RefChip value={orderRef} onNavigate={onNavigate} />
        {stage ? <StatusChip label={SALES_ORDER_STAGES[stage].label[copy.language === "en-US" ? 0 : 1]} tone={SALES_ORDER_STAGES[stage].tone} testId="ai-v2-sales-status" /> : null}
      </p>
      {data ? <p style={{ color: A.sub }}>{[data.order.customerName, data.order.promisedDate ? copy.t("ai.v2.sales.promised", { date: copy.day(data.order.promisedDate.slice(0, 10)) }) : ""].filter(Boolean).join(" · ")}</p> : null}
      {failed ? <div className="space-y-2"><Notice>{copy.t("ai.v2.sales.failed")}</Notice><RetryButton onClick={load} label={copy.t("finance.retry")} className="" /></div> : null}
      {!data && !failed ? <p role="status" style={{ color: A.sub }}>{copy.t("common.loading")}</p> : null}
      {data?.availableActions.canConfirm ? (
        <Step testId="ai-v2-sales-confirm-step" title={copy.t("ai.v2.sales.toConfirm")}>
          <Rows copy={copy} rows={data.lines.map((line) => ({ key: line.id, sku: line.sku, where: line.unitPrice ? formatLocaleAmount(Number(line.unitPrice), data.order.currency, copy.locale, { maximumFractionDigits: 4 }) : "", quantity: amountOf(line.id, line.orderedQuantity) }))} />
          <button type="button" data-testid="ai-v2-sales-confirm" className={`${listButtonClass.primary} disabled:opacity-60`} disabled={confirming} onClick={() => void confirmOrder()}>{copy.t("ai.v2.sales.confirm")}</button>
          {error ? <Notice>{error}</Notice> : null}
        </Step>
      ) : null}
      {canReserve && reserve ? (
        <Step testId="ai-v2-sales-reserve-step" title={copy.t("ai.v2.sales.toReserve")}>
          <Rows copy={copy} rows={reserve.allocations.map((row) => ({ key: `${row.salesOrderLineId}:${row.warehouseId}:${row.location}`, sku: lineOf(row.salesOrderLineId)?.sku || "—", where: place(row.warehouseId, row.location), quantity: amountOf(row.salesOrderLineId, row.quantity) }))} />
          <TwoStepAction label={copy.t("ai.v2.sales.reserve")} testId="ai-v2-sales-reserve" tone={ship.length || toPost.length ? "secondary" : "primary"} oneStep previewUrl={`${base}/reservations/preview`} runUrl={`${base}/reservations/reserve`} payload={payload({ allocations: reserve.allocations })} issueText={issueText} onDone={() => done(copy.t("ai.v2.sales.reserved"))} onStale={load} />
        </Step>
      ) : null}
      {reserve?.short.length ? (
        <p data-testid="ai-v2-sales-short" className="text-[12px]" style={{ color: A.sub }}>{reserve.short.map((row) => copy.t("ai.v2.sales.short", { sku: lineOf(row.salesOrderLineId)?.sku || "—", quantity: amountOf(row.salesOrderLineId, row.quantity) })).join(" · ")}</p>
      ) : null}
      {ship.length ? (
        <Step testId="ai-v2-sales-ship-step" title={copy.t("ai.v2.sales.toShip")}>
          <Rows copy={copy} rows={ship.flatMap((line) => line.allocations.map((row) => {
            const from = data?.reservations.find((entry) => entry.id === row.reservationId);
            return { key: row.reservationId, sku: lineOf(line.salesOrderLineId)?.sku || "—", where: from ? place(from.warehouseId, from.location) : "", quantity: amountOf(line.salesOrderLineId, row.quantity) };
          }))} />
          <TwoStepAction label={copy.t("ai.v2.sales.ship")} testId="ai-v2-sales-ship" oneStep previewUrl={`${base}/shipments/preview`} runUrl={`${base}/shipments`} payload={payload({ lines: ship })} issueText={issueText} onDone={() => done(copy.t("ai.v2.sales.shipped"))} onStale={load} />
        </Step>
      ) : null}
      {toPost.map((row) => <ShipmentStep key={row.id} id={row.id} number={row.shipmentNumber} copy={copy} place={place} onDone={reread} onStale={load} initial={initialShipment?.shipment.id === row.id ? initialShipment : null} />)}
      {nothing ? <p className="text-[12px]" style={{ color: A.sub }}>{copy.t(stage === "fully_fulfilled" ? "ai.v2.sales.doneShipped" : stage === "on_hold" ? "ai.v2.sales.doneOnHold" : reserve?.short.length ? "ai.v2.sales.doneNoStock" : "ai.v2.sales.done")}</p> : null}
    </div>
  );
}
