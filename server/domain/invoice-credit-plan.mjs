import { CREDIT_SIDES } from "./credit-sides.mjs";
import { financeFixed as fixed, financeTimes as times, financeUnits as units } from "./operational-finance-policy.mjs";
import { CREDIT_HOLDING_STATUSES, CREDIT_REASONS, lineCreditRest } from "./return-credit-rules.mjs";

// A credit given without a return (order changes and reverse flows design
// 4.4, decision RV2): for a price error, a discount, goods billed and never
// received, a duplicate or cancelled invoice. It starts from the invoice, says
// why, and is at most what the invoice has left after its earlier credits.

const ZERO = 0n;
export const CREDIT_NOTE_LIMIT = 500;
const text = (value) => String(value ?? "").trim();
const least = (left, right) => (left < right ? left : right);
const issue = (code, message, status = 409, details) => ({ code, message, status, ...(details ? { details } : {}) });

// The payable or receivable of the invoice, while it stands: it opens when
// the invoice is approved (supplier) or issued (customer), and is cancelled
// when that approval is reversed. Before it there is no need for a credit: the
// invoice itself is still corrected or cancelled.
export const standingObligation = (row) => (row && row.status !== "cancelled" ? row : null);

// Every line of an invoice (read with its lines and its obligation) with what
// is left to credit on it. Goods the payable left out, because the invoice was
// approved at the received quantity, are not credited a second time.
export async function invoiceCreditLines({ prisma, tenantId, kind, invoice }) {
  const side = CREDIT_SIDES[kind];
  const credits = await prisma[side.creditLineModel].findMany({
    where: {
      [side.invoiceLineId]: { in: invoice.lines.map((line) => line.id) },
      [side.creditRelation]: { tenantId, status: { in: [...CREDIT_HOLDING_STATUSES] } },
    },
    select: { [side.invoiceLineId]: true, quantity: true, lineAmount: true, enteredTaxAmount: true },
  });
  const basis = standingObligation(invoice[side.obligation])?.metadata?.receivedQuantityBasis?.lines || [];
  return invoice.lines.map((line) => {
    const notReceived = basis.find((row) => row.supplierInvoiceLineId === line.id);
    const quantity = units(notReceived?.notReceivedQuantity ?? 0);
    const amount = times(quantity, units(line.unitPrice ?? 0));
    const leftOut = { quantity, amount, tax: notReceived ? units(notReceived.notReceivedAmount) - amount : ZERO };
    return { line, leftOut, rest: lineCreditRest(line, credits.filter((row) => row[side.invoiceLineId] === line.id), units, leftOut) };
  });
}

// The plan as a preview shows it. Some roles may credit goods without seeing
// what they cost.
const MONEY = new Set(["unitPrice", "lineAmount", "subtotalAmount", "enteredTaxAmount", "totalAmount"]);
export function creditPlanView(plan, amountsVisible) {
  if (amountsVisible) return plan;
  const hidden = (row) => row && Object.fromEntries(Object.entries(row).map(([key, value]) => [key, MONEY.has(key) ? null : value]));
  return {
    ...plan,
    lines: (plan.lines || []).map(hidden),
    ...(plan.creditMemo ? { creditMemo: hidden(plan.creditMemo) } : {}),
    ...(plan.creditNote ? { creditNote: hidden(plan.creditNote) } : {}),
  };
}

const parsed = (value) => {
  try {
    return units(value);
  } catch {
    return null;
  }
};

// The lines of the credit, by what the reason takes off. Amounts are before
// tax; the tax is the invoice's in proportion unless the credit note says
// otherwise, and never more than the line has left.
function amountLine(row, { rest }, label, blockingIssues) {
  const amount = parsed(row.amount);
  if (amount === null || amount <= ZERO) return void blockingIssues.push(issue("FINANCE_DECIMAL_INVALID", `${label} amount must be positive, with at most four decimals.`, 422));
  if (amount > rest.amount) return void blockingIssues.push(issue("CREDIT_AMOUNT_EXCEEDED", `${label}: the amount is more than the line has left to credit.`));
  const tax = text(row.taxSource) === "original_invoice" ? rest.taxOn(amount) : parsed(row.enteredTaxAmount || "0");
  if (tax === null || tax < ZERO) return void blockingIssues.push(issue("FINANCE_DECIMAL_INVALID", `${label} tax cannot be negative and has at most four decimals.`, 422));
  if (tax > rest.tax) return void blockingIssues.push(issue("CREDIT_TAX_EXCEEDED", `${label}: the tax is more than the line has left to credit.`));
  return { quantity: ZERO, unitPrice: ZERO, amount, tax };
}

