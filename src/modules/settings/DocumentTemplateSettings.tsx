import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, Save } from "lucide-react";
import { DOCUMENT_SETTINGS_LIMITS, validateDocumentSettings, type DocumentSettings } from "../../../shared/business-documents.mjs";
import { Reveal } from "../../components/motion/Motion";
import { A, Card, Field } from "../../components/ui";
import { useI18n } from "../../i18n/I18n";
import { ApiError } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { keepTyped } from "../../lib/keepTyped";
import { fetchDocumentSettings, saveDocumentSettings } from "./settingsRuntime";

type Translate = ReturnType<typeof useI18n>["t"];
type TranslationKey = Parameters<Translate>[0];

const field = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm disabled:bg-slate-50";
const COLUMN_KEYS = ["supplierSku", "requestedDate", "promisedDate"] as const;

// The form label a validation error names, from the field path the shared
// check reports ("purchaseOrder.termsText", "letterhead.addressLines.2").
const FIELD_LABELS: Array<[RegExp, TranslationKey]> = [
  [/^letterhead\.companyName/, "documents.templates.companyName"],
  [/^letterhead\.addressLines/, "documents.templates.letterhead"],
  [/^letterhead\.phone/, "documents.templates.phone"],
  [/^letterhead\.email/, "documents.templates.email"],
  [/^letterhead\.taxId/, "documents.templates.taxId"],
  [/^purchaseOrder\.title/, "documents.templates.poTitle"],
  [/^purchaseOrder\.termsText/, "documents.templates.termsText"],
  [/^purchaseOrder\.footerText/, "documents.templates.footerText"],
  [/^customerInvoice\.title/, "documents.templates.poTitle"],
  [/^customerInvoice\.paymentInstructions/, "documents.templates.paymentInstructions"],
  [/^customerInvoice\.termsText/, "documents.templates.termsText"],
  [/^customerInvoice\.footerText/, "documents.templates.footerText"],
  [/^customerInvoice\.showPaymentSummary/, "documents.templates.showPaymentSummary"],
  [/^customerInvoice\.columns\.tax/, "documents.templates.column.tax"],
  [/^documentLanguage/, "documents.templates.documentLanguage"],
];

type FieldDetails = { field?: string; limit?: number };

// One message for a refused value, from the shared check here or the same
// check on the server (its code and { field, limit } details).
function fieldMessage(t: Translate, code: string | undefined, details: FieldDetails) {
  const label = FIELD_LABELS.find(([pattern]) => pattern.test(details.field || ""))?.[1];
  const name = label ? t(label) : details.field || "";
  if (code === "DOCUMENT_SETTING_TOO_LONG") return t("documents.templates.tooLong", { field: name, limit: details.limit ?? "" });
  if (code === "DOCUMENT_SETTING_TOO_MANY_LINES") return t("documents.templates.tooManyLines", { field: name, limit: details.limit ?? "" });
  return t("documents.templates.invalid", { field: name });
}

function problem(t: Translate, draft: DocumentSettings) {
  try {
    validateDocumentSettings(draft);
    return "";
  } catch (error) {
    return fieldMessage(t, (error as { code?: string }).code, (error as { details?: FieldDetails }).details || {});
  }
}

// Why a save failed: a refused value named as the form names it, a missing
// permission, or the general failure in the interface language.
function saveFailure(t: Translate, language: string, error: unknown) {
  if (error instanceof ApiError) {
    const details = (error.payload as { details?: FieldDetails }).details;
    if (error.status === 403) return t("documents.templates.forbidden");
    if (error.status === 400 && details && typeof details === "object" && !Array.isArray(details) && details.field) return fieldMessage(t, error.code, details);
  }
  return apiErrorText(error, language, [t("settings.saveFailed"), t("settings.saveFailed")]);
}

