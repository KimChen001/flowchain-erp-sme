// Rules shared by supplier credit memos and customer credit notes: those a
// posted return carries (operational-finance-policy.mjs and
// operational-finance-o2c-policy.mjs), those given for a reason without one
// (invoice-credit-plan.mjs), and the reversal of the return.

// A credit that still counts: a draft, which may yet be approved, and an
// approved one. A cancelled draft counts for nothing, so cancelling a wrong
// draft gives its quantity back to the return and the bill or invoice.
export const CREDIT_HOLDING_STATUSES = Object.freeze(["draft", "approved"]);

// Why an invoice is credited without a return (decision RV2), and what such a
// credit takes off: an amount per line, a quantity at the invoiced price, or
// everything still left on the invoice.
export const CREDIT_REASONS = Object.freeze({
  supplier: Object.freeze({ price_error: "amount", not_received: "quantity", duplicate: "whole", discount: "amount", other: "amount" }),
  customer: Object.freeze({ price_error: "amount", goodwill: "amount", wrong_quantity: "quantity", cancel_invoice: "whole", other: "amount" }),
});

// Of those, the ones that take the goods off the invoice as well as the money:
// the goods may then be invoiced again, correctly this time. A lower price or
// a goodwill credit leaves the goods invoiced; so does a wrong quantity to a
// customer, whose shipment still says they were sent.
export const RELEASING_CREDIT_REASONS = Object.freeze({
  supplier: Object.freeze(["not_received", "duplicate"]),
  customer: Object.freeze(["cancel_invoice"]),
});

const ZERO = 0n;
const SCALE = 10_000n;
const text = (value) => String(value ?? "").trim();
const least = (left, right) => (left < right ? left : right);
const rest = (whole, taken) => (whole > taken ? whole - taken : ZERO);

// Quantities already credited, from credit lines read with their quantity,
// summed two ways: per bill or invoice line (across every return), and per
// return line (across every bill or invoice that billed the same goods). A
// receipt or shipment line can be billed in parts, so only the second sum
// keeps one return from being credited once on each part.
export function creditedQuantities(rows, invoiceLineField, toUnits) {
  const byInvoiceLine = new Map();
  const byReturnLine = new Map();
  for (const row of rows) {
    const quantity = toUnits(row.quantity);
    const invoiceLineId = row[invoiceLineField];
    byInvoiceLine.set(invoiceLineId, (byInvoiceLine.get(invoiceLineId) || 0n) + quantity);
    // A credit without a return takes nothing from one.
    if (row.returnPostingLineId) byReturnLine.set(row.returnPostingLineId, (byReturnLine.get(row.returnPostingLineId) || 0n) + quantity);
  }
  return { byInvoiceLine, byReturnLine };
}

// The tax a credit line may carry: the original line's tax in proportion to
// the quantity credited, rounded half up to four decimals. All values are
// fixed-point units (four decimals).
export function proportionalTaxCap(originalTaxUnits, creditedQuantityUnits, invoicedQuantityUnits) {
  if (invoicedQuantityUnits <= 0n || originalTaxUnits <= 0n || creditedQuantityUnits <= 0n) return 0n;
  const product = originalTaxUnits * creditedQuantityUnits;
  return (product * 2n + invoicedQuantityUnits) / (invoicedQuantityUnits * 2n);
}

// What is left to credit on one invoice line after its draft and approved
// credits, with or without a return. `leftOut` is what the payable never
// included (accepted at the received quantity). All values are fixed-point
// units (four decimals).
//
// After a credit of an amount (a price error, a discount) the goods are worth
// less than their invoiced price, so goods credited later are credited at
// what is left per unit. Otherwise the correction and the return together
// would give back more than was invoiced.
export function lineCreditRest(line, credits, toUnits, leftOut = {}) {
  const value = (entry) => toUnits(entry ?? 0);
  const invoiced = { quantity: value(line.quantity), amount: value(line.lineAmount ?? line.amount), tax: value(line.enteredTaxAmount) };
  const taken = { quantity: leftOut.quantity || ZERO, amount: leftOut.amount || ZERO, tax: leftOut.tax || ZERO };
  let lowered = false;
  for (const credit of credits) {
    taken.quantity += value(credit.quantity);
    taken.amount += value(credit.lineAmount);
    taken.tax += value(credit.enteredTaxAmount);
    if (value(credit.quantity) === ZERO && value(credit.lineAmount) > ZERO) lowered = true;
  }
  const quantity = rest(invoiced.quantity, taken.quantity);
  const amount = rest(invoiced.amount, taken.amount);
  const tax = rest(invoiced.tax, taken.tax);
  const price = value(line.unitPrice);
  // The line's tax in proportion to the amount before tax.
  const taxOn = (part) => least(tax, proportionalTaxCap(invoiced.tax, part, invoiced.amount));
  return {
    quantity,
    amount,
    tax,
    unitPrice: !lowered ? price : quantity > ZERO ? least(price, (amount * SCALE) / quantity) : ZERO,
    taxOn,
    taxFor: (part, partAmount) => (lowered ? taxOn(partAmount) : proportionalTaxCap(invoiced.tax, part, invoiced.quantity)),
  };
}

// Reversing a return would take back the goods a credit is based on. While a
// draft or approved credit names the return, the reversal is refused: a draft
// is cancelled first, an approved credit keeps the return in place.
export async function returnPostingCreditIssues({ prisma, tenantId, postingId, postingType }) {
  const customer = postingType === "customer_return_receipt";
  const where = {
    tenantId,
    returnPostingId: text(postingId),
    status: { in: [...CREDIT_HOLDING_STATUSES] },
  };
  const credits = customer
    ? (await prisma.customerCreditNote.findMany({ where, select: { creditNoteNumber: true, status: true } }))
        .map((row) => ({ number: row.creditNoteNumber, status: row.status }))
    : (await prisma.supplierCreditMemo.findMany({ where, select: { creditMemoNumber: true, status: true } }))
        .map((row) => ({ number: row.creditMemoNumber, status: row.status }));
  if (!credits.length) return [];
  const kind = customer ? "credit note" : "credit memo";
  const numbers = (status) => credits.filter((row) => row.status === status).map((row) => row.number).join(", ");
  const approved = numbers("approved");
  return [
    {
      code: "RETURN_REVERSAL_BLOCKED_BY_CREDIT",
      message: approved
        ? `Approved ${kind} ${approved} is based on this return, so the return cannot be reversed.`
        : `Draft ${kind} ${numbers("draft")} is based on this return. Cancel the draft before reversing the return.`,
      status: 409,
      details: { credits },
    },
  ];
}