function quantityLine(row, { rest }, label, blockingIssues) {
  const quantity = parsed(row.quantity);
  if (quantity === null || quantity <= ZERO) return void blockingIssues.push(issue("FINANCE_DECIMAL_INVALID", `${label} quantity must be positive, with at most four decimals.`, 422));
  if (quantity > rest.quantity) return void blockingIssues.push(issue("CREDIT_QUANTITY_EXCEEDED", `${label}: at most ${fixed(rest.quantity)} is left to credit.`, 409, { leftQuantity: fixed(rest.quantity) }));
  const amount = least(times(quantity, rest.unitPrice), rest.amount);
  return { quantity, unitPrice: rest.unitPrice, amount, tax: least(rest.taxFor(quantity, amount), rest.tax) };
}

export async function buildInvoiceCreditPlan({ prisma, tenantId, kind, input = {} }) {
  const side = CREDIT_SIDES[kind];
  const supplier = kind === "supplier";
  const reasonCode = text(input.reasonCode);
  const reasonNote = text(input.reasonNote);
  const takes = CREDIT_REASONS[kind][reasonCode];
  const blockingIssues = [];
  const refuse = (...args) => blockingIssues.push(issue(...args));
  const plan = (additions = {}) => ({
    operation: supplier ? "supplier_credit_memo" : "customer_credit_note",
    allowed: blockingIssues.length === 0,
    blockingIssues,
    warnings: [],
    inventoryMutation: false,
    paymentExecution: false,
    refundExecution: false,
    ledgerMutation: false,
    fxConverted: false,
    lines: [],
    ...additions,
  });
  if (!takes) refuse("CREDIT_REASON_INVALID", "Choose why this credit is given.", 422);
  if (text(input.returnPostingId)) refuse("CREDIT_REASON_WITH_RETURN", "A credit is based on a return or given for a reason, not both.", 422);
  if (reasonNote.length > CREDIT_NOTE_LIMIT) refuse("CREDIT_REASON_NOTE_TOO_LONG", `The note can have at most ${CREDIT_NOTE_LIMIT} characters.`, 422);
  const invoice = await prisma[side.invoiceModel].findFirst({
    where: { id: text(input[side.invoiceId]), tenantId },
    include: { lines: { orderBy: { lineNumber: "asc" } }, [side.obligation]: { select: { status: true, metadata: true } } },
  });
  if (!invoice) refuse(supplier ? "SUPPLIER_INVOICE_NOT_FOUND" : "CUSTOMER_INVOICE_NOT_FOUND", "This invoice was not found.", 404);
  else if (!standingObligation(invoice[side.obligation]))
    refuse("CREDIT_INVOICE_NOT_OPEN", supplier
      ? "Only an approved supplier invoice is credited without a return. Correct or cancel this invoice instead."
      : "Only an issued customer invoice is credited without a return. Cancel this invoice instead.", 409, { invoiceStatus: invoice.status });
  else if (invoice.currency !== text(input.currency).toUpperCase())
    refuse("FINANCE_CURRENCY_MISMATCH", "The credit must be in the invoice's currency; no FX conversion is available.");
  if (blockingIssues.length) return plan();

  const open = await invoiceCreditLines({ prisma, tenantId, kind, invoice });
  const byId = new Map(open.map((entry) => [entry.line.id, entry]));
  const chosen = [];
  if (takes === "whole") {
    // Everything the invoice has left. A draft still open would keep a part of
    // it, and the invoice would not be fully credited after all.
    const drafts = await prisma[side.creditModel].findMany({
      where: { tenantId, [side.invoiceId]: invoice.id, status: "draft" },
      select: { [side.number]: true },
      orderBy: { [side.number]: "asc" },
    });
    if (drafts.length)
      refuse("CREDIT_DRAFT_OPEN", `Credit note ${drafts.map((row) => row[side.number]).join(", ")} on this invoice is still a draft. Approve or cancel it first.`, 409, { credits: drafts.map((row) => row[side.number]) });
    for (const { line, rest } of open)
      if (rest.quantity > ZERO || rest.amount > ZERO || rest.tax > ZERO)
        chosen.push({ line, quantity: rest.quantity, unitPrice: rest.unitPrice, amount: rest.amount, tax: rest.tax });
  } else {
    const requested = Array.isArray(input.lines) ? input.lines : [];
    const seen = new Set();
    requested.forEach((row, index) => {
      const id = text(row[side.invoiceLineId]);
      const entry = byId.get(id);
      const label = entry ? `${entry.line.sku}` : `Line ${index + 1}`;
      if (!entry || seen.has(id)) return void refuse("CREDIT_LINE_INVALID", entry ? `${label} is on this credit twice.` : `${label} is not a line of this invoice.`, 422);
      seen.add(id);
      const line = (takes === "amount" ? amountLine : quantityLine)(row, entry, label, blockingIssues);
      if (line) chosen.push({ line: entry.line, ...line });
    });
  }
  const total = (key) => chosen.reduce((sum, line) => sum + line[key], ZERO);
  const subtotal = total("amount");
  const tax = total("tax");
  if (!blockingIssues.length && subtotal + tax <= ZERO)
    refuse(takes === "whole" ? "CREDIT_NOTHING_LEFT" : "CREDIT_LINES_REQUIRED", takes === "whole" ? "This invoice is already fully credited." : "Credit at least one line.", 422);
  if (reasonCode === "other" && !reasonNote) refuse("CREDIT_REASON_NOTE_REQUIRED", "Say what the credit is for.", 422);
  // The supplier's own number, unique per workspace; FlowChain gives the
  // number of a customer credit note when it is saved.
  const number = text(input[side.number]);
  if (supplier && number && (await prisma.supplierCreditMemo.findUnique({ where: { tenantId_creditMemoNumber: { tenantId, creditMemoNumber: number } }, select: { id: true } })))
    refuse("SUPPLIER_CREDIT_MEMO_NUMBER_DUPLICATE", `Credit memo number ${number} is already recorded in this workspace.`, 409, { creditMemoNumber: number });
  return plan({
    invoice: supplier
      ? { id: invoice.id, supplierId: invoice.supplierId, supplierName: invoice.supplierName, currency: invoice.currency }
      : { id: invoice.id, customerId: invoice.customerId, customerName: invoice.customerNameSnapshot, currency: invoice.currency },
    returnPosting: null,
    reasonCode,
    reasonNote: reasonNote || null,
    [supplier ? "creditMemo" : "creditNote"]: {
      [side.number]: number,
      currency: invoice.currency,
      subtotalAmount: fixed(subtotal),
      enteredTaxAmount: fixed(tax),
      totalAmount: fixed(subtotal + tax),
    },
    lines: chosen.map(({ line, quantity, unitPrice, amount, tax: lineTax }) => ({
      [side.invoiceLineId]: line.id,
      returnPostingLineId: null,
      quantity: fixed(quantity),
      unitPrice: fixed(unitPrice),
      lineAmount: fixed(amount),
      enteredTaxAmount: fixed(lineTax),
      totalAmount: fixed(amount + lineTax),
      // Quantity at the invoiced price, or an amount taken off the line.
      pricingSource: quantity > ZERO && times(quantity, unitPrice) === amount ? "original_invoice" : "amount",
    })),
    factsToCreate: {
      [supplier ? "supplierCreditMemos" : "customerCreditNotes"]: 1,
      [supplier ? "supplierCreditMemoLines" : "customerCreditNoteLines"]: chosen.length,
      refunds: 0,
      payments: 0,
      journalEntries: 0,
    },
  });
}
