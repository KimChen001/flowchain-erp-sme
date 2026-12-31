import { Suspense, lazy, useState } from "react";
import { A } from "../../../../components/ui";
import { unitLabel } from "../../../../i18n/unitLabels";
import { apiJson } from "../../../../lib/api-client";
import { formatLocaleAmount } from "../../../../lib/format";
import type { OrderChangeStart } from "../../../purchasing/draftOrderForm";
import { ORDER_CHANGED_EVENT } from "../../../purchasing/orderChanged";
import { procurementErrorCode, procurementErrorText } from "../../../procurement/procurementErrors";
import { RefChip, cardStyle, toneStyle, usePartCopy, type Navigate, type PartCopy } from "./partKit";
import type { OrderChangeLine, OrderChangeProps, OrderChangeReceipt, PromisedLine } from "./types";

// The order change card (suggest_order_change): what the user asked to change,
// against the order as it is. Its button opens the order's own "Change order"
// window filled in; nothing changes until the user saves there.

const OrderChangeWindow = lazy(() => import("./OrderChangeWindow"));

// The save's id: the card and the version of the order it was saved against,
// which the server checks against the change's audit row before it notes it.
export const orderChangeActionId = (cardId: string, version: number) => `${cardId}:change_order:v${version}`;

/** What the window opens with: the card's lines as its fields. */
export function orderChangeStart(props: OrderChangeProps): OrderChangeStart {
  const typed = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
  return {
    lines: Object.fromEntries(props.lines.flatMap((line) => (line.lineId === null ? [] : [[line.lineId, line.quantity.to === null ? { removed: true } : {
      ...(line.quantity.to === line.quantity.from ? {} : { quantity: typed(line.quantity.to) }),
      ...(line.unitPrice ? { unitPrice: typed(line.unitPrice.to) } : {}),
    }]]))),
    added: props.lines.flatMap((line) => (line.itemId === null ? [] : [{ item: { id: line.itemId, sku: line.sku, name: line.name, unit: line.unit }, quantity: typed(line.quantity.to), unitPrice: typed(line.unitPrice?.to) }])),
    ...(props.promisedDate ? { promisedDate: props.promisedDate.to } : {}),
    ...(props.reason ? { reason: props.reason } : {}),
  };
}

function lineText(line: OrderChangeLine, currency: string, copy: PartCopy) {
  const unit = line.unit ? unitLabel(line.unit, copy.language) : "";
  const quantity = (value: number | null, withUnit = true) => copy.value(value, "quantity", null, withUnit ? unit : "");
  const price = (value: number | null) => (value === null ? "—" : formatLocaleAmount(value, currency, copy.locale, { maximumFractionDigits: 4 }));
  if (line.quantity.to === null) return copy.t("ai.v2.change.removed", { quantity: quantity(line.quantity.from) });
  if (line.quantity.from === null) return [copy.t("ai.v2.change.added", { quantity: quantity(line.quantity.to) }), line.unitPrice ? price(line.unitPrice.to) : ""].filter(Boolean).join(" · ");
  return [
    line.quantity.from === line.quantity.to ? "" : `${quantity(line.quantity.from, false)} → ${quantity(line.quantity.to)}`,
    line.unitPrice ? `${price(line.unitPrice.from)} → ${price(line.unitPrice.to)}` : "",
  ].filter(Boolean).join(" · ");
}

type PurchaseOrderRead = { version: number; lines?: { id: string; sku?: string | null; itemName?: string | null; promisedDate?: string | null; closedAt?: string | null; remainingQuantity?: string | null }[] };
type Call = (url: string, body?: unknown) => Promise<unknown>;
const callApi: Call = (url, body) => (body === undefined ? apiJson(url) : apiJson(url, { method: "POST", body: JSON.stringify(body) }));

const orderUrl = (props: OrderChangeProps) => `/api/procurement/orders/${encodeURIComponent(props.ref.id)}`;

