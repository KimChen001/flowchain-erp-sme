import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, RefreshCw, Save, Send } from "lucide-react";
import { A, Card, Modal } from "../../components/ui";
import { fieldControlStyle, fieldLabelClass, fieldLabelStyle } from "../../components/ui/formLayout";
import { listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef } from "../../components/ui/listLayout";
import { tableBodyTextClass, tableScrollClass, tdClass, thClass } from "../../components/ui/workbenchTable";
import { ApiError } from "../../lib/api-client";
import { procurementApi } from "./procurementApi";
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

const lineInputClass = "h-9 w-32 rounded-lg border px-2 tabular-nums max-sm:w-full";
const DECIMAL_PATTERN = /^\d+(?:\.\d{1,4})?$/;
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

function commandError(error: unknown, tr: (zh: string, en: string) => string) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "RFQ_RESPONSE_VERSION_CONFLICT":
        return tr("报价已被其他操作更新，请重新加载最新版本后再继续。", "The quotation was updated elsewhere. Reload the latest revision before continuing.");
      case "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD":
        return tr("这次保存与之前的一次保存冲突，请重新加载后再保存。", "This save conflicts with an earlier one. Reload and save again.");
      case "COMMAND_EXECUTION_IN_PROGRESS":
        return tr("相同的保存请求仍在处理中，请稍候后重试。", "The same save request is still processing. Try again shortly.");
      case "RFQ_RESPONSE_CONCURRENCY_CONFLICT":
      case "RFQ_RESPONSE_AGGREGATE_EXISTS":
      case "RFQ_RESPONSE_REVISION_AUTHORITY_MISSING":
        return tr("报价数据已发生变化，请重新加载最新版本后再继续。", "The quotation data changed. Reload the latest revision before continuing.");
      case "RFQ_RESPONSE_WORKFLOW_CONFLICT":
      case "RFQ_PARTICIPATION_WORKFLOW_CONFLICT":
        return tr("当前询价单或供应商参与状态不允许记录响应，请重新加载。", "The RFQ or supplier participation status does not allow a response. Reload the record.");
      case "RFQ_RESPONSE_SUBMITTED_INCOMPLETE":
        return tr("提交报价必须覆盖全部询价单行项目。", "A submitted quotation must cover every RFQ line item.");
      case "RFQ_RESPONSE_DECIMAL_INVALID":
        return tr("数量或单价格式无效，请输入非负且最多四位小数的数值。", "A quantity or unit price is invalid. Enter a nonnegative value with no more than four decimal places.");
      case "SUPPLIER_NOT_FOUND":
      case "RFQ_NOT_FOUND":
        return tr("当前工作区中找不到该询价单或供应商。", "The RFQ or supplier is unavailable in the current workspace.");
      default:
        if (error.status === 401) return tr("登录状态已失效，请重新登录后再试。", "Your session expired. Sign in and try again.");
        if (error.status === 403) return tr("当前用户没有执行此项报价操作的权限。", "You do not have permission to perform this quotation action.");
        if (error.status === 404) return tr("当前工作区中找不到该询价单或供应商。", "The RFQ or supplier is unavailable in the current workspace.");
        if (error.status >= 500) return tr("报价服务暂时不可用，请稍后重试。", "The quotation service is temporarily unavailable. Try again later.");
        if (error.status === 422) return tr("报价输入未通过服务校验，请检查字段后再试。", "The quotation input failed validation. Review the fields and try again.");
        return tr("报价操作未完成，请检查后重试。", "The quotation action did not complete. Review the input and try again.");
    }
  }
  return error instanceof TypeError ? tr("无法连接到报价服务，请检查网络后重试。", "The quotation service could not be reached. Check your connection and try again.") : tr("报价操作未完成，请检查后重试。", "The quotation action did not complete. Review the input and try again.");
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
  // A line named by its position on the RFQ; its id stays in the tooltip.
  const linePosition = (lineId: string) => record.lines.findIndex((line) => line.id === lineId) + 1;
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
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // The item's earlier PO prices in the quotation currency and the RFQ line's
  // unit, beside each price being entered. Never fills a price.
  const historyKeyOf = (line: ProcurementRfqDocument["lines"][number]) => priceHistoryKey({ itemId: line.itemId, unit: line.unit, currency: /^[A-Za-z]{3}$/.test(currency.trim()) ? currency : "" });
  const priceHistory = usePriceHistory(open ? record.lines.map(historyKeyOf) : []);
  const attemptRef = useRef<Attempt | null>(null);
  const submittingRef = useRef(false);
  // The error sits at the end of the form: bring it into view when it appears.
  const errorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);

  const updateLine = (lineId: string, field: keyof RfqResponseLineInput, value: string) => {
    setLines((current) => current.map((line) => line.rfqLineId === lineId ? { ...line, [field]: value } : line));
    setError(null);
  };

  const validate = (requestedMode: "draft" | "submitted") => {
    if (!participant) return tr("请选择一个有效的询价单供应商参与记录。", "Select a valid RFQ supplier participation record.");
    if (!["open", "collecting_quotes"].includes(record.status || "")) return tr("当前询价单状态不允许录入新的供应商响应。", "The current RFQ status does not allow new supplier responses.");
    const quoted = lines.filter(isQuoted);
    const unpriced = lines.filter((line) => !isQuoted(line)).map((line) => linePosition(line.rfqLineId));
    if (lines.length === 1 && !quoted.length) return tr("请填写单价。", "Enter the unit price.");
    if (!quoted.length) return tr("请至少为一行填写单价。", "Enter a unit price for at least one line.");
    if (!/^[A-Za-z]{3}$/.test(currency.trim())) return tr("币种必须是三位 ISO 4217 代码。", "Currency must be a three-letter ISO 4217 code.");
    for (const line of quoted) {
      const position = linePosition(line.rfqLineId);
      if (!isPositive(line.quantity)) return tr(`第 ${position} 行的报价数量必须是正数，最多四位小数。`, `Quoted quantity on line ${position} must be positive with no more than four decimal places.`);
      if (!isNonNegative(line.unitPrice)) return tr(`第 ${position} 行的单价必须是非负数，最多四位小数。`, `Unit price on line ${position} must be zero or more with no more than four decimal places.`);
      if (line.deliveryDate && !/^\d{4}-\d{2}-\d{2}$/.test(line.deliveryDate)) return tr(`第 ${position} 行的交期格式无效。`, `Delivery date on line ${position} is invalid.`);
    }
    if (requestedMode === "submitted" && unpriced.length) return tr(`第 ${unpriced.join("、")} 行还没有单价。请补上，或先保存草稿。`, `No unit price on line ${unpriced.join(", ")} yet. Enter it, or save a draft.`);
    return null;
  };

  const submit = async (requestedMode: "draft" | "submitted") => {
    if (submittingRef.current) return;
    const validation = validate(requestedMode);
    if (validation) { setError(validation); return; }
    if (!participant) return;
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
    setError(null);
    try {
      mode === "append"
        ? await procurementApi.appendRfqSupplierResponseRevision(record.id, participant.supplierId, payload)
        : await procurementApi.recordRfqSupplierResponse(record.id, payload);
      attemptRef.current = null;
      onClose();
      await onSuccess();
    } catch (reason) {
      setError(commandError(reason, tr));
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
  const headers = [tr("物料", "Item"), tr("需求数量", "Requested"), tr("单价", "Unit price"), tr("报价数量", "Quoted quantity"), tr("交期", "Delivery date")];
  return (
    <Modal open={open} onClose={submitting ? () => undefined : onClose} title={title} subtitle={`${participant?.supplierName || participant?.supplierId || "—"} · ${record.number || record.id}`} width={900} footer={(
      <>
        <button type="button" className={`${listButtonClass.secondary} disabled:opacity-60`} disabled={submitting} onClick={onClose}>{tr("取消", "Cancel")}</button>
        <button type="button" data-testid="rfq-response-save-draft" className={`${listButtonClass.secondary} disabled:cursor-not-allowed disabled:opacity-60`} disabled={submitting || !canSubmit} onClick={() => void submit("draft")}><Save size={13} />{tr("保存草稿", "Save draft")}</button>
        <button type="button" data-testid="rfq-response-submit" className={`${listButtonClass.primary} disabled:cursor-not-allowed`} disabled={submitting || !canSubmit} onClick={() => void submit("submitted")}><Send size={13} />{submitting ? tr("保存中…", "Saving…") : tr("提交报价", "Submit quote")}</button>
      </>
    )}>
      <div className="space-y-5" data-testid="rfq-supplier-response-editor">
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
                return <tr className={`${listRowClass} align-top`} style={listRowStyle(index, record.lines.length)} data-testid={`rfq-response-editor-line-${line.id}`} key={line.id}>
                  <td className={tdClass}><div className="font-medium">{several ? `${index + 1}. ` : ""}{line.sku || line.itemName || line.itemId || "—"}</div>{line.sku && line.itemName ? <div className="mt-0.5 font-normal" style={{ color: A.sub }}>{line.itemName}</div> : null}</td>
                  <td className="whitespace-nowrap px-4 py-3 tabular-nums">{rfqQuantity(line.quantity, locale)} {unitLabel(line.unit, language, Number(line.quantity))}</td>
                  <td className={tdClass}><input aria-label={`${tr("单价", "Unit price")} ${lineName}`} className={lineInputClass} inputMode="decimal" value={editable.unitPrice} onChange={(event) => updateLine(line.id, "unitPrice", event.target.value)} placeholder="0.00" />{historyKeyOf(line) && <div className="max-w-[260px]"><PriceHistoryFacts compact supplierId={participant?.supplierId} history={priceHistory.histories.get(historyKeyOf(line))} state={priceHistory.state} testId={`rfq-response-price-history-${line.id}`} /></div>}</td>
                  <td className={tdClass}><input aria-label={`${tr("报价数量", "Quoted quantity")} ${lineName}`} className={lineInputClass} inputMode="decimal" value={editable.quantity} onChange={(event) => updateLine(line.id, "quantity", event.target.value)} placeholder="0" /><div><PrefillSourceChip entry={linePrefill[line.id]?.quantity} current={editable.quantity} testId={`rfq-response-prefill-quantity-${line.id}`} /></div></td>
                  <td className={tdClass}><input aria-label={`${tr("行交期", "Line delivery date")} ${lineName}`} type="date" className={lineInputClass} value={editable.deliveryDate || ""} onChange={(event) => updateLine(line.id, "deliveryDate", event.target.value)} /><div><PrefillSourceChip entry={linePrefill[line.id]?.deliveryDate} current={editable.deliveryDate || ""} testId={`rfq-response-prefill-date-${line.id}`} /></div></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <div className="flex items-baseline justify-end gap-3 border-t border-slate-100 px-4 py-3 text-sm" data-testid="rfq-response-total"><span style={{ color: A.sub }}>{tr("合计", "Total")}</span><span className="font-semibold tabular-nums">{total ? rfqMoney(total, currency, locale) : "—"}</span></div>
        </Card>
        <div className={`grid gap-3 sm:grid-cols-2 ${overallDate ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
          <label className={fieldLabelClass} style={fieldLabelStyle}>{tr("币种", "Currency")}<input aria-label={tr("币种", "Currency")} className="uppercase" style={fieldControlStyle} maxLength={3} value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} /></label>
          <label className={fieldLabelClass} style={fieldLabelStyle}>{tr("付款条款", "Payment terms")}<input aria-label={tr("付款条款", "Payment terms")} style={fieldControlStyle} placeholder={tr("例如 NET30", "For example, NET30")} value={paymentTerms} onChange={(event) => setPaymentTerms(event.target.value)} /></label>
          <label className={fieldLabelClass} style={fieldLabelStyle}>{tr("报价有效期", "Quotation valid until")}<input aria-label={tr("报价有效期", "Quotation valid until")} type="date" style={fieldControlStyle} value={validUntil} onChange={(event) => setValidUntil(event.target.value)} /></label>
          {overallDate ? <label className={fieldLabelClass} style={fieldLabelStyle}>{tr("整体交付日期", "Overall delivery date")}<input aria-label={tr("整体交付日期", "Overall delivery date")} type="date" style={fieldControlStyle} value={deliveryDate} onChange={(event) => setDeliveryDate(event.target.value)} /></label> : null}
        </div>
        {error && <div ref={errorRef} role="alert" className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800" data-testid="rfq-response-error"><div className="flex items-start gap-2"><AlertTriangle size={15} className="mt-0.5" />{error}</div>{/重新加载|reload/i.test(error) && <button type="button" className="inline-flex items-center gap-2 font-semibold text-red-800" onClick={async () => { await onReload(); onClose(); }}><RefreshCw size={14} />{tr("重新加载", "Reload")}</button>}</div>}
      </div>
    </Modal>
  );
}