// One template as a row: its name, what is set in it, and the form below once
// it is opened. The row opens for readers too; only the form is locked.
function TemplateRow({ title, line, open, onToggle, disabled, testId, children }: {
  title: string; line: string; open: boolean; onToggle: () => void; disabled: boolean; testId: string; children: ReactNode;
}) {
  const bodyId = useId();
  return (
    <section className="border-t" style={{ borderColor: A.border }} data-testid={testId}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={open ? bodyId : undefined} data-testid={`${testId}-toggle`} onClick={onToggle}
          className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-slate-50">
          <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-4">
            <span className="block shrink-0 text-sm font-medium sm:w-40" style={{ color: A.label }}>{title}</span>
            <span className="mt-0.5 block min-w-0 truncate text-xs font-normal leading-5 sm:mt-0" style={{ color: A.sub }}>{line}</span>
          </span>
          <ChevronDown size={16} aria-hidden="true" className={`shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} style={{ color: A.gray2 }} />
        </button>
      </h3>
      <Reveal open={open}>
        <fieldset id={bodyId} disabled={disabled} className="grid gap-4 px-5 pb-5 pt-1 sm:grid-cols-2">{children}</fieldset>
      </Reveal>
    </section>
  );
}

function Check({ checked, onChange, testId, children }: { checked: boolean; onChange: (checked: boolean) => void; testId?: string; children: ReactNode }) {
  return <label className="flex items-start gap-2 text-sm leading-5"><input type="checkbox" className="mt-[3px]" data-testid={testId} checked={checked} onChange={(event) => onChange(event.target.checked)} /><span>{children}</span></label>;
}

// Letterhead, purchase order and invoice templates for printed documents, under
// Settings › Company & workspace. Whoever may manage workspace settings
// edits them; everyone else sees them read-only. The server checks the
// permission and the same limits again.
export default function DocumentTemplateSettings({ canEdit }: { canEdit: boolean }) {
  const { t, language } = useI18n();
  const [saved, setSaved] = useState<DocumentSettings | null>(null);
  const [draft, setDraft] = useState<DocumentSettings | null>(null);
  const [addressText, setAddressText] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [failure, setFailure] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [opened, setOpened] = useState<"" | "letterhead" | "purchaseOrder" | "customerInvoice">("");

  useEffect(() => {
    fetchDocumentSettings()
      .then((settings) => { setSaved(settings); setDraft(settings); setAddressText(settings.letterhead.addressLines.join("\n")); })
      .catch(() => setLoadFailed(true));
  }, []);

  // The address is edited as text, one line per row.
  const next = useMemo(() => draft && { ...draft, letterhead: { ...draft.letterhead, addressLines: addressText.split(/\r?\n/) } }, [draft, addressText]);
  const error = next ? problem(t, next) : "";
  const dirty = Boolean(next && saved && JSON.stringify(validatedOrNull(next)) !== JSON.stringify(saved));

  if (loadFailed) return <Card className="p-5 text-sm text-red-600">{t("settings.loadFailed")}</Card>;
  if (!draft || !next) return <Card className="p-5"><div className="h-24 animate-pulse rounded-xl bg-slate-100" /></Card>;

  // A save under way goes on: only its answer ends it.
  const touched = () => setState((now) => (now === "saving" ? now : "idle"));
  const letterhead = (patch: Partial<DocumentSettings["letterhead"]>) => { setDraft({ ...draft, letterhead: { ...draft.letterhead, ...patch } }); touched(); };
  const purchaseOrder = (patch: Partial<DocumentSettings["purchaseOrder"]>) => { setDraft({ ...draft, purchaseOrder: { ...draft.purchaseOrder, ...patch } }); touched(); };
  const customerInvoice = (patch: Partial<DocumentSettings["customerInvoice"]>) => { setDraft({ ...draft, customerInvoice: { ...draft.customerInvoice, ...patch } }); touched(); };
  const save = async () => {
    setState("saving");
    try {
      // PATCH replaces the whole section. Print layouts are saved from the
      // print-layout editor, so the ones stored now are sent back unchanged.
      const latest = await fetchDocumentSettings();
      const result = await saveDocumentSettings(validateDocumentSettings({ ...next, layouts: latest.layouts, unreadableLayouts: latest.unreadableLayouts }));
      setSaved(result.settings);
      setDraft((now) => now && keepTyped(result.settings, now, draft));
      setAddressText((now) => keepTyped(result.settings.letterhead.addressLines.join("\n"), now, addressText));
      setState("saved");
    } catch (saveError) {
      setFailure(saveFailure(t, language, saveError));
      setState("failed");
    }
  };
  const cancel = () => { if (saved) { setDraft(saved); setAddressText(saved.letterhead.addressLines.join("\n")); setState("idle"); } };
  // The length says something only once the text comes near its limit.
  const count = (value: string, max: number) => value.length > max * 0.8 ? <p className="text-right text-xs tabular-nums" style={{ color: A.sub }}>{t("documents.templates.count", { count: value.length, max })}</p> : null;
  const toggle = (key: typeof opened) => () => setOpened(opened === key ? "" : key);
  // What each row says while closed: what is filled in, not how it works.
  const listed = (parts: Array<string | false | null | undefined>, none: string) => parts.map((part) => (part || "").trim()).filter(Boolean).join(" · ") || none;
  const lines = {
    letterhead: listed([draft.letterhead.companyName, addressText.split(/\r?\n/)[0], draft.letterhead.phone, draft.letterhead.email], t("documents.templates.letterheadPlain")),
    purchaseOrder: listed([...COLUMN_KEYS.filter((key) => draft.purchaseOrder.columns[key]).map((key) => t(`documents.templates.column.${key}` as TranslationKey)), draft.purchaseOrder.signatureBlock && t("documents.templates.signatureShort")], t("documents.templates.standardColumns")),
    customerInvoice: listed([draft.customerInvoice.columns.tax && t("documents.templates.column.tax"), draft.customerInvoice.showPaymentSummary && t("documents.templates.balanceShort")], t("documents.templates.standardColumns")),
  };

  return (
    <Card data-testid="document-template-settings">
      <div className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
        <h2 className="fc-section-title" title={t("documents.templates.description")} style={{ color: A.label }}>{t("documents.templates.title")}</h2>
        {canEdit && (dirty || state === "saving") ? (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={state === "saving"} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold" onClick={cancel}>{t("settings.cancel")}</button>
            <button type="button" data-testid="document-template-save" disabled={Boolean(error) || state === "saving"} onClick={() => void save()} className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ background: A.blue }}>
              <Save size={15} />{state === "saving" ? t("settings.saving") : t("settings.save")}
            </button>
          </div>
        ) : state === "saved" ? <span role="status" className="text-xs" style={{ color: A.sub }}>{t("settings.saved")}</span> : null}
      </div>
      {!canEdit && <p data-testid="document-template-read-only" className="px-5 pb-3 text-sm text-amber-700">{t("settings.workspaceOnly")}</p>}
      {error && <p role="alert" data-testid="document-template-error" className="px-5 pb-3 text-sm text-red-600">{error}</p>}
      {state === "failed" && <p role="status" data-testid="document-template-save-failed" className="px-5 pb-3 text-sm text-red-600">{failure || t("settings.saveFailed")}</p>}

      <label className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-5 py-3 text-sm font-medium" style={{ borderColor: A.border, color: A.label }}>{t("documents.templates.documentLanguage")}
        <select aria-label={t("documents.templates.documentLanguage")} disabled={!canEdit} className={`${field} font-normal sm:!w-56`} value={draft.documentLanguage} onChange={(event) => { setDraft({ ...draft, documentLanguage: event.target.value === "zh-CN" ? "zh-CN" : "en-US" }); touched(); }}>
          <option value="en-US">{t("settings.english")} — en-US</option>
          <option value="zh-CN">{t("settings.chinese")} — zh-CN</option>
        </select>
      </label>

      <TemplateRow title={t("documents.templates.letterhead")} line={lines.letterhead} open={opened === "letterhead"} onToggle={toggle("letterhead")} disabled={!canEdit} testId="document-template-letterhead">
        <Field label={t("documents.templates.companyName")} hint={t("documents.templates.companyNameHelp")}>
          <input className={field} value={draft.letterhead.companyName || ""} maxLength={DOCUMENT_SETTINGS_LIMITS.companyName} onChange={(event) => letterhead({ companyName: event.target.value })} />
        </Field>
        <Field label={t("documents.templates.taxId")}><input className={field} value={draft.letterhead.taxId || ""} maxLength={DOCUMENT_SETTINGS_LIMITS.taxId} onChange={(event) => letterhead({ taxId: event.target.value })} /></Field>
        <Field label={t("documents.templates.phone")}><input className={field} value={draft.letterhead.phone || ""} maxLength={DOCUMENT_SETTINGS_LIMITS.phone} onChange={(event) => letterhead({ phone: event.target.value })} /></Field>
        <Field label={t("documents.templates.email")}><input type="email" className={field} value={draft.letterhead.email || ""} maxLength={DOCUMENT_SETTINGS_LIMITS.email} onChange={(event) => letterhead({ email: event.target.value })} /></Field>
        <div className="sm:col-span-2">
          <Field label={t("documents.templates.addressLines", { max: DOCUMENT_SETTINGS_LIMITS.addressLines })}>
            <textarea data-testid="document-template-address" rows={3} className={field} value={addressText} onChange={(event) => { setAddressText(event.target.value); touched(); }} />
          </Field>
        </div>
      </TemplateRow>

      <TemplateRow title={t("documents.templates.purchaseOrder")} line={lines.purchaseOrder} open={opened === "purchaseOrder"} onToggle={toggle("purchaseOrder")} disabled={!canEdit} testId="document-template-purchase-order">
        <Field label={t("documents.templates.poTitle")} hint={t("documents.templates.poTitleHelp")}>
          <input className={field} value={draft.purchaseOrder.title || ""} maxLength={DOCUMENT_SETTINGS_LIMITS.title} onChange={(event) => purchaseOrder({ title: event.target.value })} />
        </Field>
        <div role="group" aria-label={t("documents.templates.columns")} className="grid content-start gap-x-4 gap-y-2.5 sm:grid-cols-2 sm:pt-8">
          {COLUMN_KEYS.map((key) => (
            <Check key={key} testId={`document-template-column-${key}`} checked={draft.purchaseOrder.columns[key]} onChange={(checked) => purchaseOrder({ columns: { ...draft.purchaseOrder.columns, [key]: checked } })}>{t(`documents.templates.column.${key}` as TranslationKey)}</Check>
          ))}
          <Check checked={draft.purchaseOrder.signatureBlock} onChange={(checked) => purchaseOrder({ signatureBlock: checked })}>{t("documents.templates.signatureShort")}</Check>
        </div>
        <Field label={t("documents.templates.termsText")}>
          <textarea data-testid="document-template-terms" rows={3} className={field} value={draft.purchaseOrder.termsText} onChange={(event) => purchaseOrder({ termsText: event.target.value })} />
          {count(draft.purchaseOrder.termsText, DOCUMENT_SETTINGS_LIMITS.termsText)}
        </Field>
        <Field label={t("documents.templates.footerText")}>
          <textarea rows={3} className={field} value={draft.purchaseOrder.footerText} onChange={(event) => purchaseOrder({ footerText: event.target.value })} />
          {count(draft.purchaseOrder.footerText, DOCUMENT_SETTINGS_LIMITS.footerText)}
        </Field>
      </TemplateRow>

      {/* The customer invoice: printed once issued; FlowChain adds no payment terms or bank details of its own. */}
      <TemplateRow title={t("documents.templates.customerInvoice")} line={lines.customerInvoice} open={opened === "customerInvoice"} onToggle={toggle("customerInvoice")} disabled={!canEdit} testId="document-template-invoice">
        <Field label={t("documents.templates.poTitle")} hint={t("documents.templates.invoiceTitleHelp")}>
          <input data-testid="document-template-invoice-title" className={field} value={draft.customerInvoice.title || ""} maxLength={DOCUMENT_SETTINGS_LIMITS.title} onChange={(event) => customerInvoice({ title: event.target.value })} />
        </Field>
        <div role="group" aria-label={t("documents.templates.columns")} className="grid content-start gap-2.5 sm:pt-8">
          <Check testId="document-template-invoice-column-tax" checked={draft.customerInvoice.columns.tax} onChange={(checked) => customerInvoice({ columns: { ...draft.customerInvoice.columns, tax: checked } })}>{t("documents.templates.column.tax")}</Check>
          <Check testId="document-template-invoice-payment-summary" checked={draft.customerInvoice.showPaymentSummary} onChange={(checked) => customerInvoice({ showPaymentSummary: checked })}>
            {t("documents.templates.showPaymentSummary")}
            <span className="mt-0.5 block text-xs font-normal" style={{ color: A.sub }}>{t("documents.templates.paymentSummaryHelp")}</span>
          </Check>
        </div>
        <div className="sm:col-span-2">
          <Field label={t("documents.templates.paymentInstructions")}>
            <textarea data-testid="document-template-invoice-payment-instructions" rows={3} className={field} value={draft.customerInvoice.paymentInstructions} onChange={(event) => customerInvoice({ paymentInstructions: event.target.value })} />
            {count(draft.customerInvoice.paymentInstructions, DOCUMENT_SETTINGS_LIMITS.paymentInstructions)}
          </Field>
        </div>
        <Field label={t("documents.templates.termsText")}>
          <textarea data-testid="document-template-invoice-terms" rows={3} className={field} value={draft.customerInvoice.termsText} onChange={(event) => customerInvoice({ termsText: event.target.value })} />
          {count(draft.customerInvoice.termsText, DOCUMENT_SETTINGS_LIMITS.termsText)}
        </Field>
        <Field label={t("documents.templates.footerText")}>
          <textarea rows={3} className={field} value={draft.customerInvoice.footerText} onChange={(event) => customerInvoice({ footerText: event.target.value })} />
          {count(draft.customerInvoice.footerText, DOCUMENT_SETTINGS_LIMITS.footerText)}
        </Field>
      </TemplateRow>
    </Card>
  );
}

// The form as it would be saved (trimmed, blanks dropped), or null while it
// does not pass the check; compared with the saved settings to tell a change.
function validatedOrNull(value: DocumentSettings) {
  try { return validateDocumentSettings(value); } catch { return null; }
}
