import type { SupplierInvoice, SupplierInvoiceLine } from "../../types/scm";

const amountOf = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const cents = (value: number) => Math.round(value * 100) / 100;

// What one supplier invoice line differs from its purchase order line by: the
// difference recorded on the line, else its net amount less the invoiced
// quantity at the order's unit price, as the three-way match works it out
// (buildThreeWayMatchLines on the server). An invoice without a difference has
// none on its lines, whatever the order's price became later. null when a price
// is missing or hidden. Never the invoice's whole difference: put on each line,
// one invoice £1.42 over marks every line of its order.
export function invoiceLineVariance(invoice: Pick<SupplierInvoice, "varianceAmount">, line: Partial<SupplierInvoiceLine>, orderUnitPrice: number | null | undefined) {
  const recorded = amountOf(line.varianceAmount);
  if (recorded !== null) return recorded;
  if (amountOf(invoice.varianceAmount) === 0) return 0;
  const quantity = amountOf(line.quantity);
  const price = amountOf(orderUnitPrice);
  const unitPrice = amountOf(line.unitPrice);
  const amount = amountOf(line.lineSubtotal) ?? (quantity !== null && unitPrice !== null ? quantity * unitPrice : null);
  if (quantity === null || price === null || amount === null) return null;
  return cents(cents(amount) - cents(quantity * price)) || 0;
}
