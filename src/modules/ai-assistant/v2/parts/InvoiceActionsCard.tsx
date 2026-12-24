import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { A } from "../../../../components/ui";
import { RetryButton, StatusChip as ToneChip } from "../../../../components/ui/listLayout";
import { apiJson } from "../../../../lib/api-client";
import { Notice, StatusChip, TwoStepAction, shownBillStatus } from "../../../finance/FinanceControls";
import { DismissDuplicate, DuplicateApprovalDetail, DuplicateOtherBill, MatchCard, duplicateFlagLabel, duplicateIssueText, type DuplicateFlag } from "../../../finance/SupplierInvoiceScreens";
import { RefChip, usePartCopy, type Navigate } from "./partKit";
import type { PartRef } from "./types";

type Invoice = {
  id: string;
  invoiceNumber: string;
  supplierName: string | null;
  totalAmount: string | null;
  currency: string | null;
  status: string;
  paymentStatus?: string | null;
  version: number;
  availableActions?: string[];
  match?: { exceptions?: Array<{ status: string }> } | null;
  duplicateChecks?: { flags: DuplicateFlag[] } | null;
};

// The invoice as its page reads it (GET /api/finance/supplier-invoices/:id),
// with the same review of each match difference and possible duplicate, and the
// same Submit, Match and Approve, which the server checks again. Approve asks once more before it
// runs. After each step the invoice is read again.
export default function InvoiceActionsCard({ invoiceRef, onNavigate, initial = null }: {
  invoiceRef: PartRef;
  onNavigate?: Navigate;
  // The invoice to start with (tests render the card so).
  initial?: Invoice | null;
}) {
  const copy = usePartCopy();
  const [invoice, setInvoice] = useState<Invoice | null>(initial);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  const base = `/api/finance/supplier-invoices/${encodeURIComponent(invoiceRef.id)}`;
  const load = useCallback(() => {
    setFailed(false);
    void apiJson<Invoice>(base).then((next) => { if (alive.current) setInvoice(next); }, () => { if (alive.current) setFailed(true); });
  }, [base]);
  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);

  const differences = invoice?.match?.exceptions || [];
  const undecided = differences.some((entry) => entry.status === "open" || entry.status === "rejected");
  const steps = invoice?.availableActions || [];
  // The possible duplicates approval waits for.
  const duplicates = steps.includes("dismiss_duplicate") ? (invoice?.duplicateChecks?.flags || []).filter((flag) => flag.status === "open") : [];
  const version = () => ({ expectedVersion: invoice?.version });
  const amount = invoice && invoice.totalAmount !== null && Number.isFinite(Number(invoice.totalAmount)) ? copy.money(Number(invoice.totalAmount), invoice.currency) : "";
  const step = (action: "submit" | "match") => steps.includes(action) && (
    <TwoStepAction label={action === "match" && invoice?.status === "exception" ? copy.t("ai.v2.invoice.matchAgain") : copy.t(`finance.action.${action}`)} testId={`ai-v2-invoice-${action}`} oneStep previewUrl={`${base}/${action}-preview`} runUrl={`${base}/${action}`} payload={version} onDone={load} />
  );
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.label }}>
        <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.invoice.title")}</span>
        <RefChip value={invoiceRef} onNavigate={onNavigate} />
        {invoice && (invoice.status === "exception" && differences.length > 0 && !undecided
          ? <ToneChip label={copy.t("ai.v2.invoice.ready")} tone="warning" />
          : <StatusChip status={shownBillStatus(invoice)} />)}
      </p>
      {invoice ? <p data-testid="ai-v2-invoice-details" style={{ color: A.sub }}>{[invoice.supplierName, amount].filter(Boolean).join(" · ")}</p> : null}
      {failed ? <div className="space-y-2"><Notice>{copy.t("ai.v2.invoice.failed")}</Notice><RetryButton onClick={load} label={copy.t("finance.retry")} className="" /></div> : null}
      {!invoice && !failed ? <p role="status" style={{ color: A.sub }}>{copy.t("common.loading")}</p> : null}
      {invoice?.match && differences.length > 0 ? <MatchCard invoice={invoice} onDone={load} embedded /> : null}
      {invoice && duplicates.map((flag) => (
        <div key={`${flag.kind}-${flag.otherInvoiceId}`} className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm" data-testid="duplicate-flag" data-kind={flag.kind}>
          <div className="font-medium">{duplicateFlagLabel(flag, copy.t)}</div>
          <div className="flex flex-wrap items-center gap-1 text-xs text-slate-600"><DuplicateOtherBill other={flag.otherInvoice} id={flag.otherInvoiceId} /></div>
          <DismissDuplicate invoice={invoice} flag={flag} onDone={load} />
        </div>
      ))}
      {invoice ? (
        <div className="flex flex-wrap gap-2" data-testid="ai-v2-invoice-steps">
          {step("submit")}
          {step("match")}
          {steps.includes("approve") && <TwoStepAction label={copy.t("finance.action.approve")} testId="ai-v2-invoice-approve" previewUrl={`${base}/approve-preview`} runUrl={`${base}/approve`} payload={version} issueText={duplicateIssueText(copy.t)} issueDetail={(issue) => <DuplicateApprovalDetail issue={issue} />} onDone={() => { toast.success(copy.t("ai.v2.invoice.approved", { invoice: invoice.invoiceNumber })); load(); }} />}
          {!undecided && !["submit", "match", "approve", "dismiss_duplicate"].some((action) => steps.includes(action)) ? <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.invoice.done")}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
