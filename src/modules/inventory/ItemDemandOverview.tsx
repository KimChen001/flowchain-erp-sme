import { useEffect, useState, type ReactNode } from "react";
import { A, Card } from "../../components/ui";
import { apiJson } from "../../lib/api-client";
import { formatQuantity } from "../../lib/format";
import { unitLabel } from "../../i18n/unitLabels";
import { useItemDemandCopy, type ItemDemandCopyKey } from "./itemDemandCopy";
import { LoadingRows } from "../../components/ui/loading";
import { MiniBars } from "../../components/ui/MiniBars";

// The Demand & forecast page before an item is chosen: every item sold in the
// last 52 weeks, ranked by sales value, with its A/B/C class and demand
// pattern (GET /api/inventory/demand, server/domain/item-demand-overview.mjs),
// as inventory planning tools show first. A class and a pattern narrow the
// list; a row opens the item's analysis.

type Pattern = "smooth" | "erratic" | "intermittent" | "lumpy" | "new";
type OverviewRow = {
  itemId: string;
  sku: string;
  name: string;
  unit: string | null;
  recent: number | null;
  previous: number | null;
  change: number | null;
  weeks: number;
  weeksWithSales: number;
  // Sold in each four weeks of the last 52, oldest first.
  periods?: number[];
  pattern: Pattern | null;
  abc: "A" | "B" | "C" | null;
  value: number | null;
};
type Overview =
  | {
    status: "ok";
    weeks: number;
    recentWeeks: number;
    abc: { status: "ok"; currency: string | null; a: number; b: number; c: number } | { status: "unavailable"; reason: "no_sales" | "missing_price" | "mixed_currency" };
    patterns: Record<Pattern, number>;
    itemsWithoutSales: number;
    // Some of the sales are imported sales orders.
    includesImportedHistory?: boolean;
    rows: OverviewRow[];
  }
  | { status: "unavailable"; reason: "warehouse_scope" | "history_truncated"; weeks: number; rows: [] };

const PAGE = 50;
export const MIN_PATTERN_WEEKS = 13;
export const OVERVIEW_WEEKS = 52;
const PATTERNS: Pattern[] = ["smooth", "erratic", "intermittent", "lumpy", "new"];
const PATTERN_KEYS: Record<Pattern, ItemDemandCopyKey> = {
  smooth: "patternSmooth",
  erratic: "patternErratic",
  intermittent: "patternIntermittent",
  lumpy: "patternLumpy",
  new: "patternNew",
};
const ABC_REASON_KEYS: Record<string, ItemDemandCopyKey> = { missing_price: "abcMissingPrice", mixed_currency: "abcMixedCurrency" };
const CLASSES = ["A", "B", "C"] as const;

// One class or pattern with its item count: pressed, the list shows only its
// items; pressed again, all of them.
function GroupChip({ on, onClick, children, count, testId }: { on: boolean; onClick: () => void; children: ReactNode; count: number; testId: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} data-testid={testId} className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors max-sm:h-9 ${on ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}>
      {children}<span className={`tabular-nums ${on ? "text-blue-100" : "text-slate-500"}`}>{count}</span>
    </button>
  );
}

