import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Save, Send } from "lucide-react";
import { A, Card, Field, Modal } from "../../components/ui";
import { fieldControlStyle, focusFirstInvalid } from "../../components/ui/formLayout";
import { listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef } from "../../components/ui/listLayout";
import { tableBodyTextClass, tableScrollClass, tdClass, thClass } from "../../components/ui/workbenchTable";
import { ApiError } from "../../lib/api-client";
import { procurementApi } from "./procurementApi";
import { procurementErrorText } from "./procurementErrors";
import { RFQ_QUOTE_CODES } from "./rfqRefusals";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { useWorkspaceCurrency } from "../../lib/useWorkspaceCurrency";
import { PrefillSourceChip } from "../../components/prefill/PrefillSource";
import { buildSuggestionTrail, type PrefillEntry } from "../../lib/prefill";
import { PriceHistoryFacts, priceHistoryKey, usePriceHistory } from "./PriceHistoryFacts";
import { rfqMoney, rfqQuantity } from "./rfqFormat";
import type {
  ProcurementRfqDocument,
  ProcurementRfqParticipant,
  ProcurementRfqQuotation,
  RfqResponseLineInput,
  RfqSupplierResponseCommandInput,
} from "./procurementTypes";

type EditorMode = "initial" | "append";
type Attempt = { payloadHash: string; idempotencyKey: string };

const lineInputClass = "h-9 w-32 rounded-lg border px-2 tabular-nums aria-[invalid=true]:border-red-400 max-sm:w-full";
// What the server can record: 14 digits before the point, four after.
const DECIMAL_PATTERN = /^0*\d{1,14}(?:\.\d{1,4})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
function isPositive(value: string) {
  if (!DECIMAL_PATTERN.test(value)) return false;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, "0")) > 0n;
}

function isNonNegative(value: string) {
  if (!DECIMAL_PATTERN.test(value)) return false;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, "0")) >= 0n;
}

// A line is part of the quote once it has a unit price.
const isQuoted = (line: RfqResponseLineInput) => line.unitPrice.trim() !== "";

// The total as the server will record it: each line's amount rounded to four
// decimals (rfq-supplier-response-command-service.mjs lineAmount). "" until
// every price typed so far can be counted.
function quoteTotal(lines: RfqResponseLineInput[]) {
  const quoted = lines.filter(isQuoted);
  if (!quoted.length || !quoted.every((line) => isPositive(line.quantity) && isNonNegative(line.unitPrice))) return "";
  const units = (value: string) => { const [whole, fraction = ""] = value.split("."); return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, "0")); };
  const total = quoted.reduce((sum, line) => sum + (units(line.quantity) * units(line.unitPrice) + 5_000n) / 10_000n, 0n);
  return `${total / 10_000n}.${String(total % 10_000n).padStart(4, "0")}`;
}

function dateInput(value?: string | null) {
  if (!value) return "";
  return value.length >= 10 ? value.slice(0, 10) : value;
}

function latestQuotation(record: ProcurementRfqDocument, supplierId: string) {
  return record.quotations.find((quotation) => quotation.supplierId === supplierId) || null;
}

// A first response starts from the RFQ: each line's requested quantity and
// required date, labelled as such (docs/ai-prefill-autocomplete-design.md, J5).
// Prices are never prefilled. A revision starts from the previous revision.
type LinePrefill = Record<string, { quantity?: PrefillEntry; deliveryDate?: PrefillEntry }>;
function rfqLinePrefill(record: ProcurementRfqDocument, quotation: ProcurementRfqQuotation | null): LinePrefill {
  if (quotation?.latestRevision) return {};
  return Object.fromEntries(record.lines.map((line) => {
    const quantity = line.quantity === null || line.quantity === undefined || !Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0 ? "" : String(line.quantity);
    const deliveryDate = dateInput(line.requiredDate);
    return [line.id, {
      ...(quantity ? { quantity: { source: "record" as const, ref: "rfq:quantity", value: quantity } } : {}),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) ? { deliveryDate: { source: "record" as const, ref: "rfq:required_date", value: deliveryDate } } : {}),
    }];
  }));
}