/** Saves a purchase order's new promised date on the ticked lines, through the
 * route its page uses, against the version the card shows: a date someone
 * changed meanwhile is refused, never replaced. Sent again with the same
 * content, it is the same save. */
export async function savePromisedDate({ props, version, lineIds, date, reason, call }: { props: OrderChangeProps; version: number; lineIds: string[]; date: string; reason: string; call: Call }): Promise<OrderChangeReceipt> {
  const actionId = orderChangeActionId(props.cardId, version);
  await call(`${orderUrl(props)}/promised-dates`, { expectedVersion: version, lines: lineIds.map((purchaseOrderLineId) => ({ purchaseOrderLineId, promisedDate: date })), reason, idempotencyKey: `ai-action:${actionId}` });
  return { type: "purchase_order", id: props.ref.id, waits: false, steps: [{ actionId, action: "change_order" }] };
}

/** The card's lines as the order has them now, after someone changed it: the
 * dates of today, and no line that has arrived or was closed. */
export function promisedLinesNow(shown: PromisedLine[], order: PurchaseOrderRead): PromisedLine[] {
  const now = new Map((order.lines || []).map((line) => [line.id, line]));
  return shown.flatMap((line) => {
    const row = now.get(line.lineId);
    return !row || row.closedAt || Number(row.remainingQuantity ?? 1) <= 0 ? [] : [{ ...line, from: row.promisedDate || null }];
  });
}
// The lines still ticked after the order was read again: not one someone gave
// another date meanwhile, which the user looks at first.
export function tickedStill(ticked: Set<string>, before: PromisedLine[], now: PromisedLine[]) {
  const was = new Map(before.map((line) => [line.lineId, line.from]));
  return new Set(now.filter((line) => ticked.has(line.lineId) && was.get(line.lineId) === line.from).map((line) => line.lineId));
}
// The refusals that mean the order is no longer as the card shows it.
const ORDER_MOVED = /^(?:SYNC_VERSION_CONFLICT|PURCHASE_ORDER_WORKFLOW_CONFLICT|IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD|PROMISED_DATE_UNCHANGED|PURCHASE_ORDER_LINE_NOT_FOUND)\b/;

type SavedDates = { date: string; lines: PromisedLine[] };

