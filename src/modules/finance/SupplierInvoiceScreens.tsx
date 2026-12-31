import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoadingRecord } from "../../components/ui/loading";
import type { MouseEvent } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { A, Card, Field, FoldList, FoldShell, inputStyle, useConfirm } from "../../components/ui";
import { FieldError, FormActionBar, FormPart, FormSection, focusFirstInvalid, formGridClass, invalidProps, useFormCopy, fieldLabelClass, fieldLabelStyle } from "../../components/ui/formLayout";
import { FocusFirstField } from "../../components/ui/FocusFirstField";
import { RowMenu, StatusChip as ToneChip, useActionClass, listButtonClass, listHeadRowStyle, listRowStyle, type StatusTone, RetryButton } from "../../components/ui/listLayout";
import { listTableCardsRef, tableBodyTextClass, tdClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { typography } from "../../components/ui/typography";
import { BusinessEntityLink } from "../../components/business/BusinessEntityLink";
import { SearchSelect } from "../../components/ui/SearchSelect";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { ApiError, apiJson } from "../../lib/api-client";
import { createSecureClientMutationId } from "../../lib/client-id";
import { formatCalendarDay, formatDateTimeInTimeZone } from "../../lib/format";
import { DaysLate, Notice, StatusChip, TwoStepAction, field, isPastDue, message, pastDueReads, shownBillStatus, shownPayableStatus } from "./FinanceControls";
import { CreateInvoiceCredit, InvoiceCredits, fullyCredited, useMayCreateCredit } from "./CreditScreens";
import { PaymentRecords } from "./PaymentRecords";
import { addCalendarDays } from "../../lib/prefill";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { documentNumberFor, rememberDocumentNumbers, useDocumentNumber } from "../../lib/documentNumbers";
import { BackToListLink, backLinkClass } from "../procurement/BackToListLink";
import { procurementErrorCode, procurementErrorText } from "../procurement/procurementErrors";
import { matchExceptionLabel } from "../../domain/procurement/variance-types";
import { refusalText } from "../../lib/refusalText";
import { ItemCell } from "../../components/business/ItemCell";
import { WaitingForApproval } from "../../components/approval/WaitingForApproval";

const REFUSALS: Record<string, readonly [string, string]> = {
  FINANCE_VERSION_CONFLICT: ["This record was changed by someone else. Refresh and try again.", "该记录已被他人修改，请刷新后重试。"],
  SUPPLIER_INVOICE_STATUS_INVALID: ["This supplier invoice's status does not allow this step. Refresh to see where it stands.", "当前状态的采购发票不能执行此操作，请刷新后查看。"],
  SUPPLIER_INVOICE_HAS_CREDITS: ["A credit note is recorded against this supplier invoice, so it cannot be cancelled.", "该采购发票已登记贷项通知单，不能取消。"],
  SUPPLIER_INVOICE_NOT_APPROVED: ["Only an approved supplier invoice can have its approval reversed.", "只有已批准的采购发票可以撤销审批。"],
  SUPPLIER_INVOICE_REVERSAL_ON_HOLD: ["This supplier invoice is on hold. Release the hold first.", "该采购发票已暂停付款，请先解除暂停再撤销审批。"],
  SUPPLIER_INVOICE_REVERSAL_PAID: ["A payment is recorded for this supplier invoice.", "该采购发票已登记付款，不能撤销审批。如付款登记有误，请先作废该付款。"],
  SUPPLIER_INVOICE_REVERSAL_CREDITED: ["An approved credit note is taken off this supplier invoice.", "该采购发票已用已批准的贷项通知单抵减，不能撤销审批，请用新的贷项通知单更正。"],
  SUPPLIER_INVOICE_REVERSAL_EXPORTED: ["This supplier invoice is ready for the accounting export.", "该采购发票已准备导出到会计系统，不能撤销审批，请用贷项通知单更正。"],
  SUPPLIER_INVOICE_REVERSAL_SETTLEMENT: ["A settlement names this supplier invoice.", "已有结算单使用该采购发票，不能撤销审批。"],
  SUPPLIER_INVOICE_REVERSAL_REASON_REQUIRED: ["Enter why the approval is reversed.", "请填写撤销审批的原因。"],
  SUPPLIER_INVOICE_RECEIPT_ALREADY_LINKED: ["This supplier invoice already names its receipt.", "该采购发票已关联收货单。"],
  SUPPLIER_INVOICE_RECEIPT_NOT_POSTED: ["The receipt is not posted or was reversed.", "该收货单未过账或已冲销。"],
  SUPPLIER_INVOICE_RECEIPT_OTHER_PO: ["The receipt belongs to another purchase order.", "该收货单属于其他采购订单。"],
  SUPPLIER_INVOICE_RECEIPT_LINE_MISSING: ["The receipt has no goods for a line on this invoice.", "该收货单没有本发票某一行的货物。"],
  SUPPLIER_INVOICE_RECEIPT_LINE_REJECTED: ["The receipt accepted none of a line on this invoice.", "该收货单对本发票某一行全部拒收。"],
  SUPPLIER_INVOICE_RECEIPT_LINE_AMBIGUOUS: ["The receipt splits a line on this invoice, so it cannot be matched line by line.", "该收货单拆分了本发票的某一行，无法逐行对应。"],
  SUPPLIER_INVOICE_RECEIPT_SHORT: ["A line invoices more than the receipt has left to invoice; the three-way match will show the difference.", "某一行的开票数量超过收货单剩余可开票数量，三单匹配会显示差异。"],
  RECEIVING_DOCUMENT_NOT_FOUND: ["Choose a posted receipt of this purchase order.", "请选择该采购订单下已过账的收货单。"],
};
const issueText = (issue: { code?: string; message?: string }, language: string) => (issue.code && REFUSALS[issue.code] ? (language === "en-US" ? issue.message || REFUSALS[issue.code][0] : REFUSALS[issue.code][1]) : refusalText(issue, language));

// A header fact, as OverviewFields draws one (components/document/DocumentShell.tsx).
const FACT_LABEL = "fc-caption font-medium";
const FACT_VALUE = "mt-1 text-xs font-semibold";

// The supplier invoice screens of the trial's procure-to-pay chain: enter an
// invoice against a posted receipt, then submit, match, review exceptions,
// approve or cancel it, and hold or release its payable. Every step previews
// the server's plan first and confirms exactly that operation; the server
// checks permissions, versions and the three-way rules.

type Issue = { code?: string; message?: string; details?: unknown };
type Plan = { allowed: boolean; blockingIssues?: Issue[]; invoice?: { totalAmount?: string; currency?: string }; nextStatus?: string };
type EntryData = {
  suppliers: Array<{ id: string; code?: string | null; name: string; paymentTerm?: { code: string; name: string; days: number | null } | null }>;
  // number: the order's document number (shown); id: its internal id (values and calls).
  purchaseOrders: Array<{ id: string; number?: string; supplierId: string; currency: string; status: string; lines: Array<{ id: string; sku: string; itemName: string; orderedQuantity: string; billedQuantity: string; unitPrice: string | null; unit: string | null }> }>;
  receivingDocuments: Array<{ id: string; documentNumber: string | null; poId: string | null; poNumber?: string | null; supplierId: string; supplierName: string | null; currency: string | null; leftToInvoice?: boolean; lines: Array<{ id: string; purchaseOrderLineId: string | null; sku: string; itemName: string; acceptedQuantity: string; unit: string | null }> }>;
  capabilities: Record<string, { enabled?: boolean }>;
};
type Order = EntryData["purchaseOrders"][number];

// Purchase orders a bill can be recorded against before their goods arrive
// (BILL_BEFORE_RECEIPT_PO_STATUSES in operational-finance-policy.mjs).
const BILL_BEFORE_RECEIPT_PO_STATUSES = new Set(["approved", "issued", "partially_received", "fully_received", "received", "open"]);

const money = (amount: unknown, currency: unknown, locale: string) => {
  if (amount === null || amount === undefined || amount === "") return "—";
  const code = String(currency || "");
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return "—";
  return /^[A-Z]{3}$/.test(code)
    ? new Intl.NumberFormat(locale, { style: "currency", currency: code, maximumFractionDigits: 4 }).format(numeric)
    : `${amount} ${code}`.trim();
};
// A line amount as the server works it out (operational-finance-policy.mjs):
// quantity × unit price in whole ten-thousandths, rounded half up, so the
// form shows what the invoice will hold. The form does not send line amounts
// or the total; the server computes them (design audit L2-17: floating point
// here gave 2.5002 where the server has 2.5003, and the save was refused).
// Only for values that already pass DECIMAL (not negative, four decimals).
const toUnits = (value: string) => {
  const [whole, fraction = ""] = value.trim().split(".");
  return BigInt(whole || "0") * 10000n + BigInt((fraction + "0000").slice(0, 4));
};
const fromUnits = (value: bigint) => Number(`${value / 10000n}.${String(value % 10000n).padStart(4, "0")}`);
export const invoiceLineAmount = (quantity: string, unitPrice: string) => fromUnits((toUnits(quantity) * toUnits(unitPrice) + 5000n) / 10000n);
// A label and what follows it: "Other bill: …", or "另一张发票：…" with the
// full-width colon and no space after it.
const colonOf = (language: string) => (language === "en-US" ? ": " : "：");
// A text link that is at least 36 px tall on a phone, for a finger.
const phoneTapClass = "max-sm:inline-flex max-sm:min-h-9 max-sm:items-center";
// Today on the user's calendar, not in UTC.
const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};
// Each line of a receipt starts at its accepted quantity; the user can lower it.
const receivedQuantities = (receipt: EntryData["receivingDocuments"][number]) =>
  Object.fromEntries(receipt.lines.map((line) => [line.id, { quantity: String(Number(line.acceptedQuantity)) }]));
// A bill recorded before the goods arrive starts at what was ordered and not
// yet billed.
const unbilledQuantities = (order: Order) =>
  Object.fromEntries(order.lines.map((line) => [line.id, { quantity: String(Math.max(0, Number(line.orderedQuantity) - Number(line.billedQuantity || 0))) }]));
// The receipt a bill opened from a purchase order starts with: its only
// receipt, or, with several, the oldest that still has goods not invoiced.
// What other bills already claim on each order line is set against the
// oldest receipts first (the server checks the exact quantities on save).
// Entry data lists receipts newest first. Null when every receipt is billed.
// A receipt that accepted nothing (a delivery rejected in full, design audit
// L1-14) has nothing to bill and is never the start: without another, the
// bill opens before its receipt.
export const firstUnbilledReceipt = <R extends { lines: Array<{ purchaseOrderLineId: string | null; acceptedQuantity: string }> }>(
  order: { lines: Array<{ id: string; billedQuantity: string }> } | null | undefined,
  receipts: R[],
): R | null => {
  const forPo = receipts.filter((receipt) => receipt.lines.some((line) => Number(line.acceptedQuantity || 0) > 0));
  if (forPo.length <= 1) return forPo[0] || null;
  const billedLeft = new Map((order?.lines || []).map((line) => [line.id, Math.max(0, Number(line.billedQuantity || 0))]));
  for (const receipt of [...forPo].reverse()) {
    let open = false;
    for (const line of receipt.lines) {
      const accepted = Math.max(0, Number(line.acceptedQuantity || 0));
      const key = line.purchaseOrderLineId || "";
      const billed = billedLeft.get(key) || 0;
      const claimed = Math.min(accepted, billed);
      if (key) billedLeft.set(key, billed - claimed);
      if (accepted - claimed > 0) open = true;
    }
    if (open) return receipt;
  }
  return null;
};

// The server says which receipts have something left to invoice, set against
// every receipt of the order; the rule above is for an order without any.
const startingReceipt = (order: Order | undefined, receipts: EntryData["receivingDocuments"]) =>
  receipts.filter((receipt) => receipt.leftToInvoice).pop() || firstUnbilledReceipt(order, receipts);

// -------------------------------------------------------------- new invoice

