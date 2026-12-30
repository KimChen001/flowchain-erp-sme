import { useEffect, useMemo, useRef, useState } from "react";
import { Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ApiError, apiJson } from "../../../lib/api-client";
import { formatCurrencyAmount } from "../../../lib/format";
import { usePermissionSet } from "../../../lib/usePermissionSet";
import { useI18n } from "../../../i18n/I18n";
import { unitLabel } from "../../../i18n/unitLabels";
import { A, Field, Modal, inputStyle } from "../../../components/ui";
import { focusFirstInvalid } from "../../../components/ui/formLayout";
import { listButtonClass } from "../../../components/ui/listLayout";
import { procurementErrorCode, procurementErrorText } from "../../procurement/procurementErrors";
import { draftChanges, draftFields, draftLineAmount, draftLineErrors, draftTotal, returnedForChanges, type DraftFieldName, type DraftLineFields, type DraftOrderLine } from "../draftOrderForm";

// A draft order is corrected here instead of being cancelled and raised
// again: quantity, unit price, expected date, or a line taken off (decision
// OC8, docs/order-changes-history-reverse-design.md). The rules are in
// ../draftOrderForm.ts; the server checks them again. An order that came back
// from approval says why under the buttons.

type DraftOrder = { id: string; status: string; version: number; currency: string | null; totalAmount: string | null; sourceRequestId: string | null; lines: DraftOrderLine[]; approvalTimeline?: Array<{ action?: string; reason?: string | null; at?: string | null }>; restrictedFields?: string[] };

const COPY: Record<string, [string, string]> = {
  edit: ["Edit order", "修改订单"],
  title: ["Edit {po}", "修改 {po}"],
  quantity: ["Quantity ({unit})", "数量（{unit}）"], quantityPlain: ["Quantity", "数量"],
  unitPrice: ["Unit price", "单价"], date: ["Expected date", "预计到货日期"],
  amount: ["Amount", "金额"], total: ["Order total", "订单总额"],
  remove: ["Remove {line}", "移除 {line}"], removed: ["Will be removed", "将被移除"], undo: ["Undo", "撤销"],
  requestNote: ["The purchase request is not reopened. Raise a new one if you still need this item.", "采购申请不会重新打开；如仍需要该物料，请新建申请。"],
  quantityWrong: ["Enter a number above 0.", "请输入大于 0 的数字。"], dateWrong: ["Choose a date.", "请选择日期。"],
  cancel: ["Cancel", "取消"], save: ["Save changes", "保存修改"], saving: ["Saving…", "正在保存…"],
  unchanged: ["Nothing has changed yet.", "尚未修改任何内容。"],
  saved: ["Saved the changes to {po}", "已保存对 {po} 的修改"],
  failed: ["The order could not be changed", "订单修改失败"],
  changed: ["This purchase order was changed elsewhere, so nothing was saved. It has been reloaded; check it and try again.", "该采购订单已在别处被更改，本次修改未保存。页面已重新加载，请核对后重试。"],
  returned: ["Returned for changes:", "退回修改："],
};
const STALE_CODES = new Set(["SYNC_VERSION_CONFLICT", "PURCHASE_ORDER_NOT_DRAFT", "PURCHASE_ORDER_LINE_NOT_FOUND"]);

