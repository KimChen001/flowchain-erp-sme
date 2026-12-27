import { useState } from "react";
import { CalendarClock, ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { A } from "../../../components/ui";
import { businessEntityRouteRegistry } from "../../../components/business/businessEntityRoutes";
import { isTranslationKey, translate, useI18n, type TranslationKey } from "../../../i18n/I18n";
import { apiErrorText } from "../../../lib/apiErrorText";
import { createSecureClientMutationId } from "../../../lib/client-id";
import { formatCalendarDay, formatLocaleAmount } from "../../../lib/format";
import type { Navigate } from "./parts/partKit";
import { changeStandingInstruction, createStandingInstruction, previewStandingInstruction, runStandingInstruction, switchStandingInstruction, type InstructionList, type InstructionNews, type InstructionPreview, type InstructionSpec, type InstructionTrigger, type StandingInstruction } from "./instructionsClient";

const REQUEST_ROUTE = businessEntityRouteRegistry.purchase_request.listRouteId;
const WARNING = "#B45309";
const FAILED = ["That did not work. Try again.", "没有成功，请重试。"] as const;
const OWN_ERRORS = {
  AUTOMATION_NOT_ALLOWED: ["Your role cannot draft these requests. Ask an administrator.", "你的角色不能起草这些申请，请联系管理员。"],
  AUTOMATION_NEEDS_EVERY_WAREHOUSE: ["A reorder point covers every warehouse, and you see only some of them.", "补货点按全部仓库计算，而你只能看到其中一部分。"],
  AUTOMATION_RECORDS_NOT_READ: ["There are too many records to read at once, so nothing was drafted.", "记录太多，一次读不完，所以没有起草。"],
  AUTOMATION_RUN_IN_PROGRESS: ["Another one is running. Try again in a minute.", "另一个任务正在运行，请过一分钟再试。"],
  AUTOMATION_RULE_LIMIT: ["This workspace has as many as it can keep. Switch one off first.", "工作区的定时任务已到上限，请先关闭一个。"],
  AUTOMATION_RULE_CHANGED: ["It was changed somewhere else. Open this list again.", "它在别处被改过，请重新打开这个列表。"],
  AUTOMATION_RULE_NOT_ON: ["It is not switched on.", "它还没有开启。"],
} as const;

function useInstructionCopy() {
  const { language, locale, timezone, formatDateTime, formatNumber } = useI18n();
  const t = (key: TranslationKey, variables?: Record<string, string | number>) => translate(language, key, variables);
  return {
    language,
    timezone,
    t,
    formatDateTime,
    // "3 items left out", "1 item left out".
    count: (key: "items" | "leftOut" | "run.drafted" | "check.requests" | "news.ready", n: number, variables?: Record<string, string>) =>
      t(`ai.v2.instructions.${key}${n === 1 ? ".one" : ""}` as TranslationKey, { n: formatNumber(n), ...variables }),
    day: (value: string) => formatCalendarDay(value, locale),
    money: (value: number, currency: string) => formatLocaleAmount(value, currency, locale, { maximumFractionDigits: 2 }),
    known: (prefix: string, code: string) => { const key = `ai.v2.instructions.${prefix}.${code}`; return isTranslationKey(key) ? t(key) : ""; },
    // The day's name is copy, not a formatted date: 1 is Monday.
    when: ({ frequency, weekday, time }: InstructionTrigger) => t("ai.v2.instructions.when", { days: t(`ai.v2.instructions.days.${frequency === "weekly" ? weekday : "daily"}` as TranslationKey), time }),
  };
}

// The assistant's first words after a run: one short line each, above what
// needs attention. Pressing one opens the list.
export function InstructionNewsRows({ news, onOpen }: { news: InstructionNews[]; onOpen: () => void }) {
  const { t, count } = useInstructionCopy();
  return news.map((line) => (
    <button key={line.code} type="button" data-testid="ai-instruction-news" data-code={line.code} onClick={onOpen} className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13px] leading-snug hover:bg-slate-50" style={{ color: A.label }}>
      <CalendarClock size={15} className="shrink-0" style={{ color: line.code === "ready" ? A.blue : WARNING }} aria-hidden />
      <span className="min-w-0 flex-1">{line.code === "ready" ? count("news.ready", line.count) : t(`ai.v2.instructions.news.${line.code}`)}</span>
      <ChevronRight size={14} className="shrink-0" style={{ color: A.gray1 }} aria-hidden />
    </button>
  ));
}

