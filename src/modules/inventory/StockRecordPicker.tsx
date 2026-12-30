import { useState } from "react";
import { Search } from "lucide-react";
import { A } from "../../components/ui";

export type StockRecord = { id: string; sku: string; name?: string; location: string; available: string };

// A list this long is searched rather than read.
const SEARCH_FROM = 8;

// The stock records a count covers: ticked one by one, or all the ones the
// search finds at once. What is ticked stays ticked while searching.
export function StockRecordPicker({ records, chosen, onChange, say, testId }: {
  records: StockRecord[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  say: (en: string, zh: string) => string;
  testId: string;
}) {
  const [search, setSearch] = useState("");
  const words = search.trim().toLowerCase();
  const shown = words ? records.filter((row) => [row.sku, row.name, row.location].some((value) => String(value || "").toLowerCase().includes(words))) : records;
  const picked = new Set(chosen);
  const ticked = shown.filter((row) => picked.has(row.id)).length;
  const all = shown.length > 0 && ticked === shown.length;
  const toggleAll = () => {
    const ids = new Set(shown.map((row) => row.id));
    onChange(all ? chosen.filter((id) => !ids.has(id)) : [...new Set([...chosen, ...ids])]);
  };
  return (
    <div>
      {records.length >= SEARCH_FROM && (
        <label className="mb-3 flex h-9 items-center gap-2 rounded-xl border bg-white px-3 focus-within:border-blue-500" style={{ borderColor: A.border }}>
          <Search size={14} aria-hidden="true" style={{ color: A.gray2 }} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label={say("Search stock records", "搜索库存记录")} placeholder={say("Item, SKU or location", "物料、SKU 或库位")} className="min-w-0 flex-1 bg-transparent text-[13px] outline-none" />
        </label>
      )}
      {records.length > 1 && shown.length > 0 && (
        <label className="flex min-h-10 cursor-pointer items-center gap-3 border-b text-[13px] font-medium" style={{ borderColor: A.border, color: A.label }}>
          <input type="checkbox" checked={all} ref={(box) => { if (box) box.indeterminate = ticked > 0 && !all; }} onChange={toggleAll} data-testid={`${testId}-all`} />
          <span className="flex-1">{say("Select all", "全选")}</span>
          <span className="text-xs font-normal tabular-nums" style={{ color: A.sub }} data-testid={`${testId}-chosen`} aria-live="polite">{say(`${chosen.length} of ${records.length} selected`, `已选 ${chosen.length} / ${records.length}`)}</span>
        </label>
      )}
      {/* A long list scrolls in place, so Save stays in sight. */}
      <div className="-mx-2 max-h-[26rem] divide-y divide-slate-100 overflow-y-auto px-2" data-testid={testId}>
        {shown.map((row) => (
          <label key={row.id} className="-mx-2 flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-[13px] transition-colors hover:bg-slate-50">
            <input type="checkbox" checked={picked.has(row.id)} onChange={(event) => onChange(event.target.checked ? [...chosen, row.id] : chosen.filter((id) => id !== row.id))} />
            <span className="min-w-0 flex-1">
              <span className="block truncate" style={{ color: A.label }}>{row.name || row.sku}</span>
              <span className="block truncate text-xs" style={{ color: A.sub }}>{[row.name ? row.sku : "", row.location].filter(Boolean).join(" · ")}</span>
            </span>
            <span className="shrink-0 text-xs tabular-nums" style={{ color: A.sub }}>{row.available}</span>
          </label>
        ))}
      </div>
      {!shown.length && <p className="py-6 text-center text-[13px]" style={{ color: A.sub }}>{say("No stock record matches", "没有符合的库存记录")}</p>}
    </div>
  );
}
