import { useState } from "react";
import { toast } from "sonner";
import { paymentReminderText } from "../../../shared/payment-reminder.mjs";
import { useI18n } from "../../i18n/I18n";
import { formatCalendarDay, formatLocaleAmount } from "../../lib/format";

// What the customer owes past the due date, as the invoice's own read gives it
// (customerPastDue on the server): null unless this invoice is past due.
export type CustomerPastDue = {
  count: number;
  total: string;
  invoices: Array<{ id: string; invoiceNumber: string; dueDate: string; originalAmount: string; outstandingAmount: string }>;
};

// Copies a note asking the customer to pay everything past due, for a person
// to send. FlowChain sends nothing and records nothing. If the browser will not
// copy, the note is shown to select by hand.
export function CopyPaymentReminder({ pastDue, customerName, currency, className, testId }: {
  pastDue: CustomerPastDue;
  customerName?: string | null;
  currency: string;
  className: string;
  testId: string;
}) {
  const { language, locale } = useI18n();
  const say = (en: string, zh: string) => (language === "en-US" ? en : zh);
  const [failed, setFailed] = useState(false);
  const amount = (value: string) => formatLocaleAmount(Number(value), currency, locale);
  const note = paymentReminderText({
    language,
    customerName: customerName || "",
    invoices: pastDue.invoices.map((invoice) => ({
      number: invoice.invoiceNumber,
      amount: amount(invoice.outstandingAmount),
      original: Number(invoice.originalAmount) > Number(invoice.outstandingAmount) ? amount(invoice.originalAmount) : "",
      due: formatCalendarDay(invoice.dueDate, locale),
    })),
    more: pastDue.count - pastDue.invoices.length,
    total: amount(pastDue.total),
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(note);
      setFailed(false);
      toast.success(say("Copied. FlowChain sends nothing; send it to the customer yourself.", "已复制。FlowChain 不会发送，请自行发给客户。"));
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <button type="button" className={className} data-testid={testId} data-note={note} onClick={() => void copy()}>{say("Copy payment reminder", "复制催款邮件")}</button>
      {failed && (
        <div className="order-last w-full text-xs" role="status">
          {say("Could not copy. Select the text below by hand.", "无法复制，请手动选择下面的文字。")}
          <textarea readOnly rows={8} value={note} aria-label={say("Payment reminder", "催款邮件")} className="mt-1 w-full rounded-lg border border-slate-200 p-2" onFocus={(event) => event.currentTarget.select()} />
        </div>
      )}
    </>
  );
}