// The user's standing instructions; an administrator sees everyone's and can
// switch them off. What each does, when, how the last run went, what it left.
export function StandingInstructions({ list, failed, onChanged, onNavigate }: {
  list: InstructionList | null;
  failed: boolean;
  onChanged: () => void | Promise<void>;
  onNavigate: Navigate;
}) {
  const { t } = useInstructionCopy();
  const [adding, setAdding] = useState(false);
  if (failed) {
    return (
      <div role="alert" data-testid="ai-instructions-failed" className="flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[13px]" style={{ background: A.gray6, color: A.gray1 }}>
        <span>{t("ai.v2.instructions.loadFailed")}</span>
        <button type="button" onClick={() => void onChanged()} className="min-h-9 font-medium" style={{ color: A.blue }}>{t("ai.v2.retry")}</button>
      </div>
    );
  }
  if (!list) return <p className="flex items-center gap-2 text-[13px]" style={{ color: A.gray1 }}><Loader2 size={14} className="animate-spin" aria-hidden />{t("ai.v2.instructions.loading")}</p>;
  return (
    <div className="space-y-2">
      {list.rules.length ? (
        <ul data-testid="ai-instructions-list" className="space-y-2">
          {list.rules.map((rule) => <InstructionRow key={rule.id} rule={rule} onChanged={onChanged} onNavigate={onNavigate} />)}
        </ul>
      ) : adding ? null : <p data-testid="ai-instructions-empty" className="text-[13px]" style={{ color: A.gray1 }}>{t("ai.v2.instructions.empty")}</p>}
      {adding ? <div className={cardClass} style={cardStyle}><InstructionForm onChanged={onChanged} onClose={() => setAdding(false)} /></div>
        : list.canInstruct ? <button type="button" data-testid="ai-instruction-new" onClick={() => setAdding(true)} className={buttonClass} style={plainButton}>{t(list.rules.some((rule) => rule.mine) ? "ai.v2.instructions.another" : "ai.v2.instructions.new")}</button> : null}
    </div>
  );
}

const cardClass = "space-y-1.5 rounded-xl bg-white px-3 py-3 text-[13px] leading-snug";
const cardStyle = { border: `1px solid ${A.gray4}`, color: A.label };
const buttonClass = "min-h-9 rounded-lg px-3 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-60";
const plainButton = { color: A.label, border: `1px solid ${A.gray4}` };
const fieldClass = "mt-1 block min-h-9 w-full rounded-lg bg-white px-2 text-[13px]";

// One request at a time, with its failure in the interface language.
function useAct() {
  const { language } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (reason) {
      setError(apiErrorText(reason, language, FAILED, OWN_ERRORS));
    } finally {
      setBusy(false);
    }
  }
  return { busy, act, clear: () => setError(""), problem: error ? <p role="alert" data-testid="ai-instruction-error" style={{ color: "#B91C1C" }}>{error}</p> : null };
}

// What it would make from today's records, and with `limits` the most one run may.
function InstructionCheck({ plan, limits }: { plan: InstructionPreview["plan"]; limits?: InstructionSpec["limits"] }) {
  const { t, count, money } = useInstructionCopy();
  return (
    <div data-testid="ai-instruction-check" className="space-y-1 rounded-lg px-3 py-2" style={{ background: A.gray6 }}>
      <p>{plan.requests.length ? count("check.requests", plan.requests.length) : t("ai.v2.instructions.check.nothing")}</p>
      {plan.requests.map((request) => <p key={request.supplierId} style={{ color: A.gray1 }}>{[request.supplierName, count("items", request.lines.length), money(request.amount, plan.currency)].filter(Boolean).join(" · ")}</p>)}
      {plan.counts.leftOut ? <p style={{ color: A.gray1 }}>{count("leftOut", plan.counts.leftOut)}</p> : null}
      {limits ? <p style={{ color: A.gray1 }}>{t("ai.v2.instructions.limits", { n: limits.drafts, amount: money(limits.amount, plan.currency) })}</p> : null}
    </div>
  );
}