function initialLines(record: ProcurementRfqDocument, quotation: ProcurementRfqQuotation | null, prefill: LinePrefill): RfqResponseLineInput[] {
  const previous = new Map((quotation?.latestRevision?.lines || []).map((line) => [line.rfqLineId || "", line]));
  return record.lines.map((line) => {
    const prior = previous.get(line.id);
    return {
      rfqLineId: line.id,
      quantity: prior?.quantity ?? prefill[line.id]?.quantity?.value ?? "",
      unitPrice: prior?.unitPrice ?? "",
      deliveryDate: dateInput(prior?.deliveryDate) || prefill[line.id]?.deliveryDate?.value || "",
    };
  });
}

export function RfqSupplierResponseDialog({
  open,
  record,
  participant,
  mode,
  canCreate,
  canRevise,
  onClose,
  onReload,
  onSuccess,
}: {
  open: boolean;
  record: ProcurementRfqDocument;
  participant: ProcurementRfqParticipant | null;
  mode: EditorMode;
  canCreate: boolean;
  canRevise: boolean;
  onClose: () => void;
  onReload: () => Promise<void>;
  onSuccess: () => Promise<void>;
}) {
  const { language, locale } = useI18n();
  const tr = (zh: string, en: string) => language === "en-US" ? en : zh;
  const quotation = useMemo(
    () => participant ? latestQuotation(record, participant.supplierId) : null,
    [participant, record],
  );
  const [currency, setCurrency] = useState(quotation?.latestRevision?.currency || record.currency || "");
  const workspace = useWorkspaceCurrency();
  // Only when neither the revision nor the RFQ carries a currency, prefill the workspace currency.
  useEffect(() => {
    if (workspace.currency) setCurrency((current) => current || workspace.currency);
  }, [workspace.currency]);
  const [paymentTerms, setPaymentTerms] = useState(quotation?.latestRevision?.paymentTerms || "");
  const [validUntil, setValidUntil] = useState(dateInput(quotation?.latestRevision?.validity));
  const [deliveryDate, setDeliveryDate] = useState(dateInput(quotation?.latestRevision?.deliveryDate));
  const [linePrefill] = useState<LinePrefill>(() => rfqLinePrefill(record, quotation));
  const [lines, setLines] = useState<RfqResponseLineInput[]>(() => initialLines(record, quotation, linePrefill));
  // What is wrong with a field, by its name, and why the save as a whole failed.
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{ text: string; reload: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // The item's earlier PO prices in the quotation currency and the RFQ line's
  // unit, beside each price being entered. Never fills a price.
  const historyKeyOf = (line: ProcurementRfqDocument["lines"][number]) => priceHistoryKey({ itemId: line.itemId, unit: line.unit, currency: /^[A-Za-z]{3}$/.test(currency.trim()) ? currency : "" });
  const priceHistory = usePriceHistory(open ? record.lines.map(historyKeyOf) : []);
  const attemptRef = useRef<Attempt | null>(null);
  const submittingRef = useRef(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  // Why a save failed sits at the end of the form: bring it into view.
  const failureRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (failure) failureRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [failure]);

  // A field's message goes as the field is changed.
  const settle = (field: string) => {
    setProblems(({ [field]: _gone, ...rest }) => rest);
    setFailure(null);
  };
  const updateLine = (lineId: string, field: keyof RfqResponseLineInput, value: string) => {
    setLines((current) => current.map((line) => line.rfqLineId === lineId ? { ...line, [field]: value } : line));
    settle(`${lineId}.${field}`);
  };

  // The server's own rules, said under the field they are about.
  const validate = (requestedMode: "draft" | "submitted") => {
    const found: Record<string, string> = {};
    const quoted = lines.filter(isQuoted);
    const noPrice = !quoted.length ? (lines.length === 1 || requestedMode === "submitted" ? tr("请填写单价。", "Enter the unit price.") : tr("请至少为一行填写单价。", "Enter a unit price for at least one line."))
      : tr("请填写单价，或先保存草稿。", "Enter the unit price, or save a draft.");
    const missing = requestedMode === "submitted" ? lines.filter((line) => !isQuoted(line)) : quoted.length ? [] : lines.slice(0, 1);
    for (const line of missing) found[`${line.rfqLineId}.unitPrice`] = noPrice;
    for (const line of quoted) {
      if (!isPositive(line.quantity)) found[`${line.rfqLineId}.quantity`] = tr("请输入大于 0 的数量，最多四位小数。", "Enter a quantity above 0, with at most four decimal places.");
      if (!isNonNegative(line.unitPrice)) found[`${line.rfqLineId}.unitPrice`] = tr("请输入 0 或以上的单价，最多四位小数。", "Enter a price of 0 or more, with at most four decimal places.");
      if (line.deliveryDate && !DATE_PATTERN.test(line.deliveryDate)) found[`${line.rfqLineId}.deliveryDate`] = tr("请检查该日期。", "Check this date.");
    }
    if (!/^[A-Za-z]{3}$/.test(currency.trim())) found.currency = tr("请输入三位币种代码，例如 USD。", "Enter a three-letter currency, such as USD.");
    if (validUntil && !DATE_PATTERN.test(validUntil)) found.validUntil = tr("请检查该日期。", "Check this date.");
    if (deliveryDate && !DATE_PATTERN.test(deliveryDate)) found.deliveryDate = tr("请检查该日期。", "Check this date.");
    return found;
  };

  const submit = async (requestedMode: "draft" | "submitted") => {
    if (submittingRef.current || !participant) return;
    const found = validate(requestedMode);
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length) { focusFirstInvalid(editorRef.current); return; }
    const payloadWithoutKey = {
      supplierId: participant.supplierId,
      expectedVersion: mode === "append" ? quotation?.latestRevision?.revisionNumber || quotation?.revisionNumber || 0 : 0,
      submissionMode: requestedMode,
      currency: currency.trim().toUpperCase(),
      validUntil: validUntil || null,
      deliveryDate: deliveryDate || null,
      paymentTerms: paymentTerms.trim() || null,
      lines: lines.filter(isQuoted).map((line) => ({ ...line, deliveryDate: line.deliveryDate || null })),
    } satisfies Omit<RfqSupplierResponseCommandInput, "idempotencyKey">;
    const payloadHash = JSON.stringify(payloadWithoutKey);
    const attempt = attemptRef.current?.payloadHash === payloadHash
      ? attemptRef.current
      : { payloadHash, idempotencyKey: globalThis.crypto.randomUUID() };
    attemptRef.current = attempt;
    // Which prefilled values were kept: codes only, outside the hashed payload.
    const position = new Map(record.lines.map((line, index) => [line.id, index + 1]));
    const suggestionTrail = buildSuggestionTrail({
      origin: "form",
      prefills: Object.fromEntries(Object.entries(linePrefill).flatMap(([lineId, entries]) => Object.entries(entries).map(([field, entry]) => [`line${position.get(lineId)}.${field}`, entry as PrefillEntry])).slice(0, 40)),
      values: Object.fromEntries(lines.flatMap((line) => [[`line${position.get(line.rfqLineId)}.quantity`, isQuoted(line) ? line.quantity : ""], [`line${position.get(line.rfqLineId)}.deliveryDate`, isQuoted(line) ? line.deliveryDate || "" : ""]])),
    });
    const payload: RfqSupplierResponseCommandInput = { ...payloadWithoutKey, idempotencyKey: attempt.idempotencyKey, ...(suggestionTrail ? { suggestionTrail } : {}) };
    submittingRef.current = true;
    setSubmitting(true);
    try {
      mode === "append"
        ? await procurementApi.appendRfqSupplierResponseRevision(record.id, participant.supplierId, payload)
        : await procurementApi.recordRfqSupplierResponse(record.id, payload);
      attemptRef.current = null;
      onClose();
      await onSuccess();
    } catch (reason) {
      const text = procurementErrorText(reason, language, ["The quote was not saved. Try again.", "报价未保存，请重试。"], RFQ_QUOTE_CODES);
      const refused = reason instanceof ApiError ? reason : null;
      if (refused?.code === "RFQ_RESPONSE_CURRENCY_INVALID") {
        setProblems({ currency: text });
        focusFirstInvalid(editorRef.current);
      } else setFailure({ text, reload: refused?.status === 409 && refused.code !== "COMMAND_EXECUTION_IN_PROGRESS" });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const revision = quotation?.latestRevision?.revisionNumber || quotation?.revisionNumber || 0;
  const title = mode === "append" ? tr("新增报价修订", "Add quote revision") : tr("录入报价", "Record quote");
  const canSubmit = mode === "append" ? canRevise : canCreate;
  // One line needs no number, and its own date is the quote's.
  const several = record.lines.length > 1;
  const overallDate = several || Boolean(dateInput(quotation?.latestRevision?.deliveryDate));
  const total = quoteTotal(lines);
  // A line's field, wired to the message under it.
  const cell = (lineId: string, name: keyof RfqResponseLineInput) => {
    const problem = problems[`${lineId}.${name}`], id = `rfq-response-${lineId}-${name}-problem`;
    return {
      wire: problem ? { "aria-invalid": true, "aria-describedby": id } : {},
      note: problem ? <p id={id} className="mt-1 max-w-[220px] text-xs text-red-600">{problem}</p> : null,
    };
  };
  const headers = [tr("物料", "Item"), tr("需求数量", "Requested"), tr("单价", "Unit price"), tr("报价数量", "Quoted quantity"), tr("交期", "Delivery date")];
  return (
    <Modal open={open} onClose={submitting ? () => undefined : onClose} title={title} subtitle={`${participant?.supplierName || participant?.supplierId || "—"} · ${record.number || record.id}`} width={900} footer={(
      <>
        <button type="button" className={`${listButtonClass.secondary} disabled:opacity-60`} disabled={submitting} onClick={onClose}>{tr("取消", "Cancel")}</button>
        <button type="button" data-testid="rfq-response-save-draft" className={`${listButtonClass.secondary} disabled:cursor-not-allowed disabled:opacity-60`} disabled={submitting || !canSubmit} onClick={() => void submit("draft")}><Save size={13} />{tr("保存草稿", "Save draft")}</button>
        <button type="button" data-testid="rfq-response-submit" className={`${listButtonClass.primary} disabled:cursor-not-allowed`} disabled={submitting || !canSubmit} onClick={() => void submit("submitted")}><Send size={13} />{submitting ? tr("保存中…", "Saving…") : tr("提交报价", "Submit quote")}</button>
      </>
    )}>
      <div ref={editorRef} className="space-y-5" data-testid="rfq-supplier-response-editor">
        <p className="text-xs" style={{ color: A.sub }}>{!canSubmit
          ? tr("当前用户没有执行此项报价操作的权限。", "You do not have permission to perform this quotation action.")
          : mode === "append"
            ? tr(`保存后成为报价修订 ${revision + 1}，报价修订 ${revision} 保留不变。`, `This becomes quote revision ${revision + 1}; quote revision ${revision} stays as it is.`)
            : tr("草稿不算供应商已报价，提交后才算。", "A draft does not count as the supplier's quote until it is submitted.")}</p>
        <Card className="overflow-hidden" data-testid="rfq-response-line-editor">
          <div className={tableScrollClass} ref={listTableCardsRef}>
            <table className={`w-full text-left ${tableBodyTextClass}`}>
              <thead><tr style={listHeadRowStyle}>{headers.map((label) => <th className={thClass} style={{ color: A.gray1 }} key={label}>{label}</th>)}</tr></thead>
              <tbody>{record.lines.map((line, index) => {
                const editable = lines.find((item) => item.rfqLineId === line.id);
                if (!editable) return null;
                const lineName = tr(`第 ${index + 1} 行`, `line ${index + 1}`);
                const price = cell(line.id, "unitPrice"), quantity = cell(line.id, "quantity"), arrival = cell(line.id, "deliveryDate");
                return <tr className={`${listRowClass} align-top`} style={listRowStyle(index, record.lines.length)} data-testid={`rfq-response-editor-line-${line.id}`} key={line.id}>
                  <td className={tdClass}><div className="font-medium">{several ? `${index + 1}. ` : ""}{line.sku || line.itemName || line.itemId || "—"}</div>{line.sku && line.itemName ? <div className="mt-0.5 font-normal" style={{ color: A.sub }}>{line.itemName}</div> : null}</td>
                  <td className="whitespace-nowrap px-4 py-3 tabular-nums">{rfqQuantity(line.quantity, locale)} {unitLabel(line.unit, language, Number(line.quantity))}</td>
                  <td className={tdClass}><input aria-label={`${tr("单价", "Unit price")} ${lineName}`} className={lineInputClass} inputMode="decimal" value={editable.unitPrice} onChange={(event) => updateLine(line.id, "unitPrice", event.target.value)} placeholder="0.00" {...price.wire} />{price.note}{historyKeyOf(line) && <div className="max-w-[260px]"><PriceHistoryFacts supplierId={participant?.supplierId} history={priceHistory.histories.get(historyKeyOf(line))} state={priceHistory.state} testId={`rfq-response-price-history-${line.id}`} /></div>}</td>
                  <td className={tdClass}><input aria-label={`${tr("报价数量", "Quoted quantity")} ${lineName}`} className={lineInputClass} inputMode="decimal" value={editable.quantity} onChange={(event) => updateLine(line.id, "quantity", event.target.value)} placeholder="0" {...quantity.wire} />{quantity.note}<div><PrefillSourceChip entry={linePrefill[line.id]?.quantity} current={editable.quantity} testId={`rfq-response-prefill-quantity-${line.id}`} /></div></td>
                  <td className={tdClass}><input aria-label={`${tr("行交期", "Line delivery date")} ${lineName}`} type="date" className={lineInputClass} value={editable.deliveryDate || ""} onChange={(event) => updateLine(line.id, "deliveryDate", event.target.value)} {...arrival.wire} />{arrival.note}<div><PrefillSourceChip entry={linePrefill[line.id]?.deliveryDate} current={editable.deliveryDate || ""} testId={`rfq-response-prefill-date-${line.id}`} /></div></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <div className="flex items-baseline justify-end gap-3 border-t border-slate-100 px-4 py-3 text-sm" data-testid="rfq-response-total"><span style={{ color: A.sub }}>{tr("合计", "Total")}</span><span className="font-semibold tabular-nums">{total ? rfqMoney(total, currency, locale) : "—"}</span></div>
        </Card>
        <div className={`grid gap-3 sm:grid-cols-2 ${overallDate ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
          <Field label={tr("币种", "Currency")} error={problems.currency}><input className="uppercase" style={fieldControlStyle} maxLength={3} value={currency} onChange={(event) => { setCurrency(event.target.value.toUpperCase()); settle("currency"); }} /></Field>
          <Field label={tr("付款条款", "Payment terms")}><input style={fieldControlStyle} placeholder={tr("例如 NET30", "For example, NET30")} value={paymentTerms} onChange={(event) => setPaymentTerms(event.target.value)} /></Field>
          <Field label={tr("报价有效期", "Quotation valid until")} error={problems.validUntil}><input type="date" style={fieldControlStyle} value={validUntil} onChange={(event) => { setValidUntil(event.target.value); settle("validUntil"); }} /></Field>
          {overallDate ? <Field label={tr("整体交付日期", "Overall delivery date")} error={problems.deliveryDate}><input type="date" style={fieldControlStyle} value={deliveryDate} onChange={(event) => { setDeliveryDate(event.target.value); settle("deliveryDate"); }} /></Field> : null}
        </div>
        {failure && <div ref={failureRef} role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-rose-700" data-testid="rfq-response-error">{failure.text}{failure.reload && <button type="button" className={listButtonClass.secondary} onClick={async () => { await onReload(); onClose(); }}><RefreshCw size={13} />{tr("重新加载", "Reload")}</button>}</div>}
      </div>
    </Modal>
  );
}
