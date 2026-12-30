import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { lowestQuotedTotal, quoteExpired, rfqQuotedLine } from "../../../../../shared/rfq-line-markers.mjs";
import { rfqBetterPriceText, rfqStillValidText } from "../../../../../shared/rfq-supplier-messages.mjs";
import { A, useConfirm } from "../../../../components/ui";
import { fieldControlStyle, fieldLabelClass, fieldLabelStyle } from "../../../../components/ui/formLayout";
import { RetryButton, listButtonClass } from "../../../../components/ui/listLayout";
import { unitLabel } from "../../../../i18n/unitLabels";
import { ApiError } from "../../../../lib/api-client";
import { apiErrorText } from "../../../../lib/apiErrorText";
import { Notice } from "../../../finance/FinanceControls";
import { RfqPurchaseOrderAction } from "../../../procurement/RfqPurchaseOrderAction";
import { RfqSupplierMessageButton } from "../../../procurement/RfqSupplierMessageButton";
import { RfqSupplierResponseDialog } from "../../../procurement/RfqSupplierResponseDialog";
import { procurementApi } from "../../../procurement/procurementApi";
import { procurementErrorText } from "../../../procurement/procurementErrors";
import { RFQ_AWARD_CODES } from "../../../procurement/rfqRefusals";
import type { ProcurementRfqDocument, RfqAwardDecision, RfqComparisonResponse, RfqSupplierComparison } from "../../../procurement/procurementTypes";
import { betterPriceLines } from "../../../procurement/rfqBetterPrice";
import { quoteDeliveryDay, rfqMoney, rfqQuantity } from "../../../procurement/rfqFormat";
import { RFQ_CHANGED_EVENT } from "../../../purchasing/orderChanged";
import { paymentTermsLabel, quantityWithUnit } from "../../../sales/salesOrderFacts";
import { RfqInvitationsPart, requestNote } from "./RfqInvitationsPart";
import { RefChip, usePartCopy, type Navigate } from "./partKit";
import type { PartRef, RfqInvitation, RfqStepCode } from "./types";

type Rfq = { record: ProcurementRfqDocument; comparison: RfqSupplierComparison; award: RfqAwardDecision | null; orders: PartRef[] };

// The RFQ as its own page and its comparison page read it, with the order a
// closed one made.
async function readRfq(id: string): Promise<Rfq> {
  const [record, comparison, award] = await Promise.all([procurementApi.getRfqDocument(id), procurementApi.getRfqSupplierComparison(id), procurementApi.getRfqAwardDecision(id)]);
  return { record, comparison, award, orders: record.linkedPo ? [{ type: "purchase_order", id: record.linkedPo, label: record.poNumber || record.linkedPo }] : [] };
}

// What the server accepts for an award (rfq-award-decision-service.mjs).
const canBeChosen = (response: RfqComparisonResponse) => response.comparisonEligibility === "eligible" && Boolean(response.latestRevision?.quotedAmount && response.latestRevision.currency);
const LINES_SHOWN = 4;
const NOT_COMPLETE = new Set(["not_ready", "incomplete_coverage", "authority_missing"]);
const nameOf = (response?: RfqComparisonResponse) => response?.supplierName || response?.supplierId || "";

