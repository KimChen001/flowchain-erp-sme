import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { A, Card, Field, FoldShell, inputStyle, useConfirm, useFoldTitleClass } from "../../components/ui";
import { OverviewFieldGrid } from "../../components/document/DocumentShell";
import { FieldError, FormActionBar, FormHeader, FormSection, focusFirstInvalid, formGridClass, invalidProps } from "../../components/ui/formLayout";
import { NothingYet, RetryButton, RowMenu, listButtonClass, rowMenuItemClass, useActionClass, listHeadRowStyle, listRowClass, listRowStyle } from "../../components/ui/listLayout";
import { listTableCardsRef, tableBodyTextClass, tableScrollClass, tdClass, tdIdClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";
import { formatCalendarDay } from "../../lib/format";
import { refusalText } from "../../lib/refusalText";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { procurementErrorText } from "../procurement/procurementErrors";
import { BackLink, returnRequestPath } from "../inventory/returns/returnsKit";
import { CREDIT_REASONS, creditReasonText, type CreditKind } from "./creditReasons";
import { Notice, StatusChip } from "./FinanceControls";
import { LoadingRecord } from "../../components/ui/loading";
import { ItemCell } from "../../components/business/ItemCell";

// Credit notes (order changes and reverse flows design 4.3 and 4.4). One is
// started from a posted return, with the returned goods at the price they were
// invoiced at, or from an invoice, for a stated reason. One page serves both
// sides; a supplier credit note carries the supplier's own number, a customer
// credit note is numbered by FlowChain.
export type { CreditKind };
// The postings a credit note is made from: goods sent back, and goods received back.
export const creditSide: Record<string, CreditKind | undefined> = { supplier_return_dispatch: "supplier", customer_return_receipt: "customer" };
type Owed = { status: string; outstandingAmount: string | null } | null;
type CreditSummary = { id: string; number: string; status: string; currency: string; totalAmount: string | null; invoiceId: string; invoiceNumber: string | null };
type EntryLine = { invoiceLineId: string; returnPostingLineId: string; sku: string; itemName: string; unit: string; returnedQuantity: string; creditableQuantity: string; unitPrice: string | null };
type Entry = {
  kind: CreditKind; posting: { id: string; number: string }; returnRequest: { id: string; number: string }; partnerName: string | null; canCreate: boolean;
  credits: CreditSummary[]; invoices: Array<{ id: string; number: string; status: string; currency: string; owed: Owed; lines: EntryLine[] }>;
  /** With "not_invoiced": the invoices the goods are on that still wait for approval. */
  waitingInvoices?: Array<{ id: string; number: string }>;
  issue: null | "return_reversed" | "return_not_posted" | "replacement" | "not_invoiced" | "left_out" | "fully_credited";
};
type Issue = { code?: string; message?: string };

const invoicePath = (kind: CreditKind, id: string) => `${kind === "supplier" ? "/app/procurement/bills" : "/app/sales/invoices"}/${encodeURIComponent(id)}`;
export const creditPath = (kind: CreditKind, id: string) => `${kind === "supplier" ? "/app/finance/credit-memos" : "/app/finance/customer-credit-notes"}/${encodeURIComponent(id)}`;
// Started from an invoice page, the form opens on that invoice and goes back to it.
// Without a return, it is given for a reason.
const newCreditPath = (kind: CreditKind, postingId: string, invoiceId = "") => `${kind === "supplier" ? "/app/finance/credits/new" : "/app/finance/customer-credit-notes/new"}?${[postingId && `return=${encodeURIComponent(postingId)}`, invoiceId && `invoice=${encodeURIComponent(invoiceId)}`].filter(Boolean).join("&")}`;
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
  CREDIT_REASON_INVALID: ["Choose a reason.", "请选择原因。"],
  CREDIT_REASON_NOTE_REQUIRED: ["Say what the credit is for.", "请说明贷记原因。"],
  CREDIT_AMOUNT_EXCEEDED: ["The amount is more than the line has left to credit.", "金额超过该行可贷记的余额。"],
  CREDIT_TAX_EXCEEDED: ["The tax is more than the line has left to credit.", "税额超过该行可贷记的余额。"],
  CREDIT_QUANTITY_EXCEEDED: ["The quantity is more than the line has left to credit.", "数量超过该行可贷记的余量。"],
  CREDIT_DRAFT_OPEN: ["Another credit note on this invoice is still a draft. Approve or cancel it first.", "该发票还有草稿状态的贷项通知单，请先批准或取消。"],
  CREDIT_NOTHING_LEFT: ["This invoice is already fully credited.", "该发票已全部贷记。"],
  CREDIT_LINES_REQUIRED: ["Credit at least one line.", "请至少贷记一行。"],
  CREDIT_INVOICE_NOT_OPEN: ["The approval of this invoice was reversed. Approve it again, or cancel this credit note.", "该发票的审批已撤销，请重新批准发票，或取消此贷项通知单。"],
  FINANCE_VERSION_CONFLICT: ["This credit note was changed by someone else. Refresh and try again.", "该贷项通知单已被他人修改，请刷新后重试。"],
};

function useCreditText() {
  const { t, locale, language, formatNumber } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const money = (amount: string | null | undefined, currency: string) =>
    amount === null || amount === undefined || amount === "" ? "—" : new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 4 }).format(Number(amount));
  const quantity = (value: string, unit: string) => `${formatNumber(Number(value))} ${unitLabel(unit, language)}`.trim();
  const refusal = (issue: Issue | undefined) =>
    (issue?.code && REFUSALS[issue.code]?.[language === "en-US" ? 0 : 1]) || (issue?.code ? refusalText(issue, language) : say("It could not be done. Try again.", "操作失败，请重试。"));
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

