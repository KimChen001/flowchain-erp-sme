import { useMemo, useRef, useState } from "react";
import { Plus, Trash2, Undo2 } from "lucide-react";
import { A, Field, Modal, inputStyle } from "../../components/ui";
import { focusFirstInvalid } from "../../components/ui/formLayout";
import { listButtonClass } from "../../components/ui/listLayout";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";
import { formatLocaleAmount } from "../../lib/format";
import { startedLines, typed, type OrderChangeStart } from "../purchasing/draftOrderForm";
import { ItemPicker } from "./ItemPicker";
import { LastPriceNote, useFilledPrices } from "./lastPrices";
import { changeRequest, lineAmount, lineProblems, newLineProblems, nothingLeftToShip, orderFields, orderTotal, refusalText, releasedByChange, type LineFields, type LineProblem, type NewLine, type OrderLine } from "./orderChange";
import { quantityWithUnit } from "./salesOrderFacts";

// "Change order" on a confirmed sales order: quantities, prices of what is not
// invoiced, new and removed lines, the promised date, and why. It applies when
// it is saved. The rules are in ./orderChange.ts and the server checks them
// again (server/domain/sales-order-revision.mjs).

const PROBLEMS: Record<LineProblem, [string, string]> = {
  item: ["Choose an item.", "请选择物料。"],
  quantity: ["Enter a number above 0.", "请输入大于 0 的数字。"],
  unitPrice: ["Enter a price; 0 for a free item.", "请输入单价，赠品填 0。"],
  belowShipped: ["At least {n}: that much has shipped.", "不能少于已发货的 {n}。"],
};

