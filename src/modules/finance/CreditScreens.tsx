import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { A, Card, Field, inputStyle, useConfirm } from "../../components/ui";
import { OverviewFieldGrid } from "../../components/document/DocumentShell";
import { FieldError, FormActionBar, FormHeader, FormSection, focusFirstInvalid, formGridClass, invalidProps } from "../../components/ui/formLayout";
import { RetryButton, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle } from "../../components/ui/listLayout";
import { listTableCardsRef, tableBodyTextClass, tableScrollClass, tdClass, tdIdClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";
import { formatCalendarDay } from "../../lib/format";
import { knownCodeText } from "../../lib/apiErrorText";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { procurementErrorText } from "../procurement/procurementErrors";
import { BackLink, returnRequestPath } from "../inventory/returns/returnsKit";
import { Notice, StatusChip } from "./FinanceControls";

// Credit notes started from a posted return (order changes and reverse flows
// design 4.3): the returned goods at the price they were invoiced at. One
// form and one page serve both sides; a supplier credit note carries the
// supplier's own number, a customer credit note is numbered by FlowChain.
export type CreditKind = "supplier" | "customer";
// The postings a credit note is made from: goods sent back, and goods received back.
export const creditSide: Record<string, CreditKind | undefined> = { supplier_return_dispatch: "supplier", customer_return_receipt: "customer" };
type Owed = { status: string; outstandingAmount: string | null } | null;
type CreditSummary = { id: string; number: string; status: string; currency: string; totalAmount: string | null; invoiceId: string; invoiceNumber: string | null };
type EntryLine = { invoiceLineId: string; returnPostingLineId: string; sku: string; itemName: string; unit: string; returnedQuantity: string; creditableQuantity: string; unitPrice: string | null };
type Entry = {
  kind: CreditKind; posting: { id: string; number: string }; returnRequest: { id: string; number: string }; partnerName: string | null; canCreate: boolean;
  credits: CreditSummary[]; invoices: Array<{ id: string; number: string; status: string; currency: string; owed: Owed; lines: EntryLine[] }>;
  issue: null | "return_reversed" | "return_not_posted" | "replacement" | "not_invoiced" | "left_out" | "fully_credited";
};
type Issue = { code?: string; message?: string };

const invoicePath = (kind: CreditKind, id: string) => `${kind === "supplier" ? "/app/procurement/bills" : "/app/sales/invoices"}/${encodeURIComponent(id)}`;
export const creditPath = (kind: CreditKind, id: string) => `${kind === "supplier" ? "/app/finance/credit-memos" : "/app/finance/customer-credit-notes"}/${encodeURIComponent(id)}`;
// Started from an invoice page, the form opens on that invoice and goes back to it.
const newCreditPath = (kind: CreditKind, postingId: string, invoiceId = "") => `${kind === "supplier" ? "/app/finance/credits/new" : "/app/finance/customer-credit-notes/new"}?return=${encodeURIComponent(postingId)}${invoiceId ? `&invoice=${encodeURIComponent(invoiceId)}` : ""}`;
const creditPermission = (kind: CreditKind, action: "read" | "create") => `finance.${kind}_credit.${action}`;
const linkClass = "font-semibold text-blue-600 hover:underline";

const REFUSALS: Record<string, readonly [string, string]> = {
  SUPPLIER_CREDIT_MEMO_NUMBER_DUPLICATE: ["This credit note number is already recorded.", "该贷项通知单号已登记。"],
  SUPPLIER_CREDIT_QUANTITY_EXCEEDED: ["More than was returned and invoiced, less what is already credited.", "超过已退货且已开票、尚未贷记的数量。"],
  CUSTOMER_CREDIT_QUANTITY_EXCEEDED: ["More than was returned and invoiced, less what is already credited.", "超过已退货且已开票、尚未贷记的数量。"],
  SUPPLIER_CREDIT_AMOUNT_EXCEEDED: ["The credit is more than is still owed on the invoice. Record the refund in your accounting system.", "贷项金额超过该发票的未付金额，请在会计系统中登记退款。"],
  CUSTOMER_CREDIT_AMOUNT_EXCEEDED: ["The credit is more than is still owed on the invoice. Record the refund in your accounting system.", "贷项金额超过该发票的未收金额，请在会计系统中登记退款。"],
  SUPPLIER_CREDIT_PAYABLE_HELD: ["This supplier invoice is on hold. Release the hold first.", "该采购发票已暂停付款，请先解除暂停。"],
  SUPPLIER_RETURN_POSTING_REQUIRED: ["The return was reversed. Cancel this credit note.", "该退货已冲销，请取消此贷项通知单。"],
  CUSTOMER_RETURN_RECEIPT_REQUIRED: ["The return was reversed. Cancel this credit note.", "该退货已冲销，请取消此贷项通知单。"],
  SUPPLIER_CREDIT_INVOICE_STATUS_INVALID: ["The supplier invoice was cancelled. Cancel this credit note.", "该采购发票已取消，请取消此贷项通知单。"],
  SUPPLIER_CREDIT_STATUS_INVALID: ["This credit note is no longer a draft. Refresh to see where it stands.", "该贷项通知单已不是草稿，请刷新后查看。"],
  CUSTOMER_CREDIT_STATUS_INVALID: ["This credit note is no longer a draft. Refresh to see where it stands.", "该贷项通知单已不是草稿，请刷新后查看。"],
  FINANCE_VERSION_CONFLICT: ["This credit note was changed by someone else. Refresh and try again.", "该贷项通知单已被他人修改，请刷新后重试。"],
};

function useCreditText() {
  const { t, locale, language, formatNumber } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const money = (amount: string | null | undefined, currency: string) =>
    amount === null || amount === undefined || amount === "" ? "—" : new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 4 }).format(Number(amount));
  const quantity = (value: string, unit: string) => `${formatNumber(Number(value))} ${unitLabel(unit, language)}`.trim();
  const refusal = (issue: Issue | undefined) =>
    (issue?.code && REFUSALS[issue.code]?.[language === "en-US" ? 0 : 1]) || (language === "en-US" ? issue?.message : issue?.code && knownCodeText(issue.code, language)) || issue?.message || say("It could not be done. Try again.", "操作失败，请重试。");
  const failure = (cause: unknown, fallback: readonly [string, string]) =>
    cause instanceof ApiError && cause.code && REFUSALS[cause.code] ? refusal({ code: cause.code }) : procurementErrorText(cause, language, fallback);
  return { t, locale, language, say, money, quantity, refusal, failure };
}

