import { lazy } from "react";
import { LazyCardFrame } from "./LazyCardFrame";
import type { Navigate } from "./partKit";
import type { RfqActionsProps } from "./types";

const RfqActionsCard = lazy(() => import("./RfqActionsCard"));

// The RFQ card (offer_record_actions on an RFQ): open it, record quotes, choose
// one and order from it, as on the RFQ's own pages, in the chat.
export function RfqActionsPart({ props, onNavigate }: { props: RfqActionsProps; onNavigate?: Navigate }) {
  return (
    <LazyCardFrame testId="ai-v2-rfq-actions" title="ai.v2.rfq.title" record={props.ref} onNavigate={onNavigate}>
      <RfqActionsCard rfqRef={props.ref} steps={[...props.steps, ...props.later]} invitation={props.invitation} onNavigate={onNavigate} />
    </LazyCardFrame>
  );
}