// A purchase order's promised date is saved in the card: the lines it moves,
// the date the user gave and why, all theirs to change before the click.
function PromisedDateForm({ props, copy, call, onSaved }: { props: OrderChangeProps; copy: PartCopy; call: Call; onSaved: (receipt: OrderChangeReceipt, saved: SavedDates) => void }) {
  const [order, setOrder] = useState({ version: props.promisedDate?.version ?? 0, lines: props.promisedDate?.lines || [] });
  const [ticked, setTicked] = useState(() => new Set(order.lines.filter((line) => line.moves).map((line) => line.lineId)));
  const moving = order.lines.filter((line) => ticked.has(line.lineId));
  // Every line on one date and all of them moving: said in one line.
  const [together, setTogether] = useState(() => order.lines.every((line) => line.moves && line.from === order.lines[0].from));
  const [date, setDate] = useState(props.promisedDate?.to || "");
  const [reason, setReason] = useState(props.reason || copy.t("ai.v2.change.dateReason"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = /^\d{4}-\d{2}-\d{2}$/.test(date) && Boolean(reason.trim()) && moving.length > 0;
  const field = { border: `1px solid ${A.gray4}`, background: A.white, color: A.label };
  const save = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError("");
    try {
      onSaved(await savePromisedDate({ props, version: order.version, lineIds: moving.map((line) => line.lineId), date, reason: reason.trim(), call }), { date, lines: moving });
    } catch (failure) {
      const fresh = ORDER_MOVED.test(procurementErrorCode(failure) || "") ? ((await call(orderUrl(props)).catch(() => null)) as PurchaseOrderRead | null) : null;
      if (fresh) {
        const lines = promisedLinesNow(order.lines, fresh);
        setTicked((current) => tickedStill(current, order.lines, lines));
        setOrder({ version: fresh.version, lines });
        setTogether(false);
        setError(copy.t(lines.length ? "ai.v2.change.dateMoved" : "ai.v2.change.dateNoLines"));
      } else setError(procurementErrorText(failure, copy.language, ["The promised date could not be changed. Try again.", "承诺交期修改失败，请重试。"]));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2.5" data-testid="ai-v2-order-date-form">
      {together ? (order.lines.length > 1 ? (
        <p data-testid="ai-v2-order-date-all" className="flex flex-wrap items-center gap-x-3" style={{ color: A.label }}>
          {copy.t("ai.v2.change.dateAll", { count: order.lines.length })}
          <button type="button" data-testid="ai-v2-order-date-choose" disabled={busy} onClick={() => setTogether(false)} className="font-medium hover:underline disabled:opacity-50 max-sm:min-h-9" style={{ color: A.blue }}>{copy.t("ai.v2.change.dateChoose")}</button>
        </p>
      ) : null) : (
        <ul className="space-y-1.5">
          {order.lines.map((line) => (
            <li key={line.lineId} data-testid="ai-v2-order-date-line" data-item={line.sku}>
              <label className="flex items-center gap-2">
                <input type="checkbox" className="shrink-0" checked={ticked.has(line.lineId)} disabled={busy} onChange={(event) => { const next = new Set(ticked); if (event.target.checked) next.add(line.lineId); else next.delete(line.lineId); setTicked(next); }} />
                <span className="min-w-0 flex-1 truncate text-[13px]" style={{ color: A.label }} title={line.name}>{[line.sku, line.name].filter(Boolean).join(" · ")}</span>
                <span className="shrink-0 text-[13px] tabular-nums" style={{ color: A.sub }}>{line.from ? copy.day(line.from) : "—"}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="grid items-end gap-x-3 gap-y-2 sm:grid-cols-[10rem_1fr]">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.change.promised")}{together && order.lines[0]?.from ? ` · ${copy.t("ai.v2.change.dateNow", { date: copy.day(order.lines[0].from) })}` : ""}</span>
          <input type="date" data-testid="ai-v2-order-date" value={date} disabled={busy} onChange={(event) => setDate(event.target.value)} className="min-h-9 w-full rounded-lg px-2 py-1.5 text-[13px] tabular-nums" style={field} />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.change.reason")}</span>
          <input type="text" data-testid="ai-v2-order-date-reason" value={reason} maxLength={500} disabled={busy} onChange={(event) => setReason(event.target.value)} className="min-h-9 w-full rounded-lg px-2 py-1.5 text-[13px]" style={field} />
        </label>
      </div>
      {error ? <p role="alert" data-testid="ai-v2-order-date-error" style={{ color: toneStyle("danger").color }}>{error}</p> : null}
      <button type="button" data-testid="ai-v2-order-date-save" disabled={busy || !ready} onClick={() => void save()} className="inline-flex min-h-9 items-center rounded-lg px-3 py-2 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50" style={{ background: A.blue }}>{copy.t("ai.v2.change.saveDate")}</button>
    </div>
  );
}

export function OrderChangePart({ props, language, onNavigate, receipt = null, onReceipt, call = callApi }: {
  props: OrderChangeProps;
  language?: string;
  onNavigate?: Navigate;
  // What this card already saved, when an earlier answer is shown again.
  receipt?: OrderChangeReceipt | null;
  onReceipt?: (receipt: OrderChangeReceipt) => void;
  call?: Call;
}) {
  const copy = usePartCopy(language);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<OrderChangeReceipt | null>(receipt);
  const type = props.ref.type as OrderChangeReceipt["type"];
  const byDate = type === "purchase_order" && Boolean(props.promisedDate?.lines?.length);
  // The date and lines as saved, which the user may have changed in the card.
  const [savedDates, setSavedDates] = useState<SavedDates | null>(receipt?.dates || null);
  const moved = savedDates?.lines || props.promisedDate?.lines?.filter((line) => line.moves) || [];
  // One line of its own only when every line moved, from one date.
  const oneDate = moved.length === props.promisedDate?.lines?.length && moved.every((line) => line.from === moved[0].from);
  const changedElsewhere = () => window.dispatchEvent(new Event(ORDER_CHANGED_EVENT));
  return (
    <section data-testid="ai-v2-order-change" data-card-id={props.cardId} data-saved={saved ? "true" : "false"} lang={copy.language} className="space-y-2 rounded-xl p-3 text-[13px]" style={cardStyle}>
      <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.label }}>
        <span className="text-[12px]" style={{ color: A.sub }}>{copy.t(type === "sales_order" ? "ai.v2.change.sales" : "ai.v2.change.purchase")}</span>
        <RefChip value={props.ref} onNavigate={onNavigate} />
        {props.party ? <span className="min-w-0 truncate" title={props.party}>{props.party}</span> : null}
      </p>
      <ul className="space-y-1.5">
        {props.lines.map((line) => (
          <li key={line.lineId || line.itemId} data-testid="ai-v2-order-change-line" data-item={line.sku}>
            <span className="block truncate" style={{ color: A.sub }} title={line.name}>{[line.sku, line.name].filter(Boolean).join(" · ")}</span>
            <span className="tabular-nums" style={{ color: A.label }}>{lineText(line, props.currency, copy)}</span>
          </li>
        ))}
        {props.promisedDate && (!byDate || saved) ? (byDate && !oneDate ? moved : [{ lineId: "", sku: "", name: "", from: (byDate ? moved[0]?.from : null) ?? props.promisedDate.from }]).map((line) => (
          <li key={line.lineId} data-testid="ai-v2-order-change-date">
            <span className="block truncate" style={{ color: A.sub }} title={line.name}>{[line.sku, line.name].filter(Boolean).join(" · ") || copy.t("ai.v2.change.promised")}</span>
            <span className="tabular-nums" style={{ color: A.label }}>{line.from ? copy.day(line.from) : "—"} → {copy.day(savedDates?.date || props.promisedDate?.to || "")}</span>
          </li>
        )) : null}
      </ul>
      {saved ? (
        <p data-testid="ai-v2-order-change-saved" style={{ color: toneStyle(saved.waits ? "warning" : "success").color }}>{copy.t(saved.waits ? "ai.v2.change.waits" : "ai.v2.change.saved")}</p>
      ) : byDate ? (
        <PromisedDateForm
          props={props}
          copy={copy}
          call={call}
          onSaved={(done, dates) => {
            setSavedDates(dates);
            setSaved(done);
            onReceipt?.({ ...done, dates });
            changedElsewhere();
          }}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="button" data-testid="ai-v2-order-change-open" onClick={() => setOpen(true)} className="inline-flex min-h-9 items-center rounded-lg px-3 py-2 text-[13px] font-semibold text-white" style={{ background: A.blue }}>{copy.t("ai.v2.change.open")}</button>
          {props.approval ? <span data-testid="ai-v2-order-change-approval" style={{ color: A.sub }}>{copy.t("ai.v2.change.approval")}</span> : null}
        </div>
      )}
      {open ? (
        <Suspense fallback={null}>
          <OrderChangeWindow
            type={type}
            id={props.ref.id}
            number={props.ref.label}
            start={orderChangeStart(props)}
            keyFor={(version) => `ai-action:${orderChangeActionId(props.cardId, version)}`}
            onClose={() => setOpen(false)}
            onStale={() => { setOpen(false); changedElsewhere(); }}
            onSaved={({ version, waits }) => {
              const done: OrderChangeReceipt = { type, id: props.ref.id, waits, steps: [{ actionId: orderChangeActionId(props.cardId, version), action: "change_order" }] };
              setOpen(false);
              setSaved(done);
              onReceipt?.(done);
              changedElsewhere();
            }}
          />
        </Suspense>
      ) : null}
    </section>
  );
}
