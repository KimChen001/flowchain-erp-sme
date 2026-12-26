import { useId, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { SlidersHorizontal, X } from "lucide-react";
import { Reveal } from "../../components/motion/Motion";
import { A, Card } from "../../components/ui";
import { useI18n } from "../../i18n/I18n";
import { formatCalendarDay } from "../../lib/format";
import { ReportDateInput } from "./ReportDateInput";
import { dateRangeLabel } from "./reportWorkbook";

export type ReportPeriod = { key: string; label: string; range: { from: string; to: string } | null };
const fieldClass = "mt-1 h-9 w-full rounded-lg bg-slate-50 px-2 text-xs";
const labelClass = "block min-w-0 text-xs font-medium";

// A report's filters in one row: the period, Filters and the page's menu. The
// exact dates, the comparison and the other filters open under it; what is set
// there stands in chips, each taken off with a click.
export function ReportFilterBar({ periods, from, to, onDates, onFilter, onClear, comparison, fields, chips, menu, copy }: {
  periods: ReportPeriod[];
  from: string;
  to: string;
  onDates: (range: { from: string; to: string } | null) => void;
  onFilter: (key: string, value: string, fallback?: string) => void;
  onClear: () => void;
  // Left out while the figures have no earlier period to be set against.
  comparison?: "previous_period" | "none";
  fields: Array<{ key: string; label: string; value: string; options: string[] }>;
  chips: Array<{ key: string; label: string }>;
  menu: ReactNode;
  copy: (value: string) => string;
}) {
  const { language, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId(), pill = useId();
  const current = periods.find(({ range }) => (range ? from === range.from && to === range.to : !from && !to));
  const set = [
    // Dates that are none of the periods above.
    ...(current ? [] : [{ key: "dates", label: dateRangeLabel(from, to, copy, (day) => formatCalendarDay(day, locale)), remove: () => onDates(null) }]),
    ...chips.map((chip) => ({ ...chip, remove: () => onFilter(chip.key, "") })),
    ...(comparison === "none" ? [{ key: "comparison", label: copy("No comparison"), remove: () => onFilter("comparison", "") }] : []),
  ];
  return (
    <Card className="p-3" data-testid="bi-global-filters">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex flex-wrap rounded-lg p-0.5" style={{ background: A.gray6 }} role="group" aria-label={copy("Date range")}>
          {periods.map((period) => {
            const active = period === current;
            return (
              <button key={period.key} type="button" aria-pressed={active} onClick={() => onDates(period.range)} className="relative h-7 whitespace-nowrap rounded-md px-2.5 text-[11px] font-medium transition-colors max-sm:h-9" style={{ color: active ? A.blue : A.gray1 }}>
                {active && <motion.span layoutId={pill} className="absolute inset-0 rounded-md bg-white" style={{ boxShadow: "0 1px 2px rgba(15,23,42,0.1)" }} transition={{ type: "spring", stiffness: 520, damping: 42, mass: 0.8 }} aria-hidden="true" />}
                <span className="relative">{copy(period.label)}</span>
              </button>
            );
          })}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={open ? panelId : undefined} data-testid="report-filters-toggle" className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors max-sm:h-9 ${open ? "bg-blue-50" : "hover:bg-slate-100"}`} style={{ color: A.blue }}>
            <SlidersHorizontal size={13} aria-hidden="true" />{copy("筛选")}
          </button>
          {menu}
        </div>
      </div>
      <Reveal open={open}>
        <div id={panelId} className="grid grid-cols-2 gap-3 px-0.5 pb-0.5 pt-3 sm:grid-cols-3" style={{ color: A.gray1 }}>
          <div className={labelClass}>{copy("开始日期")}<ReportDateInput className={fieldClass} label={copy("开始日期")} value={from} language={language} onChange={(value) => onFilter("from", value)} /></div>
          <div className={labelClass}>{copy("结束日期")}<ReportDateInput className={fieldClass} label={copy("结束日期")} value={to} language={language} onChange={(value) => onFilter("to", value)} /></div>
          {comparison && (
            <label className={labelClass}>{copy("Compare with")}
              <select aria-label={copy("Compare with")} value={comparison} onChange={(event) => onFilter("comparison", event.target.value, "previous_period")} className={fieldClass}>
                <option value="previous_period">{copy("Previous period")}</option>
                <option value="none">{copy("No comparison")}</option>
              </select>
            </label>
          )}
          {fields.map((field) => (
            <label key={field.key} className={labelClass}>{field.label}
              <select aria-label={field.label} value={field.value} onChange={(event) => onFilter(field.key, event.target.value)} className={fieldClass}>
                {field.options.map((option) => <option key={option} value={option}>{copy(option)}</option>)}
              </select>
            </label>
          ))}
        </div>
      </Reveal>
      {set.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-2" data-testid="report-filter-chips">
          {set.map((chip) => (
            <button key={chip.key} type="button" onClick={chip.remove} aria-label={`${copy("移除筛选")}: ${chip.label}`} className="inline-flex h-7 items-center gap-1 rounded-full bg-blue-50 px-2.5 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100 max-sm:h-9">
              {chip.label}<X size={12} aria-hidden="true" />
            </button>
          ))}
          <button type="button" onClick={onClear} className="h-7 rounded-lg px-2 text-xs font-medium hover:bg-blue-50 max-sm:h-9" style={{ color: A.blue }}>{copy("清除筛选")}</button>
        </div>
      )}
    </Card>
  );
}
