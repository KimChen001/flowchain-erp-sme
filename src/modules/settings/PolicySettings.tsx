import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, RecoveryActions } from "../../components/ui";
import { focusFirstInvalid } from "../../components/ui/formLayout";
import { listButtonClass } from "../../components/ui/listLayout";
import { OpenRow } from "../../components/ui/OpenRow";
import { SwitchRow } from "../../components/ui/SwitchRow";
import { useI18n } from "../../i18n/I18n";
import { apiErrorText } from "../../lib/apiErrorText";
import { DOCUMENT_NUMBER_PREFIX_PATTERN, DOCUMENT_NUMBER_TYPES, formatDocumentNumber, numberingPeriod } from "../../../shared/document-numbering.mjs";
import { fetchAiWorkspaceStatus, fetchSettingsRuntime, saveSettingsSection, type AiWorkspaceStatus, type SettingsRuntime } from "./settingsRuntime";

// Document numbering, review policies and the assistant. Each page shows only
// the settings FlowChain reads (OPERATIONAL_SETTINGS_IN_EFFECT on the server);
// what else a section stores is sent back as it was, never dropped.

type Section = "numbering" | "review" | "ai";
type TranslationKey = Parameters<ReturnType<typeof useI18n>["t"]>[0];

const field = "h-9 rounded-lg border bg-white px-3 text-sm outline-none focus:border-blue-400";
const edge = (invalid: boolean) => (invalid ? "border-red-400" : "border-slate-200");

// A section as it is saved, and saving it: the reason in the interface
// language when it could not be, or "" once it was.
function useSection<K extends Section>(section: K) {
  const { t, language } = useI18n();
  const [saved, setSaved] = useState<SettingsRuntime[K] | null>(null);
  const [failed, setFailed] = useState("");
  const words = (error: unknown, key: TranslationKey) => apiErrorText(error, language, [t(key), t(key)]);
  useEffect(() => {
    fetchSettingsRuntime().then(settings => setSaved(settings[section])).catch(error => setFailed(words(error, "settings.loadFailed")));
  }, []);
  const save = async (next: SettingsRuntime[K]) => {
    try {
      setSaved((await saveSettingsSection(section, next)).settings);
      return "";
    } catch (error) { return words(error, "settings.saveFailed"); }
  };
  return { saved, failed, save };
}

// Switches of a section: shown moved at once, and moved back with the reason
// when the server refuses.
function useSwitches<K extends "review" | "ai">(saved: SettingsRuntime[K] | null, save: (next: SettingsRuntime[K]) => Promise<string>) {
  const [moving, setMoving] = useState<{ key: keyof SettingsRuntime[K]; on: boolean } | null>(null);
  const [problem, setProblem] = useState<{ key: keyof SettingsRuntime[K]; text: string } | null>(null);
  return (key: keyof SettingsRuntime[K], on: boolean, then?: () => void) => ({
    on: moving?.key === key ? moving.on : on,
    busy: moving !== null,
    problem: problem?.key === key ? problem.text : "",
    onChange: async (next: boolean) => {
      if (!saved) return;
      setMoving({ key, on: next });
      setProblem(null);
      const text = await save({ ...saved, [key]: next });
      setMoving(null);
      if (text) setProblem({ key, text }); else then?.();
    },
  });
}

function Waiting({ failed }: { failed: string }) {
  const { t } = useI18n();
  if (!failed) return <Card className="p-6"><div className="h-52 animate-pulse rounded-xl bg-slate-100" /></Card>;
  return <Card className="p-6"><div role="alert" className="text-sm text-red-600">{failed}</div><RecoveryActions actions={[{ key: "reload", label: t("settings.reload"), onClick: () => window.location.reload(), kind: "list" }]} /></Card>;
}

// The head of a card with fields to fill in: Save and Cancel come with the
// first change and go once it is saved, which a short line then says.
function FormHead({ title, line, dirty, saving, savedAt, problem, onCancel, onSave }: {
  title?: string; line: string; dirty: boolean; saving: boolean; savedAt: Date | null; problem: string; onCancel: () => void; onSave: () => void;
}) {
  const { t, locale } = useI18n();
  return <div className="px-5 py-3">
    <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1 basis-60">
        {title && <h2 className="text-lg font-semibold">{title}</h2>}
        <p className="text-sm text-slate-500">{line}</p>
      </div>
      {dirty || saving ? <div className="ml-auto flex gap-2">
        <button type="button" className={`${listButtonClass.secondary} !h-9`} disabled={saving} onClick={onCancel}>{t("settings.cancel")}</button>
        <button type="button" data-testid="settings-save" className={`${listButtonClass.primary} !h-9`} disabled={saving} onClick={onSave}>{t(saving ? "settings.saving" : "settings.save")}</button>
      </div> : savedAt && <span role="status" className="text-xs text-slate-500">{t("settings.savedAt", { time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(savedAt) })}</span>}
    </div>
    {problem && <p role="alert" className="mt-2 text-sm text-rose-700">{problem}</p>}
  </div>;
}

