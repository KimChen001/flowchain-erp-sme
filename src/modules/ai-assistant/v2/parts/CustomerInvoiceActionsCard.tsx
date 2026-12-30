import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { A } from "../../../../components/ui";
import { RetryButton, listButtonClass } from "../../../../components/ui/listLayout";
import { apiJson } from "../../../../lib/api-client";
import { Notice, StatusChip, TwoStepAction, shownCustomerInvoiceStatus } from "../../../finance/FinanceControls";
import { CopyPaymentReminder, type CustomerPastDue } from "../../../finance/PaymentReminder";
import { quantityWithUnit } from "../../../sales/salesOrderFacts";
import { RefChip, usePartCopy, type Navigate } from "./partKit";
import type { PartRef } from "./types";

type Invoice = {
  id: string;
  invoiceNumber: string;
  customerName: string | null;
  salesOrderNumber?: string | null;
  dueDate?: string | null;
  totalAmount: string | null;
  currency: string | null;
  status: string;
  paymentStatus?: string | null;
  version: number;
  availableActions?: string[];
  pastDue?: CustomerPastDue | null;
  lines?: Array<{ id: string; sku: string; quantity: string; unit: string; lineAmount?: string | null }>;
};
const STEPS = ["submit", "approve", "issue"] as const;
const LINES_SHOWN = 7;

// The customer invoice as its page reads it (GET /api/finance/customer-invoices/:id):
// what it bills, and its page's own Submit, Approve and Issue, each checked
// again by the server. One past due offers the reminder to copy for the
// customer. After each step the invoice is read again. Cancelling
// it and recording a payment stay on its page.
export default function CustomerInvoiceActionsCard({ invoiceRef, onNavigate, initial = null }: {
  invoiceRef: PartRef;
  onNavigate?: Navigate;
  // The invoice to start with (tests render the card so).
  initial?: Invoice | null;
}) {
  const copy = usePartCopy();
  const [invoice, setInvoice] = useState<Invoice | null>(initial);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  const base = `/api/finance/customer-invoices/${encodeURIComponent(invoiceRef.id)}`;
  const load = useCallback(() => {
    setFailed(false);
    void apiJson<Invoice>(base).then((next) => { if (alive.current) setInvoice(next); }, () => { if (alive.current) setFailed(true); });
  }, [base]);
  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);
  // An amount the role cannot see is left out, never 0.
  const money = (value?: string | null) => (value !== null && value !== undefined && Number.isFinite(Number(value)) ? copy.money(Number(value), invoice?.currency) : "");
  const steps = STEPS.filter((step) => invoice?.availableActions?.includes(step));
  const lines = invoice?.lines || [];
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-1.5" style={{ color: A.label }}>
        <span className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.customerInvoice.title")}</span>
        <RefChip value={invoiceRef} onNavigate={onNavigate} />
        {invoice ? <StatusChip status={shownCustomerInvoiceStatus(invoice)} /> : null}
        {invoice?.pastDue ? <StatusChip status="overdue" /> : null}
      </p>
      {invoice ? <p style={{ color: A.sub }}>{[invoice.customerName, money(invoice.totalAmount), invoice.salesOrderNumber, invoice.dueDate ? copy.t("ai.v2.customerInvoice.due", { date: copy.day(invoice.dueDate.slice(0, 10)) }) : ""].filter(Boolean).join(" · ")}</p> : null}
      {failed ? <div className="space-y-2"><Notice>{copy.t("ai.v2.invoice.failed")}</Notice><RetryButton onClick={load} label={copy.t("finance.retry")} className="" /></div> : null}
      {!invoice && !failed ? <p role="status" style={{ color: A.sub }}>{copy.t("common.loading")}</p> : null}
      {lines.length ? (
        <ul className="space-y-1 rounded-xl bg-slate-50 p-3">
          {lines.slice(0, LINES_SHOWN).map((line) => (
            <li key={line.id} data-testid="ai-v2-customer-invoice-line" className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span><span className="font-medium" style={{ color: A.label }}>{line.sku}</span> <span className="text-[12px]" style={{ color: A.sub }}>{quantityWithUnit(line.quantity, line.unit, copy.language)}</span></span>
              <span className="tabular-nums" style={{ color: A.label }}>{money(line.lineAmount)}</span>
            </li>
          ))}
          {lines.length > LINES_SHOWN ? <li className="text-[12px]" style={{ color: A.sub }}>{copy.t("ai.v2.customerInvoice.more", { count: lines.length - LINES_SHOWN })}</li> : null}
        </ul>
      ) : null}
      {invoice ? (
        <div className="flex flex-wrap gap-2" data-testid="ai-v2-customer-invoice-steps">
          {steps.map((step) => (
            <TwoStepAction key={step} label={copy.t(`finance.action.${step}`)} testId={`ai-v2-customer-invoice-${step}`} oneStep previewUrl={`${base}/${step}-preview`} runUrl={`${base}/${step}`} payload={() => ({ expectedVersion: invoice.version })} onDone={() => { toast.success(copy.t(`ai.v2.customerInvoice.done.${step}`, { invoice: invoice.invoiceNumber })); load(); }} onStale={load} />
          ))}
          {invoice.pastDue ? <CopyPaymentReminder pastDue={invoice.pastDue} customerName={invoice.customerName} currency={invoice.currency || ""} className={listButtonClass.primary} testId="ai-v2-customer-invoice-remind" /> : null}
          {!steps.length ? <span className="text-[12px]" style={{ color: A.sub }}>{copy.t(invoice.status === "issued" && invoice.paymentStatus !== "settled" ? "ai.v2.customerInvoice.awaitingPayment" : "ai.v2.invoice.done")}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
