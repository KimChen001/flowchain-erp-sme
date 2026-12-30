import { useEffect, useMemo, useRef, useState } from "react";
import { apiJson } from "../../lib/api-client";
import { A, Field, inputStyle } from "../../components/ui";
import { FormActionBar, FormHeader, FormSection, fieldLabelClass, fieldLabelStyle, focusFirstInvalid, formGridClass } from "../../components/ui/formLayout";
import { SearchSelect } from "../../components/ui/SearchSelect";
import type { SearchOption } from "../../components/ui/searchOptions";
import { orderedCurrencyCodes } from "../../lib/currencyOptions";
import { useWorkspaceCurrency } from "../../lib/useWorkspaceCurrency";
import { CONTRACT_DEFAULT_REMINDER_DAYS, CONTRACT_MAX_NOTICE_DAYS, CONTRACT_MAX_REMINDER_DAYS, CONTRACT_RENEWALS, CONTRACT_TYPES } from "../../../shared/contract-status.mjs";
import {
  RENEWAL_LABEL,
  TYPE_LABEL,
  contractErrorText,
  contractsApi,
  fieldIssueText,
  fieldIssues,
  isVersionConflict,
  useContractCopy,
  type ContractView,
  type FieldIssue,
  type Person,
} from "./contractShared";

// The new and edit form (docs/contracts-module-design.md §2). Saving a new
// contract creates a draft; an edit sends only the fields that changed, with
// the version it was opened at, so two people cannot overwrite each other.
// An active contract keeps its supplier and type (renew it to change them).
// Field errors come from the 422's details, in the interface language.

type Form = {
  title: string;
  externalReference: string;
  type: string;
  supplierId: string;
  ownerId: string;
  startDate: string;
  endDate: string;
  signedOn: string;
  renewal: string;
  noticeDays: string;
  reminderDays: string;
  paymentTermsId: string;
  currency: string;
  totalValue: string;
  notes: string;
};
type Option = { id: string; label: string };

const fromContract = (contract?: ContractView | null, supplierId = ""): Form => ({
  title: contract?.title || "",
  externalReference: contract?.externalReference || "",
  type: contract?.type || "",
  supplierId: contract?.supplierId || supplierId,
  ownerId: contract?.ownerId || "",
  startDate: contract?.startDate || "",
  endDate: contract?.endDate || "",
  signedOn: contract?.signedOn || "",
  renewal: contract?.renewal || "none",
  noticeDays: String(contract?.noticeDays ?? 0),
  reminderDays: String(contract?.reminderDays ?? CONTRACT_DEFAULT_REMINDER_DAYS),
  paymentTermsId: contract?.paymentTermsId || "",
  currency: contract?.currency || "",
  totalValue: contract?.totalValue === null || contract?.totalValue === undefined ? "" : String(Number(contract.totalValue)),
  notes: contract?.notes || "",
});
// The amount as the API takes it: digits and a decimal point.
const cleanAmount = (value: string) => value.replace(/[,\s]/g, "");