const tidy = (value: number) => (Math.abs(value) >= 10 ? Math.round(value) : Math.round(value * 10) / 10);
const signedPercent = (value: number | null) => {
  if (value === null) return "";
  const rounded = Math.round(value * 100);
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded)}%`;
};

export default function ItemDemandOverview({ hidden, onPick }: { hidden: boolean; onPick: (itemId: string) => void }) {
  const t = useItemDemandCopy();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [shown, setShown] = useState(PAGE);
  const [abc, setAbc] = useState<OverviewRow["abc"]>(null);
  const [pattern, setPattern] = useState<Pattern | null>(null);

  useEffect(() => {
    let alive = true;
    apiJson<Overview>("/api/inventory/demand")
      .then((reply) => { if (alive) { setOverview(reply); setState("ready"); } })
      .catch((error: any) => { if (alive) setState(error?.status === 409 ? "unavailable" : "error"); });
    return () => { alive = false; };
  }, []);

  const withUnit = (value: number | null, unit: string | null) => (value === null ? "—" : `${formatQuantity(tidy(value))}${unit ? ` ${unitLabel(unit, t.language, value)}` : ""}`);
  const ok = overview?.status === "ok" ? overview : null;
  const classed = ok?.abc.status === "ok" ? ok.abc : null;
  const weeks = overview?.weeks || OVERVIEW_WEEKS;
  const recentWeeks = ok?.recentWeeks || 13;
  // Each count is of the items the other choice leaves, so it is what the
  // list will hold once pressed.
  const inClass = (ok?.rows || []).filter((row) => !abc || row.abc === abc);
  const inPattern = (ok?.rows || []).filter((row) => !pattern || row.pattern === pattern);
  const matching = inClass.filter((row) => !pattern || row.pattern === pattern);
  const rows = matching.slice(0, shown);
  const narrow = (change: () => void) => { change(); setShown(PAGE); };

  return (
    <Card className={`p-4 ${hidden ? "hidden" : ""}`} data-testid="item-demand-overview">
      <h2 className="text-sm font-semibold" style={{ color: A.label }}>{t(ok && !classed ? "overviewTitleWeeks" : classed?.currency ? "overviewTitleCurrency" : "overviewTitle", { weeks, currency: classed?.currency || "" })}</h2>

      {state === "loading" && <LoadingRows label={t("loading")} className="-mx-4 mt-2" />}
      {state === "error" && <p className="mt-2 text-sm" style={{ color: A.danger }}>{t("overviewFailed")}</p>}
      {state === "unavailable" && <p className="mt-2 text-sm" style={{ color: A.sub }}>{t("notAvailable")}</p>}
      {overview?.status === "unavailable" && (
        <p className="mt-2 text-sm" style={{ color: A.sub }} data-testid="item-demand-overview-reason">{t(overview.reason === "warehouse_scope" ? "reasonScope" : "overviewTruncated")}</p>
      )}
      {ok && !ok.rows.length && <p className="mt-2 text-sm" style={{ color: A.sub }}>{t("overviewEmpty", { weeks })}</p>}

      {ok && ok.rows.length > 0 && (
        <>
          {(!classed || ok.includesImportedHistory) && (
            <p className="mt-1 text-xs leading-5" style={{ color: A.sub }}>
              {[classed ? "" : t(ABC_REASON_KEYS[(ok.abc as { reason: string }).reason] || "abcMissingPrice"), ok.includesImportedHistory ? t("importedNote") : ""].filter(Boolean).join(" ")}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2" data-testid="item-demand-overview-summary">
            {classed && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("colClass")}>
                {CLASSES.filter((value) => ok.rows.some((row) => row.abc === value)).map((value) => (
                  <GroupChip key={value} testId={`item-demand-class-${value}`} on={abc === value} count={inPattern.filter((row) => row.abc === value).length} onClick={() => narrow(() => setAbc(abc === value ? null : value))}>{t("filterClass", { abc: value })}</GroupChip>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("colPattern")}>
              {PATTERNS.filter((value) => ok.patterns[value] > 0).map((value) => (
                <GroupChip key={value} testId={`item-demand-pattern-${value}`} on={pattern === value} count={inClass.filter((row) => row.pattern === value).length} onClick={() => narrow(() => setPattern(pattern === value ? null : value))}>{t(PATTERN_KEYS[value])}</GroupChip>
              ))}
            </div>
          </div>
          {!matching.length && <p className="mt-4 text-sm" style={{ color: A.sub }}>{t("noneMatch")}</p>}
          {matching.length > 0 && <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs" style={{ color: A.sub }}>
                  <th className="py-2 pr-3 font-medium">{t("colItem")}</th>
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">{t("colTrend", { n: weeks })}</th>
                  <th className="py-2 pr-3 font-medium whitespace-nowrap max-sm:hidden">{t("colPattern")}</th>
                  <th className="py-2 pr-3 text-right font-medium whitespace-nowrap max-sm:pr-0">{t("colRecent", { n: recentWeeks })}</th>
                  <th className="py-2 text-right font-medium whitespace-nowrap max-sm:hidden">{t("colChange", { n: recentWeeks })}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.itemId}
                    onClick={(event) => { if (!(event.target as HTMLElement).closest("button") && !window.getSelection()?.toString()) onPick(row.itemId); }}
                    className="cursor-pointer border-t transition-colors hover:bg-blue-50/40"
                    style={{ borderColor: A.border }}
                    data-testid="item-demand-overview-row"
                  >
                    <td className="py-1 pr-3">
                      <button onClick={() => onPick(row.itemId)} className="flex min-h-9 max-w-[16rem] flex-col justify-center text-left max-sm:max-w-[9rem]">
                        <span className="w-full truncate font-medium" style={{ color: A.label }}>{row.name || row.sku}</span>
                        <span className="w-full truncate text-xs tabular-nums" style={{ color: A.sub }}>{[row.name ? row.sku : "", row.abc && !abc ? t("filterClass", { abc: row.abc }) : ""].filter(Boolean).join(" · ")}</span>
                      </button>
                    </td>
                    <td className="py-1 pr-3">{row.periods && <MiniBars values={row.periods} label={t("soldWeeks", { n: row.weeksWithSales, total: row.weeks })} testId="item-demand-overview-trend" />}</td>
                    <td className="py-1 pr-3 max-sm:hidden" style={{ color: A.label }}>{row.pattern ? t(PATTERN_KEYS[row.pattern]) : "—"}</td>
                    <td className="py-1 pr-3 text-right tabular-nums whitespace-nowrap max-sm:pr-0" style={{ color: A.label }}>{withUnit(row.recent, row.unit)}</td>
                    <td className="py-1 text-right tabular-nums whitespace-nowrap max-sm:hidden" style={{ color: A.sub }}>{row.change === null ? "—" : signedPercent(row.change)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ color: A.sub }}>
            <span>{matching.length > rows.length ? t("shownOf", { shown: rows.length, n: matching.length }) : t(matching.length === 1 ? "shownAllOne" : "shownAll", { n: matching.length })}</span>
            {matching.length > shown && (
              <button onClick={() => setShown((value) => value + PAGE)} className="inline-flex min-h-9 items-center font-medium" style={{ color: A.blue }} data-testid="item-demand-overview-more">
                {t("showMore", { n: Math.min(PAGE, matching.length - shown) })}
              </button>
            )}
            {!abc && !pattern && ok.itemsWithoutSales > 0 && <span>{t("withoutSales", { n: ok.itemsWithoutSales })}</span>}
          </div>
        </>
      )}
    </Card>
  );
}
