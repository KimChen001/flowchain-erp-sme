import React, { useId } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { formatCalendarDay } from "../../lib/format";
import { useI18n } from "../../i18n/I18n";
import { RowPopover, filterBoxClass, rowMenuItemClass } from "./listLayout";

// Two filters a list's search row holds beside its choices, drawn like them:
// a small button that shows its own name until it narrows the list, then what
// it narrows to, in blue.

const COPY = {
  next7: ["Next 7 days", "未来 7 天"],
  next30: ["Next 30 days", "未来 30 天"],
  past30: ["Last 30 days", "过去 30 天"],
  any: ["Any date", "不限日期"],
  from: ["From", "从"],
  to: ["To", "到"],
  between: ["{from} – {to}", "{from} 至 {to}"],
  after: ["From {from}", "{from} 起"],
  before: ["Until {to}", "{to} 止"],
  remove: ["Remove filter: {name}", "取消筛选：{name}"],
} as const;

const chipClass = `inline-flex max-w-64 cursor-pointer items-center gap-1 px-2.5 ${filterBoxClass}`;
const chosenClass = "!border-blue-200 !bg-blue-50 font-medium text-blue-700";

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

function useFilterCopy() {
  const { language } = useI18n();
  return (key: keyof typeof COPY, values: Record<string, string> = {}) =>
    COPY[key][language === "en-US" ? 0 : 1].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
}

// A span of dates behind one button: the spans people ask for most, then any
// first and last day. `today` is the workspace's day; "" while it is not known.
export function DateRangeFilter({ label, from, to, today, onChange, testId }: {
  label: string;
  from: string;
  to: string;
  today: string;
  onChange: (from: string, to: string) => void;
  testId: string;
}) {
  const say = useFilterCopy();
  const { locale } = useI18n();
  const id = useId();
  const day = (value: string) => formatCalendarDay(value, locale);
  const spans = today
    ? ([["next7", today, addDays(today, 6)], ["next30", today, addDays(today, 29)], ["past30", addDays(today, -29), today]] as const)
    : [];
  const span = spans.find(([, first, last]) => first === from && last === to);
  const chosen = span ? say(span[0]) : from && to ? say("between", { from: day(from), to: day(to) }) : from ? say("after", { from: day(from) }) : to ? say("before", { to: day(to) }) : "";
  // A span is one choice, so the panel closes on it; a day typed below is not.
  const choose = (event: React.MouseEvent<HTMLElement>, first: string, last: string) => {
    onChange(first, last);
    const details = event.currentTarget.closest("details");
    if (!details) return;
    details.querySelector("summary")?.focus();
    details.open = false;
  };
  const option = (name: string, first: string, last: string, on: boolean) => (
    <button key={name} type="button" aria-pressed={on} className={rowMenuItemClass} onClick={(event) => choose(event, first, last)}>
      <Check size={13} aria-hidden="true" className={on ? "text-blue-600" : "invisible"} />{name}
    </button>
  );
  const dateClass = `w-36 px-2 ${filterBoxClass}`;
  return (
    <RowPopover
      testId={testId}
      summary={<><span className="truncate">{chosen ? <><span className="sr-only">{label}: </span>{chosen}</> : label}</span><ChevronDown size={13} aria-hidden="true" className="shrink-0 opacity-60" /></>}
      summaryClassName={`${chipClass} ${chosen ? chosenClass : "text-slate-700 hover:bg-slate-50"}`}
      panelClassName="w-max max-w-[calc(100vw-1rem)] p-1"
    >
      {option(say("any"), "", "", !from && !to)}
      {spans.map(([key, first, last]) => option(say(key), first, last, span?.[0] === key))}
      <div className="mt-1 flex flex-wrap items-end gap-2 border-t border-slate-100 px-2 pb-2 pt-2.5">
        <div className="grid gap-1">
          <label htmlFor={`${id}-from`} className="text-xs text-slate-600">{say("from")}</label>
          <input id={`${id}-from`} type="date" value={from} max={to || undefined} onChange={(event) => onChange(event.target.value, to)} className={dateClass} />
        </div>
        <div className="grid gap-1">
          <label htmlFor={`${id}-to`} className="text-xs text-slate-600">{say("to")}</label>
          <input id={`${id}-to`} type="date" value={to} min={from || undefined} onChange={(event) => onChange(from, event.target.value)} className={dateClass} />
        </div>
      </div>
    </RowPopover>
  );
}

// A filter a link brought with it ("Item: 22423"), which the row has no other
// control for: it says so, and a click takes it off.
export function LinkedFilter({ label, value, onRemove, testId }: { label: string; value: string; onRemove: () => void; testId?: string }) {
  const say = useFilterCopy();
  return (
    <button type="button" onClick={onRemove} aria-label={say("remove", { name: `${label} ${value}` })} className={`${chipClass} ${chosenClass} hover:!bg-blue-100`} data-testid={testId}>
      <span className="truncate">{label} {value}</span>
      <X size={13} aria-hidden="true" className="shrink-0 opacity-70" />
    </button>
  );
}
