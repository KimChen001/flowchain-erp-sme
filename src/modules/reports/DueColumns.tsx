import { A, Card } from "../../components/ui";

export type DueWindow = { key: string; orders: number };

// When the open orders are due: a column for each stretch of days, the late
// ones in orange. A click keeps that stretch in the list below, a second one
// lets it go; the columns themselves stay as they are.
export function DueColumns({ title, windows, chosen, name, format, onChoose }: {
  title: string;
  windows: DueWindow[];
  chosen: string;
  name: (key: string) => string;
  format: (value: number) => string;
  onChoose: (key: string) => void;
}) {
  const top = Math.max(1, ...windows.map((window) => window.orders));
  return (
    <Card className="px-3 pb-3 pt-4 sm:px-4" data-testid="open-po-due">
      <h2 className="px-1 text-sm font-semibold" style={{ color: A.label }}>{title}</h2>
      <div role="group" aria-label={title} className="mt-1 grid auto-cols-fr grid-flow-col gap-1 sm:gap-2">
        {windows.map(({ key, orders }) => {
          const active = chosen === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              aria-label={`${name(key)} ${format(orders)}`}
              disabled={!orders && !active}
              onClick={() => onChoose(key)}
              className={`flex min-w-0 flex-col items-center rounded-lg px-0.5 pb-2 text-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 ${active ? "bg-slate-100" : "enabled:hover:bg-slate-50"}`}
            >
              <span className="flex h-24 w-full max-w-16 flex-col justify-end">
                <span className="text-sm font-semibold tabular-nums" style={{ color: orders ? A.label : A.sub }}>{format(orders)}</span>
                <span
                  className="mt-1 block rounded-md transition-[height,opacity] duration-300"
                  style={{
                    height: orders ? Math.max(6, (orders / top) * 60) : 2,
                    background: !orders ? A.gray3 : key === "overdue" ? A.orange : A.blue,
                    opacity: chosen && !active ? 0.35 : 1,
                  }}
                />
              </span>
              <span className="mt-1.5 text-xs leading-4" style={{ color: active ? A.label : A.sub }}>{name(key)}</span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