// Setting one up, or changing when one of the user's own runs. The first click
// shows what it would do; only the second saves it.
function InstructionForm({ rule, onChanged, onClose }: { rule?: StandingInstruction; onChanged: () => void | Promise<void>; onClose: () => void }) {
  const { t, timezone } = useInstructionCopy();
  const { busy, act, problem } = useAct();
  const [days, setDays] = useState(rule?.trigger.frequency === "daily" ? "daily" : String(rule?.trigger.weekday || 1));
  const [time, setTime] = useState(rule?.trigger.time || "08:00");
  const [checked, setChecked] = useState<InstructionPreview | null>(null);
  const trigger: InstructionTrigger = days === "daily" ? { frequency: "daily", weekday: null, time } : { frequency: "weekly", weekday: Number(days), time };
  const look = () => act(async () => setChecked(await previewStandingInstruction(rule ? { ...rule, trigger } : { template: "reorder_drafts", trigger })));
  const save = (preview: InstructionPreview) => act(async () => {
    await (rule ? changeStandingInstruction(rule, preview) : createStandingInstruction(preview));
    await onChanged();
    onClose();
  });
  return (
    <form data-testid="ai-instruction-form" className="space-y-2" onSubmit={(event) => { event.preventDefault(); void (checked ? save(checked) : look()); }}>
      <p className="font-medium">{t(`ai.v2.instructions.template.${rule?.template || "reorder_drafts"}`)}</p>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="block text-[12px]" style={{ color: A.gray1 }}>{t("ai.v2.instructions.form.days")}</span>
          <select data-testid="ai-instruction-days" value={days} disabled={busy} onChange={(event) => { setDays(event.target.value); setChecked(null); }} className={fieldClass} style={plainButton}>
            {["daily", 1, 2, 3, 4, 5, 6, 7].map((value) => <option key={value} value={value}>{t(`ai.v2.instructions.days.${value}` as TranslationKey)}</option>)}
          </select>
        </label>
        <label>
          <span className="block text-[12px]" style={{ color: A.gray1 }}>{t("ai.v2.instructions.form.time")}</span>
          <input data-testid="ai-instruction-time" type="time" required value={time} disabled={busy} onChange={(event) => { setTime(event.target.value); setChecked(null); }} className={fieldClass} style={plainButton} />
        </label>
      </div>
      <p className="text-[12px]" style={{ color: A.gray1 }}>{t("ai.v2.instructions.form.zone", { zone: timezone.replace(/_/g, " ") })}</p>
      {checked ? <InstructionCheck plan={checked.plan} limits={checked.spec.limits} /> : null}
      {problem}
      <div className="flex flex-wrap gap-2">
        <button type="submit" data-testid={checked ? "ai-instruction-save" : "ai-instruction-look"} disabled={busy || !time} className={`${buttonClass} text-white`} style={{ background: A.blue }}>{t(checked ? (rule ? "ai.v2.instructions.save" : "ai.v2.instructions.switchOn") : "ai.v2.instructions.look")}</button>
        <button type="button" data-testid="ai-instruction-close" disabled={busy} onClick={onClose} className={buttonClass} style={plainButton}>{t("ai.v2.instructions.cancel")}</button>
        {busy ? <Loader2 size={14} className="animate-spin self-center" style={{ color: A.gray1 }} aria-hidden /> : null}
      </div>
    </form>
  );
}