// start and keyFor are the assistant's (OrderChangeWindow): what the dialog
// opens with, and the save's idempotency key.
export function SalesOrderChangePanel({ order: opened, lines: openedLines, start, keyFor, errorText, onClose, onSaved, onStale }: {
  order: { id: string; orderNumber: string; version: number; customerId?: string | null; currency: string; promisedDate?: string | null };
  lines: OrderLine[];
  start?: OrderChangeStart;
  keyFor?: (version: number) => string;
  errorText: (error: unknown) => string;
  onClose: () => void;
  // The version of the order it was saved against.
  onSaved: (version: number) => void;
  // The order changed elsewhere: the page reads it again and says so.
  onStale: (error: unknown) => void;
}) {
  const { language, locale } = useI18n();
  const english = language === "en-US";
  const say = (en: string, zh: string) => (english ? en : zh);
  // The order as it was when the dialog opened: what is typed is typed
  // against this version, and saved against it.
  const [{ order, lines }] = useState({ order: opened, lines: openedLines });
  const promisedNow = String(order.promisedDate || "").slice(0, 10);
  const [fields, setFields] = useState(() => {
    const now = orderFields(lines, promisedNow);
    return { lines: startedLines(now.lines, start), added: (start?.added || []).map((line, index): NewLine => ({ key: `new-${index + 1}`, ...line })), promisedDate: start?.promisedDate || now.promisedDate };
  });
  const [reason, setReason] = useState(start?.reason || "");
  const [checked, setChecked] = useState(false);
  const [message, setMessage] = useState("");
  // What the server refused, under the line it names or at the end.
  const [refused, setRefused] = useState<{ line: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [ownKey, setOwnKey] = useState(() => createSecureClientMutationId("outbound"));
  const intentKey = keyFor ? keyFor(order.version) : ownKey;
  const form = useRef<HTMLDivElement>(null);
  const count = useRef(start?.added.length || 0);
  const chosenItems = useMemo(() => fields.added.flatMap((line) => (line.item ? [line.item] : [])), [fields.added]);

  const touch = () => { setMessage(""); setRefused(null); setOwnKey(createSecureClientMutationId("outbound")); };
  const change = (id: string, patch: Partial<LineFields>) => { touch(); setFields((all) => ({ ...all, lines: { ...all.lines, [id]: { ...all.lines[id], ...patch } } })); };
  const changeNew = (key: string, patch: Partial<NewLine>) => { touch(); setFields((all) => ({ ...all, added: all.added.map((line) => (line.key === key ? { ...line, ...patch } : line)) })); };
  // A new line's price, from this customer's last one (lastPrices.tsx).
  const lastPriceOf = useFilledPrices({
    customerId: order.customerId || "",
    currency: order.currency,
    lines: fields.added.map((line) => ({ key: line.key, itemId: line.item?.id || "", unitPrice: line.unitPrice })),
    onFill: (prices) => { touch(); setFields((all) => ({ ...all, added: all.added.map((line) => (line.key in prices ? { ...line, unitPrice: prices[line.key] } : line)) })); },
  });
  const addLine = () => { touch(); count.current += 1; const key = `new-${count.current}`; setFields((all) => ({ ...all, added: [...all.added, { key, item: null, quantity: "", unitPrice: "" }] })); };
  const close = () => { if (!busy) onClose(); };

  const money = (value: string | null) => (value === null ? "—" : formatLocaleAmount(Number(value), order.currency, locale, { maximumFractionDigits: 4 }));
  const quantityLabel = (unit?: string | null) => (unit ? say(`Quantity (${unitLabel(unit, language)})`, `数量（${unitLabel(unit, language)}）`) : say("Quantity", "数量"));
  const priceLabel = `${say("Unit price", "单价")} (${order.currency})`;
  const kept = lines.filter((line) => !fields.lines[line.id].removed).length + fields.added.length;
  const request = changeRequest(lines, fields, promisedNow);
  const totalNow = orderTotal(lines, orderFields(lines, promisedNow)), total = orderTotal(lines, fields);
  const problem = (list: LineProblem[], shipped = "") => (names: LineProblem[]) => { const name = names.find((entry) => list.includes(entry)); return name ? say(...PROBLEMS[name]).replace("{n}", shipped) : null; };

  async function save() {
    if (busy) return;
    if (!request) { setMessage(say("Nothing has changed yet.", "尚未修改任何内容。")); return; }
    if (!reason.trim() || lines.some((line) => lineProblems(line, fields.lines[line.id]).length) || fields.added.some((line) => newLineProblems(line).length)) {
      setChecked(true);
      focusFirstInvalid(form.current);
      return;
    }
    setBusy(true);
    try {
      await apiJson(`/api/sales/orders/${encodeURIComponent(order.id)}/changes`, { method: "POST", body: JSON.stringify({ expectedOrderVersion: order.version, reason: reason.trim(), ...request, idempotencyKey: intentKey }) });
      onSaved(order.version);
    } catch (cause) {
      const known = cause instanceof ApiError ? refusalText(cause, "", english) : null;
      if (cause instanceof ApiError && cause.status === 409 && !known) { onStale(cause); return; }
      // The server names the line it refused ("lines.2.unitPrice").
      const [list, index] = String((cause instanceof ApiError && cause.details[0]?.field) || "").split(".");
      const line = list === "lines" ? request.lines[Number(index)]?.salesOrderLineId : list === "addedLines" ? fields.added[Number(index)]?.key : "";
      setRefused({ line: line || "", text: known || errorText(cause) });
      setBusy(false);
    }
  }

  const refusal = (key: string) => (refused?.line === key ? <p className="mt-2 text-xs text-red-700" role="alert" data-testid="so-change-refused">{refused.text}</p> : null);
  const iconButton = "-my-1 flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 max-sm:h-9 max-sm:w-9";
  const removeLabel = (name: string) => say(`Remove ${name}`, `移除 ${name}`);
  return (
    <Modal
      open
      form={!busy}
      onClose={close}
      title={say(`Change ${order.orderNumber}`, `修改 ${order.orderNumber}`)}
      width={680}
      footer={<div className="flex w-full flex-wrap items-center justify-end gap-2">
        {(message || (request && nothingLeftToShip(lines, fields))) && <p className="min-w-0 basis-full text-xs sm:flex-1 sm:basis-0" style={{ color: A.sub }} role="status" data-testid="so-change-message">{message || say("Nothing is left to ship, so the order closes.", "没有剩余待发货数量，保存后订单将关闭。")}</p>}
        <button type="button" onClick={close} disabled={busy} className={`${listButtonClass.outline} shrink-0`}>{say("Cancel", "取消")}</button>
        <button type="button" onClick={() => void save()} disabled={busy} data-testid="so-change-save" className={`${listButtonClass.primary} shrink-0 whitespace-nowrap`}>{busy ? say("Saving…", "正在保存…") : say("Save change", "保存修改")}</button>
      </div>}
    >
      <div ref={form} data-testid="so-change-form">
        {lines.map((line, index) => {
          const now = fields.lines[line.id], name = [line.sku, line.itemName].filter(Boolean).join(" · ");
          const shipped = Number(line.fulfilledQuantity) > 0, released = releasedByChange(line, now);
          const error = problem(checked ? lineProblems(line, now) : [], typed(line.fulfilledQuantity));
          return (
            <fieldset key={line.id} className="py-4 first:pt-0" style={index ? { borderTop: `1px solid ${A.border}` } : undefined} data-testid={`so-change-line-${line.sku}`}>
              <div className="flex items-start gap-3">
                <legend className={`text-[13px] font-semibold leading-5 ${now.removed ? "text-slate-400 line-through" : ""}`}>{name}</legend>
                <div className="ml-auto flex shrink-0 items-center gap-2 text-xs leading-5 tabular-nums" style={{ color: A.sub }}>
                  {now.removed ? <>
                    <span>{say("Will be removed", "将被移除")}</span>
                    <button type="button" onClick={() => change(line.id, { removed: false })} className="-my-1 inline-flex h-7 items-center gap-1 rounded-md px-2 font-medium text-blue-600 hover:bg-blue-50 max-sm:h-9"><Undo2 size={13} />{say("Undo", "撤销")}</button>
                  </> : <>
                    {shipped && <span>{say(`${typed(line.fulfilledQuantity)} shipped`, `已发货 ${typed(line.fulfilledQuantity)}`)}</span>}
                    <span aria-label={say("Amount", "金额")}>{money(lineAmount(now))}</span>
                    {!shipped && kept > 1 && <button type="button" aria-label={removeLabel(name)} title={removeLabel(name)} onClick={() => change(line.id, { removed: true })} className={iconButton}><Trash2 size={15} /></button>}
                  </>}
                </div>
              </div>
              {!now.removed && (
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label={quantityLabel(line.unit)} error={error(["quantity", "belowShipped"])}>
                    <input inputMode="decimal" value={now.quantity} onChange={(event) => change(line.id, { quantity: event.target.value })} style={inputStyle} data-testid={`so-change-quantity-${line.sku}`} />
                  </Field>
                  <Field label={priceLabel} error={error(["unitPrice"])}>
                    <input inputMode="decimal" value={now.unitPrice} onChange={(event) => change(line.id, { unitPrice: event.target.value })} style={inputStyle} data-testid={`so-change-price-${line.sku}`} />
                  </Field>
                </div>
              )}
              {released && <p className="mt-2 text-xs" style={{ color: A.sub }} data-testid="so-change-released">{say(`Releases ${quantityWithUnit(released, line.unit, language)} of reserved stock.`, `将释放预留库存 ${quantityWithUnit(released, line.unit, language)}。`)}</p>}
              {refusal(line.id)}
            </fieldset>
          );
        })}
        {fields.added.map((line) => {
          const error = problem(checked ? newLineProblems(line) : []), name = line.item?.sku || say("New line", "新增行");
          return (
            <fieldset key={line.key} className="py-4" style={{ borderTop: `1px solid ${A.border}` }} data-testid="so-change-new-line">
              <div className="flex items-start gap-3">
                <legend className="text-[13px] font-semibold leading-5">{say("New line", "新增行")}</legend>
                <div className="ml-auto flex shrink-0 items-center gap-2 text-xs leading-5 tabular-nums" style={{ color: A.sub }}>
                  {lineAmount(line) !== null && <span aria-label={say("Amount", "金额")}>{money(lineAmount(line))}</span>}
                  <button type="button" aria-label={removeLabel(name)} title={removeLabel(name)} onClick={() => { touch(); setFields((all) => ({ ...all, added: all.added.filter((entry) => entry.key !== line.key) })); }} className={iconButton}><Trash2 size={15} /></button>
                </div>
              </div>
              <div className="mt-2">
                <ItemPicker value={line.item?.id || ""} known={chosenItems} onChange={(item) => changeNew(line.key, { item })} label={say("Item", "物料")} ariaLabel={say("Item", "物料")} error={error(["item"]) || undefined} testId="so-change-item" />
              </div>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={quantityLabel(line.item?.unit)} error={error(["quantity"])}>
                  <input inputMode="decimal" value={line.quantity} onChange={(event) => changeNew(line.key, { quantity: event.target.value })} style={inputStyle} data-testid="so-change-new-quantity" />
                </Field>
                <Field label={priceLabel} error={error(["unitPrice"])}>
                  <input inputMode="decimal" value={line.unitPrice} onChange={(event) => changeNew(line.key, { unitPrice: event.target.value })} style={inputStyle} data-testid="so-change-new-price" />
                </Field>
              </div>
              {line.item && <p className="mt-2 text-xs empty:hidden"><LastPriceNote last={lastPriceOf(line.item.id)} currency={order.currency} testId="so-change-last-price" /></p>}
              {refusal(line.key)}
            </fieldset>
          );
        })}
        <div className="pb-4"><button type="button" onClick={addLine} data-testid="so-change-add" className="-ml-2 inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-600 hover:bg-blue-50 max-sm:h-9"><Plus size={14} />{say("Add a line", "新增一行")}</button></div>
        <div className="grid grid-cols-1 gap-3 pt-4 sm:grid-cols-2" style={{ borderTop: `1px solid ${A.border}` }}>
          <Field label={say("Promised date", "承诺交期")}>
            <input type="date" value={fields.promisedDate} onChange={(event) => { touch(); setFields((all) => ({ ...all, promisedDate: event.target.value })); }} style={inputStyle} data-testid="so-change-date" />
          </Field>
          <Field label={say("Why is it changed?", "修改原因")} required error={checked && !reason.trim() ? say("Say why the order changes.", "请填写修改原因。") : null}>
            <input value={reason} maxLength={500} placeholder={say("For example: the customer asked for less", "例如：客户要求减少数量")} onChange={(event) => { touch(); setReason(event.target.value); }} style={inputStyle} data-testid="so-change-reason" />
          </Field>
        </div>
        <div className="mt-4 flex items-baseline justify-between text-[13px] font-semibold tabular-nums" data-testid="so-change-total">
          <span>{say("Order total", "订单总额")}</span>
          <span>{total !== totalNow && totalNow !== null ? <><span className="mr-2 font-normal" style={{ color: A.sub }}>{money(totalNow)} →</span>{money(total)}</> : money(total)}</span>
        </div>
        {refusal("")}
      </div>
    </Modal>
  );
}
