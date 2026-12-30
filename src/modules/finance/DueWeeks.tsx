import { useState } from "react";
import { motion } from "motion/react";
import { A, Card, SegmentedControl } from "../../components/ui";
import { useI18n } from "../../i18n/I18n";
import { PALETTE } from "../reports/charts/chartOptions";
import { formatMetric } from "../reports/currencyFormatting.mjs";

type WeekSide = {
  readable: boolean;
  amountsVisible: boolean;
  groups: Array<{ currency: string; weeks: Array<{ count: number; amount: string | null }> }>;
};
// weeks: calendar days, this week first; the last one has no end. Each side's
// weeks stand in the same order.
export type DueWeeksData = { weeks: Array<{ from: string; to: string | null }>; receivables: WeekSide; payables: WeekSide };

const COPY = {
  title: ["Falling due", "即将到期"],
  receivables: ["Owed to us", "客户欠我们"],
  payables: ["We owe", "我们欠供应商"],
  thisWeek: ["This week", "本周"],
  nextWeek: ["Next week", "下周"],
  later: ["Later", "更晚"],
} as const;
type CopyKey = keyof typeof COPY;
// One accent colour and one grey: neither is late.
const SIDES = [["receivables", PALETTE[0]], ["payables", PALETTE[8]]] as const;

// The weeks ahead: what comes in beside what is to pay, one currency at a
// time. The week pointed at, tapped or reached with the keyboard gives its
// amounts to the legend; this week does until then. Drawn only for a reader
// who may see the amounts, and only when something falls due.
export function DueWeeks({ due }: { due: DueWeeksData }) {
  const { language, locale } = useI18n();
  const say = (key: CopyKey) => COPY[key][language === "en-US" ? 0 : 1];
  const sides = SIDES.filter(([side]) => due[side].amountsVisible);
  const currencies = [...new Set(sides.flatMap(([side]) => due[side].groups.map((group) => group.currency)))];
  const invoicesIn = (currency: string) => sides.reduce((sum, [side]) => sum + (due[side].groups.find((group) => group.currency === currency)?.weeks || []).reduce((count, week) => count + week.count, 0), 0);
  const [chosen, setChosen] = useState("");
  const [picked, setPicked] = useState(0);
  const [pointed, setPointed] = useState<number | null>(null);
  if (!currencies.length) return null;
  // The currency with the most invoices first.
  const currency = currencies.includes(chosen) ? chosen : [...currencies].sort((a, b) => invoicesIn(b) - invoicesIn(a))[0];
  const amountOf = (side: "receivables" | "payables", week: number) => Number(due[side].groups.find((group) => group.currency === currency)?.weeks[week]?.amount || 0);
  const money = (amount: number) => formatMetric(amount, "currency", currency, { locale, language });
  const short = (amount: number) => new Intl.NumberFormat(locale, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1, minimumFractionDigits: 0 }).format(amount);
  const day = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  const nameOf = (week: number) => {
    const { from, to } = due.weeks[week];
    if (!to) return say("later");
    return week === 0 ? say("thisWeek") : week === 1 ? say("nextWeek") : day.formatRange(new Date(from), new Date(to));
  };
  // Up to the last week with something in it, four at the least.
  const last = due.weeks.reduce((found, _, week) => (sides.some(([side]) => amountOf(side, week) > 0) ? week : found), 0);
  const weeks = due.weeks.slice(0, Math.max(last + 1, 4));
  const most = Math.max(...weeks.flatMap((_, week) => sides.map(([side]) => amountOf(side, week))), 1);
  const active = Math.min(pointed ?? picked, weeks.length - 1);

  return (
    <Card className="p-4 sm:p-5" data-testid="finance-due-weeks">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h2 className="text-sm font-semibold" style={{ color: A.label }}>{say("title")}</h2>
        {currencies.length > 1 && <SegmentedControl options={currencies.map((value) => ({ value, label: value }))} value={currency} onChange={setChosen} />}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[13px]" data-testid="finance-due-weeks-amounts" aria-live="polite">
        <span className="font-medium" style={{ color: A.label }}>{nameOf(active)}</span>
        {sides.map(([side, color]) => (
          <span key={side} className="inline-flex items-baseline gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
            <span style={{ color: A.sub }}>{say(side)}</span>
            <span className="font-semibold tabular-nums" style={{ color: A.label }}>{money(amountOf(side, active))}</span>
          </span>
        ))}
      </div>
      <div className="@container mt-3 grid grid-flow-col auto-cols-fr" onMouseLeave={() => setPointed(null)}>
        {weeks.map((week, index) => (
          <button key={week.from} type="button" data-testid="finance-due-week" aria-pressed={active === index}
            aria-label={`${nameOf(index)}: ${sides.map(([side]) => `${say(side)} ${money(amountOf(side, index))}`).join(", ")}`}
            onMouseEnter={() => setPointed(index)} onFocus={() => setPointed(index)} onBlur={() => setPointed(null)} onClick={() => setPicked(index)}
            className={`flex min-w-0 flex-col rounded-lg px-1 pb-2 pt-2 outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-blue-500 ${active === index ? "bg-slate-50" : ""}`}>
            <span className="flex h-36 w-full items-end justify-center gap-1 @xl:gap-2.5" aria-hidden="true">
              {sides.map(([side, color]) => {
                const amount = amountOf(side, index);
                return (
                  <span key={side} className="flex h-full w-full max-w-10 flex-col items-center justify-end">
                    {amount > 0 && <span className="mb-1 hidden whitespace-nowrap text-[11px] tabular-nums @xl:block" style={{ color: A.sub }}>{short(amount)}</span>}
                    {/* The tallest leaves room for its amount above it. */}
                    <motion.span className="w-full origin-bottom rounded-t" style={{ background: color, height: `${(amount / most) * 86}%`, minHeight: amount > 0 ? 3 : 0 }}
                      initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.4, delay: index * 0.04, ease: [0.2, 0.8, 0.2, 1] }} />
                  </span>
                );
              })}
            </span>
            <span className="w-full border-t border-slate-200 pt-1.5 text-center text-[11px] leading-4" style={{ color: active === index ? A.label : A.sub }}>{nameOf(index)}</span>
          </button>
        ))}
      </div>
    </Card>
  );
}
