import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { lowestQuotedTotal, rfqQuotedLine } from "../../../../../shared/rfq-line-markers.mjs";
import { A, useConfirm } from "../../../../components/ui";
import { fieldControlStyle, fieldLabelClass, fieldLabelStyle } from "../../../../components/ui/formLayout";
import { RetryButton, listButtonClass } from "../../../../components/ui/listLayout";
import { ApiError } from "../../../../lib/api-client";
import { Notice } from "../../../finance/FinanceControls";
import { RfqPurchaseOrderAction } from "../../../procurement/RfqPurchaseOrderAction";
import { procurementApi } from "../../../procurement/procurementApi";
import { procurementErrorText } from "../../../procurement/procurementErrors";
import type { RfqAwardDecision, RfqComparisonResponse, RfqSupplierComparison } from "../../../procurement/procurementTypes";
import { rfqMoney } from "../../../procurement/rfqFormat";
import { RFQ_CHANGED_EVENT } from "../../../purchasing/orderChanged";
import { paymentTermsLabel, quantityWithUnit } from "../../../sales/salesOrderFacts";
import { RfqInvitationsPart } from "./RfqInvitationsPart";
import { RefChip, usePartCopy, type Navigate } from "./partKit";
import type { PartRef, RfqInvitation, RfqStepCode } from "./types";

type Rfq = { comparison: RfqSupplierComparison; award: RfqAwardDecision | null; orders: PartRef[] };

// The RFQ as its comparison page reads it, with the order a closed one made.
async function readRfq(id: string): Promise<Rfq> {
  const [comparison, award] = await Promise.all([procurementApi.getRfqSupplierComparison(id), procurementApi.getRfqAwardDecision(id)]);
  const record = award && comparison.rfqStatus === "closed" ? await procurementApi.getRfqDocument(id) : null;
  return { comparison, award, orders: record?.linkedPo ? [{ type: "purchase_order", id: record.linkedPo, label: record.poNumber || record.linkedPo }] : [] };
}

// What the server accepts for an award (rfq-award-decision-service.mjs).
const canBeChosen = (response: RfqComparisonResponse) => response.comparisonEligibility === "eligible" && Boolean(response.latestRevision?.quotedAmount && response.latestRevision.currency);
const NOT_COMPLETE = new Set(["not_ready", "incomplete_coverage", "authority_missing"]);
const nameOf = (response?: RfqComparisonResponse) => response?.supplierName || response?.supplierId || "";
// The day the whole quote is delivered: its last line's.
const deliveryOf = ({ latestRevision }: RfqComparisonResponse) => [latestRevision?.deliveryDate, ...(latestRevision?.lines || []).map((line) => line.deliveryDate)].filter(Boolean).map((day) => String(day).slice(0, 10)).sort().at(-1);

