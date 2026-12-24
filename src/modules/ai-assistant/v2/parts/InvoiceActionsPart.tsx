import { lazy } from "react";
import { LazyCardFrame } from "./LazyCardFrame";
import type { Navigate } from "./partKit";
import type { InvoiceActionsProps } from "./types";

const InvoiceActionsCard = lazy(() => import("./InvoiceActionsCard"));

// The supplier invoice card (offer_record_actions on a supplier invoice): the
// review and the steps of the invoice's own page, one invoice, in the chat.
export function InvoiceActionsPart({ props, onNavigate }: { props: InvoiceActionsProps; onNavigate?: Navigate }) {
  return (
    <LazyCardFrame testId="ai-v2-invoice-actions" title="ai.v2.invoice.title" record={props.ref} onNavigate={onNavigate}>
      <InvoiceActionsCard invoiceRef={props.ref} onNavigate={onNavigate} />
    </LazyCardFrame>
  );
}
