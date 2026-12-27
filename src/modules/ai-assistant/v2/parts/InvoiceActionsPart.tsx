import { lazy } from "react";
import { LazyCardFrame } from "./LazyCardFrame";
import type { Navigate } from "./partKit";
import type { InvoiceActionsProps } from "./types";

const InvoiceActionsCard = lazy(() => import("./InvoiceActionsCard"));
const CustomerInvoiceActionsCard = lazy(() => import("./CustomerInvoiceActionsCard"));

// The invoice card (offer_record_actions on a supplier or customer invoice):
// the steps of the invoice's own page, one invoice, in the chat; a supplier
// invoice's differences are reviewed there too.
export function InvoiceActionsPart({ props, onNavigate }: { props: InvoiceActionsProps; onNavigate?: Navigate }) {
  const customer = props.ref.type === "customer_invoice";
  return (
    <LazyCardFrame testId="ai-v2-invoice-actions" title={customer ? "ai.v2.customerInvoice.title" : "ai.v2.invoice.title"} record={props.ref} onNavigate={onNavigate}>
      {customer ? <CustomerInvoiceActionsCard invoiceRef={props.ref} onNavigate={onNavigate} /> : <InvoiceActionsCard invoiceRef={props.ref} onNavigate={onNavigate} />}
    </LazyCardFrame>
  );
}