// The fields of a card, held apart from what is saved until Save.
function useDraft(saved: Record<string, string>, invalid: (values: Record<string, string>) => boolean, save: (values: Record<string, string>) => Promise<string>) {
  const root = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [problem, setProblem] = useState("");
  const values = { ...saved, ...draft };
  return {
    root, values,
    change: (key: string, value: string) => { setDraft(now => ({ ...now, [key]: value })); setSavedAt(null); setProblem(""); },
    head: {
      dirty: Object.keys(draft).some(key => draft[key] !== saved[key]), saving, savedAt, problem,
      onCancel: () => { setDraft({}); setProblem(""); },
      onSave: async () => {
        if (invalid(values)) { focusFirstInvalid(root.current); return; }
        setSaving(true);
        const text = await save(values);
        setSaving(false);
        setProblem(text);
        // What was typed after Save was pressed stays, not saved yet.
        if (!text) { setDraft(now => Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== values[key]))); setSavedAt(new Date()); }
      },
    },
  };
}

// Document numbers (shared/document-numbering.mjs): PREFIX-YYYYMM-NNNN per
// workspace, type and month, assigned when a document is saved. Only the
// prefix is a setting.
const typeOf = new Map<string, (typeof DOCUMENT_NUMBER_TYPES)[number]>(DOCUMENT_NUMBER_TYPES.map(entry => [entry.ruleId, entry]));
// Two types with one prefix: said under the one that was changed, not under
// the one that had it.
const prefixProblem = (prefixes: Record<string, string>, saved: Record<string, string>, id: string): TranslationKey | null => (
  !DOCUMENT_NUMBER_PREFIX_PATTERN.test(prefixes[id]) ? "settings.prefixInvalid"
    : prefixes[id] !== saved[id] && Object.entries(prefixes).some(([other, prefix]) => other !== id && prefix === prefixes[id]) ? "settings.conflict" : null
);

export function NumberingSettings() {
  const { t, language, timezone } = useI18n();
  const { saved, failed, save } = useSection("numbering");
  const rules = saved?.rules || [];
  const stored = Object.fromEntries(rules.map(rule => [rule.id, rule.prefix.toUpperCase()]));
  const form = useDraft(
    stored,
    prefixes => rules.some(rule => prefixProblem(prefixes, stored, rule.id)),
    prefixes => save({ rules: rules.map(rule => ({ ...rule, prefix: prefixes[rule.id] })) }),
  );
  if (!saved) return <Waiting failed={failed} />;
  const period = numberingPeriod(new Date(), timezone);
  return <Card data-testid="settings-numbering"><div ref={form.root}>
    <FormHead line={t("settings.numberingLine")} {...form.head} />
    <ul className="border-t border-slate-100 pb-1 lg:grid lg:grid-cols-2">{rules.map(rule => {
      const type = typeOf.get(rule.id);
      const name = type ? (language === "en-US" ? type.document : type.zh) : rule.document;
      const prefix = form.values[rule.id];
      const problem = prefixProblem(form.values, stored, rule.id);
      return <li key={rule.id} className="flex min-h-14 items-center gap-3 border-t border-slate-100 px-5 py-1.5 first:border-t-0 lg:[&:nth-child(2)]:border-t-0" data-testid={`settings-numbering-rule-${rule.id}`}>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-slate-900">{name}</div>
          <div id={`${rule.id}-under`} className={`text-xs ${problem ? "text-red-600" : "text-slate-500"}`}>{problem ? t(problem) : formatDocumentNumber(prefix, period, 1)}</div>
        </div>
        <input aria-label={t("settings.prefixFor", { document: name })} aria-invalid={Boolean(problem)} aria-describedby={`${rule.id}-under`} className={`${field} w-24 uppercase ${edge(Boolean(problem))}`} value={prefix} onChange={event => form.change(rule.id, event.target.value.replace(/[^a-z0-9]/gi, "").slice(0, 8).toUpperCase())} />
      </li>;
    })}</ul>
  </div></Card>;
}

const TOLERANCES = [
  { key: "quantityTolerance", label: "settings.tolerance.quantity", unit: "settings.tolerance.units" },
  { key: "pricePercentageTolerance", label: "settings.tolerance.pricePercentage", unit: "settings.tolerance.percent" },
  { key: "priceAbsoluteTolerance", label: "settings.tolerance.priceAbsolute", unit: "settings.tolerance.perUnit" },
  { key: "amountTolerance", label: "settings.tolerance.amount", unit: "settings.tolerance.perLine" },
] as const;

// Mirrors the server check: 0 or more, at most four decimal places, and the
// percentage no higher than 100.
function toleranceError(key: string, value: string | undefined): TranslationKey | null {
  const raw = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,4})?$/.test(raw)) return key === "pricePercentageTolerance" ? "settings.tolerance.percentInvalid" : "settings.tolerance.invalid";
  if (key === "pricePercentageTolerance" && Number(raw) > 100) return "settings.tolerance.percentInvalid";
  return null;
}