const issueCopy: Record<NonNullable<Entry["issue"]>, readonly [string, string]> = {
  return_reversed: ["This return was reversed, so there is nothing to credit.", "该退货已冲销，没有可贷记的内容。"],
  return_not_posted: ["This return is not posted yet.", "该退货尚未过账。"],
  replacement: ["The supplier sends replacement goods for this return, so it is not credited.", "该退货由供应商补发货物，不再开贷项。"],
  not_invoiced: ["The returned goods are not on an approved invoice, so there is nothing to credit.", "退回的货物还没有对应的已批准发票，没有可贷记的内容。"],
  left_out: ["The invoice already leaves out the returned goods, so there is nothing to credit.", "发票已不含退回的货物，没有可贷记的内容。"],
  fully_credited: ["Everything on this return is already credited.", "该退货已全部开具贷项。"],
};

const useEntry = (postingId: string) => {
  const [data, setData] = useState<Entry | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    setError(null);
    void apiJson<Entry>(`/api/finance/credit-entry?return=${encodeURIComponent(postingId)}`).then(setData).catch(setError);
  }, [postingId]);
  useEffect(load, [load]);
  return { data, error, load };
};

// On a return page: the credit notes of a posted return, and the way to make
// one. Nothing is shown to a role without credit notes, or when there is
// nothing to say.
export function ReturnCredits({ kind, postingId }: { kind: CreditKind; postingId: string }) {
  return usePermissionSet()?.has(creditPermission(kind, "read")) ? <PostingCredits postingId={postingId} /> : null;
}

