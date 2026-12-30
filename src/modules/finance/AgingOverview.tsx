import { useState } from "react";
import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { A, Card } from "../../components/ui";
import { useI18n } from "../../i18n/I18n";
import { PALETTE } from "../reports/charts/chartOptions";
import { formatMetric } from "../reports/currencyFormatting.mjs";

export type AgingBucketKey = "current" | "1_30" | "31_60" | "61_90" | "90_plus";
export type AgingGroup = {
  currency: string;
  count: number;
  amount: string | null;
  buckets: Array<{ bucket: AgingBucketKey; count: number; amount: string | null }>;
};
export type AgingView = { readable: boolean; amountsVisible: boolean; groups: AgingGroup[] };
// payables: to pay; heldForMatch: supplier invoices held by a match
// exception; payablesWithHeld: the two together, what we owe in all.
export type LandingAging = { asOf: string; receivables: AgingView; payables: AgingView; heldForMatch?: AgingView; payablesWithHeld?: AgingView };

const COPY = {
  title: ["What is owed, by days past due", "按逾期天数的欠款"],
  caption: ["Still owed, by days past the due date, as of {day}", "按到期日后天数统计的未结金额，截至 {day}"],
  receivables: ["Owed to us", "客户欠我们"],
  payables: ["We owe", "我们欠供应商"],
  heldRow: ["Held (match exception)", "冻结（匹配例外）"],
  heldNote: ["Supplier invoices received but held by a price or quantity difference. They are not in To pay until approved.", "已收到、但因价格或数量差异被扣住的采购发票，批准前不计入待付款。"],
  current: ["Not yet due", "未到期"],
  days1: ["1–30 days overdue", "逾期 1–30 天"],
  days31: ["31–60 days overdue", "逾期 31–60 天"],
  days61: ["61–90 days overdue", "逾期 61–90 天"],
  days90: ["Over 90 days overdue", "逾期 90 天以上"],
  nothingOwed: ["Nothing is owed to us.", "暂无未收的应收款。"],
  nothingToPay: ["Nothing to pay.", "暂无待付的应付款。"],
  hidden: ["Not available to your role.", "当前角色无权查看。"],
  counts: ["Amounts hidden for your role; the bar shows the number of invoices.", "当前角色无权查看金额，条形按发票张数显示。"],
  invoiceOne: ["1 invoice", "1 张发票"],
  invoiceMany: ["{n} invoices", "{n} 张发票"],
} as const;
type CopyKey = keyof typeof COPY;

// The aging page's buckets in order, each with its label and palette colour:
// teal while not yet due, then amber, orange, pink and red as it ages.
const AGING_BUCKETS: ReadonlyArray<readonly [AgingBucketKey, CopyKey, string]> = [
  ["current", "current", PALETTE[1]],
  ["1_30", "days1", PALETTE[2]],
  ["31_60", "days31", PALETTE[7]],
  ["61_90", "days61", PALETTE[4]],
  ["90_plus", "days90", PALETTE[9]],
];
// The same colours on the receivables aging page.
export const AGING_COLORS = Object.fromEntries(AGING_BUCKETS.map(([bucket, , color]) => [bucket, color])) as Record<AgingBucketKey, string>;
// Held invoices are owed but not payable yet: grey, after the buckets.
const HELD_COLOR = "#94a3b8";

// One amount per currency, never added across currencies: "£1,200.00 ·
// $300.00", in the app's money format. With nothing owed it reads zero in the
// workspace's one currency, or a bare 0 when there is no single currency.
export function amountsByCurrency(
  rows: Array<{ currency: string; amount: string | null | undefined }>,
  { locale, language, currencies = [] }: { locale: string; language: string; currencies?: string[] },
) {
  const shown = rows.filter((row) => row.amount !== null && row.amount !== undefined && Number.isFinite(Number(row.amount)));
  if (!shown.length) return currencies.length === 1 ? formatMetric(0, "currency", currencies[0], { locale, language }) : "0";
  return shown.map((row) => formatMetric(Number(row.amount), "currency", row.currency, { locale, language })).join(" · ");
}

