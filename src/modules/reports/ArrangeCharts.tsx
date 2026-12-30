import { useEffect, useRef, useState } from "react";
import { Reorder, useDragControls } from "motion/react";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { A, Field, Modal, inputStyle } from "../../components/ui";
import { listButtonClass } from "../../components/ui/listLayout";

type ArrangedChart = { id: string; title: string };

// Which charts a dashboard shows, and in which order. A row is dragged by its
// grip, or moved with its arrows from the keyboard; the dashboard behind
// follows at once.
export function ArrangeCharts({ open, onClose, charts, hidden, onToggle, onOrder, ranking, onRanking, changed, onReset, copy }: {
  open: boolean;
  onClose: () => void;
  charts: ArrangedChart[];
  hidden: string[];
  onToggle: (id: string) => void;
  onOrder: (ids: string[]) => void;
  /** How many names a ranking lists; left out on a dashboard without one. */
  ranking?: string;
  onRanking: (value: string) => void;
  changed: boolean;
  onReset: () => void;
  copy: (value: string) => string;
}) {
  const saved = charts.map((chart) => chart.id);
  const key = saved.join(",");
  // While a row is dragged the order is kept here; the page takes it once let go.
  const [ids, setIds] = useState(saved);
  const latest = useRef(ids);
  latest.current = ids;
  useEffect(() => setIds(key ? key.split(",") : []), [key]);
  const settle = (next: string[]) => { if (next.join(",") !== key) onOrder(next); };
  const move = (index: number, step: -1 | 1) => {
    const next = [...ids];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    setIds(next);
    settle(next);
  };
  const byId = new Map(charts.map((chart) => [chart.id, chart]));
  const rows = ids.filter((id) => byId.has(id));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={copy("调整当前视图")}
      width={440}
      footer={<button type="button" className={`${listButtonClass.secondary} disabled:opacity-50`} disabled={!changed} onClick={onReset}>{copy("Restore default layout")}</button>}
    >
      <div data-testid="dashboard-configuration">
        {ranking && (
          <div className="mb-3">
            <Field label={copy("Ranking size")}>
              <select value={ranking} onChange={(event) => onRanking(event.target.value)} className="w-full" style={inputStyle}>
                {["5", "10", "20"].map((value) => <option key={value} value={value}>Top {value}</option>)}
              </select>
            </Field>
          </div>
        )}
        <Reorder.Group as="ul" axis="y" values={rows} onReorder={setIds} className="-mx-2" data-testid="chart-configuration">
          {rows.map((id, index) => (
            <ChartRow
              key={id}
              id={id}
              title={copy(byId.get(id)!.title)}
              shown={!hidden.includes(id)}
              first={index === 0}
              last={index === rows.length - 1}
              onToggle={() => onToggle(id)}
              onMove={(step) => move(index, step)}
              onDrop={() => settle(latest.current)}
              copy={copy}
            />
          ))}
        </Reorder.Group>
      </div>
    </Modal>
  );
}

function ChartRow({ id, title, shown, first, last, onToggle, onMove, onDrop, copy }: {
  id: string;
  title: string;
  shown: boolean;
  first: boolean;
  last: boolean;
  onToggle: () => void;
  onMove: (step: -1 | 1) => void;
  onDrop: () => void;
  copy: (value: string) => string;
}) {
  const grip = useDragControls();
  const arrow = "rounded-md p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-25 max-sm:p-2.5";
  return (
    <Reorder.Item
      as="li"
      value={id}
      dragListener={false}
      dragControls={grip}
      onDragEnd={onDrop}
      whileDrag={{ boxShadow: "0 8px 24px rgba(15,23,42,0.16)" }}
      className="flex min-h-11 select-none items-center rounded-lg bg-white pr-1"
      data-testid={`arrange-${id}`}
    >
      {!(first && last) && <span aria-hidden="true" onPointerDown={(event) => grip.start(event)} className="cursor-grab touch-none px-2 py-3 text-slate-400 hover:text-slate-600 active:cursor-grabbing"><GripVertical size={15} /></span>}
      <label className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2 text-[13px] ${first && last ? "pl-2" : ""}`}>
        <input type="checkbox" checked={shown} onChange={onToggle} />
        <span className="min-w-0 leading-5" style={{ color: shown ? A.label : A.sub }}>{title}</span>
      </label>
      {!(first && last) && <>
        <button type="button" className={arrow} title={copy("Move up")} aria-label={`${copy("Move up")} ${title}`} disabled={first} onClick={() => onMove(-1)}><ChevronUp size={14} /></button>
        <button type="button" className={arrow} title={copy("Move down")} aria-label={`${copy("Move down")} ${title}`} disabled={last} onClick={() => onMove(1)}><ChevronDown size={14} /></button>
      </>}
    </Reorder.Item>
  );
}
