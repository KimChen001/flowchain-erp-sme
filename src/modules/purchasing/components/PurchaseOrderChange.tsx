import { useEffect, useMemo, useRef, useState } from "react";
import { LoadingLines } from "../../../components/ui/loading";
import { Plus, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ApiError, apiJson } from "../../../lib/api-client";
import { formatCurrencyAmount } from "../../../lib/format";
import { usePermissionSet } from "../../../lib/usePermissionSet";
import { useI18n } from "../../../i18n/I18n";
import { unitLabel } from "../../../i18n/unitLabels";
import { A, Field, Modal, inputStyle } from "../../../components/ui";
import { focusFirstInvalid } from "../../../components/ui/formLayout";
import { listButtonClass, rowMenuItemClass } from "../../../components/ui/listLayout";
import { procurementErrorCode, procurementErrorText } from "../../procurement/procurementErrors";
import { ItemPicker, type PickerItem } from "../../sales/ItemPicker";
import { draftFields, draftLineAmount, startedLines, typed, type DraftFieldName, type DraftLineFields, type OrderChangeStart } from "../draftOrderForm";
import { changeLineErrors, changeRequest, changeable, changedTotal, needsApproval, newLineAmount, newLineErrors, type ChangeFields, type ChangeOrderLine, type NewLineFieldName, type NewLineFields } from "../orderChangeForm";

// "Change order" on an approved or issued order (decisions OC1 to OC5,
// docs/order-changes-history-reverse-design.md §2.2): quantities, prices, a
// new or removed line, the warehouse, and why. Promised dates keep their own
// form on the page. The dialog says whether the change waits for approval;
// the rules are in ../orderChangeForm.ts and the server checks them again.

type Order = { id: string; status: string; version: number; currency: string | null; totalAmount: string | null; lines: ChangeOrderLine[]; metadata?: { targetWarehouseId?: string | null }; restrictedFields?: string[] };
type ItemRow = { id?: string; itemId?: string; sku?: string; itemName?: string; name?: string; stockUnit?: string; unit?: string };
type WarehouseOption = { id: string; label: string };

const COPY: Record<string, [string, string]> = {
  change: ["Change order", "修改订单"],
  title: ["Change {po}", "修改 {po}"],
  loading: ["Loading the order…", "正在加载订单…"],
  quantity: ["Quantity ({unit})", "数量（{unit}）"], quantityPlain: ["Quantity", "数量"],
  unitPrice: ["Unit price", "单价"], date: ["Expected date", "预计到货日期"],
  received: ["{quantity} received", "已收 {quantity}"], closed: ["Remainder closed", "剩余已关闭"],
  amount: ["Amount", "金额"], total: ["Order total", "订单总额"],
  remove: ["Remove {line}", "移除 {line}"], removed: ["Will be removed", "将被移除"], undo: ["Undo", "撤销"],
  add: ["Add a line", "新增一行"], newLine: ["New line", "新增行"], item: ["Item", "物料"],
  warehouse: ["Warehouse", "收货仓库"],
  reason: ["Why is it changed?", "修改原因"], reasonHint: ["For example: demand is higher than planned", "例如：需求高于计划"],
  itemWrong: ["Choose an item.", "请选择物料。"],
  quantityWrong: ["Enter a number above 0.", "请输入大于 0 的数字。"], dateWrong: ["Choose a date.", "请选择日期。"], reasonWrong: ["Say why the order changes.", "请填写修改原因。"],
  belowReceived: ["At least {quantity}: that much was received.", "不能少于已收的 {quantity}。"],
  waits: ["This makes the order bigger, so it needs approval. Until then the order stays as it is.", "这次修改会增加订单，需要审批；批准前订单保持不变。"],
  atOnce: ["This takes effect when you save it.", "保存后立即生效。"],
  cancel: ["Cancel", "取消"], save: ["Save change", "保存修改"], ask: ["Send for approval", "提交审批"], saving: ["Saving…", "正在保存…"],
  unchanged: ["Nothing has changed yet.", "尚未修改任何内容。"],
  saved: ["Changed {po}", "已修改 {po}"], asked: ["Sent the change to {po} for approval", "已提交 {po} 的变更审批"],
  failed: ["The order could not be changed", "订单修改失败"],
  changed: ["This purchase order was changed elsewhere, so nothing was saved. It has been reloaded; check it and try again.", "该采购订单已在别处被更改，本次修改未保存。页面已重新加载，请核对后重试。"],
};
const CHANGEABLE_STATUSES = new Set(["approved", "issued", "partially_received"]);
const STALE_CODES = new Set(["SYNC_VERSION_CONFLICT", "PURCHASE_ORDER_WORKFLOW_CONFLICT", "PURCHASE_ORDER_LINE_NOT_FOUND", "PURCHASE_ORDER_REVISION_PENDING"]);