// Why a return has nothing to credit. Goods on an invoice that only waits for
// its approval name it, since approving it is what comes first.
function EntryIssue({ entry }: { entry: Entry }) {
  const { say } = useCreditText();
  if (!entry.issue) return null;
  const waiting = entry.issue === "not_invoiced" ? entry.waitingInvoices || [] : [];
  if (!waiting.length) return <>{say(...issueCopy[entry.issue])}</>;
  const numbers = waiting.map((row, index) => <Fragment key={row.id}>{index > 0 && say(", ", "、")}<Link className={`${linkClass} tabular-nums`} to={invoicePath(entry.kind, row.id)}>{row.number}</Link></Fragment>);
  return (
    <span data-testid="credit-waits-for-invoice">
      {say("The returned goods are on ", "退回的货物在发票 ")}{numbers}{say(", not approved yet. Once it is, they can be credited here.", " 上，该发票还没有批准。批准后可在这里贷记。")}
    </span>
  );
}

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

// On a return page while its goods have not moved: how the money follows them.
// The credit note itself is made in this same place once they have.
export function ReturnCreditLater({ kind }: { kind: CreditKind }) {
  const { say } = useCreditText();
  const titleClass = useFoldTitleClass();
  const mayCreate = useMayCreateCredit(kind);
  const line = kind === "customer"
    ? mayCreate
      ? say("Once the goods are back, credit the customer here for what was invoiced.", "货收回后，在这里就已开票的部分给客户开贷项通知单。")
      : say("Once the goods are back, finance credits the customer from this return for what was invoiced.", "货收回后，由财务从这张退货单就已开票的部分给客户开贷项通知单。")
    : mayCreate
      ? say("Once the goods have gone back, record the supplier's credit note here for what was invoiced.", "货退出后，在这里就已开票的部分登记供应商的贷项通知单。")
      : say("Once the goods have gone back, finance records the supplier's credit note from this return for what was invoiced.", "货退出后，由财务从这张退货单就已开票的部分登记供应商的贷项通知单。");
  return (
    <FoldShell className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5" data-testid="return-credit-later">
      <h2 className={titleClass} style={{ color: A.label }}>{say("Credit note", "贷项通知单")}</h2>
      <p className="min-w-0 flex-1 text-xs leading-5" style={{ color: A.sub }}>{line}</p>
    </FoldShell>
  );
}

// On a return page: the credit notes of a posted return, and the way to make
// one. Nothing is shown to a role without credit notes, or when there is
// nothing to say.
export function ReturnCredits({ kind, postingId }: { kind: CreditKind; postingId: string }) {
  return usePermissionSet()?.has(creditPermission(kind, "read")) ? <PostingCredits postingId={postingId} /> : null;
}

function PostingCredits({ postingId }: { postingId: string }) {
  const { say, money } = useCreditText();
  const { data } = useEntry(postingId);
  const titleClass = useFoldTitleClass();
  if (!data) return null;
  const canCreate = data.canCreate && !data.issue;
  const note = data.issue === "not_invoiced" || data.issue === "left_out";
  if (!data.credits.length && !canCreate && !(note && data.canCreate)) return null;
  return (
    <FoldShell className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5" data-testid="return-credits">
      <h2 className={titleClass} style={{ color: A.label }}>{say("Credit note", "贷项通知单")}</h2>
      {data.credits.length > 0 && (
        <ul className="min-w-0 flex-1 space-y-2 text-xs leading-5">
          {data.credits.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2">
              <Link className={`${linkClass} tabular-nums`} to={creditPath(data.kind, row.id)}>{row.number}</Link>
              <StatusChip status={row.status} />
              <span className="tabular-nums" style={{ color: A.sub }}>{money(row.totalAmount, row.currency)}</span>
            </li>
          ))}
        </ul>
      )}
      {!data.credits.length && note && <p className="text-xs leading-5" style={{ color: A.sub }}><EntryIssue entry={data} /></p>}
      {canCreate && <Link className={`${listButtonClass.primary} ml-auto !no-underline`} to={newCreditPath(data.kind, postingId)} data-testid="create-credit">{say("Create credit note", "新建贷项通知单")}</Link>}
    </FoldShell>
  );
}

type OpenReturn = { returnPostingId: string; returnNumber: string; lines: Array<{ sku: string; unit: string; creditableQuantity: string }> };
// A return whose goods have not moved yet: credited from the return, later.
type WaitingReturn = { returnRequestId: string; returnNumber: string; lines: Array<{ sku: string; unit: string; quantity: string }> };

function ReturnNumber({ id, number }: { id: string; number: string }) {
  return usePermissionSet()?.has("returns.request.read") ? <Link className={`${linkClass} tabular-nums`} to={returnRequestPath(id)}>{number}</Link> : <span className="tabular-nums">{number}</span>;
}