// Stored as "2.0000"; read as 2.
const plain = (value: string | undefined) => String(value ?? "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

export function ReviewSettings() {
  const { t } = useI18n();
  const { saved, failed, save } = useSection("review");
  const switchFor = useSwitches<"review">(saved, save);
  const stored = Object.fromEntries(TOLERANCES.map(({ key }) => [key, plain(saved?.[key])]));
  const form = useDraft(
    stored,
    values => TOLERANCES.some(({ key }) => toleranceError(key, values[key])),
    values => save({ ...saved!, ...Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== stored[key])) }),
  );
  if (!saved) return <Waiting failed={failed} />;
  return <div className="space-y-5" data-testid="settings-review">
    <Card><ul className="py-1">
      <SwitchRow testId="settings-approved-request-approves-po" title={t("settings.approvedRequestApprovesPo")} under={t("settings.approvedRequestApprovesPoHelp")} {...switchFor("approvedRequestApprovesPurchaseOrder", saved.approvedRequestApprovesPurchaseOrder !== false)} />
      <SwitchRow testId="settings-supplier-email" title={t("settings.supplierEmail")} under={t("settings.supplierEmailHelp")} {...switchFor("supplierFollowUpEmail", saved.supplierFollowUpEmail === true)} />
    </ul></Card>
    <Card data-testid="settings-review-tolerances"><div ref={form.root}>
      <FormHead title={t("settings.matchingTolerances")} line={t("settings.matchingTolerancesHelp")} {...form.head} />
      <ul className="border-t border-slate-100 pb-1">{TOLERANCES.map(({ key, label, unit }) => {
        const problem = toleranceError(key, form.values[key]);
        return <li key={key} className="flex min-h-12 items-center gap-3 border-t border-slate-100 px-5 py-1.5 first:border-t-0">
          <div className="min-w-0 flex-1">
            <label htmlFor={`settings-${key}`} className="text-sm font-medium text-slate-900">{t(label)}</label>
            {problem && <div id={`settings-${key}-problem`} className="text-xs text-red-600">{t(problem)}</div>}
          </div>
          <input id={`settings-${key}`} inputMode="decimal" aria-invalid={Boolean(problem)} aria-describedby={problem ? `settings-${key}-problem` : undefined} className={`${field} w-24 text-right tabular-nums ${edge(Boolean(problem))}`} value={form.values[key]} onChange={event => form.change(key, event.target.value)} />
          <span className="w-16 shrink-0 text-sm text-slate-500">{t(unit)}</span>
        </li>;
      })}</ul>
    </div></Card>
  </div>;
}

// The assistant's switch: off by default; on, it may call the configured model
// until this month's spend reaches the cap (ai-workspace-access.mjs).
export function AiSettings() {
  const { t, locale } = useI18n();
  const { saved, failed, save } = useSection("ai");
  const switchFor = useSwitches<"ai">(saved, save);
  const [status, setStatus] = useState<AiWorkspaceStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const readStatus = () => { fetchAiWorkspaceStatus().then(next => { setStatus(next); setStatusFailed(false); }).catch(() => setStatusFailed(true)); };
  useEffect(readStatus, []);
  if (!saved) return <Waiting failed={failed} />;
  const money = (amount: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(amount);
  // A development server gives every workspace the assistant: nothing to switch.
  const always = status?.providerConfigured && !status.optInRequired;
  const line = (text: ReactNode) => <li data-testid="settings-ai-model-status" className="border-t border-slate-100 px-5 py-3 text-sm text-slate-600">{text}</li>;
  return <Card data-testid="settings-ai"><ul className="py-1">
    <SwitchRow testId="settings-ai-model-toggle" title={t("settings.aiModel")} under={t("settings.aiModelHelp")} {...switchFor("modelAssistEnabled", saved.modelAssistEnabled === true, readStatus)} fixed={always ? t("settings.aiModelAlwaysOn") : !status && !statusFailed ? "" : undefined} />
    {statusFailed ? line(t("settings.aiModelStatusFailed"))
      : !status || always ? null
        : !status.providerConfigured ? line(t("settings.aiModelNoProvider"))
          : status.status === "over_cap" ? line(t("settings.aiModelOverCap"))
            : line(t("settings.aiModelUsage", { cost: money(status.costUsd), cap: money(status.capUsd), calls: status.calls }))}
    <OpenRow testId="settings-ai-data" title={t("settings.aiModelDataTitle")} name={t("settings.aiModelDataTitle")} open={open} onToggle={() => setOpen(!open)}>
      <p className="max-w-3xl text-sm text-slate-600">{t("settings.aiModelData")}</p>
    </OpenRow>
  </ul></Card>;
}