// The purchasable items, read once a line is added and searched here: the
// list the purchase request form uses.
let itemsRead: Promise<PickerItem[]> | null = null;
const purchasableItems = () => (itemsRead ??= apiJson<{ items: ItemRow[] }>("/api/master-data/items?purchasable=true")
  .then((reply) => (reply.items || []).flatMap((row) => (row.itemId || row.id) && row.sku ? [{ id: String(row.itemId || row.id), sku: row.sku, name: row.itemName || row.name || "", unit: row.stockUnit || row.unit || null }] : []))
  .catch((error) => { itemsRead = null; throw error; }));
const SHOWN_ITEMS = 50;
async function searchItems(text: string) {
  const query = text.toLowerCase();
  const found = (await purchasableItems()).filter((item) => !query || `${item.sku} ${item.name}`.toLowerCase().includes(query));
  return { items: found.slice(0, SHOWN_ITEMS), itemsMore: found.length > SHOWN_ITEMS };
}

// The menu's line and its window: the menu closes on a choice, so the window
// stands outside it.
export function usePurchaseOrderChange({ poId, number, status, changePending, onChanged }: { poId: string; number: string; status: string; changePending: boolean; onChanged: () => void }) {
  const { language } = useI18n();
  const tr = (key: string) => COPY[key][language === "en-US" ? 0 : 1];
  const permissions = usePermissionSet();
  // The order the window is open for, so it never opens on the next one.
  const [openFor, setOpenFor] = useState("");
  if (!poId || !CHANGEABLE_STATUSES.has(status) || changePending || !permissions?.has("procurement.purchase_order.revise")) return { item: null, dialog: null };
  return {
    item: <button key="change" type="button" data-testid="po-change" onClick={() => setOpenFor(poId)} className={rowMenuItemClass}>{tr("change")}</button>,
    dialog: openFor === poId ? <PurchaseOrderChangeDialog poId={poId} number={number} onClose={() => setOpenFor("")} onChanged={onChanged} /> : null,
  };
}

