import { useEffect, useState } from "react";
import { Link } from "react-router";
import { X } from "lucide-react";
import { A } from "../../components/ui";
import { LoadingLines } from "../../components/ui/loading";
import { apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { DecisionCard, decisionButtonClass, decisionRowProps, useAsideStatus, type TodayDecisions, type TodayRow } from "./DecisionCards";
import { useDecisionCopy } from "./decisionCopy";
import { useTodayRowFormat } from "./todayRowFormat";

// One step prepared on Today, taken on its record's own page (a late purchase
// order's follow-up to the supplier): the same card, draft and routes as on
// Today, without the line that names the record, which the page already does.
// What was done here is done on Today too. Once settled it says when, and the
// step can be taken again.
export default function RecordDecision({ decisionKey, title, onRecordDate, onClose }: { decisionKey: string; title: string; onRecordDate?: () => void; onClose: () => void }) {
  const t = useDecisionCopy();
  const [overview, setOverview] = useState<{ today: string; decisions?: TodayDecisions } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const load = async () => {
    try {
      setOverview(await apiJson("/api/home/overview"));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  useEffect(() => { void load(); }, [decisionKey]);
  const today = overview?.today || "";
  const { day, dateText, tone, kindLabel } = useTodayRowFormat(today);
  const decisions = overview?.decisions;
  const entry = decisions?.waiting?.find((item) => item.key === decisionKey);
  const settled = decisions?.setAside?.find((item) => item.key === decisionKey);
  const status = useAsideStatus(settled ? [settled] : [], day);
  const again = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiJson("/api/decision-items/reopen", { method: "POST", body: JSON.stringify({ key: decisionKey }) });
      await load();
    } catch (error) {
      setMessage(t("failed", { message: apiErrorText(error, t.language, ["Try again in a moment.", "请稍后重试。"]) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section data-testid="record-decision" aria-label={title}>
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-sm font-semibold leading-7" style={{ color: A.label }}>{title}</h2>
        <button type="button" onClick={onClose} aria-label={t("closePanel")} className="flex size-7 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 max-sm:size-9" style={{ color: A.gray1 }} data-testid="record-decision-close"><X size={15} aria-hidden /></button>
      </div>
      {failed || (overview && !decisions?.available) ? <p className="text-xs" style={{ color: A.sub }}>{t("chatUnavailable")} <Link to="/app/overview/risks" className="font-medium text-blue-600 hover:underline">{t("openToday")}</Link></p>
        : !overview ? <LoadingLines />
        : entry ? (
          <div {...decisionRowProps(entry)}>
            <DecisionCard key={entry.raisedAt || entry.key} entry={entry} onPage onRecordDate={onRecordDate} email={decisions?.supplierEmail?.canSend ? decisions.supplierEmail : null} canDecide={decisions?.canDecide === true} decideKinds={decisions?.canDecideKinds ?? null} today={today} day={day} dateText={dateText} tone={tone} kindLabel={kindLabel} labelOf={(row: TodayRow) => row.label} onChanged={() => { void load(); }} />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs" data-testid="record-decision-settled">
            <span style={{ color: A.label }}>{settled ? status(settled) : t("chatGone")}{settled?.decision === "chased" ? ` · ${t("chasedBack")}` : ""}</span>
            {settled && decisions?.canDecide ? <button type="button" disabled={busy} className={decisionButtonClass.secondary} onClick={() => void again()} data-testid="record-decision-again">{t(settled.decision === "chased" ? "chaseAgain" : "reopen")}</button> : null}
            {message ? <span style={{ color: A.sub }} role="status">{message}</span> : null}
          </div>
        )}
    </section>
  );
}
