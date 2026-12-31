import { useRef, useState } from "react";
import { CONFIRMED_RECORD_ACTIONS } from "../../../../../shared/assistant-record-actions.mjs";
import { A } from "../../../../components/ui";
import type { TranslationKey } from "../../../../i18n/I18n";
import { unitLabel } from "../../../../i18n/unitLabels";
import { apiJson } from "../../../../lib/api-client";
import { RefChip, cardStyle, toneStyle, usePartCopy, type Navigate, type PartCopy } from "./partKit";
import { linesText, recordActionErrorText, runRecordAction } from "./RecordActionsPart";
import type { ActionRecord, PartRef, RecordActionCode, RecordActionReceipt, RecordBatchProps, RecordBatchReceipt } from "./types";

// One step on several records at once (offer_record_actions with more): the
// requests waiting for this user's approval, or the approved ones to order.
// Each is a line, ticked; one button takes the step on those still ticked,
// after the same second click the single card asks. They go one after another
// through the routes the pages use, each with its own version and idempotency
// key, so one that fails says why on its line and the others stand.

type RowState = { ticked: boolean; version: number; error: string };

// The amount of the ticked records, when every one shows one in one currency.
export function batchTotal(records: ActionRecord[]) {
  const amounts = records.map((record) => record.amount);
  const currency = amounts[0]?.currency;
  if (!currency || amounts.some((entry) => !entry || entry.amount === null || entry.currency !== currency)) return null;
  return { amount: Math.round(amounts.reduce((sum, entry) => sum + Number(entry?.amount) * 100, 0)) / 100, currency };
}

// The item by its code and name when the record is for one, else its lines.
const onlyLine = (record: ActionRecord) => (record.lineCount === 1 && record.lines[0]?.name ? record.lines[0] : null);
const whatOf = (record: ActionRecord, copy: PartCopy) => {
  const line = onlyLine(record);
  return line ? [line.sku, line.name].filter(Boolean).join(" ") : linesText(record, copy);
};
const detailsOf = (record: ActionRecord, copy: PartCopy) => [
  onlyLine(record) && record.lines[0].quantity !== null ? [copy.number(record.lines[0].quantity), record.lines[0].unit ? unitLabel(record.lines[0].unit, copy.language, record.lines[0].quantity) : ""].filter(Boolean).join(" ") : "",
  record.suppliers.join(", "),
  record.neededBy ? copy.t("ai.v2.form.needByDay", { date: copy.day(record.neededBy) }) : "",
  record.amount && record.amount.amount !== null ? copy.money(record.amount.amount, record.amount.currency) : "",
].filter(Boolean).join(" · ");