// The quotes side by side, for the user to choose one with a reason, and then
// the purchase order from it. Each is the user's own click, checked again by
// the server; nothing here is chosen for them. Prices per line, history and
// supplier records stay on the comparison page.
export default function RfqActionsCard({ rfqRef, steps, invitation, onNavigate, initial = null }: {
  rfqRef: PartRef;
  steps: RfqStepCode[];
  invitation: RfqInvitation | null;
  onNavigate?: Navigate;
  // The RFQ to start with (tests render the card so).
  initial?: Rfq | null;
}) {
  const copy = usePartCopy();
  const group = useId();
  const confirmDialog = useConfirm();
  const [data, setData] = useState<Rfq | null>(initial);
  const [failed, setFailed] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [inviting, setInviting] = useState(false);
  const alive = useRef(true);
  const load = useCallback(() => {
    setFailed(false);
    void readRfq(rfqRef.id).then((next) => { if (alive.current) setData(next); }, () => { if (alive.current) setFailed(true); });
  }, [rfqRef.id]);
  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);
  const changedElsewhere = () => window.dispatchEvent(new Event(RFQ_CHANGED_EVENT));

  const comparison = data?.comparison;
  const award = data?.award || null;
  const responses = comparison?.responses || [];
  const quotes = responses.filter(canBeChosen);
  const chosen = quotes.find((response) => response.supplierId === supplierId);
  const money = (value?: string | null, currency?: string | null) => rfqMoney(value, currency, copy.locale);
  const lowest = comparison ? lowestQuotedTotal(comparison) : null;
  const names = (rows: string[]) => rows.join(copy.language === "en-US" ? ", " : "、");
  const incomplete = responses.filter((response) => NOT_COMPLETE.has(response.comparisonEligibility)).map(nameOf);
  const waiting = (invitation?.suppliers || []).filter((supplier) => !responses.some((response) => response.supplierId === supplier.id));
  const choosing = Boolean(comparison?.rfqStatus === "collecting_quotes" && !award && quotes.length && steps.includes("award"));
  const ordering = Boolean(award && comparison?.rfqStatus === "collecting_quotes");
  // One line quoted: its quantity and unit price say more than the total.
  const onlyLine = comparison?.lines.length === 1 ? comparison.lines[0] : null;
  const facts = (response: RfqComparisonResponse) => {
    const line = onlyLine ? rfqQuotedLine(response, onlyLine.rfqLineId) : null;
    const delivery = deliveryOf(response);
    return [
      line?.unitPrice ? copy.t("ai.v2.rfq.unitPrice", { quantity: quantityWithUnit(line.quantity || "", line.unit || onlyLine?.unit, copy.language), price: money(line.unitPrice, response.latestRevision?.currency) }) : "",
      delivery ? copy.t("ai.v2.rfq.delivery", { date: copy.day(delivery) }) : "",
      response.latestRevision?.paymentTerms ? paymentTermsLabel(response.latestRevision.paymentTerms, copy.language) : "",
    ].filter(Boolean).join(" · ");
  };

  const record = async () => {
    const revision = chosen?.latestRevision;
    if (!chosen || !revision || !reason.trim()) return;
    const confirmed = await confirmDialog.confirm({
      title: copy.t("ai.v2.rfq.confirmTitle"),
      description: copy.t("ai.v2.rfq.confirmText", { supplier: nameOf(chosen), amount: money(revision.quotedAmount, revision.currency) }),
      confirmLabel: copy.t("ai.v2.rfq.award"),
      cancelLabel: copy.t("ai.v2.rfq.back"),
    });
    if (!confirmed) return;
    setBusy(true);
    setError("");
    try {
      const result = await procurementApi.createRfqAwardDecision(rfqRef.id, {
        supplierId: chosen.supplierId,
        quotationId: chosen.quotationId,
        quotationRevisionId: revision.revisionId,
        expectedQuotationRevisionNumber: revision.revisionNumber,
        decisionReason: reason.trim(),
        idempotencyKey: globalThis.crypto.randomUUID(),
      });
      if (alive.current) setData((now) => now && { ...now, award: result });
      changedElsewhere();
    } catch (cause) {
      if (!alive.current) return;
      // Awarded or quoted again meanwhile: show it as it now is.
      const changed = cause instanceof ApiError && cause.status === 409;
      setError(changed ? copy.t("ai.v2.rfq.changed") : procurementErrorText(cause, copy.language, ["The award decision could not be recorded.", "授标决定无法记录。"]));
      if (changed) load();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.label }}>
        <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.rfq.title")}</span>
        <RefChip value={rfqRef} onNavigate={onNavigate} />
      </p>
      {comparison?.rfqTitle ? <p style={{ color: A.sub }}>{comparison.rfqTitle}</p> : null}
      {failed ? <div className="space-y-2"><Notice>{copy.t("ai.v2.rfq.failed")}</Notice><RetryButton onClick={load} label={copy.t("finance.retry")} className="" /></div> : null}
      {!data && !failed ? <p role="status" style={{ color: A.sub }}>{copy.t("common.loading")}</p> : null}

      {choosing ? (
        <fieldset className="space-y-2" data-testid="ai-v2-rfq-quotes">
          <legend className="sr-only">{copy.t("ai.v2.rfq.choose")}</legend>
          {quotes.map((response) => (
            <label key={response.supplierId} data-testid="ai-v2-rfq-quote" data-business-id={response.supplierId} className={`flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 ${supplierId === response.supplierId ? "border-blue-500 bg-blue-50" : "border-slate-200"}`}>
              <input className="mt-0.5" type="radio" name={group} value={response.supplierId} checked={supplierId === response.supplierId} onChange={() => setSupplierId(response.supplierId)} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] font-medium" style={{ color: A.label }}>
                  <span>{nameOf(response)}</span>
                  <span className="tabular-nums">{money(response.latestRevision?.quotedAmount, response.latestRevision?.currency)}</span>
                </span>
                <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-[12px]" style={{ color: A.sub }}>
                  <span>{facts(response)}</span>
                  {lowest?.supplierIds.includes(response.supplierId) ? <span data-testid="ai-v2-rfq-lowest">{copy.t("ai.v2.rfq.lowest")}</span> : null}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {choosing && comparison && comparison.lines.length > 1 ? <Link className="inline-flex min-h-9 items-center text-[12px] font-medium underline" style={{ color: A.sub }} to={`/app/procurement/rfq/${encodeURIComponent(rfqRef.id)}/comparison`}>{copy.t("ai.v2.rfq.byLine")}</Link> : null}
      {!award && incomplete.length ? <p className="text-[12px]" style={{ color: A.sub }} data-testid="ai-v2-rfq-incomplete">{copy.t("ai.v2.rfq.incomplete", { names: names(incomplete) })}</p> : null}
      {!award && invitation && waiting.length ? (
        <>
          <p className="flex flex-wrap items-baseline gap-x-2 text-[12px]" style={{ color: A.sub }} data-testid="ai-v2-rfq-waiting">
            <span>{copy.t("ai.v2.rfq.waiting", { names: names(waiting.map((supplier) => supplier.name)) })}</span>
            <button type="button" data-testid="ai-v2-rfq-invite" aria-expanded={inviting} className="min-h-9 font-medium underline" onClick={() => setInviting((now) => !now)}>{copy.t("ai.v2.rfq.invite")}</button>
          </p>
          {inviting ? <RfqInvitationsPart bare props={{ ref: rfqRef, ...invitation, suppliers: waiting }} /> : null}
        </>
      ) : null}
      {choosing && chosen ? (
        <div className="space-y-2">
          {lowest && !lowest.supplierIds.includes(chosen.supplierId) ? <p className="text-[12px]" style={{ color: A.sub }} data-testid="ai-v2-rfq-not-lowest">{copy.t("ai.v2.rfq.notLowest", { names: names(lowest.supplierIds.map((id) => nameOf(responses.find((response) => response.supplierId === id)) || id)), amount: money(lowest.amount, lowest.currency) })}</p> : null}
          <label className={fieldLabelClass} style={fieldLabelStyle}>{copy.t("ai.v2.rfq.reason")}<textarea data-testid="ai-v2-rfq-reason" rows={2} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} className="font-normal" style={fieldControlStyle} placeholder={copy.t("ai.v2.rfq.reasonHint")} /></label>
          <button type="button" data-testid="ai-v2-rfq-award" disabled={busy || !reason.trim()} onClick={() => void record()} className={`${listButtonClass.primary} disabled:cursor-not-allowed disabled:opacity-60`}>{copy.t("ai.v2.rfq.award")}</button>
          {error ? <Notice>{error}</Notice> : null}
        </div>
      ) : null}
      {confirmDialog.element}

      {award ? (
        <div className="space-y-1 rounded-xl bg-slate-50 p-3" data-testid="ai-v2-rfq-awarded">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3 font-medium" style={{ color: A.label }}>
            <span>{copy.t("ai.v2.rfq.awarded", { supplier: nameOf(responses.find((response) => response.supplierId === award.supplierId)) || award.supplierId })}</span>
            <span className="tabular-nums">{money(award.quotedAmount, award.currency)}</span>
          </p>
          <p className="whitespace-pre-wrap break-words text-[12px]" style={{ color: A.sub }}>{award.decisionReason}</p>
        </div>
      ) : null}
      {ordering && steps.includes("order") ? (
        <RfqPurchaseOrderAction rfqId={rfqRef.id} rfqNumber={rfqRef.label} status={comparison?.rfqStatus} awarded canCreate onCreated={(orders) => {
          setData((now) => now && { ...now, comparison: { ...now.comparison, rfqStatus: "closed" }, orders: orders.map((order) => ({ type: "purchase_order", id: order.id, label: order.number || order.id })) });
          changedElsewhere();
        }} />
      ) : null}
      {ordering && !steps.includes("order") ? <p className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.rfq.orderElsewhere")}</p> : null}
      {award && data?.orders.length ? (
        <p className="flex flex-wrap items-center gap-1.5" data-testid="ai-v2-rfq-orders">
          <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.rfq.order")}</span>
          {data.orders.map((order) => <RefChip key={order.id} value={order} onNavigate={onNavigate} />)}
        </p>
      ) : null}
      {data && !choosing && !award ? <p className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.invoice.done")}</p> : null}
    </div>
  );
}