function InstructionRow({ rule, onChanged, onNavigate }: { rule: StandingInstruction; onChanged: () => void | Promise<void>; onNavigate: Navigate }) {
  const { t, count, day, known, when, formatDateTime } = useInstructionCopy();
  const { busy, act, clear, problem } = useAct();
  const [changing, setChanging] = useState(false);
  const [leftOutOpen, setLeftOutOpen] = useState(false);
  // What it would do now, shown before it is switched on or run: the second
  // click is on what the first one showed.
  const [check, setCheck] = useState<{ purpose: "on" | "run"; preview: InstructionPreview; requestKey: string } | null>(null);

  const change = (work: () => Promise<unknown>) => act(async () => { await work(); setCheck(null); await onChanged(); });
  const look = (purpose: "on" | "run") => act(async () => setCheck({ purpose, preview: await previewStandingInstruction(rule), requestKey: createSecureClientMutationId("run") }));

  const { lastRun, waitingDrafts } = rule;
  const drafted = lastRun?.counts?.requests || 0;
  const leftOut = lastRun?.state === "done" ? lastRun.counts?.leftOut || 0 : 0;
  const ran = lastRun ? formatDateTime(lastRun.startedAt) : "";
  const last = !lastRun ? t("ai.v2.instructions.run.none")
    : lastRun.state === "running" ? t("ai.v2.instructions.run.running")
      : lastRun.state === "failed" ? t("ai.v2.instructions.run.failed", { at: ran })
        : lastRun.state === "skipped" ? ""
          : drafted ? count("run.drafted", drafted, { at: ran }) : t(leftOut ? "ai.v2.instructions.run.noneDrafted" : "ai.v2.instructions.run.nothing", { at: ran });
  const planned = check?.preview.plan;

  if (changing) return <li data-testid="ai-instruction" data-rule-id={rule.id} data-state={rule.state} className={cardClass} style={cardStyle}><InstructionForm rule={rule} onChanged={onChanged} onClose={() => setChanging(false)} /></li>;
  return (
    <li data-testid="ai-instruction" data-rule-id={rule.id} data-state={rule.state} className={cardClass} style={cardStyle}>
      <p className="font-medium">{t(`ai.v2.instructions.template.${rule.template}`)}</p>
      <p data-testid="ai-instruction-when" style={{ color: A.gray1 }}>
        {when(rule.trigger)}
        {rule.nextRunOn ? ` · ${t("ai.v2.instructions.next", { day: day(rule.nextRunOn) })}` : ""}
        {rule.state === "off" ? ` · ${t("ai.v2.instructions.off")}` : ""}
        {rule.mine || !rule.owner.name ? "" : ` · ${t("ai.v2.instructions.by", { name: rule.owner.name })}`}
      </p>
      {rule.state === "paused" ? <p data-testid="ai-instruction-paused" style={{ color: WARNING }}>{known("pause", rule.pauseReason || "") || t("ai.v2.instructions.paused")}</p> : null}
      {last ? <p data-testid="ai-instruction-last" style={{ color: lastRun?.state === "failed" ? WARNING : A.gray1 }}>{last}</p> : null}
      {waitingDrafts.count ? (
        <p data-testid="ai-instruction-drafts" className="flex flex-wrap gap-x-3 gap-y-1">
          <span style={{ color: A.gray1 }}>{t("ai.v2.instructions.waiting")}</span>
          {waitingDrafts.documents.map((entry) => (
            <button key={entry.id} type="button" title={entry.supplierName || undefined} onClick={() => onNavigate(REQUEST_ROUTE, { entityType: "purchase_request", entityId: entry.id }, { returnTo: "ai", source: "ai", entityLabel: entry.number })} className="font-medium" style={{ color: A.blue }}>{entry.number}</button>
          ))}
          {waitingDrafts.count > waitingDrafts.documents.length ? <span style={{ color: A.gray1 }}>{t("ai.v2.instructions.more", { n: waitingDrafts.count - waitingDrafts.documents.length })}</span> : null}
        </p>
      ) : null}
      {leftOut ? (
        <div>
          <button type="button" data-testid="ai-instruction-left-out" aria-expanded={leftOutOpen} onClick={() => setLeftOutOpen((value) => !value)} className="inline-flex min-h-9 items-center gap-1" style={{ color: A.gray1 }}>
            {leftOutOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
            {count("leftOut", leftOut)}
          </button>
          {leftOutOpen ? (
            <ul className="space-y-1 pl-5" style={{ color: A.gray1 }}>
              {(lastRun?.leftOut || []).map((entry) => <li key={entry.itemId}><span style={{ color: A.label }}>{entry.sku || entry.itemName || entry.itemId}</span> · {known("reason", entry.reason) || t("ai.v2.instructions.reason.refused")}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
      {planned ? <InstructionCheck plan={planned} /> : null}
      {problem}
      <div className="flex flex-wrap gap-2 pt-1">
        {check ? (
          <>
            {check.purpose === "on" ? <button type="button" data-testid="ai-instruction-confirm" disabled={busy} onClick={() => void change(() => switchStandingInstruction(rule.id, true, check.preview.fingerprint))} className={`${buttonClass} text-white`} style={{ background: A.blue }}>{t("ai.v2.instructions.switchOn")}</button>
              : planned?.requests.length ? <button type="button" data-testid="ai-instruction-confirm" disabled={busy} onClick={() => void change(() => runStandingInstruction(rule.id, check.requestKey))} className={`${buttonClass} text-white`} style={{ background: A.blue }}>{t("ai.v2.instructions.draftNow")}</button> : null}
            <button type="button" data-testid="ai-instruction-cancel" disabled={busy} onClick={() => { setCheck(null); clear(); }} className={buttonClass} style={plainButton}>{t("ai.v2.instructions.cancel")}</button>
          </>
        ) : (
          <>
            {rule.mine && rule.state === "on" ? <button type="button" data-testid="ai-instruction-run" disabled={busy} onClick={() => void look("run")} className={buttonClass} style={plainButton}>{t("ai.v2.instructions.runNow")}</button> : null}
            {rule.mine && rule.state === "on" ? <button type="button" data-testid="ai-instruction-change" disabled={busy} onClick={() => setChanging(true)} className={buttonClass} style={plainButton}>{t("ai.v2.instructions.change")}</button> : null}
            {rule.mine && rule.state !== "on" ? <button type="button" data-testid="ai-instruction-on" disabled={busy} onClick={() => void look("on")} className={buttonClass} style={plainButton}>{t("ai.v2.instructions.switchOn")}</button> : null}
            {rule.state !== "off" ? <button type="button" data-testid="ai-instruction-off" disabled={busy} onClick={() => void change(() => switchStandingInstruction(rule.id, false))} className={buttonClass} style={plainButton}>{t("ai.v2.instructions.switchOff")}</button> : null}
          </>
        )}
        {busy ? <Loader2 size={14} className="animate-spin self-center" style={{ color: A.gray1 }} aria-hidden /> : null}
      </div>
    </li>
  );
}