// The entry form follows the form standard (components/ui/formLayout.tsx).
// English source copy with its Chinese translation.
const FORM_COPY: Record<string, [string, string]> = {
  findSupplier: ["Search by supplier name or code", "按供应商名称或编码搜索"],
  findOrder: ["Search by order number", "按订单号搜索"],
  findReceipt: ["Search by receipt, order or supplier", "按收货单、订单或供应商搜索"],
  receiptHint: ["Leave empty if the goods have not arrived yet.", "货物还没到时留空。"],
  details: ["Invoice details", "发票信息"],
  lines: ["Lines to invoice", "开票明细"],
  linesIntro: ["Clear a quantity to leave that line off this invoice.", "清空某行的数量，该行就不计入本张发票。"],
  sku: ["SKU", "物料编码"],
  item: ["Item", "物料"],
  amount: ["Amount", "金额"],
  total: ["Total {amount}", "合计 {amount}"],
  totalWithTax: ["Total {amount}, tax {tax}", "合计 {amount}，含税额 {tax}"],
  supplierRequired: ["Choose the supplier.", "请选择供应商。"],
  sourceRequired: ["Choose the purchase order or the posted receipt this invoice is for.", "请选择本发票对应的采购订单或已过账的收货单。"],
  numberRequired: ["Enter the supplier’s invoice number.", "请输入供应商的发票编号。"],
  invoiceDateRequired: ["Enter the invoice date.", "请输入发票日期。"],
  dueDateRequired: ["Enter the due date.", "请输入到期日。"],
  lineRequired: ["Enter a quantity on at least one line.", "请至少在一行填写开票数量。"],
  numberInvalid: ["Enter a number with at most 4 decimals.", "请输入最多 4 位小数的数字。"],
  priceRequired: ["Enter the unit price; 0 is allowed.", "请输入单价，可以为 0。"],
  exceedsReceived: ["More than was received and not yet invoiced ({left} left).", "超过已收、尚未开票的数量（剩余 {left}）。"],
  exceedsOrdered: ["More than was ordered and not yet invoiced ({left} left).", "超过已订购、尚未开票的数量（剩余 {left}）。"],
  sourceChanged: ["The purchase order or receipt changed after this page opened. Reload the page and choose it again.", "页面打开后，采购订单或收货单已有变化。请刷新页面后重新选择。"],
  amountMismatch: ["A line amount or the total does not add up. Check the quantities, prices and tax.", "行金额或合计对不上，请检查数量、单价和税额。"],
  failed: ["The supplier invoice was not saved.", "供应商发票未保存。"],
  // A hint, not a rule: the match will raise the price difference for review.
  aboveOrderPrice: ["+{amount} above the PO price", "比采购单价高 {amount}"],
};
// A quantity, price or tax as the server reads it: at most four decimals.
const DECIMAL = /^\d+(\.\d{1,4})?$/;
type HeaderKey = "supplier" | "source" | "number" | "invoiceDate" | "dueDate";
type LineKey = "quantity" | "unitPrice" | "tax";
// Messages already in the interface language: `form` has no field of its own.
type Problems = { form: string[]; header: Partial<Record<HeaderKey, string>>; byLine: Record<string, Partial<Record<LineKey, string>>> };
const noProblems = (): Problems => ({ form: [], header: {}, byLine: {} });