// On an invoice page: the credit notes taken off it, and its returned goods
// that have none yet. Finance works from the invoice and may not open returns.
export function InvoiceCredits({ kind, invoiceId, credits }: { kind: CreditKind; invoiceId: string; credits: Array<{ id: string; status: string; currency: string; totalAmount?: string | null; reasonCode?: string | null; creditMemoNumber?: string; creditNoteNumber?: string }> }) {
  const { language, say, money, quantity } = useCreditText();
  const mayCreate = useMayCreateCredit(kind);
  const titleClass = useFoldTitleClass();
  const [returns, setReturns] = useState<OpenReturn[]>([]);
  const [waiting, setWaiting] = useState<WaitingReturn[]>([]);
  useEffect(() => {
    setReturns([]);
    setWaiting([]);
    if (!mayCreate) return undefined;
    let stale = false;
    // The invoice page stands without this; a failed read only hides the offer.
    void apiJson<{ returns: OpenReturn[]; openReturns: WaitingReturn[] }>(`/api/finance/credit-entry?${kind}Invoice=${encodeURIComponent(invoiceId)}`).then((next) => { if (!stale) { setReturns(next.returns); setWaiting(next.openReturns); } }).catch(() => undefined);
    return () => { stale = true; };
  }, [kind, invoiceId, mayCreate]);
  if (!credits.length && !returns.length && !waiting.length) return null;
  return (
    <FoldShell className="gap-4 px-5 py-3.5 sm:flex" data-testid="invoice-credits">
      <h2 className={titleClass} style={{ color: A.label }}>{say("Credit notes", "贷项通知单")}</h2>
      <ul className="min-w-0 flex-1 space-y-2 text-xs leading-5 max-sm:mt-2">
        {credits.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2">
            <Link className={`${linkClass} tabular-nums`} to={creditPath(kind, row.id)}>{row.creditMemoNumber || row.creditNoteNumber}</Link>
            <StatusChip status={row.status} />
            {row.reasonCode && <span style={{ color: A.sub }}>{creditReasonText(kind, row.reasonCode, language)}</span>}
            <span className="ml-auto font-semibold tabular-nums">{money(row.totalAmount, row.currency)}</span>
          </li>
        ))}
        {returns.map((row) => (
          <li key={row.returnPostingId} className="flex flex-wrap items-center gap-2" data-testid="return-to-credit">
            <span>{say(`Returned on ${row.returnNumber}, not credited: `, `${row.returnNumber} 已退货，尚未贷记：`)}{row.lines.map((line) => `${line.sku} ${quantity(line.creditableQuantity, line.unit)}`).join(say(", ", "，"))}</span>
            <Link className={`${listButtonClass.secondary} ml-auto !no-underline`} to={newCreditPath(kind, row.returnPostingId, invoiceId)} data-testid="create-credit">{say("Create credit note", "新建贷项通知单")}</Link>
          </li>
        ))}
        {waiting.map((row) => (
          <li key={row.returnRequestId} data-testid="return-not-moved">
            {say("Return ", "退货单 ")}<ReturnNumber id={row.returnRequestId} number={row.returnNumber} />{" · "}
            {row.lines.map((line) => `${line.sku} ${quantity(line.quantity, line.unit)}`).join(say(", ", "，"))}{" · "}
            <span style={{ color: A.sub }}>{kind === "customer" ? say("credited from the return once the goods are back", "货收回后从退货单贷记") : say("credited from the return once the goods have gone back", "货退出后从退货单贷记")}</span>
          </li>
        ))}
      </ul>
    </FoldShell>
  );
}

// Settled without a payment: credit notes took off all of it (the server's
// obligationPaymentState, which a role that sees no amounts gets too).
export const fullyCredited = (row: { paymentStatus?: string | null } | null | undefined) => row?.paymentStatus === "credited";

// The credit note lists before the first one: what starts one, and the way there.
export function NoCreditsYet({ title, detail, to, action }: { title: string; detail: string; to: string; action: string }) {
  return (
    <NothingYet title={title} detail={detail} testId="no-credits-yet">
      <Link className={`${listButtonClass.secondary} !no-underline`} to={to}>{action}</Link>
    </NothingYet>
  );
}

// Among an invoice's actions: a credit without a return. The page shows it
// while something is still owed on the invoice.
export function useMayCreateCredit(kind: CreditKind) {
  const permissions = usePermissionSet();
  return Boolean(permissions?.has(creditPermission(kind, "read")) && permissions.has(creditPermission(kind, "create")));
}

export function CreateInvoiceCredit({ kind, invoiceId }: { kind: CreditKind; invoiceId: string }) {
  const { say } = useCreditText();
  const actionClass = useActionClass();
  if (!useMayCreateCredit(kind)) return null;
  return <Link className={`${actionClass} !no-underline`} to={newCreditPath(kind, "", invoiceId)} data-testid="invoice-create-credit">{say("Create credit note", "新建贷项通知单")}</Link>;
}

function LoadFailed({ error, retry }: { error: unknown; retry: () => void }) {
  const { failure } = useCreditText();
  return <Card className="p-8 text-center"><p className="text-sm">{failure(error, ["This page could not be loaded.", "页面加载失败。"])}</p><RetryButton onClick={retry} /></Card>;
}

export function NewCredit({ kind }: { kind: CreditKind }) {
  const { say } = useCreditText();
  const query = new URLSearchParams(window.location.search);
  const postingId = query.get("return") || "";
  const invoiceId = query.get("invoice") || "";
  if (postingId) return <NewReturnCredit key={postingId} kind={kind} postingId={postingId} />;
  if (invoiceId) return <NewInvoiceCredit key={invoiceId} kind={kind} invoiceId={invoiceId} />;
  return <CreditStart kind={kind}>{say("A credit note starts from an invoice or a return.", "贷项通知单从发票或退货单开始。")}</CreditStart>;
}

function CreditStart({ kind, children }: { kind: CreditKind; children: React.ReactNode }) {
  const { say } = useCreditText();
  return (
    <Card className="space-y-3 p-8 text-center text-sm">
      <p>{children}</p>
      <p className="flex flex-wrap justify-center gap-4">
        <Link className={linkClass} to={kind === "supplier" ? "/app/procurement/bills" : "/app/sales/invoices"}>{say("Open invoices", "打开发票")}</Link>
        <Link className={linkClass} to={`/app/inventory/returns/requests?returnType=${kind}_return`}>{say("Open returns", "打开退货单")}</Link>
      </p>
    </Card>
  );
}

function CreditNotPossible({ reason, back }: { reason: ReactNode; back: { number: string; path: string } }) {
  const { say } = useCreditText();
  return (
    <Card className="space-y-3 p-8 text-center text-sm" data-testid="credit-not-possible">
      <p>{reason}</p>
      <Link className={linkClass} to={back.path}>{say(`Back to ${back.number}`, `返回 ${back.number}`)}</Link>
    </Card>
  );
}
const noRole = ["Your role cannot create credit notes.", "你的角色不能新建贷项通知单。"] as const;

type Totals = { subtotalAmount: string | null; enteredTaxAmount: string | null; totalAmount: string | null };
type PlanLine = { supplierInvoiceLineId?: string; customerInvoiceLineId?: string; enteredTaxAmount: string | null };
type Plan = { allowed: boolean; blockingIssues?: Issue[]; creditMemo?: Totals; creditNote?: Totals; lines?: PlanLine[] };

