import { useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { ApiError, apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { createSecureClientMutationId } from "../../lib/client-id";
import { formatQuantity } from "../../lib/format";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { useRouteAvailability } from "../../app/routeAvailability";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { A, Field, Modal, inputStyle } from "../../components/ui";
import { listButtonClass, rowActionClass } from "../../components/ui/listLayout";
import { COUNT_REASONS, countChange } from "./stockCountEntry";
import { STOCK_REFUSALS } from "./stockRefusals";

// "Change count", beside an item's stock in one warehouse: type what was
// counted, pick why it differs, save. The server makes an inventory adjustment
// for the difference and posts it at once for someone who may; anyone else's
// waits for its approval. It is undone like any adjustment, from its own page.

type StockRecord = {
  id: string; warehouseId: string; location: string; onHandQuantity: string; reservedQuantity: string; unit?: string | null;
  canOperate: boolean; waiting: { id: string; adjustmentNumber: string; quantity: string } | null;
};
type Counts = { posts: boolean; records: StockRecord[] };
type Saved = { entityId: string; adjustmentNumber: string; posted: boolean };

const COPY: Record<string, [string, string]> = {
  change: ["Change count", "改数量"],
  title: ["Change the count", "改数量"],
  location: ["Location", "库位"], chooseLocation: ["Choose a location", "请选择库位"], noLocation: ["No location", "未指定库位"],
  counted: ["Counted", "实际数到"],
  recorded: ["Recorded: {quantity}", "系统记录：{quantity}"],
  fewer: ["{from} → {to}, {difference} fewer", "{from} → {to}，少 {difference}"],
  more: ["{from} → {to}, {difference} more", "{from} → {to}，多 {difference}"],
  same: ["That is what is recorded already.", "和系统记录一样，不用改。"],
  invalid: ["Enter 0 or more, with up to 4 decimals.", "请填 0 或更大的数，最多 4 位小数。"],
  belowReserved: ["Reserved for orders: {quantity}. The count cannot go below that. Release them on the sales orders first.", "其中 {quantity}已为订单预留，不能低于这个数。请先在销售订单上取消预留。"],
  reason: ["Why is it different?", "为什么不一样？"],
  shrinkage: ["Lost", "丢失"], damage: ["Damaged", "损坏"], found_stock: ["Found more", "多出来的"], data_correction: ["Recorded wrong before", "之前录错"], other: ["Other", "其他"],
  note: ["Note", "备注"], noteNeeded: ["Say what happened.", "请写明原因。"],
  waiting: ["{number} ({quantity}) already waits to be approved and posted for this stock. Post or cancel it first.", "这里已有一张待审批过账的调整单 {number}（{quantity}），请先过账或取消它。"],
  open: ["Open {number}", "打开 {number}"],
  noAccess: ["You cannot change stock in this warehouse.", "你不能更改这个仓库的库存。"],
  save: ["Save", "保存"], ask: ["Send for approval", "提交审批"], saving: ["Saving…", "正在保存…"], cancel: ["Cancel", "取消"],
  done: ["{sku}: {to} now on record", "{sku} 现在记录为 {to}"],
  asked: ["Sent for approval. The count stays {from} until then.", "已提交审批，批准前数量仍是 {from}。"],
  moved: ["This stock moved a moment ago and is now {quantity}. Check your count against that.", "库存刚刚有变动，现在是 {quantity}，请对照后再保存。"],
  loadFailed: ["The stock could not be read. Try again in a moment.", "库存读取失败，请稍后重试。"],
  saveFailed: ["The count could not be changed. Try again in a moment.", "数量没有改成，请稍后重试。"],
};

export function StockCountChange({ sku, itemName, warehouseId, warehouseName, onChanged }: { sku: string; itemName?: string; warehouseId: string; warehouseName: string; onChanged: () => void }) {
  const { language } = useI18n();
  const tr = (key: string, values: Record<string, string> = {}) => Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), COPY[key][language === "en-US" ? 0 : 1]);
  const permissions = usePermissionSet();
  const canOpenRoute = useRouteAvailability();
  const navigate = useNavigate();
  const formId = useId();
  const [counts, setCounts] = useState<Counts | null>(null);
  const [recordId, setRecordId] = useState("");
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  // The same change sent twice, after a lost answer, is made once.
  const sent = useRef({ body: "", key: "" });

  if (!permissions?.has("inventory.adjustment.create") || !canOpenRoute("inventory:adjustments:new")) return null;

  const read = async () => {
    const answer = await apiJson<Counts>(`/api/inventory/stock-counts?sku=${encodeURIComponent(sku)}`);
    return { ...answer, records: answer.records.filter((record) => record.warehouseId === warehouseId) };
  };
  const open = async () => {
    setBusy(true);
    try {
      const answer = await read();
      if (!answer.records.length) throw new Error("no record");
      setRecordId(answer.records.length === 1 ? answer.records[0].id : "");
      setTyped(""); setReason(""); setNote(""); setFailure("");
      setCounts(answer);
    } catch {
      toast.error(tr("loadFailed"));
    } finally {
      setBusy(false);
    }
  };
  const close = () => { if (!busy) setCounts(null); };

  const record = counts?.records.find((entry) => entry.id === recordId) || null;
  const quantity = (value: string) => `${formatQuantity(value)}${record?.unit ? ` ${unitLabel(record.unit, language, Number(value))}` : ""}`;
  const change = record ? countChange(record.onHandQuantity, typed, record.reservedQuantity) : { state: "empty" as const };
  const way = change.state === "fewer" || change.state === "more" ? change.state : null;
  const reasons: readonly string[] = way ? COUNT_REASONS[way] : [];
  const chosen = reasons.includes(reason) ? reason : "";
  const noteMissing = chosen === "other" && !note.trim();
  const blocked = record ? (!record.canOperate ? "noAccess" : record.waiting ? "waiting" : "") : "";
  const ready = Boolean(record && way && chosen && !noteMissing && !blocked);
  const problem = change.state === "invalid" ? tr("invalid") : change.state === "below_reserved" && record ? tr("belowReserved", { quantity: quantity(record.reservedQuantity) }) : null;

  const save = async () => {
    if (!record || !counts || !ready || busy) return;
    const body = { balanceId: record.id, expectedOnHand: record.onHandQuantity, countedQuantity: typed.trim(), reasonCode: chosen, notes: note.trim() || undefined };
    const text = JSON.stringify(body);
    if (sent.current.body !== text) sent.current = { body: text, key: createSecureClientMutationId("stock-count") };
    setBusy(true);
    setFailure("");
    try {
      const saved = await apiJson<Saved>("/api/inventory/stock-counts", { method: "POST", body: JSON.stringify({ ...body, idempotencyKey: sent.current.key }) });
      toast.success(saved.posted ? tr("done", { sku, to: quantity(typed.trim()) }) : tr("asked", { from: quantity(record.onHandQuantity) }), {
        action: { label: tr("open", { number: saved.adjustmentNumber }), onClick: () => navigate(`/app/inventory/adjustments/${encodeURIComponent(saved.entityId)}`) },
      });
      setCounts(null);
      onChanged();
    } catch (error) {
      const code = error instanceof ApiError ? error.code || "" : "";
      setFailure(apiErrorText(error, language, COPY.saveFailed, STOCK_REFUSALS));
      // Someone else was first: show what is recorded now, and keep what was typed.
      if (code.startsWith("STOCK_COUNT_")) {
        const now = await read().catch(() => null);
        if (now) {
          setCounts(now);
          const fresh = now.records.find((entry) => entry.id === record.id);
          if (code === "STOCK_COUNT_STOCK_MOVED" && fresh) setFailure(tr("moved", { quantity: quantity(fresh.onHandQuantity) }));
          else if (fresh?.waiting) setFailure("");
          onChanged();
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => void open()} disabled={busy} className={`${rowActionClass.neutral} whitespace-nowrap`} data-testid="stock-count-open">{tr("change")}</button>
      {counts && (
        <Modal
          open
          form={!busy}
          onClose={close}
          title={tr("title")}
          subtitle={[itemName || sku, warehouseName].filter(Boolean).join(" · ")}
          width={480}
          footer={<>
            {failure && <p className="mr-auto text-xs text-red-700" role="alert" data-testid="stock-count-failure">{failure}</p>}
            <button type="button" onClick={close} disabled={busy} className={listButtonClass.outline}>{tr("cancel")}</button>
            {!blocked && <button type="submit" form={formId} disabled={busy || !ready} className={listButtonClass.primary} data-testid="stock-count-save">{busy ? tr("saving") : tr(counts.posts ? "save" : "ask")}</button>}
          </>}
        >
          <form id={formId} className="space-y-4" data-testid="stock-count-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            {counts.records.length > 1 && (
              <Field label={tr("location")}>
                <select value={recordId} onChange={(event) => { setRecordId(event.target.value); setFailure(""); }} style={inputStyle} data-testid="stock-count-location">
                  <option value="" disabled>{tr("chooseLocation")}</option>
                  {counts.records.map((entry) => <option key={entry.id} value={entry.id}>{entry.location || tr("noLocation")} · {formatQuantity(entry.onHandQuantity)}</option>)}
                </select>
              </Field>
            )}
            {record && blocked && (
              <p className="text-sm leading-6" data-testid="stock-count-blocked">
                {record.waiting && blocked === "waiting" ? <>
                  {tr("waiting", { number: record.waiting.adjustmentNumber, quantity: `${record.waiting.quantity.startsWith("-") ? "" : "+"}${formatQuantity(record.waiting.quantity)}` })}{" "}
                  <Link to={`/app/inventory/adjustments/${encodeURIComponent(record.waiting.id)}`} className="font-medium text-blue-600 hover:underline">{tr("open", { number: record.waiting.adjustmentNumber })}</Link>
                </> : tr(blocked)}
              </p>
            )}
            {record && !blocked && <>
              <Field label={tr("counted")} hint={tr("recorded", { quantity: quantity(record.onHandQuantity) })} error={problem}>
                <input autoFocus inputMode="decimal" autoComplete="off" value={typed} onChange={(event) => { setFailure(""); setTyped(event.target.value); }} style={inputStyle} data-testid="stock-count-typed" />
              </Field>
              {change.state === "same" && <p className="text-xs" style={{ color: A.sub }} data-testid="stock-count-same">{tr("same")}</p>}
              {way && "difference" in change && <>
                <p className="text-base font-semibold" data-testid="stock-count-preview">{tr(way, { from: formatQuantity(record.onHandQuantity), to: quantity(typed.trim()), difference: formatQuantity(change.difference) })}</p>
                <div role="group" aria-label={tr("reason")}>
                  <p className="mb-2 text-xs font-medium" style={{ color: A.sub }}>{tr("reason")}</p>
                  <div className="flex flex-wrap gap-2">
                    {reasons.map((code) => <button key={code} type="button" aria-pressed={chosen === code} onClick={() => setReason(code)} className={chosen === code ? rowActionClass.primary : rowActionClass.neutral} data-testid={`stock-count-reason-${code}`}>{tr(code)}</button>)}
                  </div>
                </div>
                <Field label={tr("note")} hint={noteMissing ? tr("noteNeeded") : undefined}>
                  <input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} style={inputStyle} data-testid="stock-count-note" />
                </Field>
              </>}
            </>}
          </form>
        </Modal>
      )}
    </>
  );
}
