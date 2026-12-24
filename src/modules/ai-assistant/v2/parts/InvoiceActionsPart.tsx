import { Suspense, lazy } from "react";
import { A } from "../../../../components/ui";
import { RefChip, cardStyle, usePartCopy, type Navigate } from "./partKit";
import type { InvoiceActionsProps } from "./types";

const InvoiceActionsCard = lazy(() => import("./InvoiceActionsCard"));

// The supplier invoice card (offer_record_actions on a supplier invoice): the
// review and the steps of the invoice's own page, one invoice, in the chat.
// Those are the finance screens' own controls, so the card loads on its own
// and, like Today's decision cards, reads in the interface language.
export function InvoiceActionsPart({ props, onNavigate }: { props: InvoiceActionsProps; onNavigate?: Navigate }) {
  const copy = usePartCopy();
  return (
    <section data-testid="ai-v2-invoice-actions" data-business-id={props.ref.id} lang={copy.language} className="space-y-2 rounded-xl p-3 text-[13px]" style={cardStyle}>
      <Suspense fallback={(
        <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.sub }}>
          <span className="text-[12px]">{copy.t("ai.v2.invoice.title")}</span>
          <RefChip value={props.ref} onNavigate={onNavigate} />
          <span role="status">{copy.t("common.loading")}</span>
        </p>
      )}>
        <InvoiceActionsCard invoiceRef={props.ref} onNavigate={onNavigate} />
      </Suspense>
    </section>
  );
}
