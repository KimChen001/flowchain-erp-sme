import { A, Card } from '../../components/ui';
import type { GovernedReport } from './governedReports';
import type { ReportFigure } from './OverviewFigures';

type Item = NonNullable<GovernedReport['attention']>[number];

const COLUMNS: Record<number, string> = { 2: '@lg:grid-cols-2', 3: '@lg:grid-cols-3', 4: '@lg:grid-cols-4', 5: '@lg:grid-cols-5', 6: '@lg:grid-cols-6' };

// What needs a look, the page's one dark card: each line opens its list. A
// list where the card is narrow, beside the leading chart; one row where it is wide.
export function OverviewAttention({ items, figures = [], copy, onDrill, className = '' }: { items: Item[]; figures?: ReportFigure[]; copy: (value: string) => string; onDrill: (path: string) => void; className?: string }) {
  const lines = [
    ...items.map((item) => ({ id: item.id, testId: undefined, label: item.label, value: String(item.count), none: !item.count, note: '', path: item.path, title: item.id === 'items_to_reorder' ? copy("Items to reorder is today's list, whatever the filters.") : copy(item.action) })),
    ...figures.map(({ item, shown, noFigure, context }) => ({ id: item.id, testId: `report-kpi-${item.id}`, label: item.label, value: noFigure ? '—' : shown, none: noFigure || !item.currentValue, note: context, path: item.drilldownPath, title: noFigure ? shown : undefined })),
  ];
  return <Card className={`@container flex min-w-0 flex-col p-4 ${className}`} style={{ background: A.sidebar, color: '#ffffff' }} data-testid="overview-attention">
    <h2 className="text-sm font-semibold">{copy('Needs attention')}</h2>
    {/* A reader who may not read a subject gets no figure for it, so there may be fewer lines. */}
    <div className={`-mx-2 mt-1 grid flex-1 ${COLUMNS[lines.length] || ''}`}>{lines.map((line) => (
      <button key={line.id} type="button" onClick={() => onDrill(line.path)} title={line.title} data-testid={line.testId}
        className="flex min-w-0 items-center justify-between gap-3 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-white/10 @lg:flex-col-reverse @lg:items-start @lg:justify-end @lg:gap-0.5">
        <span className="min-w-0 text-[13px] leading-5 text-white/75 @lg:text-xs">{copy(line.label)}{line.note && <span className="block text-[11px] leading-4 text-white/50">{line.note}</span>}</span>
        <span className={`shrink-0 text-xl font-semibold leading-7 tabular-nums ${line.none ? 'text-white/40' : 'text-white'}`} data-testid={line.testId && 'report-kpi-value'}>{line.value}</span>
      </button>
    ))}</div>
  </Card>;
}
