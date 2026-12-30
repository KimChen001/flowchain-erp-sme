import { useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { useI18n } from "../../i18n/I18n";
import { Reveal } from "../motion/Motion";
import { useConfirm } from "../ui/ConfirmDialog";
import { listButtonClass } from "../ui/listLayout";
import { A } from "../ui/tokens";
import { runEach, sharedTotal, tickRange } from "./runEach";

// One step on several rows of a list: tick them, press the step in the bar
// that comes up at the foot of the window, read what it covers, confirm. Only
// a row with a step this person may take has a box. A record the server
// refuses stays ticked, with its reason, and the others go through.

type Pair = readonly [english: string, chinese: string];
export type BulkStep = "submit" | "approve" | "issue" | "order" | "confirm";

const STEPS: BulkStep[] = ["approve", "submit", "issue", "order", "confirm"];
const WORDS: Record<BulkStep, { action: Pair; title: Pair; body?: Pair; running: Pair; done: Pair; part: Pair }> = {
  approve: {
    action: ["Approve", "批准"],
    title: ["Approve {count}?", "批准{count}？"],
    running: ["Approving {n} of {total}…", "正在批准第 {n} 张，共 {total} 张…"],
    done: ["Approved {count}", "已批准{count}"],
    part: ["Approved {n} of {total}", "已批准 {n} 张，共 {total} 张"],
  },
  submit: {
    action: ["Submit for approval", "提交审批"],
    title: ["Submit {count} for approval?", "提交{count}进行审批？"],
    running: ["Submitting {n} of {total}…", "正在提交第 {n} 张，共 {total} 张…"],
    done: ["Submitted {count} for approval", "已提交{count}"],
    part: ["Submitted {n} of {total}", "已提交 {n} 张，共 {total} 张"],
  },
  issue: {
    action: ["Mark as issued", "标记为已下达"],
    title: ["Mark {count} as issued?", "将{count}标记为已下达？"],
    body: ["Do this once each order has been sent to its supplier.", "请在订单都已发给供应商后再标记。"],
    running: ["Marking {n} of {total}…", "正在标记第 {n} 张，共 {total} 张…"],
    done: ["Marked {count} as issued", "已将{count}标记为已下达"],
    part: ["Marked {n} of {total} as issued", "已标记 {n} 张，共 {total} 张"],
  },
  order: {
    action: ["Create orders", "生成采购订单"],
    title: ["Create purchase orders from {count}?", "从{count}生成采购订单？"],
    body: ["Each request gets an order of its own, one per supplier and delivery place. Nothing is sent to a supplier.", "每张申请单独生成订单，每个供应商和收货地点一张。不会向供应商发送任何内容。"],
    running: ["Creating orders, {n} of {total}…", "正在生成第 {n} 张，共 {total} 张…"],
    done: ["Created purchase orders from {count}", "已从{count}生成采购订单"],
    part: ["Created orders from {n} of {total}", "已生成 {n} 张，共 {total} 张"],
  },
  confirm: {
    action: ["Confirm", "确认订单"],
    title: ["Confirm {count}?", "确认{count}？"],
    body: ["Stock can then be reserved and shipped for them.", "确认后即可为订单预留库存和发货。"],
    running: ["Confirming {n} of {total}…", "正在确认第 {n} 张，共 {total} 张…"],
    done: ["Confirmed {count}", "已确认{count}"],
    part: ["Confirmed {n} of {total}", "已确认 {n} 张，共 {total} 张"],
  },
};
const COPY = {
  selected: ["{n} selected", "已选 {n} 张"],
  selectPage: ["Select all on this page", "全选本页"],
  select: ["Select {name}", "选择 {name}"],
  clear: ["Clear", "清除"],
  goBack: ["Go back", "返回"],
  total: ["Total", "合计"],
  more: ["and {n} more", "另有 {n} 张"],
  left: ["{n} not tried", "{n} 张未处理"],
} as const satisfies Record<string, Pair>;

// The bar has one blue button; the others are light on its dark ground.
export const bulkButtonClass = "inline-flex h-8 items-center rounded-lg bg-white/10 px-3 text-[13px] font-medium text-white hover:bg-white/20 disabled:opacity-60 max-sm:h-9";

// Reasons a message lists before it says how many more there are.
const REASONS_SHOWN = 3;

export type BulkLine = { name: string; detail?: string; amount?: number | null; currency?: string | null; note?: ReactNode };

export function useBulkSteps<T>({ rows, pageRows, idOf, lineOf, stepOf, noun, money, send, reasonOf, reload, testId }: {
  /** Every row read; where that is the whole list, a tick outlives a filter or a page turn. */
  rows: T[];
  pageRows: T[];
  idOf: (row: T) => string;
  /** The row as the confirmation lists it. */
  lineOf: (row: T) => BulkLine;
  /** The step this person may take on the row now, if any. */
  stepOf: (row: T) => BulkStep | null;
  /** English one and many, Chinese with its measure word. */
  noun: { one: string; many: string; zh: string };
  money: (amount: number, currency: string) => string;
  send: (row: T, step: BulkStep) => Promise<unknown>;
  reasonOf: (error: unknown) => string;
  reload: () => unknown;
  testId: string;
}) {
  const { language, formatNumber } = useI18n();
  const say = (pair: Pair, values: Record<string, string | number> = {}) =>
    pair[language === "en-US" ? 0 : 1].replace(/\{(\w+)\}/g, (_, name) => (typeof values[name] === "number" ? formatNumber(values[name] as number) : String(values[name] ?? "")));
  const counted = (n: number) => (language === "en-US" ? `${formatNumber(n)} ${n === 1 ? noun.one : noun.many}` : ` ${formatNumber(n)} ${noun.zh}`);
  const dialog = useConfirm();
  const [ids, setIds] = useState<string[]>([]);
  const [running, setRunning] = useState<{ step: BulkStep; n: number; total: number } | null>(null);
  const last = useRef("");

  const tickable = (row: T) => stepOf(row) !== null;
  const ticked = rows.filter((row) => ids.includes(idOf(row)) && tickable(row));
  const pageIds = pageRows.filter(tickable).map(idOf);
  const onPage = pageIds.filter((id) => ids.includes(id)).length;
  // The boxes take their room only on a page that has any.
  const shown = pageIds.length > 0;
  const turn = (changed: string[], on: boolean) =>
    setIds((current) => (on ? [...current, ...changed.filter((id) => !current.includes(id))] : current.filter((id) => !changed.includes(id))));

  const run = async (step: BulkStep, chosen: T[]) => {
    const lines = chosen.map(lineOf);
    const total = sharedTotal(lines);
    const words = WORDS[step];
    const agreed = await dialog.confirm({
      title: say(words.title, { count: counted(chosen.length) }),
      description: (
        <>
          {words.body && <p className="mb-2">{say(words.body)}</p>}
          <ul className="-mr-2 max-h-[38vh] overflow-y-auto pr-2" data-testid={`${testId}-lines`}>
            {lines.map((line, index) => (
              <li key={index} className="border-t border-slate-100 py-1.5 text-[13px] leading-5 first:border-t-0">
                <div className="flex items-baseline gap-3">
                  <span className="shrink-0 font-medium tabular-nums text-slate-900">{line.name}</span>
                  <span className="min-w-0 flex-1 truncate text-slate-500" title={line.detail}>{line.detail}</span>
                  {typeof line.amount === "number" && <span className="shrink-0 tabular-nums text-slate-900">{money(line.amount, line.currency || "")}</span>}
                </div>
                {line.note}
              </li>
            ))}
          </ul>
          {total && (
            <div className="flex justify-between border-t border-slate-200 pt-1.5 text-[13px] font-semibold text-slate-900" data-testid={`${testId}-total`}>
              <span>{say(COPY.total)}</span>
              <span className="tabular-nums">{money(total.amount, total.currency)}</span>
            </div>
          )}
        </>
      ),
      confirmLabel: say(words.action),
      cancelLabel: say(COPY.goBack),
      testId: `${testId}-dialog`,
    });
    if (!agreed) return;
    setRunning({ step, n: 1, total: chosen.length });
    try {
      const result = await runEach(chosen, (row) => send(row, step), (finished) => setRunning({ step, n: Math.min(finished + 1, chosen.length), total: chosen.length }));
      turn(result.done.map(idOf), false);
      if (!result.refused.length) {
        toast.success(say(words.done, { count: counted(result.done.length) }));
      } else {
        const rest = result.refused.length - REASONS_SHOWN;
        toast.error(say(words.part, { n: result.done.length, total: chosen.length }), {
          description: (
            <ul data-testid={`${testId}-refused`}>
              {result.refused.slice(0, REASONS_SHOWN).map(({ record, error }) => <li key={idOf(record)}>{lineOf(record).name}: {reasonOf(error)}</li>)}
              {rest > 0 && <li>{say(COPY.more, { n: rest })}</li>}
              {result.left.length > 0 && <li>{say(COPY.left, { n: result.left.length })}</li>}
            </ul>
          ),
        });
      }
      await reload();
    } finally {
      setRunning(null);
    }
  };

  const box = "h-4 w-4 shrink-0 cursor-pointer";
  // The header's box: every row of this page that has one.
  const headTick = shown ? (
    <span className="inline-flex w-6 shrink-0 items-center align-middle">
      <input
        type="checkbox"
        className={box}
        ref={(input) => { if (input) input.indeterminate = onPage > 0 && onPage < pageIds.length; }}
        checked={onPage === pageIds.length}
        disabled={Boolean(running)}
        onChange={(event) => turn(pageIds, event.target.checked)}
        aria-label={say(COPY.selectPage)}
        data-testid={`${testId}-select-page`}
      />
    </span>
  ) : null;
  // A row's box. In the table a row without one keeps its place, so the names
  // line up; on a phone each row is a card, and its name starts at the edge
  // like the lines under it.
  const tick = (row: T) => {
    if (!shown) return null;
    const id = idOf(row);
    return (
      <span className={`inline-flex w-6 shrink-0 items-center ${tickable(row) ? "" : "max-sm:hidden"}`}>
        {tickable(row) && (
          <label className="-m-2.5 inline-flex cursor-pointer p-2.5">
            <input
              type="checkbox"
              className={box}
              checked={ids.includes(id)}
              disabled={Boolean(running)}
              onChange={(event) => {
                turn(tickRange(pageIds, last.current, id, Boolean((event.nativeEvent as MouseEvent).shiftKey)), event.target.checked);
                last.current = id;
              }}
              aria-label={say(COPY.select, { name: lineOf(row).name })}
              data-testid={`${testId}-select-${id}`}
            />
          </label>
        )}
      </span>
    );
  };

  // Comes up at the foot of the window with the first box ticked, so it is in
  // sight wherever in the list the box is; clear of the assistant's button.
  // Below zero: the page keeps 80 to 96 px free under its content.
  const bar = (extra?: (ticked: T[]) => ReactNode) => {
    const steps = STEPS.map((step) => ({ step, chosen: ticked.filter((row) => stepOf(row) === step) })).filter(({ chosen }) => chosen.length > 0);
    return (
      <div className="pointer-events-none sticky -bottom-[76px] z-30 flex justify-center pl-3 pr-[72px] sm:pr-40">
        <Reveal open={ticked.length > 0 || Boolean(running)}>
          <div className="pointer-events-auto relative my-2 flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 overflow-hidden rounded-2xl bg-slate-900 py-2 pl-4 pr-2 text-[13px] text-white" data-testid={`${testId}-bar`} role="status">
            {running ? (
              <>
                <span className="pr-2 tabular-nums">{say(WORDS[running.step].running, { n: running.n, total: running.total })}</span>
                <motion.span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 origin-left" style={{ background: A.blue }} initial={{ scaleX: 0 }} animate={{ scaleX: running.n / running.total }} />
              </>
            ) : (
              <>
                <span className="whitespace-nowrap tabular-nums">{say(COPY.selected, { n: ticked.length })}</span>
                <span className="flex flex-wrap items-center gap-1 whitespace-nowrap">
                  {steps.map(({ step, chosen }, index) => (
                    <button key={step} type="button" className={index ? bulkButtonClass : listButtonClass.primary} onClick={() => void run(step, chosen)} data-testid={`${testId}-${step}`}>
                      {/* How many it covers, when that is not all of them. */}
                      {say(WORDS[step].action)}{chosen.length < ticked.length ? ` (${formatNumber(chosen.length)})` : ""}
                    </button>
                  ))}
                  {extra?.(ticked)}
                  <button type="button" className="inline-flex h-8 items-center rounded-lg px-3 text-[13px] text-slate-300 hover:bg-white/10 hover:text-white max-sm:h-9" onClick={() => setIds([])} data-testid={`${testId}-clear`}>
                    {say(COPY.clear)}
                  </button>
                </span>
              </>
            )}
          </div>
        </Reveal>
      </div>
    );
  };

  return { headTick, tick, bar, clear: () => setIds([]), dialog: dialog.element };
}
