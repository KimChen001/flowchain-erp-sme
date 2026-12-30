import { A, Card } from "../../components/ui";

export type DueWindow = { key: string; orders: number };

// One strip for the open orders, cut by when they are due: the late ones in
// orange, the rest from dark to light blue as the day is further off. A click
// keeps that part in the list below, a second one lets it go; the strip itself
// stays as it is. A stretch with no order has no part.
const SHADE: Record<string, number> = { d7: 1, d14: 0.7, d21: 0.5, d28: 0.35, later: 0.25 };

export function DueStrip({ title, windows, chosen, name, format, onChoose }: {
  title: string;
  windows: DueWindow[];
  chosen: string;
  name: (key: string) => string;
  format: (value: number) => string;
  onChoose: (key: string) => void;
}) {
  return (
    <Card className="px-3 pb-2 pt-3.5" data-testid="open-po-due">
      <h2 className="px-1 text-sm font-semibold" style={{ color: A.label }}>{title}</h2>
      <div role="group" aria-label={title} className="mt-2 flex">
        {windows.filter(({ key, orders }) => orders > 0 || key === chosen).map(({ key, orders }) => {
          const active = chosen === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              aria-label={`${name(key)} ${format(orders)}`}
              onClick={() => onChoose(key)}
              style={{ flexGrow: Math.max(1, orders) }}
              className={`min-w-14 basis-0 rounded-lg px-1 py-1.5 text-left outline-none transition-[background-color,flex-grow] duration-300 focus-visible:ring-2 focus-visible:ring-blue-500 ${active ? "bg-slate-100" : "hover:bg-slate-50"}`}
            >
              <span
                className="block h-3 rounded transition-opacity duration-300"
                style={{ background: key === "overdue" ? A.orange : key === "none" ? A.gray3 : `rgb(37 99 235 / ${SHADE[key] ?? 1})`, opacity: chosen && !active ? 0.35 : 1 }}
              />
              <span className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-lg font-semibold leading-6 tabular-nums" style={{ color: A.label }}>{format(orders)}</span>
                <span className="text-xs leading-4" style={{ color: active ? A.label : A.sub }}>{name(key)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