// How wide a part of the bar is: its amount, or its invoice count when
// amounts are hidden.
export function agingWeight(row: { count: number; amount: string | null }, amountsVisible: boolean) {
  const weight = amountsVisible ? Number(row.amount) : row.count;
  return Number.isFinite(weight) && weight > 0 ? weight : 0;
}

type Part = { key: string; label: string; color: string; to: string; count: number; amount: string | null; title: string };

// One side of what is owed: its total, a bar split by how late it
// is, and the parts of the bar that hold something. Pointing at a part, or
// moving to it with the keyboard, lights it up in the bar; it opens the list
// it counts. One block per currency.
function AgingSide({ title, view, held, heldLink, empty, to, linkFor, testId }: {
  title: string;
  view: AgingView;
  // Supplier invoices held by a match exception, with what we owe in all.
  held?: { view: AgingView; total: AgingView };
  heldLink?: string;
  empty: string;
  to: string;
  linkFor: (bucket: AgingBucketKey, currency: string, single: boolean) => string;
  testId: string;
}) {
  const { locale, language, formatNumber } = useI18n();
  const say = (key: CopyKey, values: Record<string, string> = {}) =>
    COPY[key][language === "en-US" ? 0 : 1].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
  const [active, setActive] = useState<string | null>(null);
  const invoices = (n: number) => say(n === 1 ? "invoiceOne" : "invoiceMany", { n: formatNumber(n) });
  const whole = held?.total ?? view;
  const single = whole.groups.length === 1;
  const shownAmount = (row: { count: number; amount: string | null }, currency: string, amountsVisible: boolean) =>
    amountsVisible ? amountsByCurrency([{ currency, amount: row.amount ?? "0" }], { locale, language }) : formatNumber(row.count);
  const partsOf = (currency: string): Part[] => {
    const own = view.groups.find((group) => group.currency === currency);
    const heldGroup = held?.view.groups.find((group) => group.currency === currency && group.count > 0);
    const buckets = AGING_BUCKETS.flatMap(([bucket, label, color]) => {
      const row = own?.buckets.find((entry) => entry.bucket === bucket);
      return row?.count ? [{ key: bucket, label: say(label), color, to: linkFor(bucket, currency, single), count: row.count, amount: row.amount, title: invoices(row.count) }] : [];
    });
    if (!heldGroup || !heldLink) return buckets;
    // How late the held invoices are stands in the tooltip.
    const ages = AGING_BUCKETS.flatMap(([bucket, label]) => {
      const row = heldGroup.buckets.find((entry) => entry.bucket === bucket);
      return row?.count ? [`${say(label)}: ${shownAmount(row, currency, held!.view.amountsVisible)}`] : [];
    });
    return [...buckets, { key: "held", label: say("heldRow"), color: HELD_COLOR, to: heldLink, count: heldGroup.count, amount: heldGroup.amount, title: [invoices(heldGroup.count), ...ages, say("heldNote")].join("\n") }];
  };

  return (
    <Card className="min-w-0 p-4 sm:p-5" data-testid={testId} onMouseLeave={() => setActive(null)}>
      <Link to={to} className="group flex w-fit min-h-9 items-center gap-0.5 text-sm font-semibold sm:min-h-0" style={{ color: A.label }}>
        {title}<ChevronRight size={14} aria-hidden="true" className="transition-transform duration-200 group-hover:translate-x-0.5" style={{ color: A.gray1 }} />
      </Link>
      {!view.readable || !whole.groups.length ? (
        <div className="mt-1 text-[13px]" style={{ color: A.sub }}>{view.readable ? empty : say("hidden")}</div>
      ) : whole.groups.map((group, index) => {
        const parts = partsOf(group.currency);
        return (
          <div key={group.currency} className={index ? "mt-5" : "mt-1"} data-testid={`${testId}-${group.currency}`}>
            {/* An amount the reader may not see leaves the number of invoices. */}
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="fc-kpi-value [overflow-wrap:anywhere]" style={{ color: A.label }}>{whole.amountsVisible ? shownAmount(group, group.currency, true) : invoices(group.count)}</span>
              {whole.amountsVisible && <span className="text-xs" style={{ color: A.sub }}>{invoices(group.count)}</span>}
            </div>
            <motion.div className="mt-3 flex h-3 w-full origin-left gap-0.5 overflow-hidden rounded-full" aria-hidden="true" initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}>
              {parts.map((part) => (
                <span key={part.key} className="h-full transition-opacity duration-200" onMouseEnter={() => setActive(`${group.currency}:${part.key}`)}
                  style={{ flexGrow: agingWeight(part, whole.amountsVisible), flexBasis: 0, minWidth: 4, background: part.color, opacity: active && active !== `${group.currency}:${part.key}` ? 0.3 : 1 }} />
              ))}
            </motion.div>
            <ul className="mt-2">
              {parts.map((part) => (
                <li key={part.key}>
                  <Link to={part.to} title={part.title} data-testid={`${testId}-${group.currency}-${part.key}`}
                    onMouseEnter={() => setActive(`${group.currency}:${part.key}`)} onFocus={() => setActive(`${group.currency}:${part.key}`)} onBlur={() => setActive(null)}
                    className="-mx-2 flex min-h-9 items-center gap-2 rounded-lg px-2 text-[13px] outline-none transition-colors hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-500">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: part.color }} />
                    <span className="min-w-0 flex-1" style={{ color: A.sub }}>{part.label}</span>
                    <span className="font-semibold tabular-nums" style={{ color: A.label }}>{shownAmount(part, group.currency, whole.amountsVisible)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {view.readable && whole.groups.length > 0 && !whole.amountsVisible && <div className="mt-2 text-xs" style={{ color: A.sub }}>{say("counts")}</div>}
    </Card>
  );
}

// What customers owe us beside what we owe, by days past the due date: one
// card each, the total first. The page's amounts stand here once.
export function AgingOverview({ aging, day }: { aging: LandingAging; day: string }) {
  const { language } = useI18n();
  const say = (key: CopyKey, values: Record<string, string> = {}) =>
    COPY[key][language === "en-US" ? 0 : 1].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
  // A receivables bucket opens the aging page on who owes in it, for its
  // currency when there are several. A payables bucket opens the payables
  // still owed, or those overdue once past due.
  const receivableLink = (bucket: AgingBucketKey, currency: string, single: boolean) =>
    `/app/finance/aging?bucket=${bucket}${single ? "" : `&currency=${encodeURIComponent(currency)}`}`;
  const payableLink = (bucket: AgingBucketKey) =>
    bucket === "current" ? "/app/finance/payables?status=outstanding" : "/app/finance/payables?status=overdue";
  return (
    <div className="@container" data-testid="finance-aging" title={say("caption", { day })}>
      <h2 className="sr-only">{say("title")}</h2>
      <div className="grid gap-4 @2xl:grid-cols-2">
        <AgingSide title={say("receivables")} view={aging.receivables} empty={say("nothingOwed")} to="/app/finance/receivables?status=outstanding" linkFor={receivableLink} testId="finance-aging-receivables" />
        <AgingSide title={say("payables")} view={aging.payables} empty={say("nothingToPay")} to="/app/finance/payables?status=outstanding" linkFor={payableLink} testId="finance-aging-payables"
          held={aging.heldForMatch && aging.payablesWithHeld ? { view: aging.heldForMatch, total: aging.payablesWithHeld } : undefined} heldLink="/app/procurement/bills?status=exception" />
      </div>
    </div>
  );
}
