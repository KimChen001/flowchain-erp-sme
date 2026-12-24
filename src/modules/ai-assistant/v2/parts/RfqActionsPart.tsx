import { lazy } from "react";
import { LazyCardFrame } from "./LazyCardFrame";
import type { Navigate } from "./partKit";
import type { RfqActionsProps } from "./types";

const RfqActionsCard = lazy(() => import("./RfqActionsCard"));

// The RFQ card once its quotes are in (offer_record_actions on an RFQ): choose
// a quote and order from it, as on the RFQ's comparison page, in the chat.
export function RfqActionsPart({ props, onNavigate }: { props: RfqActionsProps; onNavigate?: Navigate }) {
  return (
    <LazyCardFrame testId="ai-v2-rfq-actions" title="ai.v2.rfq.title" record={props.ref} onNavigate={onNavigate}>
      <RfqActionsCard rfqRef={props.ref} steps={props.steps} invitation={props.invitation} onNavigate={onNavigate} />
    </LazyCardFrame>
  );
}
