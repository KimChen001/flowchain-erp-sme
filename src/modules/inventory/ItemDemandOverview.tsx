import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { A, Card } from "../../components/ui";
import { apiJson } from "../../lib/api-client";
import { formatQuantity } from "../../lib/format";
import { unitLabel } from "../../i18n/unitLabels";
import { useMediaQuery } from "../procurement/listPaging";
import { useItemDemandCopy, type ItemDemandCopyKey } from "./itemDemandCopy";

// The Demand & forecast page before an item is chosen: every item sold in the
// last 52 weeks, ranked by sales value, with its A/B/C class and demand
// pattern (GET /api/inventory/demand, server/domain/item-demand-overview.mjs),
// as inventory planning tools show first. A row opens the item's analysis.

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
    rows: OverviewRow[];
  }
  | { status: "unavailable"; reason: "warehouse_scope" | "history_truncated"; weeks: number; rows: [] };

const PAGE = 50;
const MIN_PATTERN_WEEKS = 13;
const PATTERNS: Pattern[] = ["smooth", "erratic", "intermittent", "lumpy", "new"];
const PATTERN_KEYS: Record<Pattern, ItemDemandCopyKey> = {
  smooth: "patternSmooth",
  erratic: "patternErratic",
  intermittent: "patternIntermittent",
  lumpy: "patternLumpy",
  new: "patternNew",
};
const ABC_REASON_KEYS: Record<string, ItemDemandCopyKey> = { missing_price: "abcMissingPrice", mixed_currency: "abcMixedCurrency" };
const tidy = (value: number) => (Math.abs(value) >= 10 ? Math.round(value) : Math.round(value * 10) / 10);
const signedPercent = (value: number | null) => {
  if (value === null) return "—";
  const rounded = Math.round(value * 100);
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded)}%`;
};

export default function ItemDemandOverview({ hidden, onPick }: { hidden: boolean; onPick: (itemId: string) => void }) {
  const t = useItemDemandCopy();
  const phone = useMediaQuery("(max-width: 639.98px)");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [shown, setShown] = useState(PAGE);
  const [methodOpen, setMethodOpen] = useState(false);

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
  const weeks = overview?.weeks || 52;
  const recentWeeks = ok?.recentWeeks || 13;
  const rows = ok ? ok.rows.slice(0, shown) : [];

  return (
    <Card className={`p-4 ${hidden ? "hidden" : ""}`} data-testid="item-demand-overview">
      <h2 className="text-sm font-semibold" style={{ color: A.label }}>{t(ok && !classed ? "overviewTitleWeeks" : "overviewTitle", { weeks })}</h2>

      {state === "loading" && <p className="mt-2 text-sm" style={{ color: A.sub }}>{t("loading")}</p>}
      {state === "error" && <p className="mt-2 text-sm" style={{ color: A.danger }}>{t("overviewFailed")}</p>}
      {state === "unavailable" && <p className="mt-2 text-sm" style={{ color: A.sub }}>{t("notAvailable")}</p>}
      {overview?.status === "unavailable" && (
        <p className="mt-2 text-sm" style={{ color: A.sub }} data-testid="item-demand-overview-reason">{t(overview.reason === "warehouse_scope" ? "reasonScope" : "overviewTruncated")}</p>
      )}
      {ok && !ok.rows.length && <p className="mt-2 text-sm" style={{ color: A.sub }}>{t("overviewEmpty", { weeks })}</p>}

      {ok && ok.rows.length > 0 && (
        <>
          <div className="mt-1 space-y-0.5 text-xs leading-5" style={{ color: A.sub }} data-testid="item-demand-overview-summary">
            <p>{classed
              ? t("abcSummary", { currency: classed.currency || "", a: classed.a, b: classed.b, c: classed.c })
              : t(ABC_REASON_KEYS[(ok.abc as { reason: string }).reason] || "abcMissingPrice")}</p>
            <p>{PATTERNS.filter((pattern) => ok.patterns[pattern] > 0).map((pattern) => `${t(PATTERN_KEYS[pattern])} ${ok.patterns[pattern]}`).join(" · ")}</p>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs" style={{ color: A.sub }}>
                  <th className="py-2 pr-3 font-medium">{t("colItem")}</th>
                  {classed && <th className="py-2 pr-3 font-medium whitespace-nowrap">{t("colClass")}</th>}
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">{t("colPattern")}</th>
                  <th className="py-2 pr-3 text-right font-medium whitespace-nowrap max-sm:pr-0">{t("colRecent", { n: recentWeeks })}</th>
                  <th className="py-2 pr-3 text-right font-medium whitespace-nowrap max-sm:hidden">{t("colChange", { n: recentWeeks })}</th>
                  <th className="py-2 pr-3 text-right font-medium whitespace-nowrap max-sm:hidden">{t("colWeeksWithSales")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.itemId} className="border-t" style={{ borderColor: A.border }} data-testid="item-demand-overview-row">
                    <td className="py-1 pr-3">
                      <button onClick={() => onPick(row.itemId)} className="flex min-h-9 max-w-[16rem] flex-col justify-center text-left max-sm:max-w-[9rem]">
                        <span className="font-semibold" style={{ color: A.blue }}>{row.sku}</span>
                        <span className="w-full truncate text-xs" style={{ color: A.sub }}>{row.name}</span>
                      </button>
                    </td>
                    {classed && <td className="py-1 pr-3 font-semibold" style={{ color: A.label }}>{row.abc || "—"}</td>}
                    <td className="py-1 pr-3 text-xs" style={{ color: A.label }}>{row.pattern ? t(PATTERN_KEYS[row.pattern]) : "—"}</td>
                    <td className="py-1 pr-3 text-right tabular-nums whitespace-nowrap max-sm:pr-0">{withUnit(row.recent, row.unit)}</td>
                    <td className="py-1 pr-3 text-right tabular-nums whitespace-nowrap max-sm:hidden">{signedPercent(row.change)}</td>
                    <td className="py-1 pr-3 text-right tabular-nums whitespace-nowrap max-sm:hidden">{t("weeksOf", { n: row.weeksWithSales, total: row.weeks })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" style={{ color: A.sub }}>
            <span>{t("shownOf", { shown: rows.length, n: ok.rows.length })}</span>
            {ok.rows.length > shown && (
              <button onClick={() => setShown((value) => value + PAGE)} className="inline-flex min-h-9 items-center font-medium" style={{ color: A.blue }} data-testid="item-demand-overview-more">
                {t("showMore", { n: Math.min(PAGE, ok.rows.length - shown) })}
              </button>
            )}
            {ok.itemsWithoutSales > 0 && <span>{t("withoutSales", { n: ok.itemsWithoutSales })}</span>}
          </div>
          <div className="mt-2 text-xs leading-5" style={{ color: A.sub }}>
            {phone && (
              <button onClick={() => setMethodOpen((open) => !open)} className="inline-flex min-h-9 items-center gap-1" style={{ color: A.blue }} aria-expanded={methodOpen}>
                {t("overviewMethodToggle")} <ChevronDown size={14} style={{ transform: methodOpen ? "rotate(180deg)" : undefined }} />
              </button>
            )}
            {(!phone || methodOpen) && (
              <p className="max-w-3xl" data-testid="item-demand-overview-method">{t("overviewMethod", { weeks, min: MIN_PATTERN_WEEKS })}</p>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
