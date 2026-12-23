import { Clock3, ChevronRight, PackageX, ReceiptText, type LucideIcon } from "lucide-react";
import { A } from "../../../components/ui";
import { translate, useI18n } from "../../../i18n/I18n";
import { formatLocaleAmount } from "../../../lib/format";
import { ReportFindingRow, type ReportFinding } from "./ReportFindingRow";

// What needs attention, as the server found it on Today's rows
// (server/domain/today-attention.mjs, GET /api/home/overview).
export type AttentionFact = {
  code: "items_short" | "orders_overdue" | "payables_overdue" | "receivables_overdue";
  count: number;
  amounts?: Array<{ currency: string; amount: number }> | null;
};
const ICONS: Record<AttentionFact["code"], LucideIcon> = { items_short: PackageX, orders_overdue: Clock3, payables_overdue: ReceiptText, receivables_overdue: ReceiptText };

// The assistant's first words when something needs attention: one short line
// each, and pressing it asks about it in the conversation. An amount shows
// only when it is all in one currency; the answer breaks it down. `facts` is
// null while Today is being read. On a report the lines are the report's own
// findings, and pressing one opens its records.
export function AttentionRows({ facts, disabled, onAsk }: { facts: Array<AttentionFact | (ReportFinding & { onOpen?: () => void })> | null; disabled: boolean; onAsk: (question: string) => void }) {
  const { language, locale } = useI18n();
  if (!facts) return <div className="flex h-11 items-center px-3" aria-hidden><span className="h-2.5 w-2/3 animate-pulse rounded-full bg-slate-100" /></div>;
  return facts.map((fact) => {
    if ("text" in fact) return <ReportFindingRow key={fact.id} finding={fact} onOpen={fact.onOpen} />;
    const { code, count, amounts } = fact;
    const Icon = ICONS[code];
    return (
      <button
        key={code}
        type="button"
        data-testid="ai-attention"
        data-code={code}
        disabled={disabled}
        onClick={() => onAsk(translate(language, `ai.v2.attention.${code}.ask`))}
        className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13px] leading-snug hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
        style={{ color: A.label }}
      >
        <Icon size={15} className="shrink-0" style={{ color: "#B45309" }} aria-hidden />
        <span className="min-w-0 flex-1">{translate(language, count === 1 ? `ai.v2.attention.${code}.one` : `ai.v2.attention.${code}`, { n: new Intl.NumberFormat(locale).format(count) })}</span>
        {amounts?.length === 1 ? <span className="shrink-0 tabular-nums" style={{ color: A.gray1 }}>{formatLocaleAmount(amounts[0].amount, amounts[0].currency, locale, { maximumFractionDigits: 0 })}</span> : null}
        <ChevronRight size={14} className="shrink-0" style={{ color: A.gray1 }} aria-hidden />
      </button>
    );
  });
}
