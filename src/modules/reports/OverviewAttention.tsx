import type { GovernedReport } from './governedReports';

// What needs a look, as one row of figures: each opens its list.
export function OverviewAttention({ items, copy, onDrill }: { items: NonNullable<GovernedReport['attention']>; copy: (value: string) => string; onDrill: (path: string) => void }) {
  return <section className="rounded-2xl border border-slate-200 bg-white px-2 pb-2 pt-3" data-testid="overview-attention">
    <h2 className="px-2 text-sm font-semibold text-slate-900">{copy('Needs attention')}</h2>
    {/* A reader who may not read a subject gets no figure for it, so there may be fewer than four. */}
    <div className={`mt-1 grid grid-cols-2 gap-1 ${items.length === 4 ? "sm:grid-cols-4" : items.length === 3 ? "sm:grid-cols-3" : ""}`}>{items.map((item) => (
      <button key={item.id} type="button" onClick={() => onDrill(item.path)} title={item.id === 'items_to_reorder' ? copy("Items to reorder is today's list, whatever the filters.") : copy(item.action)}
        className="group min-w-0 rounded-xl px-2 py-2 text-left transition-colors hover:bg-slate-50">
        <span className={`block text-xl font-semibold tabular-nums ${item.count ? 'text-slate-900' : 'text-slate-400'}`}>{item.count}</span>
        <span className="block text-xs text-slate-600 group-hover:text-blue-600">{copy(item.label)}</span>
      </button>
    ))}</div>
  </section>;
}