function PostingCredits({ postingId }: { postingId: string }) {
  const { say, money } = useCreditText();
  const { data } = useEntry(postingId);
  if (!data) return null;
  const canCreate = data.canCreate && !data.issue;
  const note = data.issue === "not_invoiced" || data.issue === "left_out" ? say(...issueCopy[data.issue]) : "";
  if (!data.credits.length && !canCreate && !(note && data.canCreate)) return null;
  return (
    <Card className="p-4" data-testid="return-credits">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="fc-section-title" style={{ color: A.label }}>{say("Credit note", "贷项通知单")}</h2>
        {canCreate && <Link className={`${listButtonClass.primary} !no-underline`} to={newCreditPath(data.kind, postingId)} data-testid="create-credit">{say("Create credit note", "新建贷项通知单")}</Link>}
      </div>
      {data.credits.length > 0 && (
        <ul className="mt-3 space-y-2 text-sm">
          {data.credits.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2">
              <Link className={`${linkClass} tabular-nums`} to={creditPath(data.kind, row.id)}>{row.number}</Link>
              <StatusChip status={row.status} />
              <span className="tabular-nums" style={{ color: A.sub }}>{money(row.totalAmount, row.currency)}</span>
            </li>
          ))}
        </ul>
      )}
      {!data.credits.length && note && <p className="mt-2 text-sm" style={{ color: A.sub }}>{note}</p>}
    </Card>
  );
}

type OpenReturn = { returnPostingId: string; returnNumber: string; lines: Array<{ sku: string; unit: string; creditableQuantity: string }> };