export function RecordBatchPart({ props, language, onNavigate, receipt = null, onReceipt, post = (url, body) => apiJson(url, { method: "POST", body: JSON.stringify(body) }), get = (url) => apiJson(url), initialConfirm = false }: {
  props: RecordBatchProps;
  language?: string;
  onNavigate?: Navigate;
  // What this card already did, when an earlier answer is shown again.
  receipt?: RecordBatchReceipt | null;
  onReceipt?: (receipt: RecordBatchReceipt) => void;
  post?: (url: string, body: unknown) => Promise<unknown>;
  get?: (url: string) => Promise<unknown>;
  // The confirming question shown from the start (tests render it so).
  initialConfirm?: boolean;
}) {
  const copy = usePartCopy(language);
  const { action, records } = props;
  const [states, setStates] = useState<Record<string, RowState>>(() => Object.fromEntries(records.map((record) => [record.ref.id, { ticked: true, version: record.version, error: "" }])));
  const [done, setDone] = useState<RecordActionReceipt[]>(receipt?.batch || []);
  const [confirming, setConfirming] = useState(initialConfirm);
  // The record whose Reject was clicked, and the reason being written.
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null);
  // Which of the ticked records is being worked on.
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);
  // Set at once on a click, so a second click before the card redraws takes nothing.
  const busyRef = useRef(false);
  const busy = progress !== null;
  const doneOf = (id: string) => done.find((row) => row.id === id);
  const update = (id: string, next: Partial<RowState>) => setStates((current) => ({ ...current, [id]: { ...current[id], ...next } }));
  const chosen = records.filter((record) => !doneOf(record.ref.id) && states[record.ref.id].ticked);
  const total = batchTotal(chosen);

  // The card's step on the ticked records, or Reject on one of them.
  const take = async (taken: ActionRecord[], step: RecordActionCode = action, reason = "") => {
    if (busyRef.current || !taken.length) return;
    busyRef.current = true;
    setConfirming(false);
    let all = done;
    try {
      for (const [index, record] of taken.entries()) {
        const { id } = record.ref;
        setProgress({ at: index + 1, of: taken.length });
        update(id, { error: "" });
        const outcome = await runRecordAction({ record, cardId: `${props.cardId}:r${records.indexOf(record)}`, state: { status: record.status, version: states[id].version }, action: step, reason, post, get });
        if (outcome.status === "done") {
          all = [...all, { type: record.type, id, status: outcome.record.status, version: outcome.record.version, steps: [outcome.step] }];
          setDone(all);
          onReceipt?.({ batch: all });
          if (step === "reject") setRejecting(null);
        } else if (outcome.status === "changed") {
          update(id, { version: outcome.record.version, ticked: outcome.record.status === record.status, error: outcome.record.status === record.status ? copy.t("ai.v2.actions.changed") : recordActionErrorText(outcome.code, copy.language) });
        } else update(id, { error: recordActionErrorText(outcome.code, copy.language) });
      }
    } finally {
      busyRef.current = false;
      setProgress(null);
    }
  };
  const count = copy.number(chosen.length);
  const label = chosen.length ? copy.t(`ai.v2.batch.button.${action}` as TranslationKey, { count }) : copy.t("ai.v2.batch.none");

  return (
    <section data-testid="ai-v2-record-batch" data-card-id={props.cardId} data-action={action} lang={copy.language} className="space-y-2.5 rounded-xl p-3 text-[13px]" style={cardStyle}>
      <p className="text-[12px]" style={{ color: A.sub }}>{copy.t(`ai.v2.batch.title.${records[0].type}.${action}` as TranslationKey)}</p>
      <ul className="space-y-2">
        {records.map((record) => {
          const { id, label: number } = record.ref;
          const state = states[id];
          const taken = doneOf(id);
          const created: PartRef[] = taken?.steps.flatMap((step) => step.created) || [];
          return (
            <li key={id} data-testid="ai-v2-batch-row" data-record={number} data-done={taken ? "true" : "false"} className="flex items-start gap-2">
              <input type="checkbox" className="mt-1 shrink-0" checked={Boolean(taken) || state.ticked} disabled={busy || Boolean(taken)} aria-label={copy.t("ai.v2.batch.include", { record: number })} onChange={(event) => update(id, { ticked: event.target.checked })} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  <RefChip value={record.ref} onNavigate={onNavigate} />
                  <span className="min-w-0" style={{ color: A.label }}>{whatOf(record, copy)}</span>
                </p>
                <p data-testid="ai-v2-batch-details" className="mt-0.5 text-[12px]" style={{ color: A.sub }}>{detailsOf(record, copy)}</p>
                {taken ? (
                  <p data-testid="ai-v2-batch-done" className="mt-0.5 flex flex-wrap items-center gap-1.5" style={{ color: toneStyle("success").color }}>
                    {copy.t(`ai.v2.actions.done.${record.type}.${taken.steps[0]?.action || action}` as TranslationKey)}
                    {created.map((ref) => <RefChip key={`${ref.type}:${ref.id}`} value={ref} onNavigate={onNavigate} />)}
                  </p>
                ) : null}
                {state.error && !taken ? <p role="alert" data-testid="ai-v2-batch-error" className="mt-0.5" style={{ color: toneStyle("danger").color }}>{state.error}</p> : null}
                {rejecting?.id === id && !taken ? (
                  <div data-testid="ai-v2-batch-reject-form" className="mt-1.5 space-y-2">
                    <label className="block space-y-0.5">
                      <span className="block text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.actions.reasonLabel")}</span>
                      <input type="text" data-testid="ai-v2-batch-reason" value={rejecting.reason} maxLength={500} disabled={busy} onChange={(event) => setRejecting({ id, reason: event.target.value })} className="min-h-9 w-full rounded-lg px-2 py-1.5 text-[13px]" style={{ border: `1px solid ${A.gray4}`, background: A.white, color: A.label }} />
                    </label>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <button type="button" data-testid="ai-v2-batch-reject-confirm" disabled={busy || !rejecting.reason.trim()} onClick={() => void take([record], "reject", rejecting.reason)} className="inline-flex min-h-9 items-center rounded-lg px-3 py-2 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50" style={{ background: toneStyle("danger").color }}>{copy.t("ai.v2.actions.confirmButton.reject")}</button>
                      <button type="button" disabled={busy} onClick={() => setRejecting(null)} className="text-[13px] font-medium hover:underline disabled:opacity-50 max-sm:min-h-9" style={{ color: A.blue }}>{copy.t("ai.v2.actions.back")}</button>
                    </div>
                  </div>
                ) : null}
              </div>
              {props.rejectable && !taken && rejecting?.id !== id ? <button type="button" data-testid="ai-v2-batch-reject" disabled={busy} onClick={() => { setConfirming(false); setRejecting({ id, reason: "" }); }} aria-label={copy.t("ai.v2.batch.rejectOne", { record: number })} className="shrink-0 text-[13px] font-medium hover:underline disabled:opacity-50 max-sm:min-h-9" style={{ color: A.blue }}>{copy.t(`ai.v2.actions.button.${record.type}.reject` as TranslationKey)}</button> : null}
            </li>
          );
        })}
      </ul>
      {confirming && chosen.length ? (
        <div data-testid="ai-v2-batch-confirm" className="space-y-2">
          <p style={{ color: A.label }}>{copy.t(`ai.v2.batch.confirm.${action}` as TranslationKey, { count, total: total ? copy.t("ai.v2.batch.total", { amount: copy.money(total.amount, total.currency) }) : "" })}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button type="button" data-testid="ai-v2-batch-confirm-button" data-primary="true" onClick={() => void take(chosen)} className="inline-flex min-h-9 items-center rounded-lg px-3 py-2 text-[13px] font-semibold text-white" style={{ background: A.blue }}>{copy.t(`ai.v2.actions.confirmButton.${action}` as TranslationKey)}</button>
            <button type="button" onClick={() => setConfirming(false)} className="text-[13px] font-medium hover:underline max-sm:min-h-9" style={{ color: A.blue }}>{copy.t("ai.v2.actions.back")}</button>
          </div>
        </div>
      ) : records.some((record) => !doneOf(record.ref.id)) ? (
        <button
          type="button"
          data-testid="ai-v2-batch-button"
          data-primary="true"
          disabled={busy || !chosen.length || rejecting !== null}
          onClick={() => { if (CONFIRMED_RECORD_ACTIONS.includes(action)) setConfirming(true); else void take(chosen); }}
          className="inline-flex min-h-9 items-center rounded-lg px-3 py-2 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          style={{ background: A.blue }}
        >
          {progress ? copy.t("ai.v2.batch.working", { done: copy.number(progress.at), count: copy.number(progress.of) }) : label}
        </button>
      ) : null}
    </section>
  );
}
