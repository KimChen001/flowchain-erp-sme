import { useRef, useState } from "react";
import { A } from "../../../../components/ui";
import { unitLabel } from "../../../../i18n/unitLabels";
import { ApiError, apiJson } from "../../../../lib/api-client";
import { REORDER_POINT_SAVED_EVENT } from "../../../inventory/reorderPointSaved";
import { RefChip, cardStyle, toneStyle, usePartCopy, type Navigate } from "./partKit";
import { recordActionErrorText } from "./RecordActionsPart";
import type { ReorderPointRow, ReorderPointSaved, ReorderPointsProps, ReorderPointsReceipt } from "./types";

// The reorder point card (suggest_reorder_points): each item with its
// recorded reorder point and a field that starts at the suggested one, or at
// the value the user typed. Nothing changes until the user clicks Save; the
// user's own session then calls the item update the item and Reorder list
// pages use, which checks the role and the item's version and writes the
// audit row. An item changed since the card was shown is read again and
// never overwritten.

type Patch = (url: string, body: unknown) => Promise<unknown>;
type Get = (url: string) => Promise<unknown>;
type ItemReply = { item?: { version?: number; reorderPoint?: number | string | null } };
type RowState = { text: string; ticked: boolean; recorded: number | null; version: number; error: string };
export type ReorderPointOutcome =
  | { status: "saved"; version: number }
  | { status: "changed"; version: number; recorded: number | null }
  | { status: "failed"; code: string };

const itemUrl = (id: string) => `/api/master-data/items/${encodeURIComponent(id)}`;
const positive = (value: unknown) => {
  const number = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(number) && number > 0 ? number : null;
};

// The save's id: the card, the item and the version it was saved from, which
// the server checks against the item's audit row before it notes the change.
export const reorderPointActionId = (cardId: string, id: string, version: number) => `${cardId}:${id}:set_reorder_point:v${version}`;

export async function saveReorderPoint({ id, value, version, patch, get }: { id: string; value: number; version: number; patch: Patch; get: Get }): Promise<ReorderPointOutcome> {
  try {
    const reply = (await patch(itemUrl(id), { reorderPoint: value, expectedVersion: version })) as ItemReply;
    return { status: "saved", version: Number(reply?.item?.version ?? version + 1) };
  } catch (failure) {
    const code = failure instanceof ApiError ? failure.code || "" : String((failure as { code?: unknown })?.code || "");
    if (code !== "VERSION_CONFLICT") return { status: "failed", code };
    try {
      const { item } = (await get(itemUrl(id))) as ItemReply;
      return { status: "changed", version: Number(item?.version ?? version), recorded: positive(item?.reorderPoint) };
    } catch {
      return { status: "failed", code };
    }
  }
}