// start, keyFor and onSaved are the assistant's (OrderChangeWindow): what the
// dialog opens with, the save's idempotency key and what was saved. onChanged
// then runs only when the order had changed elsewhere.
export function PurchaseOrderChangeDialog({ poId, number, start, keyFor, onClose, onSaved, onChanged }: {
  poId: string;
  number: string;
  start?: OrderChangeStart;
  keyFor?: (version: number) => string;
  onClose: () => void;
  onSaved?: (result: { version: number; waits: boolean }) => void;
  onChanged: () => void;
}) {
  const { language, formatNumber } = useI18n();
  const tr = (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), COPY[key][language === "en-US" ? 0 : 1]);
  // The order as it was when the dialog opened: what is typed is typed
  // against this version, and saved against it.
  const [order, setOrder] = useState<Order | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [fields, setFields] = useState<ChangeFields | null>(null);
  const [reason, setReason] = useState(start?.reason || "");
  const [checked, setChecked] = useState(false);
  const [message, setMessage] = useState("");
  // What the server refused, beside the line it names.
  const [refused, setRefused] = useState<{ line: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const added = useRef(start?.added.length || 0);
  useEffect(() => {
    let alive = true;
    apiJson<Order>(`/api/procurement/orders/${encodeURIComponent(poId)}`).then((row) => {
      if (!alive) return;
      setOrder(row);
      setFields({
        lines: startedLines(Object.fromEntries(row.lines.map((line) => [line.id, draftFields(line)])), start),
        added: (start?.added || []).map((line, index) => ({ key: `new-${index + 1}`, ...line, promisedDate: "" })),
        warehouseId: row.metadata?.targetWarehouseId || "",
      });
    }).catch((error) => { if (alive) { toast.error(procurementErrorText(error, language, ["The order could not be read. Try again.", "订单读取失败，请重试。"])); onClose(); } });
    apiJson<{ options?: WarehouseOption[] }>("/api/master-data/warehouses/select").then((reply) => { if (alive) setWarehouses(reply.options || []); }).catch(() => undefined);
    return () => { alive = false; };
    // One read per opened dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const chosenItems = useMemo(() => (fields?.added || []).flatMap((line) => (line.item ? [line.item] : [])), [fields]);
  const close = () => { if (!busy) onClose(); };
  if (!order || !fields) return <Modal open onClose={close} title={tr("title", { po: number })} width={680}><LoadingLines lines={6} label={tr("loading")} /></Modal>;

  const pricesHidden = Boolean(order.restrictedFields?.includes("amounts"));
  const warehouseNow = order.metadata?.targetWarehouseId || "";
  // The warehouse is where all of it arrives: fixed once something has.
  const canMove = warehouses.length > 0 && order.lines.every((line) => !Number(line.receivedQuantity || 0));
  const money = (value: string | null) => formatCurrencyAmount(value, order.currency || undefined);
  const amountOf = (value: string | null, unit: string | null) => `${formatNumber(Number(value || 0))}${unit ? ` ${unitLabel(unit, language, Number(value || 0))}` : ""}`;
  const lineName = (line: ChangeOrderLine) => [line.sku, line.itemName].filter(Boolean).join(" · ");
  const touch = () => { setMessage(""); setRefused(null); };
  const change = (id: string, patch: Partial<DraftLineFields>) => { touch(); setFields((all) => all && { ...all, lines: { ...all.lines, [id]: { ...all.lines[id], ...patch } } }); };
  const changeNew = (key: string, patch: Partial<NewLineFields>) => { touch(); setFields((all) => all && { ...all, added: all.added.map((line) => (line.key === key ? { ...line, ...patch } : line)) }); };
  const addLine = () => { touch(); added.current += 1; const key = `new-${added.current}`; setFields((all) => all && { ...all, added: [...all.added, { key, item: null, quantity: "", unitPrice: "", promisedDate: "" }] }); };
  const kept = order.lines.filter((line) => !fields.lines[line.id].removed).length + fields.added.length;
  const request = changeRequest(order.lines, fields, warehouseNow, pricesHidden);
  const waits = needsApproval(order.lines, fields);
  const total = changedTotal(order.lines, fields, order.totalAmount);
  const label = (unit: string | null | undefined) => (unit ? tr("quantity", { unit: unitLabel(unit, language) }) : tr("quantityPlain"));
  const priceLabel = `${tr("unitPrice")}${order.currency ? ` (${order.currency})` : ""}`;

  const save = async () => {
    if (busy) return;
    if (!request) { setMessage(tr("unchanged")); return; }
    if (!reason.trim() || order.lines.some((line) => changeLineErrors(line, fields.lines[line.id], pricesHidden).length) || fields.added.some((line) => newLineErrors(line).length)) {
      setChecked(true);
      focusFirstInvalid(form.current);
      return;
    }
    setBusy(true);
    try {
      const result = await apiJson<{ revisionStatus?: string }>(`/api/procurement/orders/${encodeURIComponent(poId)}/revisions`, { method: "POST", body: JSON.stringify({ expectedVersion: order.version, reason: reason.trim(), ...request, ...(keyFor ? { idempotencyKey: keyFor(order.version) } : {}) }) });
      toast.success(tr(result.revisionStatus === "pending" ? "asked" : "saved", { po: number }));
      onClose();
      if (onSaved) onSaved({ version: order.version, waits: result.revisionStatus === "pending" });
      else onChanged();
    } catch (error) {
      if (error instanceof ApiError && STALE_CODES.has(error.code || "")) {
        toast.error(tr("changed"));
        onClose();
        onChanged();
      } else {
        // The server names the line it refused ("lines.2.unitPrice").
        const [list, index] = String((error instanceof ApiError && error.details[0]?.field) || "").split(".");
        const text = procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"]);
        const line = list === "lines" ? request.lines[Number(index)]?.purchaseOrderLineId : list === "addedLines" ? fields.added[Number(index)]?.key : "";
        if (line) setRefused({ line, text });
        else toast.error(tr("failed"), { description: <span title={procurementErrorCode(error)}>{text}</span> });
      }
    } finally {
      setBusy(false);
    }
  };

  const refusal = (key: string) => refused?.line === key ? <p className="mt-2 text-xs text-red-700" role="alert" data-testid="po-change-refused">{refused.text}</p> : null;
  const grid = `mt-2 grid grid-cols-1 gap-3 ${pricesHidden ? "" : "sm:grid-cols-2"}`;
  const iconButton = "flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 max-sm:h-9 max-sm:w-9";
  return (
    <Modal
      open
      form={!busy}
      onClose={close}
      title={tr("title", { po: number })}
      width={680}
      footer={<div className="flex w-full flex-wrap items-center justify-end gap-2">
        {/* What saving does, before it is done; above the buttons on a phone. */}
        {(message || request) && <p className="min-w-0 basis-full text-xs sm:flex-1 sm:basis-0" style={{ color: A.sub }} role="status" data-testid="po-change-message">{message || tr(waits ? "waits" : "atOnce")}</p>}
        <button type="button" onClick={close} disabled={busy} className={`${listButtonClass.outline} shrink-0`}>{tr("cancel")}</button>
        <button type="button" onClick={() => void save()} disabled={busy} data-testid="po-change-save" className={`${listButtonClass.primary} shrink-0 whitespace-nowrap`}>{tr(busy ? "saving" : waits ? "ask" : "save")}</button>
      </div>}
    >
      <div ref={form} data-testid="po-change-form">
        {/* Required, so it stands above however many lines the order has. */}
        <div className="pb-4" style={{ borderBottom: `1px solid ${A.border}` }}>
          <Field label={tr("reason")} required error={checked && !reason.trim() ? tr("reasonWrong") : null}>
            <input value={reason} maxLength={500} placeholder={tr("reasonHint")} onChange={(event) => { setMessage(""); setReason(event.target.value); }} style={inputStyle} data-testid="po-change-reason" />
          </Field>
        </div>
        {order.lines.map((line, index) => {
          const now = fields.lines[line.id];
          const wrong = checked ? changeLineErrors(line, now, pricesHidden) : [];
          const error = (name: DraftFieldName) => (name === "quantity" && wrong.includes("belowReceived") ? tr("belowReceived", { quantity: typed(line.receivedQuantity) }) : wrong.includes(name) ? tr("quantityWrong") : null);
          const received = Number(line.receivedQuantity || 0) > 0;
          return (
            <fieldset key={line.id} className="py-4" style={index ? { borderTop: `1px solid ${A.border}` } : undefined} data-testid={`po-change-line-${line.id}`}>
              <div className="flex items-start gap-3">
                <legend className={`text-[13px] font-semibold leading-5 ${now.removed ? "text-slate-400 line-through" : ""}`}>{lineName(line)}</legend>
                <div className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums" style={{ color: A.sub }}>
                  {now.removed ? <>
                    <span>{tr("removed")}</span>
                    <button type="button" onClick={() => change(line.id, { removed: false })} className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-medium text-blue-600 hover:bg-blue-50 max-sm:h-9"><Undo2 size={13} />{tr("undo")}</button>
                  </> : <>
                    {!changeable(line) ? <span>{tr("closed")}</span> : received ? <span>{tr("received", { quantity: amountOf(line.receivedQuantity, null) })}</span> : null}
                    {!pricesHidden && <span aria-label={tr("amount")}>{money(draftLineAmount(line, now))}</span>}
                    {changeable(line) && !received && kept > 1 && <button type="button" aria-label={tr("remove", { line: lineName(line) })} title={tr("remove", { line: lineName(line) })} onClick={() => change(line.id, { removed: true })} className={iconButton}><Trash2 size={15} /></button>}
                  </>}
                </div>
              </div>
              {!now.removed && changeable(line) && (
                <div className={grid}>
                  <Field label={label(line.unit)} error={error("quantity")}>
                    <input inputMode="decimal" value={now.quantity} onChange={(event) => change(line.id, { quantity: event.target.value })} style={inputStyle} data-testid={`po-change-quantity-${line.id}`} />
                  </Field>
                  {!pricesHidden && <Field label={priceLabel} error={error("unitPrice")}>
                    <input inputMode="decimal" value={now.unitPrice} onChange={(event) => change(line.id, { unitPrice: event.target.value })} style={inputStyle} data-testid={`po-change-price-${line.id}`} />
                  </Field>}
                </div>
              )}
              {refusal(line.id)}
            </fieldset>
          );
        })}
        {fields.added.map((line) => {
          const wrong = checked ? newLineErrors(line) : [];
          const error = (name: NewLineFieldName) => (wrong.includes(name) ? tr(name === "item" ? "itemWrong" : name === "promisedDate" ? "dateWrong" : "quantityWrong") : null);
          return (
            <fieldset key={line.key} className="py-4" style={{ borderTop: `1px solid ${A.border}` }} data-testid="po-change-new-line">
              <div className="flex items-start gap-3">
                <legend className="text-[13px] font-semibold leading-5">{tr("newLine")}</legend>
                <div className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums" style={{ color: A.sub }}>
                  {newLineAmount(line) !== null && <span aria-label={tr("amount")}>{money(newLineAmount(line))}</span>}
                  <button type="button" aria-label={tr("remove", { line: line.item?.sku || tr("newLine") })} title={tr("remove", { line: line.item?.sku || tr("newLine") })} onClick={() => { touch(); setFields((all) => all && { ...all, added: all.added.filter((entry) => entry.key !== line.key) }); }} className={iconButton}><Trash2 size={15} /></button>
                </div>
              </div>
              <div className="mt-2">
                <ItemPicker value={line.item?.id || ""} known={chosenItems} onChange={(item) => changeNew(line.key, { item })} label={tr("item")} ariaLabel={tr("item")} error={error("item") || undefined} search={searchItems} testId="po-change-item" />
              </div>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={label(line.item?.unit)} error={error("quantity")}>
                  <input inputMode="decimal" value={line.quantity} onChange={(event) => changeNew(line.key, { quantity: event.target.value })} style={inputStyle} data-testid="po-change-new-quantity" />
                </Field>
                <Field label={priceLabel} error={error("unitPrice")}>
                  <input inputMode="decimal" value={line.unitPrice} onChange={(event) => changeNew(line.key, { unitPrice: event.target.value })} style={inputStyle} data-testid="po-change-new-price" />
                </Field>
                <Field label={tr("date")} error={error("promisedDate")}>
                  <input type="date" value={line.promisedDate} onChange={(event) => changeNew(line.key, { promisedDate: event.target.value })} style={inputStyle} data-testid="po-change-new-date" />
                </Field>
              </div>
              {refusal(line.key)}
            </fieldset>
          );
        })}
        {/* A new line has a price: only for who may see prices. */}
        {!pricesHidden && <div className="pb-4"><button type="button" onClick={addLine} data-testid="po-change-add" className="-ml-2 inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-600 hover:bg-blue-50 max-sm:h-9"><Plus size={14} />{tr("add")}</button></div>}
        {canMove && <div className="pt-4 sm:max-w-[50%]" style={{ borderTop: `1px solid ${A.border}` }}>
          <Field label={tr("warehouse")}>
            <select value={fields.warehouseId} onChange={(event) => { touch(); setFields({ ...fields, warehouseId: event.target.value }); }} style={inputStyle} className="max-sm:min-h-9" data-testid="po-change-warehouse">
              {!warehouses.some((option) => option.id === fields.warehouseId) && <option value={fields.warehouseId}>{fields.warehouseId || "—"}</option>}
              {warehouses.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </Field>
        </div>}
        {!pricesHidden && (
          <div className="mt-4 flex items-baseline justify-between text-[13px] font-semibold tabular-nums" data-testid="po-change-total">
            <span>{tr("total")}</span>
            <span>{total !== order.totalAmount && order.totalAmount !== null ? <><span className="mr-2 font-normal" style={{ color: A.sub }}>{money(order.totalAmount)} →</span>{total === null ? "—" : money(total)}</> : money(total)}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