export function PurchaseOrderDraftEdit({ poId, number, status, version, onChanged }: { poId: string; number: string; status: string; version?: number; onChanged: () => void }) {
  const { language } = useI18n();
  const tr = (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), COPY[key][language === "en-US" ? 0 : 1]);
  const permissions = usePermissionSet();
  const draft = status === "draft";
  const [current, setCurrent] = useState<DraftOrder | null>(null);
  // The order as it was when the dialog opened: a refresh behind the dialog
  // must not lend these fields a version they were not typed against.
  const [opened, setOpened] = useState<DraftOrder | null>(null);
  const [fields, setFields] = useState<Record<string, DraftLineFields> | null>(null);
  const [checked, setChecked] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!draft) { setCurrent(null); setFields(null); return; }
    let alive = true;
    apiJson<DraftOrder>(`/api/procurement/orders/${encodeURIComponent(poId)}`).then((row) => { if (alive) setCurrent(row); }).catch(() => { if (alive) setCurrent(null); });
    return () => { alive = false; };
  }, [draft, poId, version]);
  const returned = useMemo(() => returnedForChanges(current?.approvalTimeline), [current]);
  const order = (fields && opened) || current;
  if (!draft || !order || order.status !== "draft") return null;

  const pricesHidden = Boolean(order.restrictedFields?.includes("amounts"));
  const canEdit = Boolean(permissions?.has("procurement.purchase_order.revise")) && order.lines.length > 0;
  const money = (value: string | null) => formatCurrencyAmount(value, order.currency || undefined);
  const lineName = (line: DraftOrderLine) => [line.sku, line.itemName].filter(Boolean).join(" · ");
  const open = () => { setOpened(order); setFields(Object.fromEntries(order.lines.map((line) => [line.id, draftFields(line)]))); setChecked(false); setMessage(""); };
  const close = () => { if (!busy) setFields(null); };
  const change = (id: string, patch: Partial<DraftLineFields>) => { setMessage(""); setFields((all) => all && { ...all, [id]: { ...all[id], ...patch } }); };
  const errorsOf = (line: DraftOrderLine) => (checked && fields ? draftLineErrors(line, fields[line.id], pricesHidden) : []);
  const kept = fields ? order.lines.filter((line) => !fields[line.id].removed) : [];

  const save = async () => {
    if (!fields || busy) return;
    if (order.lines.some((line) => draftLineErrors(line, fields[line.id], pricesHidden).length)) { setChecked(true); focusFirstInvalid(form.current); return; }
    const lines = draftChanges(order.lines, fields, pricesHidden);
    if (!lines.length) { setMessage(tr("unchanged")); return; }
    setBusy(true);
    try {
      await apiJson(`/api/procurement/orders/${encodeURIComponent(poId)}`, { method: "PATCH", body: JSON.stringify({ expectedVersion: order.version, lines }) });
      toast.success(tr("saved", { po: number }));
      setFields(null);
      onChanged();
    } catch (error) {
      if (error instanceof ApiError && STALE_CODES.has(error.code || "")) {
        toast.error(tr("changed"));
        setFields(null);
        onChanged();
      } else {
        toast.error(tr("failed"), { description: <span title={procurementErrorCode(error)}>{procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"])}</span> });
      }
    } finally {
      setBusy(false);
    }
  };

  const total = fields ? draftTotal(order.lines, fields) : null;
  return (
    <>
      {canEdit && <button type="button" data-testid="po-edit-draft" onClick={open} className={`${listButtonClass.secondary} disabled:opacity-50`}>{tr("edit")}</button>}
      {returned && <p className="order-last basis-full text-xs text-amber-800" data-testid="po-returned-reason"><span className="font-semibold">{tr("returned")}</span> {returned.reason}</p>}
      {fields && (
        <Modal
          open
          form={!busy}
          onClose={close}
          title={tr("title", { po: number })}
          width={680}
          footer={<>
            {message && <p className="mr-auto text-xs" style={{ color: A.sub }} role="status" data-testid="po-edit-message">{message}</p>}
            <button type="button" onClick={close} disabled={busy} className={listButtonClass.outline}>{tr("cancel")}</button>
            <button type="button" onClick={() => void save()} disabled={busy} data-testid="po-edit-save" className={listButtonClass.primary}>{tr(busy ? "saving" : "save")}</button>
          </>}
        >
          <div ref={form} data-testid="po-edit-form">
            {order.lines.map((line, index) => {
              const now = fields[line.id];
              const wrong = errorsOf(line);
              const error = (name: DraftFieldName) => (wrong.includes(name) ? tr(name === "promisedDate" ? "dateWrong" : "quantityWrong") : null);
              return (
                <fieldset key={line.id} className="py-4 first:pt-0" style={index ? { borderTop: `1px solid ${A.border}` } : undefined} data-testid={`po-edit-line-${line.id}`}>
                  <div className="flex items-start gap-3">
                    <legend className={`text-[13px] font-semibold leading-5 ${now.removed ? "text-slate-400 line-through" : ""}`}>{lineName(line)}</legend>
                    <div className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums" style={{ color: A.sub }}>
                      {now.removed ? <>
                        <span>{tr("removed")}</span>
                        <button type="button" onClick={() => change(line.id, { removed: false })} className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-medium text-blue-600 hover:bg-blue-50 max-sm:h-9"><Undo2 size={13} />{tr("undo")}</button>
                      </> : <>
                        {!pricesHidden && <span aria-label={tr("amount")} data-testid={`po-edit-amount-${line.id}`}>{money(draftLineAmount(line, now))}</span>}
                        {/* An order keeps at least one line; ending it is Cancel PO. */}
                        {kept.length > 1 && <button type="button" aria-label={tr("remove", { line: lineName(line) })} title={tr("remove", { line: lineName(line) })} onClick={() => change(line.id, { removed: true })} className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 max-sm:h-9 max-sm:w-9"><Trash2 size={15} /></button>}
                      </>}
                    </div>
                  </div>
                  {!now.removed && (
                    <div className={`mt-2 grid grid-cols-1 gap-3 ${pricesHidden ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
                      <Field label={line.unit ? tr("quantity", { unit: unitLabel(line.unit, language) }) : tr("quantityPlain")} error={error("quantity")}>
                        <input inputMode="decimal" value={now.quantity} onChange={(event) => change(line.id, { quantity: event.target.value })} style={inputStyle} data-testid={`po-edit-quantity-${line.id}`} />
                      </Field>
                      {!pricesHidden && <Field label={`${tr("unitPrice")}${order.currency ? ` (${order.currency})` : ""}`} error={error("unitPrice")}>
                        <input inputMode="decimal" value={now.unitPrice} onChange={(event) => change(line.id, { unitPrice: event.target.value })} style={inputStyle} data-testid={`po-edit-price-${line.id}`} />
                      </Field>}
                      <Field label={tr("date")} error={error("promisedDate")}>
                        <input type="date" value={now.promisedDate} onChange={(event) => change(line.id, { promisedDate: event.target.value })} style={inputStyle} data-testid={`po-edit-date-${line.id}`} />
                      </Field>
                    </div>
                  )}
                </fieldset>
              );
            })}
            {order.sourceRequestId && kept.length < order.lines.length && <p className="pb-3 text-xs" style={{ color: A.sub }} data-testid="po-edit-request-note">{tr("requestNote")}</p>}
            {!pricesHidden && (
              <div className="flex items-baseline justify-between pt-4 text-[13px] font-semibold tabular-nums" style={{ borderTop: `1px solid ${A.border}` }} data-testid="po-edit-total">
                <span>{tr("total")}</span>
                <span>{total !== null && total !== order.totalAmount ? <><span className="mr-2 font-normal" style={{ color: A.sub }}>{money(order.totalAmount)} →</span>{money(total)}</> : money(total)}</span>
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
