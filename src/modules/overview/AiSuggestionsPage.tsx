import { useEffect, useState } from "react";
import { Link } from "react-router";
import { RefreshCw } from "lucide-react";
import { A, Card } from "../../components/ui";
import { LinkList } from "../../components/ui/LinkList";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";
import { useDocumentNumbers } from "../../lib/documentNumbers";
import { todayDateText, todayDateTone, useTodayCopy, type TodayCopyKey, type TodayDated } from "./todayCopy";
import { firstRowsByKind, todayTileCounts } from "./todayRows";

type WorkItem = TodayDated & { id: string; entityType: string; recordId: string; label: string; name: string | null; href: string };
type HomeOverview = { today?: string; workItems: WorkItem[]; workTotal: number; overdue: number; decisions?: { available: boolean; waiting?: Array<{ key: string }>; setAside?: Array<{ key: string; row: { overdueDays: number } }> } };

// AI priorities: the first rows of Today's work (GET /api/home/overview, the
// rules the rest of the app uses), the same rows Today shows before "Show
// all": the earliest row of every kind of work, then the next earliest
// (firstRowsByKind), each with its date and opening its record, with links to
// Today and the reorder list. Nothing is made up here:
// no row appears that Today does not list.
const SHOWN = 5;
// English source copy with its Chinese translation.
const COPY = {
  en: {
    title: "Priorities from Today's work",
    body: "The actions below come from Today's work: purchase orders past or near their date, items to reorder, supplier and customer invoices and sales orders to ship. Each row opens its record.",
    summary: "{total} actions need attention, {overdue} of them overdue.",
    summaryOne: "1 action needs attention.",
    summaryOneOverdue: "1 action needs attention, and it is overdue.",
    shownNote: "The first {shown} of {total}, as Today shows them: every kind of work, earliest date first.",
    seeAll: "See all {total} on Today",
    openToday: "Open Today's work",
    openReorder: "Open the reorder list",
    none: "Nothing needs attention right now",
    decisionsOne: "1 of them waits for your decision on Today, with a drafted next step.",
    decisionsMany: "{n} of them wait for your decision on Today, each with a drafted next step.",
    openDecisions: "Open Today's decisions",
    noneNote: "When a purchase order is due, an item needs reordering or an invoice waits, it is listed here.",
    loading: "Loading priorities",
    failed: "Could not load priorities",
    retry: "Retry",
  },
  zh: {
    title: "今日需处理中的重点",
    body: "以下事项来自今日需处理：逾期或即将到期的采购订单、需补货物料、采购发票和销售发票，以及待发货的销售订单。每行可打开对应记录。",
    summary: "共有 {total} 项需处理，其中 {overdue} 项已逾期。",
    summaryOne: "共有 1 项需处理。",
    summaryOneOverdue: "共有 1 项需处理，且已逾期。",
    shownNote: "显示 {total} 项中的前 {shown} 项，与今日需处理相同：包含每一类事项，日期最早的在前。",
    seeAll: "在今日页查看全部 {total} 项",
    openToday: "打开今日需处理",
    openReorder: "打开补货清单",
    none: "暂无需要处理的事项",
    decisionsOne: "其中 1 项在今日页“等你决定”，已起草下一步。",
    decisionsMany: "其中 {n} 项在今日页“等你决定”，每项都已起草下一步。",
    openDecisions: "打开今日页的待决定事项",
    noneNote: "采购订单到期、物料需要补货或发票待处理时，会显示在这里。",
    loading: "正在加载重点事项",
    failed: "重点事项加载失败",
    retry: "重试",
  },
};

