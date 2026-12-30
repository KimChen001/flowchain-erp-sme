import { useMemo, useRef, useState } from "react";
import { useDialogFocus } from "../../components/ui/useDialogFocus";
import type { ECElementEvent } from "echarts/core";
import { ArrowUpRight, BarChart3, Download, ImageDown, Maximize2, MoreHorizontal, Sparkles, Table2, X } from "lucide-react";
import { toast } from "sonner";
import { A, Card } from "../../components/ui";
import { RowPopover } from "../../components/ui/listLayout";
import type { ReportChart } from "./governedReports";
import { EChart, type EChartHandle } from "./charts/EChart";
import { chartHeight, chartIsEmpty, chartOption, type ChartContext } from "./charts/chartOptions";
import { chartTable, chartTableCsv } from "./charts/chartTable";
import { analyticsSentence } from "./analyticsCopy";

type VisualCardProps = {
  chart: ReportChart;
  context: ChartContext;
  className?: string;
  onDrill: (path: string) => void;
  onCrossFilter: (key: string, value: string) => void;
  // Opens the assistant on this visual; not given when it cannot answer about it.
  onAsk?: () => void;
  // What stands over the chart in its card, such as the amounts it is made of.
  above?: React.ReactNode;
  height?: number;
  // No line under the title: the enlarged chart says how it is counted.
  quiet?: boolean;
};

const LIMITATION_NOTES: Record<string, string> = {
  multi_currency_unconverted: "Amounts are in more than one currency, so documents are counted. Select a currency to compare amounts.",
  currency_missing_or_invalid: "Some records have no valid currency, so documents are counted. Select a currency to compare amounts.",
  amount_missing: "Some documents have no amount and are left out of the amounts.",
};

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const fileName = (title: string, extension: string) => `${title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "chart"}.${extension}`;

// The SVG the chart draws, on a white background at twice its size.
async function chartPng(svg: string, width: number, height: number) {
  const image = new Image();
  const loaded = new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error("image")); });
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await loaded;
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("png")), "image/png"));
}