export function ReorderPointsPart({ props, language, onNavigate, receipt = null, onReceipt, patch = (url, body) => apiJson(url, { method: "PATCH", body: JSON.stringify(body) }), get = (url) => apiJson(url) }: {
  props: ReorderPointsProps;
  language?: string;
  onNavigate?: Navigate;
  // What this card already saved, when an earlier answer is shown again.
  receipt?: ReorderPointsReceipt | null;
  onReceipt?: (receipt: ReorderPointsReceipt) => void;
  patch?: Patch;
  get?: Get;
}) {
  const copy = usePartCopy(language);
  const many = props.rows.length > 1;
  const [states, setStates] = useState<Record<string, RowState>>(() => Object.fromEntries(props.rows.map((row) => {
    const start = row.value ?? row.recorded;
    return [row.ref.id, { text: start === null ? "" : String(start), ticked: true, recorded: row.recorded, version: row.version, error: "" }];
  })));
  const [saved, setSaved] = useState<ReorderPointSaved[]>(receipt?.saved || []);
  const [busy, setBusy] = useState(false);
  // Set at once on a click, so a second click before the card redraws saves nothing.
  const busyRef = useRef(false);

  const savedRow = (row: ReorderPointRow) => saved.find((entry) => entry.id === row.ref.id);
  const update = (id: string, next: Partial<RowState>) => setStates((current) => ({ ...current, [id]: { ...current[id], ...next } }));
  // What Save would change: ticked, not saved yet, and not the recorded value.
  const pending = props.rows.filter((row) => {
    const state = states[row.ref.id];
    return !savedRow(row) && state.ticked && positive(state.text) !== state.recorded;
  });
  const unitOf = (row: ReorderPointRow) => (row.unit ? unitLabel(row.unit, copy.language) : "");
  const quantity = (value: number | null, unit: string) => (value === null ? copy.t("ai.v2.point.none") : copy.value(value, "quantity", null, unit));

  const save = async () => {
    if (busyRef.current || !pending.length) return;
    const invalid = pending.filter((row) => positive(states[row.ref.id].text) === null);
    if (invalid.length) {
      for (const row of invalid) update(row.ref.id, { error: copy.t("ai.v2.point.invalid") });
      return;
    }
    busyRef.current = true;
    setBusy(true);
    let all = saved;
    try {
      for (const row of pending) {
        const state = states[row.ref.id];
        const to = positive(state.text) as number;
        const outcome = await saveReorderPoint({ id: row.ref.id, value: to, version: state.version, patch, get });
        if (outcome.status === "saved") {
          all = [...all, { id: row.ref.id, from: state.recorded, to, version: outcome.version, actionId: reorderPointActionId(props.cardId, row.ref.id, state.version) }];
          setSaved(all);
          onReceipt?.({ saved: all });
        } else if (outcome.status === "changed") {
          update(row.ref.id, { version: outcome.version, recorded: outcome.recorded, error: copy.t("ai.v2.point.changed") });
        } else update(row.ref.id, { error: recordActionErrorText(outcome.code, copy.language) });
      }
    } finally {
      if (all !== saved && typeof window !== "undefined") window.dispatchEvent(new Event(REORDER_POINT_SAVED_EVENT));
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section data-testid="ai-v2-reorder-points" data-card-id={props.cardId} lang={copy.language} className="space-y-2.5 rounded-xl p-3 text-[13px]" style={cardStyle}>
      <p className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.point.title")}</p>
      {props.rows.map((row) => {
        const state = states[row.ref.id];
        const done = savedRow(row);
        const sku = row.ref.label;
        const unit = unitOf(row);
        const field = unit ? copy.t("ai.v2.point.field", { sku, unit }) : copy.t("ai.v2.point.fieldNoUnit", { sku });
        return (
          <div key={row.ref.id} data-testid="ai-v2-reorder-point" data-item={sku} data-saved={done ? "true" : "false"} className="space-y-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              {many && !done ? <input type="checkbox" checked={state.ticked} disabled={busy} aria-label={copy.t("ai.v2.point.include", { sku })} onChange={(event) => update(row.ref.id, { ticked: event.target.checked })} /> : null}
              <span className="shrink-0"><RefChip value={row.ref} onNavigate={onNavigate} /></span>
              <span className="truncate" style={{ color: A.label }} title={row.name}>{row.name}</span>
            </div>
            {done ? (
              <p data-testid="ai-v2-reorder-point-saved" style={{ color: toneStyle("success").color }}>
                {quantity(done.from, "")} → {quantity(done.to, unit)} · {copy.t("ai.v2.point.saved")}
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1" style={{ color: A.sub }}>
                <span className="whitespace-nowrap">{state.recorded === null ? copy.t("ai.v2.point.none") : copy.t("ai.v2.point.now", { value: copy.number(state.recorded) })}</span>
                <span aria-hidden="true">→</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  data-testid="ai-v2-reorder-point-value"
                  aria-label={field}
                  aria-invalid={state.error ? "true" : undefined}
                  value={state.text}
                  disabled={busy || !state.ticked}
                  onChange={(event) => update(row.ref.id, { text: event.target.value, error: "" })}
                  // With more rows Save is the button's: Enter in one field would save them all.
                  onKeyDown={(event) => { if (event.key === "Enter" && !many) void save(); }}
                  className="min-h-9 w-24 rounded-lg px-2 py-1.5 text-[13px] tabular-nums disabled:opacity-50"
                  style={{ border: `1px solid ${A.gray4}`, background: A.white, color: A.label }}
                />
                {unit ? <span>{unit}</span> : null}
                {/* Said once the field holds another number; until then the field says it. */}
                {row.suggested !== null && positive(state.text) !== row.suggested ? <span data-testid="ai-v2-reorder-point-suggested" className="whitespace-nowrap">{copy.t("ai.v2.point.suggested", { value: copy.number(row.suggested) })}</span> : null}
              </div>
            )}
            {row.orderUpTo && (done ? done.to : positive(state.text) ?? 0) >= row.orderUpTo ? <p data-testid="ai-v2-reorder-point-level" className="text-[12px]" style={{ color: toneStyle("warning").color }}>{copy.t("ai.v2.point.level", { level: quantity(row.orderUpTo, unit) })}</p> : null}
            {state.error && !done ? <p role="alert" data-testid="ai-v2-reorder-point-error" style={{ color: toneStyle("danger").color }}>{state.error}</p> : null}
          </div>
        );
      })}
      {props.rows.some((row) => !savedRow(row)) ? (
        <button type="button" data-testid="ai-v2-reorder-points-save" disabled={busy || !pending.length} onClick={() => void save()} className="inline-flex min-h-9 items-center rounded-lg px-3 py-2 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50" style={{ background: A.blue }}>
          {busy ? copy.t("ai.v2.point.saving") : pending.length > 1 ? copy.t("ai.v2.point.saveMany", { count: copy.number(pending.length) }) : copy.t("ai.v2.point.save")}
        </button>
      ) : null}
    </section>
  );
}
