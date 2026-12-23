import { useEffect, useState } from "react";
import { listButtonClass } from "../../components/ui/listLayout";
import { SALES_ORDER_CLOSE_REASONS } from "../../i18n/salesOrderCloseReasons";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";
import { quantityWithUnit } from "./salesOrderFacts";

// Closing what is left of a sales order that shipped in part: the server says
// what will not ship, a person says why (sales-order-close.mjs).
type ClosePlan = {
  allowed: boolean;
  blockingIssues: Array<{ code: string; message: string }>;
  closedLines: Array<{ salesOrderLineId: string; sku: string; unit: string; closedQuantity: string }>;
  shipmentImpacts: Array<{ shipmentNumber: string }>;
};

export function SalesOrderClosePanel({ order, language, issueText, errorText, onClose, onClosed, onStale }: {
  order: { id: string; orderNumber: string; version: number };
  language: string;
  issueText: (issue: { code: string; message: string }) => string;
  errorText: (error: unknown) => string;
  onClose: () => void;
  onClosed: () => void;
  // The order changed elsewhere: the page reads it again and says so.
  onStale: (error: unknown) => void;
}) {
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const base = `/api/sales/orders/${encodeURIComponent(order.id)}`;
  const [plan, setPlan] = useState<ClosePlan | null>(null);
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [intentKey, setIntentKey] = useState(() => createSecureClientMutationId("outbound"));
  useEffect(() => {
    let live = true;
    apiJson<ClosePlan>(`${base}/close-preview`, { method: "POST", body: JSON.stringify({}) })
      .then((value) => { if (live) setPlan(value); })
      .catch((cause) => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
    // Read once, as the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const change = (update: () => void) => { update(); setIntentKey(createSecureClientMutationId("outbound")); };
  const ready = Boolean(plan?.allowed && reasonCode && (reasonCode !== "other" || note.trim()));
  async function close() {
    if (!ready || saving) return;
    setSaving(true);
    setError("");
    try {
      await apiJson(`${base}/close`, { method: "POST", body: JSON.stringify({ expectedOrderVersion: order.version, reasonCode, note: note.trim(), idempotencyKey: intentKey }) });
      onClosed();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) onStale(cause);
      else { setError(errorText(cause)); setSaving(false); }
    }
  }
  const drafts = plan?.shipmentImpacts.length || 0;
  return (
    <div data-testid="close-order-panel">
      <p className="text-sm text-slate-600">
        {say("These quantities will not ship. Stock reserved for them is released.", "以下数量将不再发货，为其预留的库存会释放。")}
        {drafts > 0 && say(` ${drafts} unposted ${drafts === 1 ? "shipment is" : "shipments are"} cancelled.`, `未过账的 ${drafts} 张发货单会取消。`)}
      </p>
      {!plan && !error && <p className="mt-3 text-sm text-slate-500">{say("Loading…", "正在读取…")}</p>}
      {plan && !plan.allowed && plan.blockingIssues.map((issue) => <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800" key={issue.code} title={issue.code}>{issueText(issue)}</p>)}
      {plan?.allowed && (
        <ul className="mt-3 max-h-48 space-y-1 overflow-auto text-sm" data-testid="close-order-lines">
          {plan.closedLines.map((line) => (
            <li key={line.salesOrderLineId} className="flex flex-wrap items-center justify-between gap-x-3 rounded-lg bg-slate-50 px-3 py-1.5">
              <span className="font-medium text-slate-700">{line.sku}</span>
              <span className="tabular-nums">{quantityWithUnit(line.closedQuantity, line.unit, language)}</span>
            </li>
          ))}
        </ul>
      )}
      <label className="mt-3 block text-sm">
        {say("Reason", "原因")}
        <select data-testid="close-order-reason" className="mt-1 w-full rounded-lg border bg-white p-2" value={reasonCode} onChange={(event) => change(() => setReasonCode(event.target.value))}>
          <option value="">{say("Choose a reason", "选择原因")}</option>
          {Object.entries(SALES_ORDER_CLOSE_REASONS).map(([code, label]) => <option value={code} key={code}>{say(...label)}</option>)}
        </select>
      </label>
      <label className="mt-3 block text-sm">
        {reasonCode === "other" ? say("Note", "备注") : say("Note (optional)", "备注（可选）")}
        <input data-testid="close-order-note" className="mt-1 w-full rounded-lg border p-2" maxLength={500} value={note} onChange={(event) => change(() => setNote(event.target.value))} />
      </label>
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className={listButtonClass.secondary} disabled={saving} onClick={onClose}>{say("Go back", "返回")}</button>
        <button type="button" className={listButtonClass.primary} data-testid="confirm-close-order" disabled={!ready || saving} onClick={() => void close()}>
          {saving ? say("Closing…", "正在关闭…") : say("Close remainder", "关闭剩余")}
        </button>
      </div>
    </div>
  );
}