export function NewSupplierInvoice() {
  const { t, locale, language, formatNumber } = useI18n();
  const formCopy = useFormCopy();
  const tr = (key: string, variables: Record<string, string> = {}) =>
    Object.entries(variables).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), FORM_COPY[key][language === "en-US" ? 0 : 1]);
  const navigate = useNavigate();
  const formRef = useRef<HTMLDivElement>(null);
  const [entry, setEntry] = useState<EntryData | null>(null);
  const [supplierId, setSupplierId] = useState("");
  // The purchase order narrows the receipts; with no receipt chosen the bill
  // is recorded against the order and waits for its receipt.
  const [poId, setPoId] = useState("");
  const [receiptId, setReceiptId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(localToday);
  const [dueDate, setDueDate] = useState("");
  // Until someone types a due date, it follows the supplier's payment term:
  // the invoice date plus the term's days.
  const [dueTyped, setDueTyped] = useState(false);
  const [lines, setLines] = useState<Record<string, { quantity?: string; unitPrice?: string; tax?: string }>>({});
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [sourceNotice, setSourceNotice] = useState("");
  // Save checks the rules; after the first try, messages follow the fields.
  const [checked, setChecked] = useState(false);
  // What the server's plan refused, until the next change.
  const [refused, setRefused] = useState<Problems | null>(null);
  const [saveError, setSaveError] = useState("");
  const [saveErrorCode, setSaveErrorCode] = useState<string | undefined>();
  useEffect(() => {
    // Opened from an order or a receipt, the server reads that one whatever
    // its age (design audit L2-12: only the newest 100 were offered).
    const opened = new URLSearchParams(window.location.search);
    const source = new URLSearchParams({ side: "supplier" });
    for (const key of ["po", "receipt"]) if (opened.get(key)) source.set(key, opened.get(key) || "");
    void apiJson<EntryData>(`/api/finance/entry-data?${source.toString()}`)
      .then((data) => {
        rememberDocumentNumbers("purchase_order", data?.purchaseOrders, (row) => [row.id, row.number]);
        setEntry(data);
      })
      .catch((reason) => setNotice(message(reason, language, t("finance.loadFailed"))));
  }, []);
  // A chosen supplier brings its orders and its receipts with something left
  // to invoice, so an old one can still be billed (L2-12).
  const loadSupplierDocuments = (supplier: string) => {
    if (!supplier) return;
    void apiJson<EntryData>(`/api/finance/entry-data?${new URLSearchParams({ side: "supplier", supplier }).toString()}`)
      .then((data) => {
        rememberDocumentNumbers("purchase_order", data?.purchaseOrders, (row) => [row.id, row.number]);
        setEntry((current) => current ? {
          ...current,
          purchaseOrders: [...current.purchaseOrders, ...(data?.purchaseOrders || []).filter((row) => !current.purchaseOrders.some((listed) => listed.id === row.id))],
          receivingDocuments: [...current.receivingDocuments, ...(data?.receivingDocuments || []).filter((row) => !current.receivingDocuments.some((listed) => listed.id === row.id))],
        } : current);
      })
      .catch(() => {});
  };
  // Opened from a receipt (?receipt=) or a purchase order (?po=): choose the
  // supplier, order and receipt and offer each received quantity. A purchase
  // order without a posted receipt offers what was ordered instead: the bill
  // waits for the receipt before it can be matched and paid.
  const sourceDone = useRef(false);
  useEffect(() => {
    // Once: documents read later (a chosen supplier's) leave the choice alone.
    if (!entry || sourceDone.current) return;
    sourceDone.current = true;
    const params = new URLSearchParams(window.location.search);
    const receiptParam = params.get("receipt");
    const poParam = params.get("po");
    if (receiptParam) {
      const found = entry.receivingDocuments.find((row) => row.id === receiptParam || row.documentNumber === receiptParam);
      if (!found) { setSourceNotice(`${receiptParam}: ${t("finance.receiptNotBillable")}`); return; }
      setSupplierId(found.supplierId);
      setPoId(found.poId || "");
      setReceiptId(found.id);
      setLines(receivedQuantities(found));
    } else if (poParam) {
      const order = entry.purchaseOrders.find((row) => row.id === poParam);
      const forPo = entry.receivingDocuments.filter((row) => row.poId === poParam);
      if (!order && !forPo.length) { setSourceNotice(`${poParam}: ${t("finance.poNotBillable")}`); return; }
      setSupplierId(order?.supplierId || forPo[0].supplierId);
      setPoId(poParam);
      const first = startingReceipt(order, forPo);
      if (first) {
        setReceiptId(first.id);
        setLines(receivedQuantities(first));
      } else if (!forPo.length && order) setLines(unbilledQuantities(order));
    }
  }, [entry]);
  const orders = useMemo(
    () => (entry?.purchaseOrders || []).filter((row) => row.supplierId === supplierId && (BILL_BEFORE_RECEIPT_PO_STATUSES.has(row.status) || entry?.receivingDocuments.some((receipt) => receipt.poId === row.id) || row.id === poId)),
    [entry, supplierId, poId],
  );
  const receipts = useMemo(
    () => (entry?.receivingDocuments || []).filter((row) => (row.leftToInvoice !== false || row.id === receiptId) && (!supplierId || row.supplierId === supplierId) && (!poId || row.poId === poId)),
    [entry, supplierId, poId, receiptId],
  );
  const receipt = receipts.find((row) => row.id === receiptId) || null;
  const order = entry?.purchaseOrders.find((row) => row.id === (receipt?.poId || poId)) || null;
  // No receipt yet: the bill is recorded against the order's lines.
  const beforeReceipt = !receipt && Boolean(order);
  const orderOpen = Boolean(order && BILL_BEFORE_RECEIPT_PO_STATUSES.has(order.status));
  const poLine = (id: string | null) => order?.lines.find((line) => line.id === id) || null;
  const currency = receipt?.currency || order?.currency || "";
  const linePrice = (lineId: string, purchaseOrderLineId: string | null) => lines[lineId]?.unitPrice ?? poLine(purchaseOrderLineId)?.unitPrice ?? "";
  const formLines = receipt
    ? receipt.lines.map((line) => ({ id: line.id, purchaseOrderLineId: line.purchaseOrderLineId, receivingLineId: line.id, sku: line.sku, itemName: line.itemName, unit: line.unit, basis: [line.acceptedQuantity] }))
    : beforeReceipt && orderOpen && order
      ? order.lines.map((line) => ({ id: line.id, purchaseOrderLineId: line.id, receivingLineId: "", sku: line.sku, itemName: line.itemName, unit: line.unit, basis: [line.orderedQuantity, line.billedQuantity || "0"] }))
      : [];
  // The lines this invoice bills: those with a quantity above zero.
  const billed = formLines.filter((line) => DECIMAL.test((lines[line.id]?.quantity || "").trim()) && Number(lines[line.id]?.quantity) > 0);
  const body = () => {
    const chosen = billed.map((line) => {
      const quantity = (lines[line.id]?.quantity || "").trim();
      const unitPrice = String(linePrice(line.id, line.purchaseOrderLineId)).trim();
      const tax = (lines[line.id]?.tax || "").trim() || "0";
      return { purchaseOrderLineId: line.purchaseOrderLineId, receivingLineId: line.receivingLineId, quantity, unitPrice, enteredTaxAmount: tax };
    });
    return {
      invoiceNumber: invoiceNumber.trim(),
      supplierId,
      currency,
      invoiceDate: invoiceDate ? new Date(`${invoiceDate}T00:00:00.000Z`).toISOString() : "",
      dueDate: dueDate ? new Date(`${dueDate}T00:00:00.000Z`).toISOString() : "",
      lines: chosen,
    };
  };
  // Any change makes the server's last answer stale.
  const changed = () => { setRefused(null); setSaveError(""); };
  const term = entry?.suppliers.find((row) => row.id === supplierId)?.paymentTerm || null;
  const termDue = term && term.days !== null && /^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) ? addCalendarDays(invoiceDate, term.days) : "";
  useEffect(() => {
    if (!dueTyped && termDue) setDueDate(termDue);
  }, [termDue, dueTyped]);
  const chooseOrder = (id: string) => {
    const next = entry?.purchaseOrders.find((row) => row.id === id);
    const forPo = (entry?.receivingDocuments || []).filter((row) => row.poId === id);
    const first = id ? startingReceipt(next, forPo) : null;
    setPoId(id);
    setReceiptId(first ? first.id : "");
    setLines(first ? receivedQuantities(first) : !forPo.length && next ? unbilledQuantities(next) : {});
    changed();
  };
  const chooseReceipt = (id: string) => {
    const next = receipts.find((row) => row.id === id);
    setReceiptId(id);
    // The receipt says whose goods they are.
    const from = next && !supplierId && entry?.suppliers.some((row) => row.id === next.supplierId) ? next.supplierId : "";
    if (from) {
      setSupplierId(from);
      loadSupplierDocuments(from);
    }
    setLines(next ? receivedQuantities(next) : order ? unbilledQuantities(order) : {});
    changed();
  };
  const setLine = (lineId: string, patch: { quantity?: string; unitPrice?: string; tax?: string }) => {
    setLines({ ...lines, [lineId]: { ...lines[lineId], ...patch } });
    changed();
  };

  // The server's own rules, said before the request: each message under its
  // field. Quantity left empty or 0 leaves a line off the invoice.
  const validation = useMemo(() => {
    const found = noProblems();
    if (!supplierId) found.header.supplier = tr("supplierRequired");
    if (!formLines.length) found.header.source = tr("sourceRequired");
    if (!invoiceNumber.trim()) found.header.number = tr("numberRequired");
    if (!invoiceDate) found.header.invoiceDate = tr("invoiceDateRequired");
    if (!dueDate) found.header.dueDate = tr("dueDateRequired");
    let count = 0;
    for (const line of formLines) {
      const quantity = (lines[line.id]?.quantity || "").trim();
      const issue: Partial<Record<LineKey, string>> = {};
      if (quantity && !DECIMAL.test(quantity)) issue.quantity = tr("numberInvalid");
      else if (quantity && Number(quantity) > 0) {
        count += 1;
        const price = String(linePrice(line.id, line.purchaseOrderLineId)).trim();
        if (!price) issue.unitPrice = tr("priceRequired");
        else if (!DECIMAL.test(price)) issue.unitPrice = tr("numberInvalid");
        const tax = (lines[line.id]?.tax || "").trim();
        if (tax && !DECIMAL.test(tax)) issue.tax = tr("numberInvalid");
      }
      if (Object.keys(issue).length) found.byLine[line.id] = issue;
    }
    if (formLines.length && !count && !Object.keys(found.byLine).length) found.form.push(tr("lineRequired"));
    return found;
  }, [supplierId, formLines.length, invoiceNumber, invoiceDate, dueDate, lines, receipt, order, language]);
  const hasProblems = (problems: Problems) => problems.form.length + Object.keys(problems.header).length + Object.keys(problems.byLine).length > 0;

  // The plan's refusal, put under the fields it names where it names one.
  const fromPlan = (issues: Issue[]): Problems => {
    const found = noProblems();
    const ids = billed.map((line) => line.id);
    const left = (total: unknown, before: unknown) => formatNumber(Math.max(0, Number(total || 0) - Number(before || 0)));
    const form = (text: string) => { if (!found.form.includes(text)) found.form.push(text); };
    for (const item of issues) {
      const details = (item.details || {}) as Record<string, string | undefined>;
      const decimal = /^Line (\d+) (quantity|unit price|entered tax)/.exec(item.message || "");
      if (item.code === "SUPPLIER_INVOICE_NUMBER_REQUIRED") found.header.number = tr("numberRequired");
      else if (item.code === "SUPPLIER_REQUIRED" || item.code === "SUPPLIER_NOT_FOUND") found.header.supplier = tr("supplierRequired");
      else if (item.code === "SUPPLIER_INVOICE_DATE_REQUIRED") {
        if (!invoiceDate) found.header.invoiceDate = tr("invoiceDateRequired");
        found.header.dueDate = tr("dueDateRequired");
      } else if (item.code === "SUPPLIER_INVOICE_LINES_REQUIRED") form(tr("lineRequired"));
      else if (item.code === "SUPPLIER_INVOICE_QUANTITY_EXCEEDS_RECEIVED" && details.receivingLineId)
        found.byLine[details.receivingLineId] = { ...found.byLine[details.receivingLineId], quantity: tr("exceedsReceived", { left: left(details.receivedQuantity, details.previouslyInvoicedQuantity) }) };
      else if (item.code === "SUPPLIER_INVOICE_QUANTITY_EXCEEDS_ORDERED" && details.purchaseOrderLineId)
        found.byLine[details.purchaseOrderLineId] = { ...found.byLine[details.purchaseOrderLineId], quantity: tr("exceedsOrdered", { left: left(details.orderedQuantity, details.previouslyInvoicedQuantity) }) };
      else if (item.code === "FINANCE_DECIMAL_INVALID" && decimal && ids[Number(decimal[1]) - 1]) {
        const key: LineKey = decimal[2] === "quantity" ? "quantity" : decimal[2] === "unit price" ? "unitPrice" : "tax";
        const id = ids[Number(decimal[1]) - 1];
        found.byLine[id] = { ...found.byLine[id], [key]: tr("numberInvalid") };
      } else if (item.code === "SUPPLIER_INVOICE_PO_NOT_OPEN") form(t("finance.poNotBillable"));
      else if (item.code === "SUPPLIER_INVOICE_LINE_AMOUNT_MISMATCH" || item.code === "SUPPLIER_INVOICE_TOTAL_MISMATCH" || item.code === "FINANCE_DECIMAL_INVALID") form(tr("amountMismatch"));
      else form(tr("sourceChanged"));
    }
    return found;
  };

  // Save checks the form, then asks the server's plan (the same rules the
  // create runs), then creates the draft.
  const save = async () => {
    setChecked(true);
    setRefused(null);
    setSaveError("");
    setSaveErrorCode(undefined);
    if (hasProblems(validation)) { focusFirstInvalid(formRef.current); return; }
    setBusy(true);
    try {
      const plan = await apiJson<Plan>("/api/finance/supplier-invoices/preview", { method: "POST", body: JSON.stringify(body()) });
      if (!plan.allowed) {
        setRefused(fromPlan(plan.blockingIssues || []));
        setSaveErrorCode((plan.blockingIssues || []).map((issue) => issue.code).filter(Boolean).join(" · ") || undefined);
        focusFirstInvalid(formRef.current);
        return;
      }
      const result = await apiJson<{ entityId: string }>("/api/finance/supplier-invoices", {
        method: "POST",
        body: JSON.stringify({ ...body(), idempotencyKey: createSecureClientMutationId("p2p") }),
      });
      window.location.assign(`/app/procurement/bills/${encodeURIComponent(result.entityId)}`);
    } catch (reason) {
      setSaveError(`${tr("failed")} ${procurementErrorText(reason, language, ["Try again in a moment.", "请稍后重试。"])}`);
      setSaveErrorCode(procurementErrorCode(reason));
    } finally {
      setBusy(false);
    }
  };
  if (!entry) return notice ? <Notice>{notice}</Notice> : <LoadingRecord />;
  const enabled = Boolean(entry.capabilities?.["supplier-invoice"]?.enabled);
  const shown = checked ? validation : noProblems();
  const problems: Problems = refused
    ? { form: [...shown.form, ...refused.form], header: { ...shown.header, ...refused.header }, byLine: { ...shown.byLine, ...Object.fromEntries(Object.entries(refused.byLine).map(([id, issue]) => [id, { ...shown.byLine[id], ...issue }])) } }
    : shown;
  const fieldIssues = Object.keys(problems.header).length + Object.keys(problems.byLine).length > 0;
  const barMessage = problems.form.length || fieldIssues || saveError ? (
    <>
      {problems.form.map((text) => <div key={text}>{text}</div>)}
      {fieldIssues && <div>{formCopy("checkFields")}</div>}
      {saveError && <div>{saveError}</div>}
    </>
  ) : null;
  const amountOf = (line: (typeof formLines)[number]) => {
    const quantity = (lines[line.id]?.quantity || "").trim();
    const price = String(linePrice(line.id, line.purchaseOrderLineId)).trim();
    return DECIMAL.test(quantity) && Number(quantity) > 0 && DECIMAL.test(price) ? invoiceLineAmount(quantity, price) : null;
  };
  // Summed in ten-thousandths, as the server adds them.
  const subtotal = fromUnits(billed.reduce((sum, line) => { const amount = amountOf(line); return amount === null ? sum : sum + toUnits(amount.toFixed(4)); }, 0n));
  const tax = fromUnits(billed.reduce((sum, line) => { const entered = (lines[line.id]?.tax || "").trim(); return DECIMAL.test(entered) ? sum + toUnits(entered) : sum; }, 0n));
  const quantityText = (value: string, unit: string | null) => `${formatNumber(Number(value))}${unit ? ` ${unitLabel(unit, language, Number(value))}` : ""}`;
  const cellInputClass = "w-24 rounded-lg border px-2 py-1.5 text-[13px] leading-5 tabular-nums";
  const lineErrorId = (lineId: string, key: LineKey) => `supplier-invoice-${key}-${lineId}`;
  // How far a typed unit price is above the order's: a hint under the field,
  // never a refusal (the match raises the difference for review).
  const aboveOrderPrice = (line: (typeof formLines)[number]) => {
    const typed = String(linePrice(line.id, line.purchaseOrderLineId)).trim();
    const ordered = poLine(line.purchaseOrderLineId)?.unitPrice;
    if (!DECIMAL.test(typed) || ordered === null || ordered === undefined || ordered === "" || !Number.isFinite(Number(ordered))) return null;
    const difference = Math.round((Number(typed) - Number(ordered)) * 10000) / 10000;
    return difference > 0 ? difference : null;
  };
  const lineInput = (line: (typeof formLines)[number], key: LineKey, label: string, value: string) => {
    const error = problems.byLine[line.id]?.[key];
    const above = key === "unitPrice" && !error ? aboveOrderPrice(line) : null;
    const hintId = `supplier-invoice-price-hint-${line.id}`;
    return (
      <td className="px-3 py-2" data-testid={`supplier-invoice-${key}-cell`}>
        <input inputMode="decimal" aria-label={`${label} ${line.sku}`} {...invalidProps(lineErrorId(line.id, key), error)} {...(above !== null ? { "aria-describedby": hintId } : {})} className={cellInputClass} style={{ borderColor: A.border }} value={value} onChange={(event) => setLine(line.id, { [key]: event.target.value })} />
        {error && <FieldError id={lineErrorId(line.id, key)} className="max-w-48">{error}</FieldError>}
        {above !== null && <p id={hintId} className="mt-1 max-w-48 text-[12px] leading-[18px] text-amber-700" data-testid="supplier-invoice-price-above">{tr("aboveOrderPrice", { amount: money(above, currency, locale) })}</p>}
      </td>
    );
  };
  const basisHeads = receipt ? [t("finance.received")] : [t("finance.ordered"), t("finance.billed")];
  return (
    <div ref={formRef} className="space-y-5" data-testid="new-supplier-invoice">
      <FocusFirstField />
      {!enabled && <Notice>{t("finance.capabilityDisabled")}</Notice>}
      {notice && <Notice>{notice}</Notice>}
      {sourceNotice && <Notice>{sourceNotice}</Notice>}
      <FormSection title={tr("details")} quiet>
        <div className={formGridClass}>
          <SearchSelect
            testId="supplier-invoice-supplier"
            label={t("finance.supplier")}
            placeholder={tr("findSupplier")}
            empty={t("ai.v2.form.pickSupplier")}
            value={supplierId}
            options={entry.suppliers.map((row) => ({ value: row.id, label: row.name, detail: row.code || undefined }))}
            onChange={(option) => { const id = option?.value || ""; setSupplierId(id); setPoId(""); setReceiptId(""); setLines({}); changed(); loadSupplierDocuments(id); }}
            required
            error={problems.header.supplier}
          />
          <SearchSelect
            testId="supplier-invoice-po"
            label={t("finance.purchaseOrder")}
            placeholder={tr("findOrder")}
            empty={t("finance.anyPurchaseOrder")}
            value={poId}
            options={orders.map((row) => ({ value: row.id, label: row.number || row.id, detail: row.currency }))}
            onChange={(option) => chooseOrder(option?.value || "")}
            error={problems.header.source}
          />
          <SearchSelect
            testId="supplier-invoice-receipt"
            label={t("finance.postedReceipt")}
            placeholder={tr("findReceipt")}
            // "No receipt to invoice" only when the order has none; with receipts listed, a choice.
            empty={receipts.length ? t("finance.chooseReceipt") : poId ? t("finance.noReceiptYet") : "—"}
            value={receiptId}
            options={receipts.map((row) => {
              const label = row.documentNumber || row.id, po = documentNumberFor("purchase_order", row.poId, row.poNumber) || "—";
              return { value: row.id, label, detail: [po, row.supplierName].filter(Boolean).join(" · "), chosen: `${label} · ${po}` };
            })}
            onChange={(option) => chooseReceipt(option?.value || "")}
            hint={poId && receipts.length && !receiptId ? tr("receiptHint") : undefined}
          />
          <Field label={t("finance.currency")}>
            <input readOnly data-testid="supplier-invoice-currency" style={{ ...inputStyle, background: A.gray6 }} value={currency || "—"} />
          </Field>
          <Field label={t("finance.invoiceNumber")} required error={problems.header.number}>
            <input data-testid="supplier-invoice-number" style={inputStyle} value={invoiceNumber} onChange={(event) => { setInvoiceNumber(event.target.value); changed(); }} />
          </Field>
          <Field label={t("finance.invoiceDate")} required error={problems.header.invoiceDate}>
            <input type="date" style={inputStyle} value={invoiceDate} onChange={(event) => { setInvoiceDate(event.target.value); changed(); }} />
          </Field>
          <Field label={t("finance.dueDate")} required error={problems.header.dueDate}>
            <input type="date" data-testid="supplier-invoice-due" style={inputStyle} value={dueDate} onChange={(event) => { setDueDate(event.target.value); setDueTyped(true); changed(); }} />
            {!dueTyped && termDue && dueDate === termDue && term ? <span className="block text-[12px] leading-[18px]" style={{ color: A.sub }} data-testid="supplier-invoice-due-terms">{t("finance.dueFromTerms", { term: term.name, days: String(term.days) })}</span> : null}
          </Field>
        </div>
      </FormSection>

      <FormPart open={Boolean(poId || receiptId)}><FormSection
        title={tr("lines")}
        description={formLines.length ? tr("linesIntro") : undefined}
        right={billed.length ? <span className="text-sm font-semibold tabular-nums" style={{ color: A.label }} data-testid="supplier-invoice-total">{tax > 0 ? tr("totalWithTax", { amount: money(subtotal + tax, currency, locale), tax: money(tax, currency, locale) }) : tr("total", { amount: money(subtotal, currency, locale) })}</span> : undefined}
        testId="supplier-invoice-lines"
      >
        <div className="space-y-3">
          {beforeReceipt && orderOpen && <div data-testid="supplier-invoice-before-receipt"><Notice>{receipts.length ? t("finance.billWithoutReceipt") : t("finance.billBeforeReceipt")}</Notice></div>}
          {beforeReceipt && !orderOpen && <Notice>{order?.number || order?.id}: {t("finance.poNotBillable")}</Notice>}
          {receipt && !receipt.lines.length && <Notice>{t("finance.noReceiptLines")}</Notice>}
          {formLines.length > 0 && (
            // Phones show each line as a card (listTableCardsRef): the item
            // first, then each figure and input with its column name.
            <div className="overflow-x-auto rounded-lg border" style={{ borderColor: A.border }} ref={listTableCardsRef}>
              <table className={`w-full min-w-[860px] text-left ${tableBodyTextClass}`}>
                <thead className="bg-slate-50" style={{ color: A.gray1 }}>
                  <tr>
                    {/* Figures read right-aligned; the inputs keep the left edge. */}
                    {[[tr("sku"), false], [tr("item"), false], ...basisHeads.map((head) => [head, true] as const), [t("finance.poPrice"), true], [t("finance.quantity"), false], [t("finance.unitPrice"), false], [t("finance.tax"), false], [tr("amount"), true]].map(([head, right]) => (
                      // The item name takes the spare width, so the input columns stay narrow.
                      <th key={String(head)} className={`whitespace-nowrap px-3 py-2 ${typography.tableHeader}${right ? " text-right" : ""}${head === tr("item") ? " w-full" : ""}`} {...(head === tr("item") ? { "data-card-title": "" } : {})}>{head}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {formLines.map((line) => {
                    const po = poLine(line.purchaseOrderLineId);
                    const amount = amountOf(line);
                    return (
                      <tr key={line.id} data-testid="supplier-invoice-line" className="border-t align-top" style={{ borderColor: A.border }}>
                        <td className="whitespace-nowrap px-3 pb-2 pt-[15px] font-mono text-xs">{line.sku}</td>
                        <td className="min-w-40 px-3 pb-2 pt-[15px]">{line.itemName}</td>
                        {line.basis.map((value, index) => <td key={index} className="whitespace-nowrap px-3 pb-2 pt-[15px] text-right tabular-nums">{quantityText(value, line.unit)}</td>)}
                        <td className="whitespace-nowrap px-3 pb-2 pt-[15px] text-right tabular-nums">{po?.unitPrice === null || po?.unitPrice === undefined ? "—" : money(po.unitPrice, currency, locale)}</td>
                        {lineInput(line, "quantity", t("finance.quantity"), lines[line.id]?.quantity || "")}
                        {lineInput(line, "unitPrice", t("finance.unitPrice"), String(linePrice(line.id, line.purchaseOrderLineId) || ""))}
                        {lineInput(line, "tax", t("finance.tax"), lines[line.id]?.tax || "")}
                        <td className="whitespace-nowrap px-3 pb-2 pt-[15px] text-right tabular-nums">{amount === null ? "—" : money(amount, currency, locale)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </FormSection></FormPart>

      <FormActionBar
        onCancel={() => (window.history.length > 1 ? navigate(-1) : navigate("/app/procurement/bills"))}
        submit={{ label: t("finance.createDraft"), onClick: () => void save(), busy, disabled: !enabled, testId: "supplier-invoice-create" }}
        message={barMessage ? <div title={saveErrorCode}>{barMessage}</div> : null}
        messageTestId="supplier-invoice-errors"
      />
    </div>
  );
}

// -------------------------------------------------------------- detail

type LinkPlan = Plan & { warnings?: Issue[]; receipt?: { documentNumber?: string | null } };

// A bill recorded before the goods arrived is linked to its receipt once the
// warehouse posts it; only then can it be matched, approved and paid.
function LinkReceipt({ invoice, onDone }: { invoice: { id: string; version: number; relatedPoId: string; relatedPoNumber?: string; poNumber?: string; receiptCandidates?: Array<{ id: string; documentNumber: string | null }> }; onDone: () => void }) {
  const { t, language } = useI18n();
  // The failed request's code, in the error's tooltip for support.
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const candidates = invoice.receiptCandidates || [];
  const [open, setOpen] = useState(false);
  const [receiptId, setReceiptId] = useState(candidates[0]?.id || "");
  const [plan, setPlan] = useState<LinkPlan | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const poNumber = useDocumentNumber("purchase_order", invoice.relatedPoId, invoice.relatedPoNumber || invoice.poNumber);
  const base = `/api/finance/supplier-invoices/${encodeURIComponent(invoice.id)}`;
  const body = () => ({ expectedVersion: invoice.version, receivingDocumentId: receiptId });
  if (!candidates.length) return <p className="text-xs text-slate-500" data-testid="link-receipt-none">{t("finance.noReceiptToLink", { po: poNumber })}</p>;
  if (!open) return <button type="button" data-testid="link-receipt" className={listButtonClass.secondary} onClick={() => setOpen(true)}>{t("finance.action.link_receipt")}</button>;
  const preview = async () => {
    setError("");
    try { setPlan(await apiJson<LinkPlan>(`${base}/link-receipt-preview`, { method: "POST", body: JSON.stringify(body()) })); } catch (reason) { setError(message(reason, language, t("finance.loadFailed"))); }
  };
  const confirm = async () => {
    setError("");
    setBusy(true);
    try {
      await apiJson(`${base}/link-receipt`, { method: "POST", body: JSON.stringify({ ...body(), idempotencyKey: createSecureClientMutationId("p2p") }) });
      setOpen(false);
      onDone();
    } catch (reason) {
      setError(procurementErrorText(reason, language, ["The receipt could not be linked. Try again.", "收货单关联失败，请重试。"]));
      setErrorCode(procurementErrorCode(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="w-full space-y-2 rounded-xl border border-slate-200 p-3" data-testid="link-receipt-panel">
      <label className={fieldLabelClass} style={fieldLabelStyle}>{t("finance.postedReceipt")}
        <select data-testid="link-receipt-select" className={`${field} mt-1.5 w-full font-normal`} style={{ color: A.label }} value={receiptId} onChange={(event) => { setReceiptId(event.target.value); setPlan(null); }}>
          {candidates.map((row) => <option key={row.id} value={row.id}>{row.documentNumber || row.id}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" data-testid="link-receipt-preview" className={listButtonClass.secondary} onClick={() => void preview()}><RefreshCw size={13} />{t("finance.preview")}</button>
        <button type="button" data-testid="link-receipt-confirm" className={`${listButtonClass.primary} disabled:cursor-not-allowed`} disabled={!plan?.allowed || busy} onClick={() => void confirm()}>{t("finance.confirm")}</button>
        <button type="button" className={listButtonClass.secondary} onClick={() => { setOpen(false); setPlan(null); setError(""); }}>{t("finance.close")}</button>
      </div>
      {plan && (plan.allowed
        ? <Notice tone="success">{t("finance.previewAllowed")}</Notice>
        : <Notice>{(plan.blockingIssues || []).map((issue) => issueText(issue, language)).join(" · ")}</Notice>)}
      {plan?.allowed && Boolean(plan.warnings?.length) && <Notice>{(plan.warnings || []).map((issue) => issueText(issue, language)).join(" · ")}</Notice>}
      {error && <div title={errorCode}><Notice>{error}</Notice></div>}
    </div>
  );
}

// ------------------------------------------------------- duplicate checks

type DuplicateBill = { id: string; invoiceNumber: string; invoiceDate: string | null; totalAmount: string | null; currency: string; status: string; version?: number | null };
type DuplicateReview = { id: string; otherInvoiceId: string; otherInvoice: DuplicateBill | null; kind: "likely" | "possible"; reason: string; dismissedByName: string; dismissedAt: string; stale: boolean };
export type DuplicateFlag = { kind: "likely" | "possible"; otherInvoiceId: string; otherInvoice: DuplicateBill | null; daysApart: number | null; windowDays: number; status: "open" | "dismissed" | "closed"; dismissal: DuplicateReview | null; otherSideDismissal?: DuplicateReview | null };
type DuplicateChecksData = { windowDays: number; notChecked: string[]; possibleHidden: boolean; openCount: number; flags: DuplicateFlag[]; reviews: DuplicateReview[] };
type DuplicateIssueFlag = Pick<DuplicateFlag, "kind" | "otherInvoiceId" | "otherInvoice" | "daysApart">;
type Translate = ReturnType<typeof useI18n>["t"];

const DUPLICATE_REASON_MAX = 500;

// A bill date is a calendar date (YYYY-MM-DD), shown as entered with no
// timezone shift.
const billDate = (value: string | null | undefined, locale: string) =>
  value && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00.000Z`))
    : value || "—";

export const duplicateFlagLabel = (flag: Pick<DuplicateFlag, "kind" | "daysApart">, t: Translate) =>
  flag.kind === "likely" ? t("finance.duplicates.likely")
    : flag.daysApart === 0 ? t("finance.duplicates.possibleSameDay")
    : flag.daysApart === 1 ? t("finance.duplicates.possibleOneDay")
    : t("finance.duplicates.possibleDays", { days: flag.daysApart ?? "—" });

// The other bill as the approver reads it: number (a link), date, amount and
// status. The amount is blank for a reader who cannot see amounts.
export function DuplicateOtherBill({ other, id }: { other: DuplicateBill | null; id: string }) {
  const { locale } = useI18n();
  if (!other) return <span>{id}</span>;
  return <><a className="font-medium text-blue-600 hover:underline" href={`/app/procurement/bills/${encodeURIComponent(other.id)}`}>{other.invoiceNumber}</a>{" · "}{billDate(other.invoiceDate, locale)}{" · "}{money(other.totalAmount, other.currency, locale)}{" "}<StatusChip status={other.status} /></>;
}

// The translated text of the duplicate issues the server returns.
export const duplicateIssueText = (t: Translate) => (code: string | undefined) =>
  code === "DUPLICATE_REVIEW_REQUIRED" ? t("finance.duplicates.reviewRequired")
    : code === "DUPLICATE_REVIEW_HIDDEN" ? t("finance.duplicates.reviewHidden")
    : code === "DUPLICATE_FLAG_NOT_FOUND" ? t("finance.duplicates.flagNotFound")
    : code === "DUPLICATE_FLAG_CHANGED" ? t("finance.duplicates.flagChanged")
    : code === "DUPLICATE_DISMISS_REASON_REQUIRED" ? t("finance.duplicates.reasonRequired")
    : code === "DUPLICATE_DISMISS_REASON_TOO_LONG" ? t("finance.duplicates.reasonTooLong", { max: DUPLICATE_REASON_MAX })
    : undefined;

// At the approval step: each open flag the approver can see, with the other
// bill, so they need not look for it on the page.
export function DuplicateApprovalDetail({ issue }: { issue: Issue }) {
  const { t, language } = useI18n();
  if (issue.code !== "DUPLICATE_REVIEW_REQUIRED") return null;
  const flags = (issue.details as { flags?: DuplicateIssueFlag[] } | undefined)?.flags || [];
  if (!flags.length) return null;
  return (
    <ul className="space-y-1 text-sm" data-testid="invoice-approve-duplicates">
      {flags.map((flag) => (
        <li key={`${flag.kind}-${flag.otherInvoiceId}`} className="flex flex-wrap items-center gap-1" data-testid="invoice-approve-duplicate" data-kind={flag.kind}>
          <span className="font-medium">{duplicateFlagLabel(flag, t)}</span>
          {" · "}{t("finance.duplicates.otherBill")}{colonOf(language)}<DuplicateOtherBill other={flag.otherInvoice} id={flag.otherInvoiceId} />
        </li>
      ))}
    </ul>
  );
}

// Dismisses one open flag with a reason (this page, and the assistant's
// invoice card).
export function DismissDuplicate({ invoice, flag, onDone }: { invoice: { id: string; version: number }; flag: DuplicateFlag; onDone: () => void }) {
  const { t } = useI18n();
  const base = `/api/finance/supplier-invoices/${encodeURIComponent(invoice.id)}`;
  const baseIssueText = duplicateIssueText(t);
  const issueText = (code: string | undefined) =>
    code === "SUPPLIER_INVOICE_STATUS_INVALID" ? t("finance.duplicates.pastApproval")
      : code === "FINANCE_VALIDATION_FAILED" ? t("finance.duplicates.nameFlag")
      : baseIssueText(code);
  return (
    <TwoStepAction
      label={t("finance.duplicates.dismiss")}
      testId={`duplicate-dismiss-${flag.kind}`}
      tone="secondary"
      previewUrl={`${base}/duplicate-dismiss-preview`}
      runUrl={`${base}/duplicate-dismiss`}
      payload={() => ({ expectedVersion: invoice.version, otherInvoiceId: flag.otherInvoiceId, otherVersion: flag.otherInvoice?.version, kind: flag.kind })}
      reasonLabel={t("finance.duplicates.dismissReason")}
      reasonMaxLength={DUPLICATE_REASON_MAX}
      issueText={issueText}
      onDone={onDone}
    />
  );
}

// Another bill of the same supplier that may be the same invoice (plan item
// C1): the same number once format is set aside, or the same amount in the
// same currency within the printed number of days. The approver dismisses a
// flag with a reason or cancels this bill; nothing is held on its own. Once
// this bill is past approval (approved, held or cancelled) its flags are
// shown for information.
// Every check was run and found nothing: the header says so in a word. The
// card is for what a reader has to look at.
const duplicatesClear = (checks: DuplicateChecksData) =>
  !checks.flags.length && !checks.notChecked.length && !checks.possibleHidden && !checks.reviews.some((review) => review.stale);
const matchClear = (match: any) => match?.status === "matched" && !(match.exceptions || []).length;

function DuplicateChecks({ invoice, checks, canDismiss, onDone }: { invoice: { id: string; version: number; invoiceNumber?: string }; checks: DuplicateChecksData; canDismiss: boolean; onDone: () => void }) {
  const { t, locale, language } = useI18n();
  const notCheckedText: Record<string, string> = {
    no_supplier: t("finance.duplicates.noSupplier"),
    no_date: t("finance.duplicates.noDate"),
    no_number: t("finance.duplicates.noNumber"),
    no_amount: t("finance.duplicates.noAmount"),
  };
  const dismissedText = (review: DuplicateReview) => t("finance.duplicates.dismissed", { name: review.dismissedByName, date: formatDateTimeInTimeZone(review.dismissedAt, locale), reason: review.reason });
  const otherSideText = (review: DuplicateReview) => t("finance.duplicates.otherSideDismissed", { name: review.dismissedByName, date: formatDateTimeInTimeZone(review.dismissedAt, locale), reason: review.reason });
  const statusText = (flag: DuplicateFlag) =>
    flag.status === "open" ? t("finance.status.open")
      : flag.status === "dismissed" ? t("finance.duplicates.statusDismissed")
      : t("finance.duplicates.statusClosed");
  // "None" is said only of the checks that were run and are shown.
  const numberChecked = !checks.notChecked.includes("no_number");
  const amountChecked = !checks.possibleHidden && !checks.notChecked.some((code) => code === "no_date" || code === "no_amount");
  const showNone = !checks.flags.length && !checks.notChecked.includes("no_supplier");
  const stale = checks.reviews.filter((review) => review.stale);
  return (
    <Card className="space-y-3 p-5" data-testid="supplier-invoice-duplicates">
      <h2 className="fc-section-title" style={{ color: A.label }}>{t("finance.duplicates.title")}</h2>
      {checks.notChecked.map((code) => <p key={code} className="text-xs text-amber-700" data-testid={`duplicate-not-checked-${code}`}>{notCheckedText[code] || code}</p>)}
      {checks.possibleHidden && <p className="text-xs text-slate-500" data-testid="duplicate-amount-hidden">{t("finance.duplicates.amountHidden")}</p>}
      {showNone && (numberChecked || amountChecked) && (
        <p className="text-sm text-slate-500" data-testid="duplicate-none">
          {t(numberChecked && amountChecked ? "finance.duplicates.none" : numberChecked ? "finance.duplicates.noneNumber" : "finance.duplicates.noneAmount", { days: checks.windowDays })}
        </p>
      )}
      {checks.flags.map((flag) => (
        <div key={`${flag.kind}-${flag.otherInvoiceId}`} className={"space-y-2 border-t border-slate-100 pt-3 text-sm first:border-t-0 first:pt-0"} data-testid="duplicate-flag" data-kind={flag.kind} data-status={flag.status}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{duplicateFlagLabel(flag, t)}</span>
            <span className="text-xs text-slate-600" data-testid="duplicate-flag-status">{statusText(flag)}</span>
          </div>
          {flag.kind === "likely" && invoice.invoiceNumber && <div className="text-slate-600">{t("finance.duplicates.thisBill")}{colonOf(language)}<span className="font-medium">{invoice.invoiceNumber}</span></div>}
          <div className="flex flex-wrap items-center gap-1 text-slate-600">{t("finance.duplicates.otherBill")}{colonOf(language)}<DuplicateOtherBill other={flag.otherInvoice} id={flag.otherInvoiceId} /></div>
          {flag.dismissal && <div className="text-xs text-slate-600" data-testid="duplicate-dismissal">{dismissedText(flag.dismissal)}</div>}
          {flag.otherSideDismissal && <div className="text-xs text-slate-600" data-testid="duplicate-other-side-dismissal">{otherSideText(flag.otherSideDismissal)}</div>}
          {flag.status === "open" && canDismiss && (
            <div className="flex flex-wrap gap-2">
              <DismissDuplicate invoice={invoice} flag={flag} onDone={onDone} />
            </div>
          )}
        </div>
      ))}
      {stale.length > 0 && (
        <div className="space-y-1" data-testid="duplicate-history">
          <h4 className="text-xs font-semibold text-slate-500">{t("finance.duplicates.history")}</h4>
          {stale.map((review) => (
            <div key={review.id} className="rounded-lg bg-slate-50 p-2 text-xs text-slate-500" data-testid="duplicate-stale-review">
              <div>{review.kind === "likely" ? t("finance.duplicates.likely") : t("finance.duplicates.possible")} · <DuplicateOtherBill other={review.otherInvoice} id={review.otherInvoiceId} /></div>
              <div>{dismissedText(review)}</div>
              <div className="font-medium">{t("finance.duplicates.stale")}</div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------- variance reason

// One line of the three-way match, as the procurement read model returns it.
// priceVariance is the price difference over the invoiced quantity.

// A money amount with its sign: +$0.14, −$0.05.
const signedMoney = (value: number, currency: unknown, locale: string) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${money(Math.abs(value), currency, locale)}`;

// Scrolls to a card of this page (an in-page link that keeps the address).
const scrollToCard = (id: string) => (event: MouseEvent) => {
  event.preventDefault();
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
};
// Up to the invoice's actions, with the focus on Approve.
const goToApprove = () => {
  const actions = document.getElementById("supplier-invoice-actions");
  actions?.scrollIntoView({ behavior: "smooth", block: "center" });
  actions?.querySelector<HTMLElement>('[data-testid="invoice-approve"]')?.focus({ preventScroll: true });
};

// ------------------------------------------------------------ match card

type MatchLineView = { id: string; supplierInvoiceLineId?: string | null; invoiceQuantity?: string | null; priceVariance?: string | null };
type MatchExceptionView = { id: string; matchLineId?: string | null; exceptionType: string; status: string; expectedValue?: string | null; actualValue?: string | null; varianceValue?: string | null; currency?: string | null; resolution?: string | null; version: number; acceptedAt?: string | null };

// The rule a match was made under (THREE_WAY_MATCH_RULE on the server). Under
// it a quantity difference is not approved for payment: it is rejected, waits
// for the receipt and the invoice is matched again, or is accepted at the
// received quantity (the bill to pay leaves out what was not received).
export const RECEIVED_QUANTITY_RULE = "per_line_2026_11";
export const quantityAcceptedAtReceived = (matchRule: string | null | undefined, exceptionType: string) =>
  matchRule === RECEIVED_QUANTITY_RULE && exceptionType === "quantity";

// The order the differences are listed in: per line, quantity, price, amount.
const EXCEPTION_ORDER: Record<string, number> = { quantity: 0, price: 1, amount: 2 };
export const sortMatchExceptions = <E extends { exceptionType: string; matchLineId?: string | null }>(entries: E[], lineOrder: string[] = []) =>
  entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const line = (entry: E) => { const at = lineOrder.indexOf(String(entry.matchLineId || "")); return at < 0 ? lineOrder.length : at; };
      return line(a.entry) - line(b.entry) || (EXCEPTION_ORDER[a.entry.exceptionType] ?? 3) - (EXCEPTION_ORDER[b.entry.exceptionType] ?? 3) || a.index - b.index;
    })
    .map(({ entry }) => entry);

// An amount difference on the same line that the price difference alone
// explains: invoiced quantity × price difference, to half a cent. Approving
// the price difference approves it too, with the same note.
export const amountFollowingPrice = <E extends MatchExceptionView>(price: E, entries: E[], lines: MatchLineView[]): E | null => {
  if (price.exceptionType !== "price" || price.status !== "open" || !price.matchLineId) return null;
  const amount = entries.find((entry) => entry.exceptionType === "amount" && entry.status === "open" && entry.matchLineId === price.matchLineId);
  const line = lines.find((row) => row.id === price.matchLineId);
  if (!amount || !line) return null;
  const numbers = [line.invoiceQuantity, price.varianceValue, amount.varianceValue];
  if (numbers.some((value) => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)))) return null;
  const [quantity, perUnit, overLine] = numbers.map(Number);
  return Math.abs(overLine - quantity * perUnit) < 0.005 ? amount : null;
};

// What the match card's status says: a match whose every difference was
// approved is resolved, also when it was matched before the server recorded
// that (variance_approved).
export const shownMatchStatus = (status: string, exceptions: Array<{ status: string }>) =>
  status === "exception" && exceptions.length > 0 && exceptions.every((entry) => entry.status === "approved") ? "variance_approved" : status;

const EXCEPTION_CHIPS: Record<string, { label: [string, string]; tone: StatusTone }> = {
  approved: { label: ["Approved", "已批准"], tone: "success" },
  rejected: { label: ["Rejected", "已驳回"], tone: "danger" },
};
const ACCEPTED_AT_RECEIVED_CHIP: { label: [string, string]; tone: StatusTone } = { label: ["Accepted at received quantity", "按实收数量接受"], tone: "success" };

// What the match expected on an invoice line where it found a price or a
// quantity that differs; null where they agree, or when it is not recorded.
export function expectedOnLine(match: { lines?: MatchLineView[]; exceptions?: MatchExceptionView[] } | null | undefined, invoiceLineId: string, type: string) {
  const entry = (match?.exceptions || []).find((row) => row.exceptionType === type
    && Boolean(row.matchLineId) && match?.lines?.some((line) => line.id === row.matchLineId && line.supplierInvoiceLineId === invoiceLineId));
  const raw = entry?.expectedValue;
  return raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw)) ? null : Number(raw);
}

// The three-way match of the bill: its status, one line on where the review
// stands (counted here, in the interface language; the server's stored
// sentence is not shown), and each line difference with its approve and
// reject actions. `embedded`: inside the assistant's invoice card, which has
// its own frame and says the status itself.
export function MatchCard({ invoice, onDone, embedded = false }: { invoice: any; onDone: () => void; embedded?: boolean }) {
  const { t, language, locale, formatNumber } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const [followUpError, setFollowUpError] = useState("");
  const match = invoice.match;
  const lines: MatchLineView[] = match.lines || [];
  const invoiceLines: Array<{ id: string; sku?: string; itemName?: string | null; unit?: string | null }> = invoice.lines || [];
  const exceptions = sortMatchExceptions<MatchExceptionView>(match.exceptions || [], lines.map((line) => line.id));
  const count = (status: string) => exceptions.filter((entry) => entry.status === status).length;
  const open = count("open");
  const rejected = count("rejected");
  const total = exceptions.length;
  // The server's stored sentence ("2 line-level match exception(s)") is read
  // for its count only, when the differences themselves are not listed.
  const recordedCount = Number(/^(\d+) line-level/.exec(String(match.blockingReason || ""))?.[1] || 0);
  const differences = (n: number) => (n === 1 ? "line difference" : "line differences");
  const summary = total
    ? open
      ? open === total
        ? say(`${total} ${differences(total)} to review.`, `${total} 处行差异待复核。`)
        : say(`${open} of ${total} line differences still to review.`, `${total} 处行差异中还有 ${open} 处待复核。`)
      : rejected
        ? say(`${rejected} ${differences(rejected)} rejected: this invoice cannot be approved. Cancel it, or ask the supplier for a corrected invoice.`, `${rejected} 处行差异已驳回：该发票不能批准。请取消发票，或请供应商重开发票。`)
        : (total === 1 ? say("The line difference is approved.", "该处行差异已批准。") : say(`${total === 2 ? "Both line differences are" : `All ${total} line differences are`} approved.`, `${total} 处行差异均已批准。`))
    : recordedCount
      ? say(`${recordedCount} ${differences(recordedCount)}.`, `${recordedCount} 处行差异。`)
      : "";
  const lineOf = (entry: MatchExceptionView) => {
    const matchLine = lines.find((row) => row.id === entry.matchLineId);
    return invoiceLines.find((row) => row.id === matchLine?.supplierInvoiceLineId) || null;
  };
  const value = (entry: MatchExceptionView, raw: string | null | undefined) => {
    if (raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw))) return "—";
    if (entry.exceptionType === "quantity") {
      const unit = lineOf(entry)?.unit;
      return `${formatNumber(Number(raw))}${unit ? ` ${unitLabel(unit, language, Number(raw))}` : ""}`;
    }
    return money(raw, entry.currency || invoice.currency, locale);
  };
  const difference = (entry: MatchExceptionView) => {
    const raw = entry.varianceValue;
    if (raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw)) || !Number(raw)) return "";
    const number = Number(raw);
    if (entry.exceptionType === "quantity") {
      const unit = lineOf(entry)?.unit;
      return `${number > 0 ? "+" : "−"}${formatNumber(Math.abs(number))}${unit ? ` ${unitLabel(unit, language, Math.abs(number))}` : ""}`;
    }
    const currency = entry.currency || invoice.currency;
    const unit = entry.exceptionType === "price" ? lineOf(entry)?.unit : null;
    // A price difference per unit, then over the invoiced quantity.
    const quantity = entry.exceptionType === "price" ? Number(lines.find((row) => row.id === entry.matchLineId)?.invoiceQuantity || 0) : 0;
    const overLine = quantity > 0 && quantity !== 1 ? say(`, ${signedMoney(quantity * number, currency, locale)} in total`, `，合计 ${signedMoney(quantity * number, currency, locale)}`) : "";
    return `${signedMoney(number, currency, locale)}${unit ? `/${unitLabel(unit, language, 1)}` : ""}${overLine}`;
  };
  // Amount differences that follow from an open price difference on their line.
  const following = new Map(exceptions.flatMap((entry) => {
    const amount = amountFollowingPrice(entry, exceptions, lines);
    return amount ? [[amount.id, entry] as const] : [];
  }));
  const reviewUrl = (entry: MatchExceptionView, step: "review" | "review-preview") => `/api/finance/match-exceptions/${encodeURIComponent(entry.id)}/${step}`;
  const reviewIssue = (code: string | undefined) =>
    code === "MATCH_EXCEPTION_RESOLUTION_REQUIRED" ? say("Enter why you accept or reject this difference.", "请填写处理说明。")
      : code === "MATCH_EXCEPTION_QUANTITY_NOT_APPROVABLE" ? say("A quantity difference cannot be approved for payment. Reject it, wait for the receipt and match again, or accept the invoice at the received quantity.", "数量差异不能批准付款。请驳回，或等收货后重新匹配，或按实收数量接受。")
      : code === "MATCH_EXCEPTION_STATUS_INVALID" ? say("This difference was already reviewed. Reload the page.", "该差异已复核，请刷新页面。")
      : code === "FINANCE_VERSION_CONFLICT" ? say("This difference changed after the page opened. Reload the page.", "页面打开后该差异已有变化，请刷新页面。")
      : undefined;
  // After the price difference is approved: the amount difference it causes, with the same note.
  const approveFollowing = (amount: MatchExceptionView) => async (sent: Record<string, unknown>) => {
    setFollowUpError("");
    try {
      await apiJson(reviewUrl(amount, "review"), { method: "POST", body: JSON.stringify({ expectedVersion: amount.version, decision: "approved", resolution: sent.resolution, idempotencyKey: createSecureClientMutationId("p2p") }) });
    } catch (reason) {
      setFollowUpError(`${say("The amount difference was not approved; approve it below.", "金额差异未能一并批准，请在下方单独批准。")} ${procurementErrorText(reason, language, ["Try again in a moment.", "请稍后重试。"])}`);
    }
  };
  const shownStatus = shownMatchStatus(match.status, exceptions);
  const Frame = embedded ? "div" : Card;
  return (
    <Frame className={embedded ? "space-y-2" : "space-y-3 p-5"} data-testid="supplier-invoice-match" id={embedded ? undefined : "supplier-invoice-match"}>
      {/* The page's status says Exception already. */}
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {!embedded && <h2 className="fc-section-title" style={{ color: A.label }}><BusinessEntityLink entityType="three_way_match" entityId={`MATCH-${invoice.id}`}>{t("finance.threeWayMatch")}</BusinessEntityLink></h2>}
        {summary && <p className="text-[13px] text-slate-600" data-testid="supplier-invoice-match-summary">{summary}</p>}
        {!embedded && shownStatus !== "exception" && <span className="ml-auto self-center"><StatusChip status={shownStatus} /></span>}
      </div>
      {followUpError && <Notice>{followUpError}</Notice>}
      {exceptions.map((entry) => {
        const chip = entry.acceptedAt === "received_quantity" ? ACCEPTED_AT_RECEIVED_CHIP : EXCEPTION_CHIPS[entry.status];
        const atReceived = quantityAcceptedAtReceived(match.rule, entry.exceptionType);
        // Which of the lines it is on: the item by name, with its code under it.
        const line = invoiceLines.length > 1 ? lineOf(entry) : null;
        const item = line?.itemName || line?.sku;
        const amount = amountFollowingPrice(entry, exceptions, lines);
        const causedBy = following.get(entry.id) || null;
        const shownDifference = difference(entry);
        return (
          <div key={entry.id} className="space-y-2 border-t border-slate-100 pt-3 text-sm" data-testid="match-exception" data-type={entry.exceptionType}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium">{item ? `${item} · ` : ""}{matchExceptionLabel(entry.exceptionType, language)}</div>
                <div className="text-xs text-slate-600 tabular-nums" data-testid="match-exception-values">
                  {line?.itemName && line.sku ? `${line.sku} · ` : ""}{say("Expected", "应为")} {value(entry, entry.expectedValue)} · {say("Invoiced", "发票")} {value(entry, entry.actualValue)}
                  {shownDifference && <> · {say("Difference", "差额")} <span className="whitespace-nowrap">{shownDifference}</span></>}
                </div>
              </div>
              {/* One still to review has its two buttons below. */}
              {entry.status === "open" ? null : chip ? <ToneChip label={say(...chip.label)} tone={chip.tone} /> : <StatusChip status={entry.status} />}
            </div>
            {entry.resolution && <div className="text-xs text-slate-500">{entry.resolution}</div>}
            {entry.status === "open" && causedBy && (
              <div className="text-xs text-slate-600" data-testid="match-exception-follows-price">{say("Caused by the price difference above: approving the price difference accepts it too.", "由上方的价格差异造成：批准价格差异时会一并接受。")}</div>
            )}
            {entry.status === "open" && atReceived && (
              <div className="text-xs text-slate-600" data-testid="match-exception-quantity-rule">{say("A quantity difference is not approved for payment: wait for the receipt and match the invoice again, accept the invoice at the received quantity, or reject it.", "数量差异不能批准付款：可等收货后重新匹配，或按实收数量接受，或驳回。")}</div>
            )}
            {entry.status === "open" && atReceived && (
              <div className="flex flex-wrap gap-2">
                <TwoStepAction
                  label={say("Accept at received quantity", "按实收数量接受")}
                  testId={`exception-accept-received-${entry.id}`}
                  previewUrl={reviewUrl(entry, "review-preview")}
                  runUrl={reviewUrl(entry, "review")}
                  payload={() => ({ expectedVersion: entry.version, decision: "accept_received" })}
                  reasonLabel={say("Resolution", "处理说明")}
                  reasonRequired={say("Enter why you accept this invoice at the received quantity.", "请填写处理说明。")}
                  note={say("The bill to pay will cover only what was received; the rest of this line is not paid.", "应付款只按已收数量生成，本行未收到的部分不付款。")}
                  issueText={reviewIssue}
                  onDone={onDone}
                />
                <TwoStepAction
                  label={say("Reject difference", "驳回差异")}
                  testId={`exception-reject-${entry.id}`}
                  tone="danger"
                  previewUrl={reviewUrl(entry, "review-preview")}
                  runUrl={reviewUrl(entry, "review")}
                  payload={() => ({ expectedVersion: entry.version, decision: "rejected" })}
                  reasonLabel={say("Resolution", "处理说明")}
                  reasonRequired={say("Enter why you reject this difference.", "请填写处理说明。")}
                  issueText={reviewIssue}
                  onDone={onDone}
                />
              </div>
            )}
            {entry.status === "open" && !causedBy && !atReceived && (
              <div className="flex flex-wrap gap-2">
                <TwoStepAction
                  label={say("Approve difference", "批准差异")}
                  testId={`exception-approve-${entry.id}`}
                  previewUrl={reviewUrl(entry, "review-preview")}
                  runUrl={reviewUrl(entry, "review")}
                  payload={() => ({ expectedVersion: entry.version, decision: "approved" })}
                  reasonLabel={say("Resolution", "处理说明")}
                  reasonRequired={say("Enter why you accept this difference.", "请填写处理说明。")}
                  note={amount ? say("Approving the price difference also accepts the amount difference it causes.", "批准价格差异，也会一并接受由它造成的金额差异。") : undefined}
                  afterRun={amount ? approveFollowing(amount) : undefined}
                  issueText={reviewIssue}
                  onDone={onDone}
                />
                <TwoStepAction
                  label={say("Reject difference", "驳回差异")}
                  testId={`exception-reject-${entry.id}`}
                  tone="danger"
                  previewUrl={reviewUrl(entry, "review-preview")}
                  runUrl={reviewUrl(entry, "review")}
                  payload={() => ({ expectedVersion: entry.version, decision: "rejected" })}
                  reasonLabel={say("Resolution", "处理说明")}
                  reasonRequired={say("Enter why you reject this difference.", "请填写处理说明。")}
                  issueText={reviewIssue}
                  onDone={onDone}
                />
              </div>
            )}
          </div>
        );
      })}
    </Frame>
  );
}


type BillReadFailure = "notFound" | "unauthenticated" | "forbidden" | "error";

function billReadFailure(reason: unknown): BillReadFailure {
  if (!(reason instanceof ApiError)) return "error";
  if (reason.status === 404) return "notFound";
  if (reason.status === 401) return "unauthenticated";
  if (reason.status === 403) return "forbidden";
  return "error";
}

// Cancelling a supplier invoice, or taking its approval back, asks why in a
// dialog, as cancelling a customer invoice, a receipt or a PO does (design
// audit U-17; it was an in-page panel): the server's preview first, then the
// step.
function ReasonedStep({ previewUrl, runUrl, version, label, tone, testId, title, description, keep, reasonLabel, reasonOptional = false, done, failed, onDone, onError }: {
  previewUrl: string; runUrl: string; version: Record<string, unknown>; label: string; tone: "danger" | "secondary" | "primary"; testId: string; reasonOptional?: boolean;
  title: string; description: string; keep: string; reasonLabel: string; done: string; failed: readonly [string, string]; onDone: () => void;
  /** Says a refusal on the page, for a step in a menu, which closes on a choice. */
  onError?: (text: string) => void;
}) {
  const { t, language } = useI18n();
  const dialog = useConfirm();
  const buttonClass = useActionClass(listButtonClass[tone]);
  const [ownError, setOwnError] = useState("");
  const error = onError ? "" : ownError, setError = onError || setOwnError;
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setError("");
    const reason = await dialog.prompt({
      title,
      description,
      // Red only for what cannot be undone: a hold is released again, and an
      // invoice whose approval is reversed can be approved again.
      tone: tone === "danger" ? "danger" : "primary",
      confirmLabel: label,
      cancelLabel: keep,
      testId: `${testId}-dialog`,
      field: { label: reasonLabel, maxLength: 500, required: !reasonOptional },
    });
    if (reason === null) return;
    const body = { ...version, reason, resolution: reason };
    setBusy(true);
    try {
      const plan = await apiJson<{ allowed: boolean; blockingIssues?: Array<{ code?: string; message?: string }> }>(previewUrl, { method: "POST", body: JSON.stringify(body) });
      if (!plan.allowed) {
        setError((plan.blockingIssues?.[0] && issueText(plan.blockingIssues[0], language)) || t("finance.loadFailed"));
        return;
      }
      await apiJson(runUrl, { method: "POST", body: JSON.stringify({ ...body, idempotencyKey: createSecureClientMutationId("p2p") }) });
      toast.success(done);
      onDone();
    } catch (cause) {
      setError(procurementErrorText(cause, language, failed));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" data-testid={testId} disabled={busy} onClick={() => void run()} className={`${buttonClass} ${tone === "danger" ? "text-red-700" : ""}`}>{label}</button>
      {error && <div className="w-full"><Notice>{error}</Notice></div>}
      {dialog.element}
    </>
  );
}

export function SupplierInvoiceDetail() {
  const { t, locale, language, formatNumber, workspaceToday } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const id = decodeURIComponent(window.location.pathname.split("/").filter(Boolean).at(-1) || "");
  // Opened from the payables list (?returnTo=/app/finance/payables…): the
  // back link returns there, with its filters.
  const returnTo = new URLSearchParams(window.location.search).get("returnTo") || "";
  const fromPayables = /^\/app\/finance\/payables(?:[?/]|$)/.test(returnTo);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  // Why the first read failed; a failed reload after an action keeps the bill
  // on screen and shows the error above it instead.
  const [failure, setFailure] = useState<BillReadFailure | null>(null);
  // The payment form, opened from the header or from the payments below.
  const [paying, setPaying] = useState(false);
  const mayCreateCredit = useMayCreateCredit("supplier");
  // Why a step in the header was refused.
  const [actionError, setActionError] = useState("");
  const load = useCallback(() => {
    setFailure(null);
    void apiJson(`/api/finance/supplier-invoices/${encodeURIComponent(id)}`)
      .then((next) => { setData(next); setError(""); })
      .catch((reason) => {
        setError(message(reason, language, t("finance.loadFailed")));
        setFailure(billReadFailure(reason));
      });
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useDetailCrumb(data?.invoiceNumber);
  // Opened from the payables list: the payable and its payments are what the
  // reader came for, so the page starts there, once.
  const scrolledToPayable = useRef(false);
  useEffect(() => {
    if (!fromPayables || !data?.payable || scrolledToPayable.current) return;
    scrolledToPayable.current = true;
    requestAnimationFrame(() => document.getElementById("supplier-invoice-payable")?.scrollIntoView({ block: "start" }));
  }, [data, fromPayables]);
  // The page stays at the match card after a difference is approved; when
  // the last one is, a toast says so and leads back up to Approve. It reads
  // the reloaded invoice, so a follow-up that failed says nothing.
  const reviewWasOpen = useRef<boolean | null>(null);
  useEffect(() => {
    if (!data) return;
    const reviewed: Array<{ status: string }> = data.match?.exceptions || [];
    const open = reviewed.some((entry) => entry.status === "open" || entry.status === "rejected");
    if (reviewWasOpen.current && !open && reviewed.length > 0 && data.status === "exception") {
      toast.success(say("Differences approved. Next: approve the invoice", "差异已批准，下一步：批准发票"), {
        action: { label: say("Go to Approve", "前往批准"), onClick: () => goToApprove() },
        duration: 10000,
      });
    }
    reviewWasOpen.current = open;
  }, [data]);
  if (failure && !data) {
    const testId = { notFound: "supplier-invoice-not-found", unauthenticated: "supplier-invoice-unauthenticated", forbidden: "supplier-invoice-forbidden", error: "supplier-invoice-read-error" }[failure];
    const text = { notFound: t("finance.billNotFound"), unauthenticated: t("finance.billSignedOut"), forbidden: t("finance.billForbidden"), error: t("finance.billReadError") }[failure];
    return (
      <div className="space-y-3">
      <BackToListLink list="bills" />
      <Card className="py-16 text-center" data-testid={testId}>
        <div className="text-sm font-semibold" style={{ color: A.label }}>{text}</div>
        <div className="mt-2 text-xs" style={{ color: A.sub }}>{id}</div>
        {/* Invoice numbers repeat between suppliers, so a typed number may not open one (design audit L1-24). */}
        {failure === "notFound" && <>
          <p className="mx-auto mt-3 max-w-md text-xs text-slate-500" data-testid="supplier-invoice-not-found-hint">{t("finance.billNotFoundHint")}</p>
          <Link to="/app/procurement/bills" className="mt-2 inline-block text-sm font-semibold text-blue-600 hover:underline">{t("finance.billListLink")}</Link>
        </>}
        {failure === "error" && <RetryButton onClick={load} label={t("finance.retry")} />}
      </Card>
      </div>
    );
  }
  if (!data) return <LoadingRecord back={<BackToListLink list="bills" />} />;
  const base = `/api/finance/supplier-invoices/${encodeURIComponent(data.id)}`;
  const actions: string[] = Array.isArray(data.availableActions) ? data.availableActions : [];
  const version = { expectedVersion: data.version };
  const exceptions: Array<{ status: string }> = data.match?.exceptions || [];
  const payable = data.payable;
  const payableActions: string[] = Array.isArray(payable?.availableActions) ? payable.availableActions : [];
  // An invoice in exception differs from its PO or receipt: the reason is shown
  // first and Approve, which accepts the difference, is not the main button.
  // With the match readable, that is while a difference is open or rejected;
  // once every difference is approved, approving the invoice is the next step.
  // Without the match to read, the invoice's match status says whether every
  // difference was approved.
  const inException = data.match
    ? exceptions.some((entry) => entry.status === "open" || entry.status === "rejected")
    : data.status === "exception" && data.matchStatus !== "variance_approved";
  // Still "exception" on record, with every difference approved: the next
  // step is approving the invoice, and the header says so instead of
  // "Exception" (the stored status does not change).
  const readyToApprove = data.status === "exception" && !inException && (data.match ? exceptions.length > 0 : data.matchStatus === "variance_approved");
  // Once approved, where the payment stands (To pay, Partly paid, Paid): the
  // server's paymentStatus, else read from the payable shown below.
  const paymentStatus = data.paymentStatus ?? (payable && ["settled", "partially_settled"].includes(payable.status) ? payable.status : null);
  const shownStatus = shownBillStatus({ ...data, paymentStatus });
  // Past its due day and not paid in full, by the list's rule, so that an
  // invoice the list calls overdue is overdue here too.
  const pastDue = !fullyCredited(payable) && (shownStatus === "to_pay" || shownStatus === "partially_settled") && isPastDue(data.dueDate, workspaceToday);
  const headerStatus = fullyCredited(payable) ? "credited" : pastDueReads(shownStatus, pastDue);
  const payableStatus = !payable || fullyCredited(payable) ? "credited" : pastDueReads(shownPayableStatus(payable.status), pastDue);
  // Without tax there is no column of zeros.
  const taxed = (data.lines || []).some((line: any) => Number(line.enteredTaxAmount || 0) !== 0);
  // When the invoice has no step of its own left, the payable's is the next one.
  const invoiceSteps = actions.filter((action) => !["link_receipt", "revise", "dismiss_duplicate", "reverse_approval"].includes(action)).length;
  const canPay = payableActions.includes("record_payment");
  const mayCredit = mayCreateCredit && Boolean(payable) && !["cancelled", "settled"].includes(payable.status);
  const nextOnPayable = payableActions.includes("release")
      ? say("Next: release the hold, then record the payment", "下一步：解除暂停后登记付款")
      : payableActions.length
        ? say("Next: see the payable below", "下一步：查看下方应付款")
        : "";
  const matched = Boolean(data.match && matchClear(data.match));
  // The differences stand above the lines until the invoice is approved: they
  // are what is left to do. After that they are a record, below the lines.
  const matchCard = data.match && !matchClear(data.match) ? <MatchCard invoice={data} onDone={load} /> : null;
  const matchFirst = data.status === "exception";
  const hasButton = actions.some((action) => ["submit", "match", "approve"].includes(action)) || (!invoiceSteps && (canPay || Boolean(nextOnPayable)));
  const menu = (mayCredit || actions.includes("cancel") || actions.includes("reverse_approval")) && <RowMenu label={say("More", "更多")} testId="supplier-invoice-more">
        {mayCredit && <CreateInvoiceCredit kind="supplier" invoiceId={data.id} />}
      {/* Offered only while nothing has followed the approval (decision RV4). */}
      {actions.includes("reverse_approval") && <ReasonedStep
        previewUrl={`${base}/reverse-approval-preview`} runUrl={`${base}/reverse-approval`} version={version} testId="invoice-reverse-approval" tone="secondary"
        label={say("Reverse approval", "撤销审批")} reasonLabel={say("Why is the approval reversed?", "为什么撤销审批？")} keep={say("Keep approval", "保留审批")}
        title={say(`Reverse the approval of ${data.invoiceNumber}?`, `撤销 ${data.invoiceNumber} 的审批？`)}
        description={say("It will no longer be payable. It can then be approved again or cancelled.", "该发票不再待付款，之后可以重新批准或取消。")}
        done={say(`Approval of ${data.invoiceNumber} reversed`, `已撤销 ${data.invoiceNumber} 的审批`)}
        failed={["The approval could not be reversed. Try again.", "撤销审批失败，请重试。"]}
        onDone={load} onError={setActionError}
      />}
      {actions.includes("cancel") && <ReasonedStep
        previewUrl={`${base}/cancel-preview`} runUrl={`${base}/cancel`} version={version} testId="invoice-cancel" tone="danger"
        label={t("finance.action.cancel")} reasonLabel={t("finance.cancelReason")} keep={say("Keep invoice", "保留发票")}
        title={say(`Cancel ${data.invoiceNumber}?`, `取消 ${data.invoiceNumber}？`)}
        description={say("It will not be approved or paid. Its purchase order and receipt stay as they are.", "该发票将不会被批准或付款，其采购订单和收货单保持不变。")}
        done={say(`Cancelled ${data.invoiceNumber}`, `已取消 ${data.invoiceNumber}`)}
        failed={["The supplier invoice could not be cancelled. Try again.", "采购发票取消失败，请重试。"]}
        onDone={load} onError={setActionError}
      />}
      </RowMenu>;
  const matchLink = (text: string) => <BusinessEntityLink entityType="three_way_match" entityId={`MATCH-${data.id}`}>{text}</BusinessEntityLink>;
  return (
    <div className="space-y-4" data-testid="supplier-invoice-detail">
      {fromPayables
        ? <Link to={returnTo} data-testid="back-to-payables" className={backLinkClass}><ArrowLeft size={13} />{say("Back to payables", "返回应付款")}</Link>
        : <BackToListLink list="bills" />}
      {error && <Notice>{error}</Notice>}
      <Card className="fc-record-head p-5">
        <div>
          <div className="min-w-0">
            {/* The status beside the number, as on every detail page (design audit U-17). */}
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="fc-page-title" style={{ color: A.label }}>{data.invoiceNumber}</h1>
              <span data-testid="supplier-invoice-status">
                {readyToApprove
                  ? <ToneChip label={say("Variance approved, ready to approve", "差异已批准，待批准")} tone="warning" testId="supplier-invoice-ready-to-approve" />
                  : <StatusChip status={headerStatus} />}
              </span>
              {/* With no step of its own, the dots end the number's line. */}
              {!hasButton && menu && <span className="ml-auto">{menu}</span>}
            </div>
            <p className="mt-1 text-xs" style={{ color: A.sub }} data-testid="supplier-invoice-sources">
              {data.supplierName || "—"}
              {" · "}{t("finance.purchaseOrder")} {data.relatedPoId ? <BusinessEntityLink entityType="purchase_order" entityId={data.relatedPoId} number={data.relatedPoNumber || data.poNumber} /> : "—"}
              {" · "}{t("finance.receipt")} {data.relatedGrnId ? <BusinessEntityLink entityType="receiving_doc" entityId={data.relatedGrnId}>{data.relatedGrnNumber || data.relatedGrnId}</BusinessEntityLink> : data.awaitingReceipt ? <span className="font-medium text-amber-700">{t("finance.awaitingReceipt")}</span> : "—"}
              {data.relatedPoId && !matched && !matchCard && <>{" · "}{matchLink(t("finance.threeWayMatch"))}</>}
            </p>
            {(readyToApprove || data.status === "matched") && !actions.includes("approve") && <WaitingForApproval type="supplier_invoice" id={data.id} refreshKey={data.version} />}
          </div>
        </div>
        <div className="fc-record-actions mt-3 flex flex-wrap items-center gap-2 empty:hidden" data-testid="supplier-invoice-actions" id="supplier-invoice-actions">
          {actions.includes("submit") && <TwoStepAction label={t("finance.action.submit")} testId="invoice-submit" oneStep previewUrl={`${base}/submit-preview`} runUrl={`${base}/submit`} payload={() => version} onDone={load} />}
          {/* An invoice the match held is matched again, e.g. after a late receipt (design audit L2-04). */}
          {actions.includes("match") && <TwoStepAction label={data.status === "exception" ? say("Match again", "重新匹配") : t("finance.action.match")} testId="invoice-match" oneStep previewUrl={`${base}/match-preview`} runUrl={`${base}/match`} payload={() => version} onDone={load} />}
          {actions.includes("approve") && <TwoStepAction label={t("finance.action.approve")} testId="invoice-approve" tone={inException ? "secondary" : "primary"} oneStep previewUrl={`${base}/approve-preview`} runUrl={`${base}/approve`} payload={() => version} issueText={duplicateIssueText(t)} issueDetail={(issue) => <DuplicateApprovalDetail issue={issue} />} onDone={() => { toast.success(say(`Approved ${data.invoiceNumber}`, `已批准 ${data.invoiceNumber}`)); load(); }} />}
          {!invoiceSteps && (canPay
            ? <button type="button" className={listButtonClass.primary} onClick={(event) => { setPaying(true); scrollToCard("supplier-invoice-payable")(event); }} data-testid="supplier-invoice-pay">{t("finance.action.record_payment")}</button>
            : nextOnPayable
            ? <a href="#supplier-invoice-payable" onClick={scrollToCard("supplier-invoice-payable")} className={`self-center text-sm font-semibold text-blue-600 hover:underline ${phoneTapClass}`} data-testid="supplier-invoice-next">{nextOnPayable}</a>
            : null)}
          {hasButton && menu}
        </div>
        {actionError && <div className="mt-3"><Notice>{actionError}</Notice></div>}
        {/* The facts as the PO and request overviews show them: a grey label over a semibold value. */}
        <dl className={`mt-4 grid grid-cols-2 gap-x-4 gap-y-3 ${matched ? "sm:grid-cols-4" : "sm:grid-cols-3"}`} data-testid="supplier-invoice-facts">
          <div><dt className={FACT_LABEL} style={{ color: A.gray2 }}>{say("Total", "合计")}</dt><dd className={`${FACT_VALUE} tabular-nums`} style={{ color: A.label }} data-testid="supplier-invoice-total-fact">{money(data.totalAmount, data.currency, locale)}</dd></div>
          <div><dt className={FACT_LABEL} style={{ color: A.gray2 }}>{t("finance.invoiceDate")}</dt><dd className={`${FACT_VALUE} tabular-nums`} style={{ color: A.label }} data-testid="supplier-invoice-date">{formatCalendarDay(data.invoiceDate, locale)}</dd></div>
          <div><dt className={FACT_LABEL} style={{ color: A.gray2 }}>{t("finance.dueDate")}</dt><dd className={`${FACT_VALUE} tabular-nums`} style={{ color: A.label }} data-testid="supplier-invoice-due-date">{formatCalendarDay(data.dueDate, locale)}</dd>{pastDue && <dd><DaysLate dueDate={data.dueDate} today={workspaceToday} testId="supplier-invoice-days-late" /></dd>}</div>
          {matched && <div data-testid="supplier-invoice-match"><dt className={FACT_LABEL} style={{ color: A.gray2 }}>{t("finance.threeWayMatch")}</dt><dd className={FACT_VALUE}>{data.relatedPoId ? matchLink(say("Matched", "已匹配")) : say("Matched", "已匹配")}</dd></div>}
        </dl>
        {/* Without the match to read, the recorded difference in one line. */}
        {inException && !data.match && <p className="mt-3 text-[13px]" style={{ color: A.sub }} data-testid="supplier-invoice-variance-reason">{Number(data.varianceAmount) ? say(`Differs from the purchase order or receipt by ${money(data.varianceAmount, data.currency, locale)}.`, `与采购订单或收货相差 ${money(data.varianceAmount, data.currency, locale)}。`) : say("Differs from the purchase order or receipt.", "与采购订单或收货不一致。")}</p>}
        {data.awaitingReceipt && (
          <div className="mt-4 space-y-2" data-testid="supplier-invoice-awaiting-receipt">
            <Notice>{t("finance.awaitingReceiptNote")}</Notice>
            {actions.includes("link_receipt") && <LinkReceipt invoice={data} onDone={load} />}
          </div>
        )}
      </Card>

      {data.duplicateChecks && !duplicatesClear(data.duplicateChecks) && <DuplicateChecks invoice={data} checks={data.duplicateChecks} canDismiss={actions.includes("dismiss_duplicate")} onDone={load} />}

      {matchFirst && matchCard}

      <Card className="overflow-hidden">
        <h2 className="sr-only">{t("finance.lines")}</h2>
        {/* Phones show each line as a card (listTableCardsRef): the item first. */}
        <div className="overflow-x-auto" ref={listTableCardsRef}>
          <table className={`w-full min-w-[600px] ${tableBodyTextClass}`} data-testid="supplier-invoice-lines-table">
            <thead><tr className="text-left" style={{ ...listHeadRowStyle, color: A.gray1 }}><th className={thClass} data-card-title="">{say("Item", "物料")}</th><th className={thRightClass}>{t("finance.quantity")}</th><th className={thRightClass}>{t("finance.unitPrice")}</th>{taxed && <th className={thRightClass}>{t("finance.tax")}</th>}<th className={thRightClass}>{t("finance.amount")}</th></tr></thead>
            <tbody>
              {(data.lines || []).map((line: any, index: number) => {
                const quantity = Number.isFinite(Number(line.quantity)) && line.quantity !== null && line.quantity !== "" ? Number(line.quantity) : null;
                // What the match expected stands under the figure that differs from it.
                const expected = (type: string) => {
                  const raw = expectedOnLine(data.match, line.id, type);
                  if (raw === null) return null;
                  return <div className="mt-0.5 text-[11px] font-normal leading-4" style={{ color: A.sub }} data-testid={`invoice-line-expected-${type}`}>{say("Expected", "应为")} {type === "price" ? money(raw, data.currency, locale) : formatNumber(raw)}</div>;
                };
                return (
                  <tr key={line.id} style={listRowStyle(index, (data.lines || []).length)}>
                    <td className={tdClass}><ItemCell sku={line.sku} name={line.itemName} /></td>
                    <td className={tdNumericRightClass}>{quantity === null ? "—" : `${formatNumber(quantity)}${line.unit ? ` ${unitLabel(line.unit, language, quantity)}` : ""}`}{expected("quantity")}</td>
                    <td className={tdNumericRightClass}>{money(line.unitPrice, data.currency, locale)}{expected("price")}</td>
                    {taxed && <td className={tdNumericRightClass}>{money(line.enteredTaxAmount, data.currency, locale)}</td>}
                    <td className={`${tdNumericRightClass} font-semibold`}>{money(line.totalAmount, data.currency, locale)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {!matchFirst && matchCard}

      <FoldList data-testid="supplier-invoice-records">
      {payable && (
        <FoldShell className="scroll-mt-20 px-5 py-3.5" data-testid="supplier-invoice-payable" id="supplier-invoice-payable">
          <PaymentRecords
            kind="payable" obligation={payable} number={payable.obligationNumber || payable.id} open={paying} onOpenChange={setPaying} onDone={load}
            // Said here only when it is not what the header says already.
            status={payableStatus === headerStatus ? null : <span data-testid="supplier-invoice-payable-status"><StatusChip status={payableStatus} /></span>}
            // Cancelled when its approval was reversed: nothing to pay, only why.
            line={payable.status === "cancelled"
              ? <span data-testid="supplier-invoice-payable-cancelled">{payable.cancellationReason ? say(`Approval reversed: ${payable.cancellationReason}`, `已撤销审批：${payable.cancellationReason}`) : say("Nothing to pay.", "无需付款。")}</span>
              : undefined}
            // No export exists yet, so "Mark export ready" leads nowhere and stays hidden (design audit L2-15).
            steps={<>
              {payableActions.includes("hold") && !paying && <ReasonedStep
                previewUrl={`/api/finance/payables/${encodeURIComponent(payable.id)}/hold-preview`} runUrl={`/api/finance/payables/${encodeURIComponent(payable.id)}/hold`}
                version={{ expectedVersion: payable.version }} testId="payable-hold" tone="secondary" reasonOptional
                label={t("finance.action.hold")} reasonLabel={t("finance.reason")} keep={say("Do not hold", "不暂停")}
                title={say(`Hold the payment of ${data.invoiceNumber}?`, `暂停 ${data.invoiceNumber} 的付款？`)}
                description={say("No payment can be recorded until it is released.", "解除暂停前不能登记付款。")}
                done={say(`Payment of ${data.invoiceNumber} on hold`, `已暂停 ${data.invoiceNumber} 的付款`)}
                failed={["The payment could not be put on hold. Try again.", "暂停付款失败，请重试。"]}
                onDone={load}
              />}
              {/* Releasing the hold leads to the payment. */}
              {payableActions.includes("release") && <ReasonedStep
                previewUrl={`/api/finance/payables/${encodeURIComponent(payable.id)}/release-preview`} runUrl={`/api/finance/payables/${encodeURIComponent(payable.id)}/release`}
                version={{ expectedVersion: payable.version }} testId="payable-release" tone="primary" reasonOptional
                label={t("finance.action.release")} reasonLabel={t("finance.reason")} keep={say("Keep the hold", "继续暂停")}
                title={say(`Release ${data.invoiceNumber} for payment?`, `解除 ${data.invoiceNumber} 的付款暂停？`)}
                description={say("Its payment can then be recorded.", "之后可以登记付款。")}
                done={say(`${data.invoiceNumber} released`, `已解除 ${data.invoiceNumber} 的暂停`)}
                failed={["The hold could not be released. Try again.", "解除暂停失败，请重试。"]}
                onDone={load}
              />}
            </>}
          />
          {payable.notReceivedAmount !== null && payable.notReceivedAmount !== undefined && Number(payable.notReceivedAmount) > 0 && (
            <p className="mt-2 text-xs text-slate-600" data-testid="supplier-invoice-payable-not-received">{say(`Covers what was received: ${money(payable.notReceivedAmount, payable.currency, locale)} invoiced for goods not received is not payable.`, `按已收数量生成：发票中未收到货物的 ${money(payable.notReceivedAmount, payable.currency, locale)} 不付款。`)}</p>
          )}
        </FoldShell>
      )}
      <InvoiceCredits kind="supplier" invoiceId={data.id} credits={data.supplierCreditMemos || []} />
      </FoldList>
    </div>
  );
}