// On an invoice page: the credit notes taken off it, and its returned goods
// that have none yet. Finance works from the invoice and may not open returns.
export function InvoiceCredits({ kind, invoiceId, credits }: { kind: CreditKind; invoiceId: string; credits: Array<{ id: string; status: string; currency: string; totalAmount?: string | null; creditMemoNumber?: string; creditNoteNumber?: string }> }) {
  const { say, money, quantity } = useCreditText();
  const permissions = usePermissionSet();
  const mayCreate = Boolean(permissions?.has(creditPermission(kind, "read")) && permissions.has(creditPermission(kind, "create")));
  const [returns, setReturns] = useState<OpenReturn[]>([]);
  useEffect(() => {
    setReturns([]);
    if (!mayCreate) return undefined;
    let stale = false;
    // The invoice page stands without this; a failed read only hides the offer.
    void apiJson<{ returns: OpenReturn[] }>(`/api/finance/credit-entry?${kind}Invoice=${encodeURIComponent(invoiceId)}`).then((next) => { if (!stale) setReturns(next.returns); }).catch(() => undefined);
    return () => { stale = true; };
  }, [kind, invoiceId, mayCreate]);
  if (!credits.length && !returns.length) return null;
  return (
    <Card className="p-5" data-testid="invoice-credits">
      <h2 className="fc-section-title mb-3" style={{ color: A.label }}>{say("Credit notes", "贷项通知单")}</h2>
      <ul className="space-y-2 text-sm">
        {credits.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2">
            <Link className={`${linkClass} tabular-nums`} to={creditPath(kind, row.id)}>{row.creditMemoNumber || row.creditNoteNumber}</Link>
            <StatusChip status={row.status} />
            <span className="ml-auto font-semibold tabular-nums">{money(row.totalAmount, row.currency)}</span>
          </li>
        ))}
        {returns.map((row) => (
          <li key={row.returnPostingId} className="flex flex-wrap items-center gap-2" data-testid="return-to-credit">
            <span>{say(`Returned on ${row.returnNumber}, not credited: `, `${row.returnNumber} 已退货，尚未贷记：`)}{row.lines.map((line) => `${line.sku} ${quantity(line.creditableQuantity, line.unit)}`).join(say(", ", "，"))}</span>
            <Link className={`${listButtonClass.secondary} ml-auto !no-underline`} to={newCreditPath(kind, row.returnPostingId, invoiceId)} data-testid="create-credit">{say("Create credit note", "新建贷项通知单")}</Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function LoadFailed({ error, retry }: { error: unknown; retry: () => void }) {
  const { failure } = useCreditText();
  return <Card className="p-8 text-center"><p className="text-sm">{failure(error, ["This page could not be loaded.", "页面加载失败。"])}</p><RetryButton onClick={retry} /></Card>;
}

export function NewCredit({ kind }: { kind: CreditKind }) {
  const { t, say } = useCreditText();
  const postingId = new URLSearchParams(window.location.search).get("return") || "";
  const { data, error, load } = useEntry(postingId);
  const returns = `/app/inventory/returns/requests?returnType=${kind}_return`;
  if (!postingId || (data && data.kind !== kind))
    return <Card className="space-y-3 p-8 text-center text-sm"><p>{say("A credit note starts from a return.", "贷项通知单从退货单开始。")}</p><Link className={linkClass} to={returns}>{say("Open returns", "打开退货单")}</Link></Card>;
  if (error) return <LoadFailed error={error} retry={load} />;
  if (!data) return <Card className="p-6">{t("common.loading")}</Card>;
  if (data.issue || !data.canCreate)
    return (
      <Card className="space-y-3 p-8 text-center text-sm" data-testid="credit-not-possible">
        <p>{data.issue ? say(...issueCopy[data.issue]) : say("Your role cannot create credit notes.", "你的角色不能新建贷项通知单。")}</p>
        <Link className={linkClass} to={returnRequestPath(data.returnRequest.id)}>{say(`Back to ${data.returnRequest.number}`, `返回 ${data.returnRequest.number}`)}</Link>
      </Card>
    );
  return <CreditForm key={data.posting.id} entry={data} />;
}

type Plan = { allowed: boolean; blockingIssues?: Issue[]; creditMemo?: Totals; creditNote?: Totals };
type Totals = { subtotalAmount: string; enteredTaxAmount: string; totalAmount: string };

function CreditForm({ entry }: { entry: Entry }) {
  const { say, money, quantity, refusal, failure } = useCreditText();
  const navigate = useNavigate();
  const { kind } = entry;
  const supplier = kind === "supplier";
  const fromInvoice = entry.invoices.find((row) => row.id === new URLSearchParams(window.location.search).get("invoice"));
  const back = fromInvoice ? { number: fromInvoice.number, path: invoicePath(kind, fromInvoice.id) } : { number: entry.returnRequest.number, path: returnRequestPath(entry.returnRequest.id) };
  const [invoiceId, setInvoiceId] = useState((fromInvoice || entry.invoices[0]).id);
  const invoice = entry.invoices.find((row) => row.id === invoiceId) || entry.invoices[0];
  const lines = invoice.lines.filter((line) => Number(line.creditableQuantity) > 0);
  const keyOf = (line: EntryLine) => `${line.invoiceLineId}|${line.returnPostingLineId}`;
  // Everything still open on the return, until someone credits less.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const quantityOf = (line: EntryLine) => typed[keyOf(line)] ?? String(Number(line.creditableQuantity));
  const [number, setNumber] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [problem, setProblem] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLDivElement>(null);

  const lineError = (line: EntryLine) => {
    const value = quantityOf(line).trim();
    if (!/^\d+(\.\d{1,4})?$/.test(value)) return say("Enter a quantity, or 0 to leave the line out.", "请填写数量；填 0 表示不贷记此行。");
    if (Number(value) > Number(line.creditableQuantity)) return say(`At most ${quantity(line.creditableQuantity, line.unit)}.`, `最多 ${quantity(line.creditableQuantity, line.unit)}。`);
    return "";
  };
  const chosen = lines.filter((line) => !lineError(line) && Number(quantityOf(line)) > 0);
  const linesValid = lines.every((line) => !lineError(line)) && chosen.length > 0;
  const body = {
    returnPostingId: entry.posting.id,
    currency: invoice.currency,
    ...(supplier ? { supplierInvoiceId: invoice.id, creditMemoNumber: number.trim() } : { customerInvoiceId: invoice.id }),
    lines: chosen.map((line) => ({
      [supplier ? "supplierInvoiceLineId" : "customerInvoiceLineId"]: line.invoiceLineId,
      returnPostingLineId: line.returnPostingLineId,
      quantity: quantityOf(line).trim(),
      pricingSource: "original_invoice",
      taxSource: "original_invoice",
    })),
  };
  // The server works out the amounts, from the invoice's own price and tax.
  const request = JSON.stringify(body);
  useEffect(() => {
    if (!linesValid) { setPlan(null); return undefined; }
    let stale = false;
    const timer = window.setTimeout(() => {
      void apiJson<Plan>(`/api/finance/${kind === "supplier" ? "supplier-credit-memos" : "customer-credit-notes"}/preview`, { method: "POST", body: request })
        .then((next) => { if (!stale) { setPlan(next); setProblem(""); } })
        .catch((cause) => { if (!stale) { setPlan(null); setProblem(failure(cause, ["The amounts could not be worked out. Try again.", "金额计算失败，请重试。"])); } });
    }, 250);
    return () => { stale = true; window.clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, linesValid, kind]);
  const totals = plan?.creditMemo || plan?.creditNote;
  const blocked = plan && !plan.allowed ? plan.blockingIssues?.[0] : undefined;
  const numberTaken = blocked?.code === "SUPPLIER_CREDIT_MEMO_NUMBER_DUPLICATE";
  const numberError = supplier && checked && !number.trim() ? say("Enter the number on the supplier's credit note.", "请填写供应商贷项通知单上的单号。") : numberTaken ? refusal(blocked) : "";
  const owed = invoice.owed?.outstandingAmount;
  const beyondOwed = Boolean(totals && owed !== null && owed !== undefined && Number(totals.totalAmount) > Number(owed));

  const save = async () => {
    setChecked(true);
    setProblem("");
    if ((supplier && !number.trim()) || !linesValid || blocked) {
      if (blocked && !numberTaken) setProblem(refusal(blocked));
      else if (!chosen.length && lines.every((line) => !lineError(line))) setProblem(say("Credit at least one line.", "请至少贷记一行。"));
      requestAnimationFrame(() => focusFirstInvalid(form.current));
      return;
    }
    setBusy(true);
    try {
      const created = await apiJson<{ entityId: string; creditMemo?: { creditMemoNumber: string }; creditNote?: { creditNoteNumber: string } }>(
        `/api/finance/${kind === "supplier" ? "supplier-credit-memos" : "customer-credit-notes"}`,
        { method: "POST", body: JSON.stringify({ ...body, idempotencyKey: createSecureClientMutationId("credit") }) },
      );
      const saved = created.creditMemo?.creditMemoNumber || created.creditNote?.creditNoteNumber || "";
      toast.success(say(`Credit note ${saved} saved as a draft`, `贷项通知单 ${saved} 已保存为草稿`));
      navigate(creditPath(kind, created.entityId));
    } catch (cause) {
      setProblem(failure(cause, ["The credit note could not be saved. Try again.", "贷项通知单保存失败，请重试。"]));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" ref={form} data-testid="new-credit">
      <FormHeader
        back={{ label: say(`Back to ${back.number}`, `返回 ${back.number}`), onClick: () => navigate(back.path) }}
      >
        <div className={`mt-4 ${formGridClass}`}>
          <Field label={supplier ? say("Supplier", "供应商") : say("Customer", "客户")}><p className="py-2 text-sm font-medium" data-testid="credit-partner">{entry.partnerName || "—"}</p></Field>
          <Field label={say("Invoice", "发票")} required={entry.invoices.length > 1}>
            {entry.invoices.length > 1
              ? <select style={inputStyle} value={invoice.id} onChange={(event) => { setInvoiceId(event.target.value); setTyped({}); }} data-testid="credit-invoice">{entry.invoices.map((row) => <option key={row.id} value={row.id}>{row.number}</option>)}</select>
              : <p className="py-2 text-sm font-medium" data-testid="credit-invoice"><Link className={linkClass} to={invoicePath(kind, invoice.id)}>{invoice.number}</Link></p>}
          </Field>
          {supplier && (
            <Field label={say("Supplier's credit note number", "供应商贷项通知单号")} required>
              <input style={inputStyle} value={number} maxLength={80} onChange={(event) => setNumber(event.target.value)} data-testid="credit-number" {...invalidProps("credit-number-error", numberError)} />
              {numberError && <FieldError id="credit-number-error" testId="credit-number-error">{numberError}</FieldError>}
            </Field>
          )}
        </div>
      </FormHeader>
      <FormSection title={say("Returned goods", "退回的货物")}>
        <div className={tableScrollClass} ref={listTableCardsRef}>
          <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              <th className={thClass} style={{ color: A.gray1 }}>SKU</th>
              <th className={thClass} style={{ color: A.gray1 }}>{say("Item", "物料")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Returned", "已退货")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Invoiced price", "开票单价")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Credit quantity", "贷记数量")}</th>
            </tr></thead>
            <tbody>{lines.map((line, index) => {
              const wrong = lineError(line);
              const errorId = `credit-line-${index}-error`;
              return (
                <tr key={keyOf(line)} className={listRowClass} style={listRowStyle(index, lines.length)} data-testid="credit-line">
                  <td className={tdIdClass}>{line.sku}</td>
                  <td className={tdClass}>{line.itemName}</td>
                  <td className={tdNumericRightClass}>{quantity(line.returnedQuantity, line.unit)}</td>
                  <td className={tdNumericRightClass}>{money(line.unitPrice, invoice.currency)}</td>
                  <td className={tdNumericRightClass}>
                    <input
                      aria-label={say(`Credit quantity ${line.sku}`, `贷记数量 ${line.sku}`)} inputMode="decimal" style={{ ...inputStyle, width: 120, textAlign: "right" }}
                      value={quantityOf(line)} onChange={(event) => setTyped({ ...typed, [keyOf(line)]: event.target.value })} {...invalidProps(errorId, wrong)}
                    />
                    {wrong && <FieldError id={errorId}>{wrong}</FieldError>}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        <dl className="ml-auto mt-4 max-w-xs space-y-1 text-sm" data-testid="credit-totals">
          <div className="flex justify-between gap-6"><dt style={{ color: A.sub }}>{say("Goods", "货款")}</dt><dd className="tabular-nums">{money(totals?.subtotalAmount, invoice.currency)}</dd></div>
          <div className="flex justify-between gap-6"><dt style={{ color: A.sub }}>{say("Tax", "税额")}</dt><dd className="tabular-nums">{money(totals?.enteredTaxAmount, invoice.currency)}</dd></div>
          <div className="flex justify-between gap-6 border-t pt-1 font-semibold" style={{ borderColor: A.border }}><dt>{say("Credit", "贷项合计")}</dt><dd className="tabular-nums" data-testid="credit-total">{money(totals?.totalAmount, invoice.currency)}</dd></div>
        </dl>
        {beyondOwed && <div className="mt-4" data-testid="credit-beyond-owed"><Notice>{say(`Only ${money(owed, invoice.currency)} is still owed on ${invoice.number}, so this credit note cannot be approved. Credit less, or record the refund in your accounting system.`, `${invoice.number} 只剩 ${money(owed, invoice.currency)} 未结，该贷项通知单无法批准。请减少数量，或在会计系统中登记退款。`)}</Notice></div>}
      </FormSection>
      <FormActionBar
        onCancel={() => navigate(back.path)}
        submit={{ label: say("Save draft", "保存草稿"), onClick: () => void save(), busy, testId: "credit-save" }}
        message={problem || undefined}
        messageTestId="credit-problem"
      />
    </div>
  );
}

type Detail = CreditSummary & {
  kind: CreditKind; version: number; partnerName: string | null; subtotalAmount: string | null; enteredTaxAmount: string | null;
  invoice: { id: string; number: string; status: string; owed: Owed }; returnRequest: { id: string; number: string };
  createdAt: string; approvedAt: string | null; cancelledAt: string | null; cancellationReason: string | null;
  lines: Array<{ id: string; sku: string; itemName: string; unit: string; quantity: string; unitPrice: string | null; enteredTaxAmount: string | null; totalAmount: string | null }>;
  availableActions: string[];
};

export function CreditDetail({ kind }: { kind: CreditKind }) {
  const { t, locale, say, money, quantity, refusal, failure } = useCreditText();
  const mayOpenReturns = usePermissionSet()?.has("returns.request.read");
  const dialog = useConfirm();
  const id = decodeURIComponent(window.location.pathname.split("/").filter(Boolean).at(-1) || "");
  const base = `/api/finance/${kind === "supplier" ? "supplier-credit-memos" : "customer-credit-notes"}/${encodeURIComponent(id)}`;
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setError(null);
    void apiJson<Detail>(base).then(setData).catch(setError);
  }, [base]);
  useEffect(load, [load]);
  useDetailCrumb(data?.number);
  if (error) return <LoadFailed error={error} retry={load} />;
  if (!data) return <Card className="p-6">{t("common.loading")}</Card>;
  const supplier = kind === "supplier";
  const { number, currency } = data;
  const total = money(data.totalAmount, currency);

  // Asks first, then checks and runs: the server's refusal is shown in full.
  const step = async (check: () => Promise<{ allowed: boolean; blockingIssues?: Issue[] }>, run: () => Promise<unknown>, done: string, failed: readonly [string, string]) => {
    setBusy(true);
    setProblem("");
    try {
      const plan = await check();
      if (!plan.allowed) { setProblem(refusal(plan.blockingIssues?.[0])); return; }
      await run();
      toast.success(done);
      load();
    } catch (cause) {
      setProblem(failure(cause, failed));
    } finally {
      setBusy(false);
    }
  };
  const version = { expectedVersion: data.version };
  const approve = async () => {
    const agreed = await dialog.confirm({
      title: say(`Approve ${number}?`, `批准 ${number}？`),
      description: say(`${total} comes off ${data.invoice.number}. FlowChain does not move any money.`, `${data.invoice.number} 将减少 ${total}。FlowChain 不会发生任何收付款。`),
      confirmLabel: say("Approve", "批准"), testId: "credit-approve-dialog",
    });
    if (agreed) await step(
      () => apiJson(`${base}/approve-preview`, { method: "POST", body: JSON.stringify(version) }),
      () => apiJson(`${base}/approve`, { method: "POST", body: JSON.stringify({ ...version, idempotencyKey: createSecureClientMutationId("credit") }) }),
      say(`Approved ${number}`, `已批准 ${number}`), ["The credit note could not be approved. Try again.", "贷项通知单批准失败，请重试。"],
    );
  };
  const cancel = async () => {
    const reason = await dialog.prompt({
      title: say(`Cancel ${number}?`, `取消 ${number}？`),
      description: say("The returned goods can then be credited again.", "之后可以重新为退回的货物开具贷项。"),
      field: { label: say("Why is it cancelled?", "取消原因"), maxLength: 500 },
      confirmLabel: say("Cancel credit note", "取消贷项通知单"), cancelLabel: say("Keep it", "保留"), tone: "danger", testId: "credit-cancel-dialog",
    });
    if (reason !== null) await step(
      () => apiJson(`${base}/cancel-preview`, { method: "POST", body: JSON.stringify({ ...version, reason }) }),
      () => apiJson(`${base}/cancel`, { method: "POST", body: JSON.stringify({ ...version, reason, idempotencyKey: createSecureClientMutationId("credit") }) }),
      say(`Cancelled ${number}`, `已取消 ${number}`), ["The credit note could not be cancelled. Try again.", "贷项通知单取消失败，请重试。"],
    );
  };
  const owed = data.invoice.owed;
  return (
    <div className="space-y-4" data-testid="credit-detail">
      <BackLink to={supplier ? "/app/finance/credits" : "/app/finance/customer-credit-notes"}>{supplier ? say("Back to supplier credit notes", "返回供应商贷项通知单") : say("Back to customer credit notes", "返回客户贷项通知单")}</BackLink>
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2"><h1 className="fc-page-title" style={{ color: A.label }}>{number}</h1><span data-testid="credit-status"><StatusChip status={data.status} /></span></div>
            <p className="mt-1 text-xs" style={{ color: A.sub }}>{supplier ? say("Supplier credit note", "供应商贷项通知单") : say("Customer credit note", "客户贷项通知单")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2" data-testid="credit-actions">
            {data.availableActions.includes("cancel") && <button type="button" className={listButtonClass.danger} disabled={busy} onClick={() => void cancel()} data-testid="credit-cancel">{say("Cancel credit note", "取消贷项通知单")}</button>}
            {data.availableActions.includes("approve") && <button type="button" className={listButtonClass.primary} disabled={busy} onClick={() => void approve()} data-testid="credit-approve">{say("Approve", "批准")}</button>}
          </div>
        </div>
        <OverviewFieldGrid className="mt-5" fields={[
          { label: supplier ? say("Supplier", "供应商") : say("Customer", "客户"), value: data.partnerName || "—" },
          { label: say("Invoice", "发票"), value: <Link className={linkClass} to={invoicePath(kind, data.invoice.id)} data-testid="credit-invoice-link">{data.invoice.number}</Link> },
          { label: say("Return", "退货单"), value: mayOpenReturns ? <Link className={linkClass} to={returnRequestPath(data.returnRequest.id)}>{data.returnRequest.number}</Link> : data.returnRequest.number },
          ...(owed ? [{ label: say("Still owed on the invoice", "发票未结金额"), value: <span data-testid="credit-invoice-owed">{money(owed.outstandingAmount, currency)}</span> }] : []),
          { label: say("Created", "创建日期"), value: formatCalendarDay(data.createdAt, locale) },
          ...(data.approvedAt ? [{ label: say("Approved", "批准日期"), value: formatCalendarDay(data.approvedAt, locale) }] : []),
          ...(data.cancelledAt ? [{ label: say("Cancelled because", "取消原因"), value: data.cancellationReason || "—" }] : []),
        ]} />
        {problem && <div className="mt-4" data-testid="credit-problem"><Notice>{problem}</Notice></div>}
      </Card>
      <Card>
        <div className="border-b px-4 py-3"><h2 className="fc-section-title" style={{ color: A.label }}>{say("Lines", "明细")}</h2></div>
        <div className={tableScrollClass} ref={listTableCardsRef}>
          <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              <th className={thClass} style={{ color: A.gray1 }}>SKU</th>
              <th className={thClass} style={{ color: A.gray1 }}>{say("Item", "物料")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Quantity", "数量")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Unit price", "单价")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Tax", "税额")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Amount", "金额")}</th>
            </tr></thead>
            <tbody>{data.lines.map((line, index) => (
              <tr key={line.id} className={listRowClass} style={listRowStyle(index, data.lines.length)}>
                <td className={tdIdClass}>{line.sku}</td>
                <td className={tdClass}>{line.itemName}</td>
                <td className={tdNumericRightClass}>{quantity(line.quantity, line.unit)}</td>
                <td className={tdNumericRightClass}>{money(line.unitPrice, currency)}</td>
                <td className={tdNumericRightClass}>{money(line.enteredTaxAmount, currency)}</td>
                <td className={`${tdNumericRightClass} font-semibold`}>{money(line.totalAmount, currency)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="flex justify-end gap-6 border-t px-4 py-3 text-sm font-semibold"><span>{say("Credit", "贷项合计")}</span><span className="tabular-nums" data-testid="credit-total">{total}</span></div>
      </Card>
      {dialog.element}
    </div>
  );
}