export function ContractForm({ contract = null, initialSupplierId = "", onSaved, onCancel, onReload }: {
  contract?: ContractView | null;
  initialSupplierId?: string;
  onSaved: (saved: ContractView) => void;
  onCancel: () => void;
  onReload?: () => void;
}) {
  const t = useContractCopy();
  const editing = Boolean(contract);
  const locked = contract?.status === "active";
  const valueHidden = Boolean(contract?.restrictedFields?.includes("totalValue"));
  const initial = useMemo(() => fromContract(contract, initialSupplierId), [contract, initialSupplierId]);
  const [form, setForm] = useState<Form>(initial);
  const [issues, setIssues] = useState<FieldIssue[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [suppliers, setSuppliers] = useState<SearchOption[] | null>([]);
  const [owners, setOwners] = useState<Person[] | null>([]);
  const [terms, setTerms] = useState<Option[] | null>([]);
  const workspace = useWorkspaceCurrency();
  // One key per opened form: a double click creates one draft, not two.
  const createKey = useRef(`contract-create-${globalThis.crypto?.randomUUID?.() || Date.now().toString(36)}`);

  useEffect(() => { setForm(initial); setIssues([]); setError(null); }, [initial]);
  useEffect(() => {
    apiJson<{ suppliers: Array<{ id: string; supplierName?: string; name?: string; supplierCode?: string }> }>("/api/master-data/suppliers")
      .then(({ suppliers: rows }) => setSuppliers((rows || []).map((row) => ({ value: row.id, label: String(row.supplierName || row.name || row.id) }))))
      .catch(() => setSuppliers(null));
    apiJson<{ owners: Person[] }>("/api/master-data/supplier-owners")
      .then(({ owners: rows }) => setOwners(rows || []))
      .catch(() => setOwners(null));
    apiJson<{ options: Array<{ id: string; code?: string; label?: string }> }>("/api/master-data/payment-terms/select")
      .then(({ options }) => setTerms((options || []).map((option) => ({ id: option.code || option.id, label: option.label || option.code || option.id }))))
      .catch(() => setTerms(null));
  }, []);

  const set = (key: keyof Form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setIssues((current) => current.filter((issue) => issue.field !== key));
  };
  const issueFor = (field: string) => issues.find((issue) => issue.field === field);

  // A stored value that is not in a loaded list stays selectable.
  const supplierOptions = useMemo(() => {
    const rows = suppliers || [];
    const current = contract?.supplier;
    return current && !rows.some((row) => row.value === current.id) ? [...rows, { value: current.id, label: current.name }] : rows;
  }, [suppliers, contract]);
  const ownerOptions = useMemo(() => {
    const rows = owners || [];
    const current = contract?.owner;
    return current && !rows.some((row) => row.id === current.id) ? [...rows, current] : rows;
  }, [owners, contract]);
  const termOptions = useMemo(() => {
    const rows = terms || [];
    return form.paymentTermsId && !rows.some((row) => row.id === form.paymentTermsId) ? [...rows, { id: form.paymentTermsId, label: form.paymentTermsId }] : rows;
  }, [terms, form.paymentTermsId]);
  const currencies = orderedCurrencyCodes(workspace.currency, null, form.currency);

  const payload = () => {
    const values: Record<string, unknown> = {
      title: form.title.trim(),
      externalReference: form.externalReference.trim(),
      type: form.type,
      supplierId: form.supplierId,
      ownerId: form.ownerId,
      startDate: form.startDate,
      endDate: form.endDate,
      renewal: form.renewal,
      noticeDays: form.renewal === "automatic" ? form.noticeDays : initial.noticeDays,
      reminderDays: form.reminderDays,
      paymentTermsId: form.paymentTermsId,
      currency: form.currency,
      totalValue: cleanAmount(form.totalValue),
      notes: form.notes.trim(),
    };
    if (editing && locked) values.signedOn = form.signedOn;
    if (valueHidden) { delete values.totalValue; delete values.currency; }
    if (!editing) {
      // On create an empty owner means the supplier's business owner.
      if (!form.ownerId) delete values.ownerId;
      return values;
    }
    // On edit only what changed goes, so the audit row names it.
    const before: Record<string, unknown> = { ...initial, totalValue: cleanAmount(initial.totalValue) };
    return Object.fromEntries(Object.entries(values).filter(([key, value]) => String(value ?? "") !== String(before[key] ?? "")));
  };

  const save = async () => {
    setSaving(true);
    setIssues([]);
    setError(null);
    try {
      const values = payload();
      const result = editing
        ? await contractsApi.update(contract!.id, { ...values, expectedVersion: contract!.version })
        : await contractsApi.create({ ...values, idempotencyKey: createKey.current });
      if (result.contract) onSaved(result.contract);
    } catch (caught) {
      setIssues(fieldIssues(caught));
      setError(caught);
      focusFirstInvalid(formRef.current);
    } finally {
      setSaving(false);
    }
  };

  const problem = (field: string) => {
    const issue = issueFor(field);
    return issue ? fieldIssueText(issue, t) : undefined;
  };
  // Every control keeps the id the form's tests and labels know it by.
  const control = (field: keyof Form) => ({ id: `contract-${field}`, value: form[field], style: inputStyle });
  const fact = (name: string, value: string) => (
    <div className="space-y-1.5">
      <div className={fieldLabelClass} style={fieldLabelStyle}>{t(name)}</div>
      <p className="py-2 text-[13px] leading-5" style={{ color: A.label }}>{value}</p>
    </div>
  );

  return (
    <form ref={formRef} noValidate data-testid="contract-form" onSubmit={(event) => { event.preventDefault(); void save(); }} className="space-y-4">
      {/* A new contract's page already carries its title. */}
      {editing && <FormHeader title={`${t("Edit contract")} ${contract!.number}`} />}

      <FormSection title={t("Terms")} quiet>
        <div className={formGridClass}>
          <div className="sm:col-span-2">
            <Field label={t("Title")} required error={problem("title")}>
              <input {...control("title")} maxLength={200} onChange={(event) => set("title", event.target.value)} />
            </Field>
          </div>
          {/* An active contract keeps its supplier and type, so they are read here. */}
          {locked ? fact("Supplier", contract?.supplier?.name || form.supplierId) : (
            <SearchSelect
              label={t("Supplier")}
              required
              placeholder={t("Choose a supplier")}
              empty={t("Choose a supplier")}
              value={form.supplierId}
              options={supplierOptions}
              onChange={(option) => set("supplierId", option?.value || "")}
              error={problem("supplierId")}
              hint={suppliers === null ? t("Could not load suppliers.") : undefined}
              testId="contract-supplier"
            />
          )}
          {locked ? fact("Type", t(TYPE_LABEL[form.type] || "Other")) : (
            <Field label={t("Type")} required error={problem("type")}>
              <select {...control("type")} onChange={(event) => set("type", event.target.value)}>
                <option value="">{t("Choose a type")}</option>
                {CONTRACT_TYPES.map((value) => <option key={value} value={value}>{t(TYPE_LABEL[value])}</option>)}
              </select>
            </Field>
          )}
          <Field label={t("Supplier's contract number")} error={problem("externalReference")}>
            <input {...control("externalReference")} maxLength={100} onChange={(event) => set("externalReference", event.target.value)} />
          </Field>
          <Field label={t("Payment terms")} error={problem("paymentTermsId")} hint={terms === null ? t("Could not load the workspace payment terms.") : undefined}>
            <select {...control("paymentTermsId")} onChange={(event) => set("paymentTermsId", event.target.value)}>
              <option value="">{t("Not recorded")}</option>
              {termOptions.map((option) => <option key={option.id} value={option.id}>{option.label === option.id ? option.id : `${option.label} (${option.id})`}</option>)}
            </select>
          </Field>
          {valueHidden ? fact("Total value", t("Hidden for your role")) : (
            <>
              <Field label={t("Total value")} error={problem("totalValue")}>
                <input {...control("totalValue")} inputMode="decimal" onChange={(event) => set("totalValue", event.target.value)} />
              </Field>
              <Field label={t("Currency")} error={problem("currency")}>
                <select {...control("currency")} onChange={(event) => set("currency", event.target.value)}>
                  <option value="">{t("Choose currency")}</option>
                  {currencies.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </Field>
            </>
          )}
        </div>
      </FormSection>

      <FormSection title={t("Dates and renewal")}>
        <div className={formGridClass}>
          <Field label={t("Start date")} error={problem("startDate")}>
            <input {...control("startDate")} type="date" onChange={(event) => set("startDate", event.target.value)} />
          </Field>
          <Field label={t("End date")} error={problem("endDate")} hint={form.endDate ? undefined : t("Leave empty if there is none")}>
            <input {...control("endDate")} type="date" onChange={(event) => set("endDate", event.target.value)} />
          </Field>
          {editing && locked && (
            <Field label={t("Signed on")} error={problem("signedOn")}>
              <input {...control("signedOn")} type="date" onChange={(event) => set("signedOn", event.target.value)} />
            </Field>
          )}
          <Field label={t("Renewal")} error={problem("renewal")}>
            <select {...control("renewal")} onChange={(event) => set("renewal", event.target.value)}>
              {CONTRACT_RENEWALS.map((value) => <option key={value} value={value}>{t(RENEWAL_LABEL[value])}</option>)}
            </select>
          </Field>
          {form.renewal === "automatic" && (
            <Field label={t("Notice (days before the end)")} error={problem("noticeDays")}>
              <input {...control("noticeDays")} type="number" min={0} max={CONTRACT_MAX_NOTICE_DAYS} step={1} onChange={(event) => set("noticeDays", event.target.value)} />
            </Field>
          )}
          <Field label={t("Owner")} error={problem("ownerId")} hint={owners === null ? t("Could not load the workspace users.") : undefined}>
            <select {...control("ownerId")} onChange={(event) => set("ownerId", event.target.value)}>
              <option value="">{t(editing ? "No owner" : "The supplier's business owner")}</option>
              {ownerOptions.map((person) => <option key={person.id} value={person.id}>{person.name || person.id}</option>)}
            </select>
          </Field>
          <Field label={t("Remind the owner (days before)")} error={problem("reminderDays")}>
            <input {...control("reminderDays")} type="number" min={0} max={CONTRACT_MAX_REMINDER_DAYS} step={1} onChange={(event) => set("reminderDays", event.target.value)} />
          </Field>
          <div className="sm:col-span-2 lg:col-span-4">
            <Field label={t("Notes")} error={problem("notes")}>
              <textarea {...control("notes")} rows={3} maxLength={4000} onChange={(event) => set("notes", event.target.value)} />
            </Field>
          </div>
        </div>
      </FormSection>

      <FormActionBar
        onCancel={onCancel}
        submit={{ label: t(editing ? "Save changes" : "Save draft"), onClick: () => void save(), busy: saving, testId: "contract-save" }}
        message={error ? (
          <span className="flex flex-wrap items-center gap-3">
            <span>{contractErrorText(error, t)}</span>
            {isVersionConflict(error) && onReload && <button type="button" className="fc-action-button fc-action-secondary fc-action-compact" onClick={onReload}>{t("Reload")}</button>}
          </span>
        ) : undefined}
        messageTestId="contract-form-error"
      />
    </form>
  );
}