// What both forms share: the server works out the amounts from the invoice's
// own price and tax each time the form changes, and saving opens the draft.
function useCreditDraft(kind: CreditKind, body: object, ready: boolean) {
  const { say, failure } = useCreditText();
  const navigate = useNavigate();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/api/finance/${kind === "supplier" ? "supplier-credit-memos" : "customer-credit-notes"}`;
  const request = JSON.stringify(body);
  useEffect(() => {
    if (!ready) { setPlan(null); return undefined; }
    let stale = false;
    const timer = window.setTimeout(() => {
      void apiJson<Plan>(`${base}/preview`, { method: "POST", body: request })
        .then((next) => { if (!stale) { setPlan(next); setProblem(""); } })
        .catch((cause) => { if (!stale) { setPlan(null); setProblem(failure(cause, ["The amounts could not be worked out. Try again.", "金额计算失败，请重试。"])); } });
    }, 250);
    return () => { stale = true; window.clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, ready, base]);
  const save = async () => {
    setBusy(true);
    try {
      const created = await apiJson<{ entityId: string; creditMemo?: { creditMemoNumber: string }; creditNote?: { creditNoteNumber: string } }>(
        base, { method: "POST", body: JSON.stringify({ ...body, idempotencyKey: createSecureClientMutationId("credit") }) },
      );
      const saved = created.creditMemo?.creditMemoNumber || created.creditNote?.creditNoteNumber || "";
      toast.success(say(`Credit note ${saved} saved as a draft`, `贷项通知单 ${saved} 已保存为草稿`));
      navigate(creditPath(kind, created.entityId));
    } catch (cause) {
      setProblem(failure(cause, ["The credit note could not be saved. Try again.", "贷项通知单保存失败，请重试。"]));
      setBusy(false);
    }
  };
  return {
    totals: plan?.creditMemo || plan?.creditNote,
    lines: plan?.lines || [],
    blocked: plan && !plan.allowed ? plan.blockingIssues?.[0] : undefined,
    problem, setProblem, busy, save,
  };
}

const NUMBER_TAKEN = "SUPPLIER_CREDIT_MEMO_NUMBER_DUPLICATE";
function SupplierNumberField({ value, onChange, checked, blocked }: { value: string; onChange: (value: string) => void; checked: boolean; blocked: Issue | undefined }) {
  const { say, refusal } = useCreditText();
  const wrong = checked && !value.trim() ? say("Enter the number on the supplier's credit note.", "请填写供应商贷项通知单上的单号。") : blocked?.code === NUMBER_TAKEN ? refusal(blocked) : "";
  return (
    <Field label={say("Supplier's credit note number", "供应商贷项通知单号")} required>
      <input style={inputStyle} value={value} maxLength={80} onChange={(event) => onChange(event.target.value)} data-testid="credit-number" {...invalidProps("credit-number-error", wrong)} />
      {wrong && <FieldError id="credit-number-error" testId="credit-number-error">{wrong}</FieldError>}
    </Field>
  );
}

function CreditTotals({ totals, invoice }: { totals: Totals | undefined; invoice: { number: string; currency: string; owed: Owed } }) {
  const { say, money } = useCreditText();
  const owed = invoice.owed?.outstandingAmount;
  const beyondOwed = Boolean(totals?.totalAmount && owed !== null && owed !== undefined && Number(totals.totalAmount) > Number(owed));
  return (
    <>
      <dl className="ml-auto mt-4 max-w-xs space-y-1 text-sm" data-testid="credit-totals">
        <div className="flex justify-between gap-6"><dt style={{ color: A.sub }}>{say("Goods", "货款")}</dt><dd className="tabular-nums">{money(totals?.subtotalAmount, invoice.currency)}</dd></div>
        <div className="flex justify-between gap-6"><dt style={{ color: A.sub }}>{say("Tax", "税额")}</dt><dd className="tabular-nums">{money(totals?.enteredTaxAmount, invoice.currency)}</dd></div>
        <div className="flex justify-between gap-6 border-t pt-1 font-semibold" style={{ borderColor: A.border }}><dt>{say("Credit", "贷项合计")}</dt><dd className="tabular-nums" data-testid="credit-total">{money(totals?.totalAmount, invoice.currency)}</dd></div>
      </dl>
      {beyondOwed && <div className="mt-4" data-testid="credit-beyond-owed"><Notice>{say(`Only ${money(owed, invoice.currency)} is still owed on ${invoice.number}, so this credit note cannot be approved. Credit less, or record the refund in your accounting system.`, `${invoice.number} 只剩 ${money(owed, invoice.currency)} 未结，该贷项通知单无法批准。请减少贷记，或在会计系统中登记退款。`)}</Notice></div>}
    </>
  );
}

const decimalInput = /^\d+(\.\d{1,4})?$/;
const cellInputStyle = { ...inputStyle, width: 120, textAlign: "right" as const };

function NewReturnCredit({ kind, postingId }: { kind: CreditKind; postingId: string }) {
  const { t, say } = useCreditText();
  const { data, error, load } = useEntry(postingId);
  if (data && data.kind !== kind) return <CreditStart kind={kind}>{say("This return belongs to the other kind of credit note.", "该退货单属于另一类贷项通知单。")}</CreditStart>;
  if (error) return <LoadFailed error={error} retry={load} />;
  if (!data) return <LoadingRecord />;
  if (data.issue || !data.canCreate)
    return <CreditNotPossible reason={data.issue ? <EntryIssue entry={data} /> : say(...noRole)} back={{ number: data.returnRequest.number, path: returnRequestPath(data.returnRequest.id) }} />;
  return <ReturnCreditForm key={data.posting.id} entry={data} />;
}

function ReturnCreditForm({ entry }: { entry: Entry }) {
  const { say, money, quantity, refusal } = useCreditText();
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
  const [checked, setChecked] = useState(false);
  const form = useRef<HTMLDivElement>(null);

  const lineError = (line: EntryLine) => {
    const value = quantityOf(line).trim();
    if (!decimalInput.test(value)) return say("Enter a quantity, or 0 to leave the line out.", "请填写数量；填 0 表示不贷记此行。");
    if (Number(value) > Number(line.creditableQuantity)) return say(`At most ${quantity(line.creditableQuantity, line.unit)}.`, `最多 ${quantity(line.creditableQuantity, line.unit)}。`);
    return "";
  };
  const chosen = lines.filter((line) => !lineError(line) && Number(quantityOf(line)) > 0);
  const linesValid = lines.every((line) => !lineError(line)) && chosen.length > 0;
  const { totals, blocked, problem, setProblem, busy, save } = useCreditDraft(kind, {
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
  }, linesValid);

  const submit = () => {
    setChecked(true);
    setProblem("");
    if ((supplier && !number.trim()) || !linesValid || blocked) {
      if (blocked && blocked.code !== NUMBER_TAKEN) setProblem(refusal(blocked));
      else if (!chosen.length && lines.every((line) => !lineError(line))) setProblem(say("Credit at least one line.", "请至少贷记一行。"));
      requestAnimationFrame(() => focusFirstInvalid(form.current));
      return;
    }
    void save();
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
          {supplier && <SupplierNumberField value={number} onChange={setNumber} checked={checked} blocked={blocked} />}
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
                      aria-label={say(`Credit quantity ${line.sku}`, `贷记数量 ${line.sku}`)} inputMode="decimal" style={cellInputStyle}
                      value={quantityOf(line)} onChange={(event) => setTyped({ ...typed, [keyOf(line)]: event.target.value })} {...invalidProps(errorId, wrong)}
                    />
                    {wrong && <FieldError id={errorId}>{wrong}</FieldError>}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        <CreditTotals totals={totals} invoice={invoice} />
      </FormSection>
      <FormActionBar
        onCancel={() => navigate(back.path)}
        submit={{ label: say("Save draft", "保存草稿"), onClick: submit, busy, testId: "credit-save" }}
        message={problem || undefined}
        messageTestId="credit-problem"
      />
    </div>
  );
}

type InvoiceLine = { invoiceLineId: string; sku: string; itemName: string; unit: string; invoicedQuantity: string; invoicedAmount: string | null; unitPrice: string | null; creditableQuantity: string; creditableAmount: string | null; creditableTax: string | null; leftOutQuantity: string };
type InvoiceEntry = {
  kind: CreditKind; invoice: { id: string; number: string; status: string; currency: string; owed: Owed }; partnerName: string | null; canCreate: boolean;
  issue: null | "not_open" | "fully_credited" | "nothing_owed"; lines: InvoiceLine[]; returns: OpenReturn[]; openReturns: WaitingReturn[];
};
const invoiceIssueCopy: Record<NonNullable<InvoiceEntry["issue"]>, Record<CreditKind, readonly [string, string]>> = {
  not_open: {
    supplier: ["This supplier invoice is not approved. Correct or cancel the invoice instead.", "该采购发票尚未批准，请直接修改或取消发票。"],
    customer: ["This customer invoice is not issued. Cancel the invoice instead.", "该销售发票尚未开出，请直接取消发票。"],
  },
  fully_credited: { supplier: ["This invoice is already fully credited.", "该发票已全部贷记。"], customer: ["This invoice is already fully credited.", "该发票已全部贷记。"] },
  nothing_owed: {
    supplier: ["This invoice is paid. Record the refund in your accounting system.", "该发票已付清，请在会计系统中登记退款。"],
    customer: ["This invoice is paid. Record the refund in your accounting system.", "该发票已收清，请在会计系统中登记退款。"],
  },
};

function NewInvoiceCredit({ kind, invoiceId }: { kind: CreditKind; invoiceId: string }) {
  const { t, say } = useCreditText();
  const [data, setData] = useState<InvoiceEntry | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    setError(null);
    void apiJson<InvoiceEntry>(`/api/finance/credit-entry?${kind}Invoice=${encodeURIComponent(invoiceId)}`).then(setData).catch(setError);
  }, [kind, invoiceId]);
  useEffect(load, [load]);
  if (error) return <LoadFailed error={error} retry={load} />;
  if (!data) return <LoadingRecord />;
  if (data.issue || !data.canCreate)
    return <CreditNotPossible reason={say(...(data.issue ? invoiceIssueCopy[data.issue][kind] : noRole))} back={{ number: data.invoice.number, path: invoicePath(kind, data.invoice.id) }} />;
  return <ReasonCreditForm entry={data} />;
}

type Typed = { amount?: string; tax?: string; quantity?: string };

// A credit given for a reason: the reason says whether it takes an amount off
// each line, a quantity at the invoiced price, or the whole invoice.
function ReasonCreditForm({ entry }: { entry: InvoiceEntry }) {
  const { language, say, money, quantity, refusal } = useCreditText();
  const navigate = useNavigate();
  const { kind, invoice } = entry;
  const supplier = kind === "supplier";
  const back = invoicePath(kind, invoice.id);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [number, setNumber] = useState("");
  const [typed, setTyped] = useState<Record<string, Typed>>({});
  const [checked, setChecked] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const takes = CREDIT_REASONS[kind].find((row) => row.code === reason)?.takes;
  const lines = entry.lines.filter((line) => Number(line.creditableQuantity) > 0 || (line.creditableAmount === null ? true : Number(line.creditableAmount) > 0));
  const taxed = lines.some((line) => Number(line.creditableTax ?? 0) > 0);

  const type = (line: InvoiceLine, change: Typed) => setTyped({ ...typed, [line.invoiceLineId]: { ...typed[line.invoiceLineId], ...change } });
  const valueOf = (line: InvoiceLine) => (takes === "quantity" ? typed[line.invoiceLineId]?.quantity : typed[line.invoiceLineId]?.amount)?.trim() || "";
  const lineError = (line: InvoiceLine) => {
    const value = valueOf(line);
    if (!value) return "";
    if (!decimalInput.test(value)) return takes === "quantity" ? say("Enter a quantity.", "请填写数量。") : say("Enter an amount.", "请填写金额。");
    if (takes === "quantity") return Number(value) > Number(line.creditableQuantity) ? say(`At most ${quantity(line.creditableQuantity, line.unit)}.`, `最多 ${quantity(line.creditableQuantity, line.unit)}。`) : "";
    return line.creditableAmount !== null && Number(value) > Number(line.creditableAmount) ? say(`At most ${money(line.creditableAmount, invoice.currency)}.`, `最多 ${money(line.creditableAmount, invoice.currency)}。`) : "";
  };
  // The tax follows the invoice until someone types what the credit note says.
  const taxTyped = (line: InvoiceLine) => typed[line.invoiceLineId]?.tax?.trim() || "";
  const taxError = (line: InvoiceLine) => {
    const value = taxTyped(line);
    if (takes !== "amount" || !value) return "";
    if (!decimalInput.test(value)) return say("Enter the tax.", "请填写税额。");
    return Number(value) > Number(line.creditableTax ?? value) ? say(`At most ${money(line.creditableTax, invoice.currency)}.`, `最多 ${money(line.creditableTax, invoice.currency)}。`) : "";
  };
  const chosen = lines.filter((line) => Number(valueOf(line)) > 0);
  const linesRight = lines.every((line) => !lineError(line) && !taxError(line));
  const ready = takes === "whole" || (Boolean(takes) && linesRight && chosen.length > 0);
  const { totals, lines: planned, blocked, problem, setProblem, busy, save } = useCreditDraft(kind, {
    currency: invoice.currency,
    reasonCode: reason,
    reasonNote: note.trim(),
    ...(supplier ? { supplierInvoiceId: invoice.id, creditMemoNumber: number.trim() } : { customerInvoiceId: invoice.id }),
    lines: takes === "whole" ? [] : chosen.map((line) => ({
      [supplier ? "supplierInvoiceLineId" : "customerInvoiceLineId"]: line.invoiceLineId,
      ...(takes === "quantity" ? { quantity: valueOf(line) } : { amount: valueOf(line) }),
      ...(takes === "amount" && taxTyped(line) ? { enteredTaxAmount: taxTyped(line) } : { taxSource: "original_invoice" }),
    })),
  }, ready);
  const plannedTax = (line: InvoiceLine) => {
    const tax = planned.find((row) => (row.supplierInvoiceLineId || row.customerInvoiceLineId) === line.invoiceLineId)?.enteredTaxAmount;
    return valueOf(line) && tax ? String(Number(tax)) : "";
  };

  const reasonWrong = checked && !reason ? say("Choose a reason.", "请选择原因。") : "";
  const noteWrong = checked && reason === "other" && !note.trim() ? say("Say what the credit is for.", "请说明贷记原因。") : "";
  const submit = () => {
    setChecked(true);
    setProblem("");
    const missing = !reason || (reason === "other" && !note.trim()) || (supplier && !number.trim());
    if (missing || !ready || blocked) {
      if (blocked && ![NUMBER_TAKEN, "CREDIT_REASON_NOTE_REQUIRED"].includes(blocked.code || "")) setProblem(refusal(blocked));
      else if (reason && !ready && linesRight) setProblem(say("Credit at least one line.", "请至少贷记一行。"));
      requestAnimationFrame(() => focusFirstInvalid(form.current));
      return;
    }
    void save();
  };

  const head = (label: string, right = false) => <th className={right ? thRightClass : thClass} style={{ color: A.gray1 }}>{label}</th>;
  // Goods of this invoice that are on a return get their credit from it: one
  // given here as well would be a second one for the same goods.
  const onReturn = [
    ...entry.returns.map((row) => ({ key: row.returnPostingId, goods: row.lines.map((line) => `${line.sku} ${quantity(line.creditableQuantity, line.unit)}`), then: <Link className={linkClass} to={newCreditPath(kind, row.returnPostingId, invoice.id)} data-testid="credit-return-instead">{say(`Credit ${row.returnNumber} instead`, `改为贷记 ${row.returnNumber}`)}</Link> })),
    ...entry.openReturns.map((row) => ({ key: row.returnRequestId, goods: row.lines.map((line) => `${line.sku} ${quantity(line.quantity, line.unit)}`), then: <ReturnNumber id={row.returnRequestId} number={row.returnNumber} /> })),
  ];
  return (
    <div className="space-y-4" ref={form} data-testid="new-credit">
      <FormHeader back={{ label: say(`Back to ${invoice.number}`, `返回 ${invoice.number}`), onClick: () => navigate(back) }}>
        {onReturn.length > 0 && (
          <div className="mt-3 text-sm" data-testid="credit-on-return">
            <Notice>
              {say("Returned goods are credited from their return, not here: ", "退货的货物从退货单贷记，不在这里：")}
              {onReturn.map((row, index) => <span key={row.key}>{index > 0 && say("; ", "；")}{row.goods.join(say(", ", "，"))} ({row.then})</span>)}
            </Notice>
          </div>
        )}
        <div className={`mt-4 ${formGridClass}`}>
          <Field label={supplier ? say("Supplier", "供应商") : say("Customer", "客户")}><p className="py-2 text-sm font-medium" data-testid="credit-partner">{entry.partnerName || "—"}</p></Field>
          <Field label={say("Invoice", "发票")}><p className="py-2 text-sm font-medium" data-testid="credit-invoice"><Link className={linkClass} to={back}>{invoice.number}</Link></p></Field>
          <Field label={say("Reason", "原因")} required>
            <select style={inputStyle} value={reason} onChange={(event) => { setReason(event.target.value); setTyped({}); setProblem(""); }} data-testid="credit-reason" {...invalidProps("credit-reason-error", reasonWrong)}>
              <option value="" disabled>{say("Choose a reason", "选择原因")}</option>
              {CREDIT_REASONS[kind].map((row) => <option key={row.code} value={row.code}>{creditReasonText(kind, row.code, language)}</option>)}
            </select>
            {reasonWrong && <FieldError id="credit-reason-error" testId="credit-reason-error">{reasonWrong}</FieldError>}
          </Field>
          {supplier && <SupplierNumberField value={number} onChange={setNumber} checked={checked} blocked={blocked} />}
          <Field label={say("Note", "备注")} required={reason === "other"}>
            <input style={inputStyle} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} data-testid="credit-note" {...invalidProps("credit-note-error", noteWrong)} />
            {noteWrong && <FieldError id="credit-note-error" testId="credit-note-error">{noteWrong}</FieldError>}
          </Field>
        </div>
      </FormHeader>
      {takes && (
        <FormSection
          title={takes === "whole" ? say("Everything left on the invoice", "发票剩余的全部内容") : say("Invoice lines", "发票明细")}
          description={reason === "cancel_invoice" ? say("Once approved, the shipment can be invoiced again.", "批准后，该出货单可以重新开票。") : undefined}
        >
          <div className={tableScrollClass} ref={listTableCardsRef}>
            <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
              <thead><tr style={listHeadRowStyle}>
                {head("SKU")}
                {head(say("Item", "物料"))}
                {takes === "quantity" && <>{head(say("Invoiced", "已开票"), true)}{head(say("Left to credit", "可贷记"), true)}{head(say("Invoiced price", "开票单价"), true)}{head(say("Credit quantity", "贷记数量"), true)}</>}
                {takes === "amount" && <>{head(say("Invoiced", "已开票"), true)}{head(say("Left to credit", "可贷记"), true)}{head(say("Credit before tax", "贷记金额（不含税）"), true)}{taxed && head(say("Tax", "税额"), true)}</>}
                {takes === "whole" && <>{head(say("Quantity", "数量"), true)}{head(say("Amount before tax", "不含税金额"), true)}{taxed && head(say("Tax", "税额"), true)}</>}
              </tr></thead>
              <tbody>{lines.map((line, index) => {
                const wrong = lineError(line);
                const wrongTax = taxError(line);
                const errorId = `credit-line-${index}-error`;
                const input = (label: string, value: string, change: (value: string) => void, error: string, id: string, leave?: () => void) => (
                  <>
                    <input aria-label={`${label} ${line.sku}`} inputMode="decimal" style={cellInputStyle} value={value} onChange={(event) => change(event.target.value)} onBlur={leave} {...invalidProps(id, error)} />
                    {error && <FieldError id={id}>{error}</FieldError>}
                  </>
                );
                return (
                  <tr key={line.invoiceLineId} className={listRowClass} style={listRowStyle(index, lines.length)} data-testid="credit-line">
                    <td className={tdIdClass}>{line.sku}</td>
                    <td className={tdClass}>{line.itemName}</td>
                    {takes === "quantity" && <>
                      <td className={tdNumericRightClass}>
                        {quantity(line.invoicedQuantity, line.unit)}
                        {Number(line.leftOutQuantity) > 0 && <div className="text-xs" style={{ color: A.sub }} data-testid="credit-left-out">{say(`${quantity(line.leftOutQuantity, line.unit)} not received, not owed`, `${quantity(line.leftOutQuantity, line.unit)} 未收货，不计应付`)}</div>}
                      </td>
                      <td className={tdNumericRightClass}>{quantity(line.creditableQuantity, line.unit)}</td>
                      <td className={tdNumericRightClass}>{money(line.unitPrice, invoice.currency)}</td>
                      <td className={tdNumericRightClass}>{input(say("Credit quantity", "贷记数量"), typed[line.invoiceLineId]?.quantity ?? "", (value) => type(line, { quantity: value }), wrong, errorId)}</td>
                    </>}
                    {takes === "amount" && <>
                      <td className={tdNumericRightClass}>{money(line.invoicedAmount, invoice.currency)}</td>
                      <td className={tdNumericRightClass}>{money(line.creditableAmount, invoice.currency)}</td>
                      <td className={tdNumericRightClass}>{input(say("Credit before tax", "贷记金额"), typed[line.invoiceLineId]?.amount ?? "", (value) => type(line, { amount: value }), wrong, errorId)}</td>
                      {taxed && <td className={tdNumericRightClass}>{input(say("Tax", "税额"), typed[line.invoiceLineId]?.tax ?? plannedTax(line), (value) => type(line, { tax: value }), wrongTax, `${errorId}-tax`, () => { if (!taxTyped(line)) type(line, { tax: undefined }); })}</td>}
                    </>}
                    {takes === "whole" && <>
                      <td className={tdNumericRightClass}>{quantity(line.creditableQuantity, line.unit)}</td>
                      <td className={tdNumericRightClass}>{money(line.creditableAmount, invoice.currency)}</td>
                      {taxed && <td className={tdNumericRightClass}>{money(line.creditableTax, invoice.currency)}</td>}
                    </>}
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <CreditTotals totals={totals} invoice={invoice} />
        </FormSection>
      )}
      <FormActionBar
        onCancel={() => navigate(back)}
        submit={{ label: say("Save draft", "保存草稿"), onClick: submit, busy, testId: "credit-save" }}
        message={problem || undefined}
        messageTestId="credit-problem"
      />
    </div>
  );
}

type Detail = CreditSummary & {
  kind: CreditKind; version: number; partnerName: string | null; subtotalAmount: string | null; enteredTaxAmount: string | null;
  invoice: { id: string; number: string; status: string; owed: Owed }; returnRequest: { id: string; number: string } | null; reasonCode: string | null; reasonNote: string | null;
  createdAt: string; approvedAt: string | null; cancelledAt: string | null; cancellationReason: string | null;
  lines: Array<{ id: string; sku: string; itemName: string; unit: string; quantity: string; unitPrice: string | null; enteredTaxAmount: string | null; totalAmount: string | null }>;
  availableActions: string[];
};

export function CreditDetail({ kind }: { kind: CreditKind }) {
  const { t, locale, language, say, money, quantity, refusal, failure } = useCreditText();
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
  if (!data) return <LoadingRecord />;
  const supplier = kind === "supplier";
  const { number, currency } = data;
  const total = money(data.totalAmount, currency);
  // Without tax there is no column of zeros.
  const taxed = data.lines.some((line) => Number(line.enteredTaxAmount || 0) !== 0);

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
      description: [
        say(`${total} comes off ${data.invoice.number}. FlowChain does not move any money.`, `${data.invoice.number} 将减少 ${total}。FlowChain 不会发生任何收付款。`),
        ...(data.reasonCode === "cancel_invoice" ? [say("The shipment can then be invoiced again.", "之后该出货单可以重新开票。")] : []),
      ].join(language === "en-US" ? " " : ""),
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
      description: data.returnRequest ? say("The returned goods can then be credited again.", "之后可以重新为退回的货物开具贷项。") : say("The invoice can then be credited again.", "之后可以重新为该发票开具贷项。"),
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
  const mayApprove = data.availableActions.includes("approve");
  const dots = data.availableActions.includes("cancel") ? (
    <RowMenu label={say("More", "更多")} testId="credit-more">
      <button type="button" className={`${rowMenuItemClass} text-red-700`} disabled={busy} onClick={() => void cancel()} data-testid="credit-cancel">{say("Cancel credit note", "取消贷项通知单")}</button>
    </RowMenu>
  ) : null;
  return (
    <div className="space-y-4" data-testid="credit-detail">
      <BackLink to={supplier ? "/app/finance/credits" : "/app/finance/customer-credit-notes"}>{supplier ? say("Back to supplier credit notes", "返回供应商贷项通知单") : say("Back to customer credit notes", "返回客户贷项通知单")}</BackLink>
      <Card className="fc-record-head p-5">
        {/* As on every record page: the number and its status, the next step
            as the one blue button, and the rest behind the dots. */}
        <div className="flex flex-wrap items-center gap-2"><h1 className="fc-page-title" style={{ color: A.label }}>{number}</h1><span data-testid="credit-status"><StatusChip status={data.status} /></span>{!mayApprove && dots && <span className="ml-auto">{dots}</span>}</div>
        <p className="mt-1 text-xs" style={{ color: A.sub }}>{supplier ? say("Supplier credit note", "供应商贷项通知单") : say("Customer credit note", "客户贷项通知单")}</p>
        {mayApprove && (
          <div className="fc-record-actions mt-3 flex flex-wrap items-center gap-2" data-testid="credit-actions">
            <button type="button" className={listButtonClass.primary} disabled={busy} onClick={() => void approve()} data-testid="credit-approve">{say("Approve", "批准")}</button>
            {dots}
          </div>
        )}
        <OverviewFieldGrid className="mt-5" fields={[
          { label: supplier ? say("Supplier", "供应商") : say("Customer", "客户"), value: data.partnerName || "—" },
          { label: say("Invoice", "发票"), value: <Link className={linkClass} to={invoicePath(kind, data.invoice.id)} data-testid="credit-invoice-link">{data.invoice.number}</Link> },
          ...(data.returnRequest ? [{ label: say("Return", "退货单"), value: mayOpenReturns ? <Link className={linkClass} to={returnRequestPath(data.returnRequest.id)}>{data.returnRequest.number}</Link> : data.returnRequest.number }] : []),
          ...(data.reasonCode ? [{ label: say("Reason", "原因"), value: <span data-testid="credit-reason">{creditReasonText(kind, data.reasonCode, language)}</span> }] : []),
          ...(data.reasonNote ? [{ label: say("Note", "备注"), value: data.reasonNote }] : []),
          ...(owed ? [{ label: say("Still owed on the invoice", "发票未结金额"), value: <span data-testid="credit-invoice-owed">{money(owed.outstandingAmount, currency)}</span> }] : []),
          { label: say("Created", "创建日期"), value: formatCalendarDay(data.createdAt, locale) },
          ...(data.approvedAt ? [{ label: say("Approved", "批准日期"), value: formatCalendarDay(data.approvedAt, locale) }] : []),
          ...(data.cancelledAt ? [{ label: say("Cancelled because", "取消原因"), value: data.cancellationReason || "—" }] : []),
        ]} />
        {problem && <div className="mt-4" data-testid="credit-problem"><Notice>{problem}</Notice></div>}
      </Card>
      <Card className="overflow-hidden">
        {/* The columns say what they are, so the name is for a screen reader. */}
        <h2 className="sr-only">{say("Lines", "明细")}</h2>
        <div className={tableScrollClass} ref={listTableCardsRef}>
          <table className={`w-full min-w-[560px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              <th className={thClass} style={{ color: A.gray1 }}>{say("Item", "物料")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Quantity", "数量")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Unit price", "单价")}</th>
              {taxed && <th className={thRightClass} style={{ color: A.gray1 }}>{say("Tax", "税额")}</th>}
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Amount", "金额")}</th>
            </tr></thead>
            <tbody>{data.lines.map((line, index) => (
              <tr key={line.id} className={listRowClass} style={listRowStyle(index, data.lines.length)}>
                <td className={tdClass}><ItemCell sku={line.sku} name={line.itemName} /></td>
                {/* An amount taken off the line has no quantity. */}
                <td className={tdNumericRightClass}>{Number(line.quantity) > 0 ? quantity(line.quantity, line.unit) : "—"}</td>
                <td className={tdNumericRightClass}>{Number(line.quantity) > 0 ? money(line.unitPrice, currency) : "—"}</td>
                {taxed && <td className={tdNumericRightClass}>{money(line.enteredTaxAmount, currency)}</td>}
                <td className={`${tdNumericRightClass} font-semibold`}>{money(line.totalAmount, currency)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="flex justify-end gap-6 border-t px-3 py-3 text-sm font-semibold"><span>{say("Credit", "贷项合计")}</span><span className="tabular-nums" data-testid="credit-total">{total}</span></div>
      </Card>
      {dialog.element}
    </div>
  );
}