// The RFQ's next step for this user: open the draft, record what a supplier
// quoted, choose between the quotes with a reason, and make the purchase order.
// Each is the user's own click, checked again by the server; nothing here is
// chosen for them. `steps` are the ones their role may take, now or later; the
// RFQ as read says which comes next. Prices per line, history and supplier
// records stay on the comparison page.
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
  // Until the user says so: written out while there is no quote to look at.
  const [invitingNow, setInviting] = useState<boolean | null>(null);
  const [quoting, setQuoting] = useState("");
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
  const status = comparison?.rfqStatus;
  const asked = data?.record.suppliers.knownParticipants || [];
  const waiting = award || !["draft", "open", "collecting_quotes"].includes(status || "") ? [] : asked.filter((supplier) => !responses.some((response) => response.supplierId === supplier.supplierId) && !["declined", "withdrawn", "closed"].includes(supplier.status || ""));
  const toInvite = (invitation?.suppliers || []).filter((supplier) => waiting.some((row) => row.supplierId === supplier.id));
  const reminding = Boolean(invitation && toInvite.length) && toInvite.every((supplier) => requestNote({ ref: rfqRef, ...invitation! }, supplier, copy.language, copy).kind === "reminder");
  const opening = status === "draft" && !award && steps.includes("open");
  const recording = (status === "open" || status === "collecting_quotes") && steps.includes("quote");
  const inviting = invitingNow ?? (status !== "draft" && !responses.length);
  const expiredOn = (response: RfqComparisonResponse) => quoteExpired(response.latestRevision?.validUntil, copy.workspaceToday) ? copy.day(String(response.latestRevision?.validUntil).slice(0, 10)) : "";
  const comparing = Boolean(status === "collecting_quotes" && !award && quotes.length);
  const choosing = comparing && steps.includes("award");
  const ordering = Boolean(award && comparison?.rfqStatus === "collecting_quotes");
  // One line quoted: its quantity and unit price say more than the total.
  const onlyLine = comparison?.lines.length === 1 ? comparison.lines[0] : null;
  const facts = (response: RfqComparisonResponse) => {
    const line = onlyLine ? rfqQuotedLine(response, onlyLine.rfqLineId) : null;
    const delivery = quoteDeliveryDay(response.latestRevision);
    return [
      line?.unitPrice ? copy.t("ai.v2.rfq.unitPrice", { quantity: quantityWithUnit(line.quantity || "", line.unit || onlyLine?.unit, copy.language), price: money(line.unitPrice, response.latestRevision?.currency) }) : "",
      delivery ? copy.t("ai.v2.rfq.delivery", { date: copy.day(delivery) }) : "",
      response.latestRevision?.paymentTerms ? paymentTermsLabel(response.latestRevision.paymentTerms, copy.language) : "",
    ].filter(Boolean).join(" · ");
  };

  // What a note to the chosen supplier would say: a request for a better price,
  // or whether an expired quote still stands.
  const asking = comparison && chosen ? betterPriceLines({
    comparison, response: chosen, money,
    quantity: (value) => rfqQuantity(value, copy.locale), unit: (unit, count) => unitLabel(unit, copy.language, Number(count)),
  }) : [];

  const openRfq = async () => {
    const confirmed = await confirmDialog.confirm({
      title: copy.t("ai.v2.rfq.openTitle", { rfq: rfqRef.label }),
      description: copy.t("ai.v2.rfq.openText"),
      confirmLabel: copy.t("ai.v2.rfq.open"),
      cancelLabel: copy.t("ai.v2.rfq.back"),
    });
    if (!confirmed || !data) return;
    setBusy(true);
    setError("");
    try {
      const version = Number(data.record.version ?? 0);
      await procurementApi.transitionRfq(rfqRef.id, "open", { expectedVersion: version, idempotencyKey: `assistant.rfq.open:${rfqRef.id}:v${version}` });
      changedElsewhere();
    } catch (cause) {
      if (alive.current) setError(apiErrorText(cause, copy.language, ["The RFQ was not opened. Try again.", "询价单未开启，请重试。"]));
    } finally {
      if (alive.current) { setBusy(false); load(); }
    }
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
      setError(changed ? copy.t("ai.v2.rfq.changed") : procurementErrorText(cause, copy.language, ["The award was not recorded. Try again.", "授标未记录，请重试。"], RFQ_AWARD_CODES));
      if (changed) load();
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const quoteRow = (response: RfqComparisonResponse) => (
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] font-medium" style={{ color: A.label }}>
        <span>{nameOf(response)}</span>
        <span className="tabular-nums">{money(response.latestRevision?.quotedAmount, response.latestRevision?.currency)}</span>
      </span>
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-[12px]" style={{ color: A.sub }}>
        <span>{facts(response)}</span>
        {lowest?.supplierIds.includes(response.supplierId) ? <span data-testid="ai-v2-rfq-lowest">{copy.t("ai.v2.rfq.lowest")}</span> : null}
      </span>
      {expiredOn(response) ? <span className="block text-[12px]" style={{ color: A.danger }} data-testid="ai-v2-rfq-expired">{copy.t("ai.v2.rfq.expired", { date: expiredOn(response) })}</span> : null}
    </span>
  );

  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.label }}>
        <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.rfq.title")}</span>
        <RefChip value={rfqRef} onNavigate={onNavigate} />
      </p>
      {comparison?.rfqTitle ? <p style={{ color: A.sub }}>{comparison.rfqTitle}</p> : null}
      {failed ? <div className="space-y-2"><Notice>{copy.t("ai.v2.rfq.failed")}</Notice><RetryButton onClick={load} label={copy.t("finance.retry")} className="" /></div> : null}
      {!data && !failed ? <p role="status" style={{ color: A.sub }}>{copy.t("common.loading")}</p> : null}

      {opening ? (
        <div className="space-y-2 rounded-xl bg-slate-50 p-3" data-testid="ai-v2-rfq-open-step">
          <p className="font-medium" style={{ color: A.label }}>{copy.t("ai.v2.rfq.toOpen")}</p>
          <ul className="space-y-1">
            {data?.record.lines.slice(0, LINES_SHOWN).map((line) => (
              <li key={line.id || line.sku} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0" style={{ color: A.label }}>{[line.sku, line.itemName].filter(Boolean).join(" · ")}</span>
                <span className="tabular-nums" style={{ color: A.label }}>{quantityWithUnit(line.quantity, line.unit, copy.language)}</span>
              </li>
            ))}
            {data && data.record.lines.length > LINES_SHOWN ? <li className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.customerInvoice.more", { count: data.record.lines.length - LINES_SHOWN })}</li> : null}
          </ul>
          <button type="button" data-testid="ai-v2-rfq-open" disabled={busy} onClick={() => void openRfq()} className={`${listButtonClass.primary} disabled:opacity-60`}>{copy.t("ai.v2.rfq.open")}</button>
          {error ? <Notice>{error}</Notice> : null}
        </div>
      ) : null}

      {comparing && !choosing ? (
        <ul className="space-y-2" data-testid="ai-v2-rfq-quotes">
          {quotes.map((response) => <li key={response.supplierId} data-testid="ai-v2-rfq-quote" data-business-id={response.supplierId} className="flex rounded-lg border border-slate-200 p-2.5">{quoteRow(response)}</li>)}
          <li className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.rfq.awardElsewhere")}</li>
        </ul>
      ) : null}
      {choosing ? (
        <fieldset className="space-y-2" data-testid="ai-v2-rfq-quotes">
          <legend className="sr-only">{copy.t("ai.v2.rfq.choose")}</legend>
          {quotes.map((response) => (
            <label key={response.supplierId} data-testid="ai-v2-rfq-quote" data-business-id={response.supplierId} className={`flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 ${supplierId === response.supplierId ? "border-blue-500 bg-blue-50" : "border-slate-200"}`}>
              <input className="mt-0.5" type="radio" name={group} value={response.supplierId} checked={supplierId === response.supplierId} onChange={() => setSupplierId(response.supplierId)} />
              {quoteRow(response)}
            </label>
          ))}
        </fieldset>
      ) : null}
      {choosing && comparison && comparison.lines.length > 1 ? <Link className="inline-flex min-h-9 items-center text-[12px] font-medium hover:underline" style={{ color: A.blue }} to={`/app/procurement/rfq/${encodeURIComponent(rfqRef.id)}/comparison`}>{copy.t("ai.v2.rfq.byLine")}</Link> : null}
      {!award && incomplete.length ? <p className="text-[12px]" style={{ color: A.sub }} data-testid="ai-v2-rfq-incomplete">{copy.t("ai.v2.rfq.incomplete", { names: names(incomplete) })}</p> : null}
      {waiting.length ? (
        <div className="text-[12px]" style={{ color: A.sub }} data-testid="ai-v2-rfq-waiting">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span>{recording ? copy.t("ai.v2.rfq.waitingTitle") : copy.t("ai.v2.rfq.waiting", { names: names(waiting.map((supplier) => supplier.supplierName || supplier.supplierId)) })}</span>
            {toInvite.length ? <button type="button" data-testid="ai-v2-rfq-invite" aria-expanded={inviting} className="min-h-9 font-medium hover:underline" style={{ color: A.blue }} onClick={() => setInviting(!inviting)}>{copy.t(reminding ? "ai.v2.invite.reminderTitle" : "ai.v2.rfq.invite")}</button> : null}
          </p>
          {recording ? (
            <ul>
              {waiting.map((supplier) => (
                <li key={supplier.supplierId} className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-[13px]" style={{ color: A.label }}>{supplier.supplierName || supplier.supplierId}</span>
                  <button type="button" data-testid="ai-v2-rfq-quote-record" data-business-id={supplier.supplierId} className="min-h-9 font-medium hover:underline" style={{ color: A.blue }} onClick={() => setQuoting(supplier.supplierId)}>{copy.t("ai.v2.rfq.recordQuote")}</button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {invitation && toInvite.length && inviting ? <RfqInvitationsPart bare props={{ ref: rfqRef, ...invitation, suppliers: toInvite }} /> : null}
      {data && quoting ? (
        <RfqSupplierResponseDialog key={`${quoting}:${data.record.updatedAt || ""}`} open record={data.record} participant={asked.find((supplier) => supplier.supplierId === quoting) || null} mode="initial" canCreate canRevise={false}
          onClose={() => setQuoting("")}
          onReload={async () => { setQuoting(""); load(); }}
          onSuccess={async () => { setQuoting(""); load(); changedElsewhere(); }} />
      ) : null}
      {choosing && chosen ? (
        <div className="space-y-2">
          {expiredOn(chosen) ? <p className="text-[12px]" style={{ color: A.sub }} data-testid="ai-v2-rfq-expired-chosen">{copy.t("ai.v2.rfq.expiredChosen")}</p> : null}
          {lowest && !lowest.supplierIds.includes(chosen.supplierId) ? <p className="text-[12px]" style={{ color: A.sub }} data-testid="ai-v2-rfq-not-lowest">{copy.t("ai.v2.rfq.notLowest", { names: names(lowest.supplierIds.map((id) => nameOf(responses.find((response) => response.supplierId === id)) || id)), amount: money(lowest.amount, lowest.currency) })}</p> : null}
          <label className={fieldLabelClass} style={fieldLabelStyle}>{copy.t("ai.v2.rfq.reason")}<textarea data-testid="ai-v2-rfq-reason" rows={2} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} className="font-normal" style={fieldControlStyle} placeholder={copy.t("ai.v2.rfq.reasonHint")} /></label>
          <button type="button" data-testid="ai-v2-rfq-award" disabled={busy || !reason.trim()} onClick={() => void record()} className={`${listButtonClass.primary} disabled:cursor-not-allowed disabled:opacity-60`}>{copy.t("ai.v2.rfq.award")}</button>
          {asking.length && comparison && expiredOn(chosen) ? <RfqSupplierMessageButton key={`valid:${chosen.supplierId}`} label={copy.t("ai.v2.rfq.stillValid")} testId="ai-v2-rfq-still-valid"
            text={rfqStillValidText({ language: copy.language, supplierName: nameOf(chosen), rfqNumber: rfqRef.label, title: comparison.rfqTitle || "", validUntil: expiredOn(chosen), lines: asking })} /> : null}
          {asking.length && comparison ? <RfqSupplierMessageButton key={chosen.supplierId} label={copy.t("ai.v2.rfq.betterPrice")} testId="ai-v2-rfq-better-price"
            text={rfqBetterPriceText({ language: copy.language, supplierName: nameOf(chosen), rfqNumber: rfqRef.label, title: comparison.rfqTitle || "", lines: asking })} /> : null}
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
      {data && !comparing && !opening && !waiting.length && !award ? <p className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.invoice.done")}</p> : null}
    </div>
  );
}