function VisualBody({ chart, context, height, mode, chartRef, onCrossFilter }: { chart: ReportChart; context: ChartContext; height: number; mode: "chart" | "table"; chartRef?: React.Ref<EChartHandle>; onCrossFilter: (key: string, value: string) => void }) {
  const { copy } = context;
  const option = useMemo(() => chartOption(chart, context), [chart, context]);
  const table = useMemo(() => chartTable(chart, context), [chart, context]);
  const title = copy(chart.title);
  if (chartIsEmpty(chart)) return <div className="flex items-center justify-center px-6 text-center text-xs" style={{ height: Math.min(height, 220), color: A.sub }}>{copy(chart.emptyState || "No records in the selected range.")}</div>;
  if (mode === "table") {
    const filterable = Boolean(chart.crossFilter) && chart.type !== "treemap";
    return <div className="overflow-auto" style={{ maxHeight: height }} data-testid="visual-data-table">
      {filterable && <p className="mb-2 text-[11px]" style={{ color: A.sub }}>{copy(chart.crossFilter === "item" ? "Select an item to open it." : "Select a row to filter the dashboard.")}</p>}
      <table className="w-full text-xs">
        <thead><tr style={{ borderBottom: `1px solid ${A.border}` }}><th className="py-1.5 pr-3 text-left font-medium" style={{ color: A.gray1 }}>{table.dimension}</th>{table.columns.map(column => <th key={column.key} className="py-1.5 pl-3 text-right font-medium" style={{ color: A.gray1 }}>{column.label}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, index) => <tr key={`${row.label}-${index}`} style={{ borderTop: `1px solid ${A.border}` }}>
          <td className="py-1.5 pr-3">{filterable && row.filterValue ? <button type="button" className="text-left font-medium hover:underline" style={{ color: A.blue }} onClick={() => onCrossFilter(chart.crossFilter!, row.filterValue)}>{row.label}</button> : row.label}</td>
          {row.values.map((value, column) => <td key={column} className="py-1.5 pl-3 text-right tabular-nums">{context.format(value, table.columns[column].unit, chart.currencyCode)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>;
  }
  // What a mark stands for: its own filter where the chart mixes two (a supplier
  // and an outcome), else the chart's. A supplier's block zooms to its items.
  const picked = (event: ECElementEvent): [string, string] | null => {
    const mark = event.data as { filterKey?: string; filterValue?: unknown } | undefined;
    const key = mark?.filterKey || (chart.type === "treemap" ? "" : chart.crossFilter);
    const value = String(mark?.filterValue ?? "");
    return key && value ? [key, value] : null;
  };
  const zooms = (event: ECElementEvent) => chart.type === "treemap" && !(event.data as { filterKey?: string } | undefined)?.filterKey;
  return <EChart ref={chartRef} option={option} height={height} language={context.language} label={title} onClick={event => { const pick = picked(event); if (pick) onCrossFilter(...pick); }} clickable={event => Boolean(picked(event)) || zooms(event)} />;
}

// One report visual: the chart, or its data as a table. Its title opens the
// business records behind it; the data table, the downloads and the focus view
// are in one menu.
export function VisualCard({ chart, context, className = "", onDrill, onCrossFilter, onAsk, above, height: ownHeight, quiet = false }: VisualCardProps) {
  const { copy } = context;
  const [mode, setMode] = useState<"chart" | "table">("chart");
  const [focused, setFocused] = useState(false);
  const chartRef = useRef<EChartHandle>(null);
  const focusRef = useRef<EChartHandle>(null);
  const title = copy(chart.title);
  const empty = chartIsEmpty(chart);
  const notes = [...new Set((chart.limitations || []).map(code => LIMITATION_NOTES[code]).filter(Boolean))];
  // A month the chart holds only part of is said in words under it, as well
  // as drawn lighter.
  const partial = chart.partialPeriods || [];
  const ranged = partial.filter(item => item.reason === "range").map(item => item.period);
  const partialNotes = empty ? [] : [
    ...partial.filter(item => item.reason === "to_date").map(item => analyticsSentence("partialToDate", context.language, { month: item.period })),
    ...(ranged.length ? [analyticsSentence("partialRange", context.language, { months: ranged.join(", ") })] : []),
  ];
  const largeContext = useMemo(() => ({ ...context, large: true }), [context]);
  const height = ownHeight ?? chartHeight(chart);
  const focusDialog = useRef<HTMLDivElement>(null);
  useDialogFocus(focused, focusDialog, () => setFocused(false));
  const downloadImage = async () => {
    const instance = (focused ? focusRef : chartRef).current?.instance();
    if (!instance) return;
    try {
      const svg = (instance as unknown as { renderToSVGString: () => string }).renderToSVGString();
      download(fileName(title, "png"), await chartPng(svg, instance.getWidth(), instance.getHeight()));
      toast.success(copy("Chart image downloaded"), { description: title });
    } catch { toast.error(copy("Could not download the chart")); }
  };
  const downloadCsv = () => {
    // The byte order mark lets spreadsheet tools read the file as UTF-8.
    download(fileName(title, "csv"), new Blob([String.fromCharCode(0xfeff), chartTableCsv(chartTable(chart, context))], { type: "text/csv;charset=utf-8" }));
    toast.success(copy("Chart data downloaded"), { description: title });
  };
  // 36 px on a phone, like the rest of the app's row actions (12/21 Reports pass: they were 26 px).
  const tool = "rounded-md p-1.5 transition hover:bg-slate-100 disabled:opacity-30 max-sm:inline-flex max-sm:h-9 max-sm:w-9 max-sm:items-center max-sm:justify-center";
  const tools = [
    { key: "data", icon: mode === "chart" ? Table2 : BarChart3, label: mode === "chart" ? "Show data" : "Show chart", disabled: empty, run: () => setMode(mode === "chart" ? "table" : "chart") },
    { key: "image", icon: ImageDown, label: "Download image", disabled: empty || mode === "table", run: () => void downloadImage() },
    { key: "csv", icon: Download, label: "Download CSV", disabled: empty, run: downloadCsv },
  ];
  // The focus view has the room, so its tools stand side by side.
  const focusTools = <div className="flex shrink-0 items-center gap-0.5">
    {tools.map(({ key, icon: Icon, label, disabled, run }) => <button key={key} type="button" className={tool} title={copy(label)} aria-label={`${copy(label)}: ${title}`} disabled={disabled} onClick={run}><Icon size={14} color={A.gray1} /></button>)}
    <button type="button" className={tool} title={copy("Close focus mode")} aria-label={copy("Close focus mode")} onClick={() => setFocused(false)}><X size={15} color={A.gray1} /></button>
  </div>;
  const cardTools = <div className="-mr-1.5 -mt-1.5 flex shrink-0 items-center gap-0.5">
    {onAsk && (!empty || above) && <button type="button" className={tool} title={copy("Ask about this")} aria-label={`${copy("Ask about this")}: ${title}`} data-testid={`report-ask-${chart.id}`} onClick={onAsk}><Sparkles size={14} color={A.blue} /></button>}
    {!empty && <RowPopover summary={<><MoreHorizontal size={16} color={A.gray1} aria-hidden="true" /><span className="sr-only">{copy("Chart options")}: {title}</span></>} summaryClassName={`${tool} inline-flex`} panelClassName="flex w-max min-w-40 max-w-64 flex-col p-1" closeOnClick testId={`report-chart-menu-${chart.id}`}>
      {[...tools, { key: "focus", icon: Maximize2, label: "Focus mode", disabled: false, run: () => setFocused(true) }].filter(item => !item.disabled).map(({ key, icon: Icon, label, run }) => <button key={key} type="button" aria-label={`${copy(label)}: ${title}`} onClick={run} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-slate-50 max-sm:min-h-9"><Icon size={14} color={A.gray1} aria-hidden="true" />{copy(label)}</button>)}
    </RowPopover>}
  </div>;
  // The arrow stays on the line of the title's last word, or its last character
  // where a language writes no spaces.
  const lastWord = title.lastIndexOf(" ") + 1 || title.length - 1;
  const note = (inFocus: boolean) => (inFocus ? chart.description : quiet ? undefined : chart.brief || chart.description);
  const header = (inFocus: boolean) => <div className="flex items-start justify-between gap-3">
    <div className="min-w-0">
      <h2 className={`${inFocus ? "text-base" : "text-sm"} font-semibold`} style={{ color: A.label }}>
        <button type="button" onClick={() => onDrill(chart.drilldownPath)} title={copy("View business details")} aria-label={`${title}: ${copy("View business details")}`} className="group text-left transition-colors hover:text-blue-600 max-sm:min-h-9">
          {title.slice(0, lastWord)}<span className="whitespace-nowrap">{title.slice(lastWord)}<ArrowUpRight size={14} aria-hidden="true" className="ml-1 inline text-slate-300 transition-colors group-hover:text-blue-600" /></span>
        </button>
      </h2>
      {note(inFocus) && <p className="mt-0.5 text-[11px] leading-4" style={{ color: A.gray2 }}>{copy(note(inFocus)!)}</p>}
    </div>
    {inFocus ? focusTools : cardTools}
  </div>;
  const footer = partialNotes.length + notes.length > 0 ? <div className="mt-2 space-y-0.5">
    {partialNotes.map(note => <p key={note} className="text-[11px]" style={{ color: A.gray1 }} data-testid="visual-partial-note">{note}</p>)}
    {notes.map(note => <p key={note} className="text-[11px]" style={{ color: A.orange }}>{copy(note)}</p>)}
  </div> : null;
  return <>
    <Card className={`flex min-w-0 flex-col p-4 ${className}`} data-chart-title={title} data-chart-type={chart.type} data-chart-id={chart.id}>
      {header(false)}
      {above}
      {/* Cards in a row are equally tall: the chart sits in the middle. */}
      <div className="mt-3 flex flex-1 flex-col justify-center"><VisualBody chart={chart} context={context} height={height} mode={mode} chartRef={chartRef} onCrossFilter={onCrossFilter} /></div>
      {footer}
    </Card>
    {focused && <div className="fc-overlay-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-[2px]" onMouseDown={event => { if (event.currentTarget === event.target) setFocused(false); }}>
      <div ref={focusDialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`${copy("Focus mode")}: ${title}`} className="fc-dialog-enter outline-none w-full max-w-6xl rounded-2xl bg-white p-6 shadow-2xl">
        {header(true)}
        <div className="mt-4"><VisualBody chart={chart} context={largeContext} height={Math.max(420, Math.round(window.innerHeight * 0.66))} mode={mode} chartRef={focusRef} onCrossFilter={(key, value) => { setFocused(false); onCrossFilter(key, value); }} /></div>
        {footer}
      </div>
    </div>}
  </>;
}
