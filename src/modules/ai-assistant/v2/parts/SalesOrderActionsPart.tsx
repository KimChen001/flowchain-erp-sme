import { lazy } from "react";
import { LazyCardFrame } from "./LazyCardFrame";
import type { Navigate } from "./partKit";
import type { SalesOrderActionsProps } from "./types";

const SalesOrderActionsCard = lazy(() => import("./SalesOrderActionsCard"));

// The sales order card (offer_record_actions on a sales order): the steps that
// bring one order to its customer, as on the order's page, in the chat.
export function SalesOrderActionsPart({ props, onNavigate }: { props: SalesOrderActionsProps; onNavigate?: Navigate }) {
  // Several orders asked for together: one card each, one below the other.
  return (
    <div className="space-y-3">
      {[props.ref, ...(props.more || []).map((entry) => entry.ref)].map((ref) => (
        <LazyCardFrame key={ref.id} testId="ai-v2-sales-order-actions" title="ai.v2.sales.title" record={ref} onNavigate={onNavigate}>
          <SalesOrderActionsCard orderRef={ref} onNavigate={onNavigate} />
        </LazyCardFrame>
      ))}
    </div>
  );
}
