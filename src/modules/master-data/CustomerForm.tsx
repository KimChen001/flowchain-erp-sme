import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Field, inputStyle } from "../../components/ui";
import { FormActionBar, FormHeader, FormSection, formGridClass, useFormCopy } from "../../components/ui/formLayout";
import { FocusFirstField } from "../../components/ui/FocusFirstField";
import { apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { orderedCurrencyCodes } from "../../lib/currencyOptions";
import { useWorkspaceCurrency } from "../../lib/useWorkspaceCurrency";
import { problemText, problemsOf, useRefusalFocus, type FormProblem, type ProblemWords } from "./formProblems";
import { linkedFieldOptions, paymentTermOptions, type LinkedOption } from "./linkedFieldOptions";
import { useMasterDataCopy } from "./masterDataCopy";
import type { CustomerMaster } from "./standardData";

// The customer form follows the form standard (components/ui/formLayout.tsx).
const EMPTY_CUSTOMER = { code: "", name: "", currency: "", contact: "", email: "", phone: "", address: "", country: "", paymentTerms: "", creditStatus: "" };
type CustomerField = keyof typeof EMPTY_CUSTOMER;
const LABELS: Record<CustomerField, string> = {
  code: "Customer code", name: "Customer name", currency: "Currency", contact: "Contact", email: "Email", phone: "Phone",
  address: "Address", country: "Country", paymentTerms: "Payment terms", creditStatus: "Credit status",
};
const BASIC: CustomerField[] = ["code", "name"];
const CONTACT: CustomerField[] = ["contact", "phone", "email", "country", "address"];
const PAYMENT: CustomerField[] = ["currency", "paymentTerms", "creditStatus"];
// Where a field spans more than one column, so the rows come out full.
const WIDE: Partial<Record<CustomerField, string>> = { name: "lg:col-span-3", address: "sm:col-span-2 lg:col-span-4" };
const INPUT_TYPE: Partial<Record<CustomerField, string>> = { email: "email", phone: "tel" };

// The server's refusals (customerInputIssues, saveCustomerMaster) as the
// person reads them, under the field each one names.
const PROBLEMS: ProblemWords = {
  CODE_REQUIRED: ["Enter a customer code.", "请填写客户编号。"],
  CODE_TOO_LONG: ["Use at most 64 characters.", "最多 64 个字符。"],
  NAME_REQUIRED: ["Enter a customer name.", "请填写客户名称。"],
  EMAIL_INVALID: ["Enter a valid email address.", "请填写有效的邮箱地址。"],
  DUPLICATE_CODE: ["This customer code is already in use.", "这个客户编号已被使用。"],
};

// The credit standing a person can set (design audit L4-26): normal, or
// restricted, which stops the customer's sales orders from being confirmed.
const CREDIT_CODES: Record<string, string> = { "正常": "normal", "受限": "restricted" };
const formOf = (customer: CustomerMaster | null) => customer
  ? { code: customer.code, name: customer.name, currency: customer.currency || "", contact: customer.contact, email: customer.email || "", phone: customer.phone, address: customer.address, country: customer.country || "", paymentTerms: customer.paymentTerms, creditStatus: CREDIT_CODES[customer.creditStatus] || "" }
  : EMPTY_CUSTOMER;

// It writes through /api/master-data/customers: a new customer with every
// field filled in, an existing one (design audit L4-06: customers could not be
// edited at all) with only the fields changed and the version it was read at.
// The code is locked once the customer exists.
export function CustomerForm({ customer, onSaved, onCancel }: { customer: CustomerMaster | null; onSaved: () => void; onCancel: () => void }) {
  const { copy, language } = useMasterDataCopy();
  const formCopy = useFormCopy();
  const [initial] = useState(() => formOf(customer));
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<FormProblem[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const saveTried = useRefusalFocus(formRef, problems);
  // Currency and payment terms are chosen: a term typed as "30 days" matched
  // no term, so the invoice's due date stayed blank. Null when the terms could
  // not load (the field is then typed, as before).
  const { currency: workspaceCurrency } = useWorkspaceCurrency();
  const [termOptions, setTermOptions] = useState<LinkedOption[] | null>([]);
  useEffect(() => {
    apiJson<{ options?: Array<{ id: string; code?: string; label?: string }> }>("/api/master-data/payment-terms/select")
      .then((result) => setTermOptions(paymentTermOptions(result.options)))
      .catch(() => setTermOptions(null));
  }, []);
  const choices = (key: CustomerField): LinkedOption[] | null =>
    key === "currency" ? orderedCurrencyCodes(workspaceCurrency, null, form.currency).map((code) => ({ value: code, label: code }))
      : key === "paymentTerms" ? termOptions
      : key === "creditStatus" ? [{ value: "normal", label: copy("Normal") }, { value: "restricted", label: copy("Restricted") }]
      : null;
  const change = (key: CustomerField, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setProblems((current) => current.filter((problem) => problem.field && problem.field !== key));
  };
  const save = async () => {
    if (saving) return;
    saveTried();
    setSaving(true);
    setProblems([]);
    try {
      if (customer) {
        const changed = Object.fromEntries((Object.keys(form) as CustomerField[]).filter((key) => key !== "code" && form[key] !== initial[key]).map((key) => [key, form[key]]));
        await apiJson(`/api/master-data/customers/${encodeURIComponent(customer.id || customer.code)}`, { method: "PATCH", body: JSON.stringify({ ...changed, expectedVersion: customer.version }) });
      } else {
        const created = await apiJson<{ customer?: { nameAlsoUsedBy?: Array<{ code: string }> } }>("/api/master-data/customers", { method: "POST", body: JSON.stringify(form) });
        // Saved either way; a name another customer has is worth a second look (design audit L4-18).
        const same = created?.customer?.nameAlsoUsedBy || [];
        if (same.length) toast.warning(copy("Another customer already has this name: {codes}", { codes: same.map((row) => row.code).join(", ") }));
      }
      toast.success(copy("Customer saved"));
      onSaved();
    } catch (cause) {
      setProblems(problemsOf(cause, () => apiErrorText(cause, language, ["Could not save the customer.", copy("Could not save the customer.")])));
      setSaving(false);
    }
  };
  const words = (problem: FormProblem) => problemText(problem, PROBLEMS, language, formCopy("checkFields"));
  const field = (key: CustomerField) => {
    const problem = problems.find((row) => row.field === key);
    const options = choices(key);
    const locked = Boolean(customer) && key === "code";
    const hint = locked ? "The code cannot change once the customer exists." : key === "creditStatus" ? "A restricted customer's sales orders cannot be confirmed." : "";
    return (
      <div key={key} className={WIDE[key]}>
        <Field label={copy(LABELS[key])} required={!locked && (key === "code" || key === "name")} error={problem ? words(problem) : null} hint={hint ? copy(hint) : undefined}>
          {options ? (
            <select data-testid={`customer-field-${key}`} value={form[key]} onChange={(event) => change(key, event.target.value)} style={inputStyle}>
              <option value="">{copy("Not set")}</option>
              {linkedFieldOptions(options, form[key]).map((option) => <option key={option.value} value={option.value}>{option.unknown ? `${option.label} (${copy("not in the list")})` : option.label}</option>)}
            </select>
          ) : (
            <input data-testid={`customer-field-${key}`} type={INPUT_TYPE[key] || "text"} autoComplete="off" disabled={locked} value={form[key]} onChange={(event) => change(key, event.target.value)} style={inputStyle} />
          )}
        </Field>
      </div>
    );
  };
  const shown = new Set<string>([...BASIC, ...CONTACT, ...PAYMENT]);
  const general = problems.filter((problem) => !problem.field || !shown.has(problem.field));
  const message = problems.length ? <>
    {general.length < problems.length && <div>{formCopy("checkFields")}</div>}
    {general.map((problem, index) => <div key={index}>{words(problem)}</div>)}
  </> : null;
  return (
    <form ref={formRef} noValidate data-testid="customer-form" onSubmit={(event) => { event.preventDefault(); void save(); }} className="space-y-5">
      <FocusFirstField />
      <FormHeader title={customer ? `${copy("Edit customer")} ${customer.code}` : copy("New customer")} />
      <fieldset disabled={saving} className="space-y-5">
        <FormSection title={copy("Basic information")} quiet><div className={formGridClass}>{BASIC.map(field)}</div></FormSection>
        <FormSection title={copy("Contact and address")}><div className={formGridClass}>{CONTACT.map(field)}</div></FormSection>
        <FormSection title={copy("Payment and credit")}><div className={formGridClass}>{PAYMENT.map(field)}</div></FormSection>
      </fieldset>
      <FormActionBar onCancel={onCancel} submit={{ label: copy("Save customer"), onClick: () => void save(), busy: saving, testId: "customer-save" }} message={message} messageTestId="customer-form-errors" />
    </form>
  );
}