export default function AiSuggestionsPage() {
  const { language, locale } = useI18n();
  const copy = COPY[language === "zh-CN" ? "zh" : "en"];
  // A whole sentence with its figures filled in.
  const fill = (template: string, values: Record<string, string>) => Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), template);
  const t = useTodayCopy();
  const count = new Intl.NumberFormat(locale);
  const [overview, setOverview] = useState<HomeOverview | null>(null);
  const [state, setState] = useState<"loading" | "loaded" | "error">("loading");
  const load = async () => {
    setState("loading");
    try { setOverview(await apiJson<HomeOverview>("/api/home/overview")); setState("loaded"); } catch { setOverview(null); setState("error"); }
  };
  useEffect(() => { void load(); }, []);
  // A row with a decision card, or set aside, has left Today's work list
  // (DecisionCards.tsx), so it is not among these rows either.
  const decided = new Set(overview?.decisions?.available ? [...(overview.decisions.waiting || []), ...(overview.decisions.setAside || [])].map((entry) => entry.key) : []);
  // The decision cards are counted in the summary and shown on Today, not here.
  const waitingDecisions = overview?.decisions?.available ? (overview.decisions.waiting || []).length : 0;
  const items = (overview?.workItems || []).filter((item) => !decided.has(`${item.kind}:${item.recordId}`));
  const today = overview?.today || "";
  // Today's first rows: the earliest of every kind, then the next earliest.
  const shown = firstRowsByKind(items, SHOWN);
  const shownNumber = useDocumentNumbers(shown.filter((item) => item.label === item.recordId).map((item) => [item.entityType, item.recordId] as const));
  const labelOf = (item: WorkItem) => item.label === item.recordId ? shownNumber(item.entityType, item.recordId) || item.label : item.label;
  // The summary counts what Today's tiles count (Today's work and its
  // decisions, less what was set aside); the note under the list counts the
  // rows the list draws from (design audit L6-04).
  const { work: total, overdue } = todayTileCounts(overview, items.length);
  const reorder = items.some((item) => item.kind === "reorder_now");
  const linkClass = "text-xs font-semibold text-blue-600 hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center";

  return <div className="space-y-4" data-testid="ai-priorities">
    <Card className="p-1.5">
      {/* The tab names the page; the first line says how much there is. */}
      <h2 className="sr-only">{copy.title}</h2>
      <p className="sr-only">{copy.body}</p>
      {state === "loading" && <p className="py-8 text-center text-xs" style={{ color: A.sub }}>{copy.loading}</p>}
      {state === "error" && <div className="py-8 text-center"><p className="text-sm font-semibold">{copy.failed}</p><button type="button" onClick={() => void load()} className="mt-2 inline-flex items-center gap-1 text-xs text-blue-600"><RefreshCw size={13} />{copy.retry}</button></div>}
      {state === "loaded" && total > 0 && <div className="px-3 pb-2 pt-2">
        <p className="text-[15px] font-semibold leading-6" data-testid="ai-priorities-summary">{total === 1 ? (overdue ? copy.summaryOneOverdue : copy.summaryOne) : fill(copy.summary, { total: count.format(total), overdue: count.format(overdue) })}</p>
        {waitingDecisions > 0 && <p className="text-xs leading-5" style={{ color: A.sub }} data-testid="ai-priorities-decisions">
          {waitingDecisions === 1 ? copy.decisionsOne : fill(copy.decisionsMany, { n: count.format(waitingDecisions) })}{" "}
          <Link to="/app/overview/risks#today-decisions" className="whitespace-nowrap font-semibold text-blue-600 hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center">{copy.openDecisions} →</Link>
        </p>}
      </div>}
      {state === "loaded" && !items.length && !waitingDecisions && <div className="py-8 text-center"><p className="text-sm" style={{ color: A.sub }}>{copy.none}</p><p className="mx-auto mt-1 max-w-md text-xs" style={{ color: A.gray2 }}>{copy.noneNote}</p></div>}
      {state === "loaded" && items.length > 0 && <>
        <LinkList testId="ai-priorities-list" items={shown.map((item) => {
          const color = todayDateTone(item, today).color;
          return { key: item.id, kind: item.kind, to: item.href, dot: color, detail: item.name,
            title: <>{t(`kind_${item.kind}` as TodayCopyKey)} <span className="whitespace-nowrap font-medium" style={{ color: A.blue }}>{labelOf(item)}</span></>,
            end: <span style={{ color }} data-testid="ai-priorities-date">{todayDateText(t.language, locale, item, today)}</span> };
        })} />
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 pb-2 pt-2" title={items.length > shown.length ? fill(copy.shownNote, { shown: count.format(shown.length), total: count.format(items.length) }) : undefined}><Link to="/app/overview/risks" className={linkClass}>{items.length > shown.length ? fill(copy.seeAll, { total: count.format(items.length) }) : copy.openToday} →</Link>{reorder && <Link to="/app/inventory/reorder" className={linkClass}>{copy.openReorder} →</Link>}</div>
      </>}
    </Card>
  </div>;
}
