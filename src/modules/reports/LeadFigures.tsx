import { A } from "../../components/ui";
import type { MetricDefinition } from "./governedReports";
import type { Lead } from "./leadCard";

export type ReportFigure = {
  item: MetricDefinition;
  shown: string;
  noFigure: boolean;
  /** What else there is to say, and whether it is a gap the reader should act on. */
  context: string;
  warns: boolean;
  change: string;
  earlier: string;
};

// The figures over a dashboard's leading chart. Several name its colors, and a
// click shows one alone; the same click again shows all of them.
export function LeadFigures({ lead, figures, picked, drawn, canPick, onPick, copy, label }: {
  lead: Lead;
  figures: ReportFigure[];
  picked: string;
  /** The figures the chart shows now. */
  drawn: Set<string>;
  canPick: (id: string) => boolean;
  onPick: (id: string) => void;
  copy: (value: string) => string;
  label: string;
}) {
  return <div role="group" aria-label={label} className="-mx-2 mt-2 grid gap-1" style={{ gridTemplateColumns: `repeat(${figures.length}, minmax(0, 1fr))` }}>
    {figures.map(({ item, shown, noFigure, context, warns, change, earlier }) => {
      const { color } = lead.figures[item.id];
      return <button key={item.id} type="button" aria-pressed={picked === item.id} disabled={!canPick(item.id)} onClick={() => onPick(picked === item.id ? "" : item.id)}
        title={earlier ? `${copy("Previous period")}: ${earlier}` : undefined} data-testid={`report-kpi-${item.id}`} style={{ containerType: "inline-size" }}
        className="flex min-w-0 flex-col rounded-xl px-2 py-2 text-left transition-colors enabled:hover:bg-slate-50 aria-pressed:bg-slate-100 disabled:cursor-default">
        <span className="flex items-start gap-1.5 text-xs leading-4" style={{ color: A.sub }}>
          {figures.length > 1 && <span aria-hidden="true" className="mt-1 h-2 w-2 shrink-0 rounded-full border-2 transition-colors" style={{ borderColor: color, background: drawn.has(item.id) ? color : "transparent" }} />}
          <span className="min-w-0">{copy(item.label)}</span>
        </span>
        <span className="order-first block max-w-full truncate font-semibold tabular-nums tracking-tight" style={{ color: noFigure ? A.gray2 : A.label, fontSize: "clamp(0.95rem, 14cqi, 1.75rem)", lineHeight: 1.25 }} title={noFigure ? shown : undefined} data-testid="report-kpi-value">{noFigure ? "—" : shown}</span>
        {(change || context) && <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]">
          {change && <span className="font-semibold tabular-nums text-blue-700" data-testid="report-kpi-change">{change}</span>}
          {context && <span style={{ color: warns ? A.orange : A.sub }}>{context}</span>}
        </span>}
      </button>;
    })}
  </div>;
}
