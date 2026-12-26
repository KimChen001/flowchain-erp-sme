import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { RefreshCw } from "lucide-react";
import type { EChartsCoreOption } from "echarts/core";
import { A, Card, inputStyle } from "../../components/ui";
import { apiJson } from "../../lib/api-client";
import { formatQuantity } from "../../lib/format";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { EChart } from "../reports/charts/EChart";
import { PALETTE } from "../reports/charts/chartOptions";
import { PageHelp } from "../ai-assistant/PageHelp";
import { useMediaQuery } from "../procurement/listPaging";
import { useItemDemandCopy, type ItemDemandCopyKey } from "./itemDemandCopy";
import ItemDemandOverview, { MIN_PATTERN_WEEKS, OVERVIEW_WEEKS } from "./ItemDemandOverview";

// Demand & forecast (Inventory): one item's weekly shipments, the forecast
// service's forecast for next week, and how its forecasts for recent weeks,
// each made from the weeks before it, compared with what shipped
// (GET /api/inventory/demand/:itemId, server/domain/item-demand-forecast.mjs).
// Read only. The reorder points beside it come from the reorder list's own
// endpoints, which alone change a reorder point (after a person confirms).

type Week = { start: string; end: string; shipped: number };
type BacktestRow = { start: string; end: string; actual: number; median: number | null; upper: number | null; naive: number | null };
type Forecast =
  | { status: "ok"; model: string | null; next: { start: string; end: string; median: number | null; upper: number | null }; backtest: BacktestRow[]; summary: { weeks: number; wape: number | null; naiveWape: number | null; coveredWeeks: number; coverageTarget: number } }
  | { status: "unavailable"; reason: "not_configured" | "not_enough_history" | "forecast_unavailable" | "history_truncated" | "warehouse_scope"; weeks?: number; minWeeks?: number };
type Demand = {
  today: string;
  item: { itemId: string; sku: string; name: string; unit: string | null };
  weeks: Week[];
  historyWeeks: number;
  historyDays: number;
  // Some of the weeks count imported sales orders.
  includesImportedHistory?: boolean;
  // null while the forecast is still to be asked for (?forecast=0).
  forecast: Forecast | null;
  forecastConfigured: boolean;
};
type CatalogItem = { id: string; sku: string; name: string; unit?: string | null };
// The item's reorder points as the reorder list gives them.
type ReorderPoints = { recorded: number | null; suggested: number | null; forecast: number | null };
type ReorderListReply = {
  rows: { itemId: string; reorderPoint: number | null; reorderPointSuggestion?: { suggestedReorderPoint: number | null } | null }[];
  noReorderPoint?: { items: { itemId: string; reorderPointSuggestion?: { suggestedReorderPoint: number | null } | null }[] };
  forecastAvailable?: boolean;
};
type ReorderForecastReply = { rows: { itemId: string; reorderPointForecast?: { reorderPoint: number | null } | null }[] };

const MATCHES_SHOWN = 20;
const REASON_KEYS: Record<string, ItemDemandCopyKey> = {
  not_configured: "reasonNotConfigured",
  not_enough_history: "reasonNotEnough",
  forecast_unavailable: "reasonUnavailable",
  history_truncated: "reasonTruncated",
  warehouse_scope: "reasonScope",
};
const SUB = "#64748b";
const GRID_LINE = "#eef2f7";
const AXIS_LINE = "#e2e8f0";
const FORECAST_COLOR = PALETTE[2];

// A forecast is an estimate: whole units from 10 up, one decimal below.
const tidy = (value: number) => (Math.abs(value) >= 10 ? Math.round(value) : Math.round(value * 10) / 10);
const percent = (value: number | null | undefined) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`);
// The service names its model by its download id; the page says which model it is.
const modelName = (model: string | null | undefined) => (model && /timesfm-2\.5/i.test(model) ? "TimesFM 2.5" : model || "");
const itemHref = (itemId: string) => `/app/master-data/items/${encodeURIComponent(itemId)}`;

export default function ItemDemandPage() {
  const t = useItemDemandCopy();
  const { t: text } = useI18n();
  const phone = useMediaQuery("(max-width: 639.98px)");
  const [searchParams, setSearchParams] = useSearchParams();
  const itemId = searchParams.get("item") || "";
  const query = searchParams.get("q") || "";
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [itemsFailed, setItemsFailed] = useState(false);
  const [demand, setDemand] = useState<Demand | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error" | "unavailable" | "not_found">("idle");
  const [points, setPoints] = useState<ReorderPoints | null>(null);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [reload, setReload] = useState(0);

  const setParams = (changes: Record<string, string>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearchParams(next, { replace: true });
  };

  // The item list for the picker, read once.
  useEffect(() => {
    if (itemId || items) return;
    apiJson<{ items: CatalogItem[] }>("/api/master-data/items")
      .then((reply) => setItems(reply.items || []))
      .catch(() => setItemsFailed(true));
  }, [itemId, items]);

  // The chosen item's demand, then its reorder points from the reorder list.
  useEffect(() => {
    if (!itemId) {
      setDemand(null);
      setState("idle");
      return;
    }
    let alive = true;
    setState("loading");
    setPoints(null);
    setForecastLoading(false);
    // The weeks first (?forecast=0 answers at once), then the forecast, which
    // takes the model a few seconds.
    const path = `/api/inventory/demand/${encodeURIComponent(itemId)}`;
    apiJson<Demand>(`${path}?forecast=0`)
      .then((reply) => {
        if (!alive) return;
        setDemand(reply);
        setState("ready");
        if (reply.forecast) return;
        setForecastLoading(true);
        apiJson<Demand>(path)
          .then((full) => { if (alive) setDemand(full); })
          .catch(() => { if (alive) setDemand((current) => (current ? { ...current, forecast: { status: "unavailable", reason: "forecast_unavailable" } } : current)); })
          .finally(() => { if (alive) setForecastLoading(false); });
      })
      .catch((error: any) => {
        if (!alive) return;
        setDemand(null);
        setState(error?.status === 404 ? "not_found" : error?.status === 409 ? "unavailable" : "error");
      });
    apiJson<ReorderListReply>("/api/inventory/reorder-list")
      .then((list) => {
        if (!alive) return;
        const listed = list.rows.find((entry) => entry.itemId === itemId);
        const row = listed || list.noReorderPoint?.items.find((entry) => entry.itemId === itemId);
        if (!row) return;
        setPoints({ recorded: listed?.reorderPoint ?? null, suggested: row.reorderPointSuggestion?.suggestedReorderPoint ?? null, forecast: null });
        if (!list.forecastAvailable) return;
        apiJson<ReorderForecastReply>("/api/inventory/reorder-list/forecast")
          .then((reply) => {
            const value = reply.rows.find((entry) => entry.itemId === itemId)?.reorderPointForecast?.reorderPoint ?? null;
            if (alive) setPoints((current) => (current ? { ...current, forecast: value } : current));
          })
          .catch(() => undefined);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [itemId, reload]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const all = items || [];
    const found = needle ? all.filter((item) => item.sku.toLowerCase().includes(needle) || (item.name || "").toLowerCase().includes(needle)) : all;
    return { shown: found.slice(0, MATCHES_SHOWN), total: found.length };
  }, [items, query]);

  // The demand of the item that is open: while the next one loads, demand is still the last one's.
  const shown = demand && demand.item.itemId === itemId ? demand : null;
  const unit = demand?.item.unit || "";
  const withUnit = (value: number | null | undefined) => (value === null || value === undefined ? "—" : `${formatQuantity(tidy(value))}${unit ? ` ${unitLabel(unit, t.language, value)}` : ""}`);
  const forecast = demand?.forecast;
  const ok = forecast?.status === "ok" ? forecast : null;

  const option = useMemo<EChartsCoreOption | null>(() => {
    if (!demand || !demand.weeks.length) return null;
    const byWeek = new Map((ok?.backtest || []).map((row) => [row.end, row]));
    const categories = demand.weeks.map((week) => t("weekRange", { start: week.start, end: week.end }));
    const shipped: (number | null)[] = demand.weeks.map((week) => week.shipped);
    const median: (number | null)[] = demand.weeks.map((week) => byWeek.get(week.end)?.median ?? null);
    const upper: (number | null)[] = demand.weeks.map((week) => byWeek.get(week.end)?.upper ?? null);
    if (ok) {
      categories.push(t("weekRange", { start: ok.next.start, end: ok.next.end }));
      shipped.push(null);
      median.push(ok.next.median);
      upper.push(ok.next.upper);
    }
    const format = (value: unknown) => (typeof value === "number" ? withUnit(value) : "—");
    return {
      animationDuration: 400,
      textStyle: { fontFamily: "inherit" },
      aria: { enabled: false },
      grid: { left: 8, right: 16, top: 32, bottom: 4, outerBoundsMode: "same" },
      legend: { top: 0, left: 0, icon: "roundRect", itemWidth: 10, itemHeight: 10, textStyle: { color: SUB, fontSize: 11 } },
      tooltip: { trigger: "axis", confine: true, valueFormatter: format },
      xAxis: { type: "category", data: categories, axisLine: { lineStyle: { color: AXIS_LINE } }, axisTick: { show: false }, axisLabel: { color: SUB, fontSize: 11, formatter: (value: string) => value.slice(-5) } },
      yAxis: { type: "value", axisLine: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: GRID_LINE } }, axisLabel: { color: SUB, fontSize: 11 } },
      series: [
        { name: t("seriesShipped"), type: "bar", data: shipped, barMaxWidth: 18, itemStyle: { color: PALETTE[0], opacity: 0.55, borderRadius: [3, 3, 0, 0] } },
        ...(ok ? [
          { name: t("seriesMedian"), type: "line", data: median, symbolSize: 5, connectNulls: false, itemStyle: { color: FORECAST_COLOR }, lineStyle: { color: FORECAST_COLOR, width: 2 } },
          { name: t("seriesUpper"), type: "line", data: upper, symbol: "none", connectNulls: false, itemStyle: { color: FORECAST_COLOR }, lineStyle: { color: FORECAST_COLOR, width: 1.5, type: "dashed" } },
        ] : []),
      ],
    };
    // withUnit and t follow t.language, a dependency here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demand, ok, t.language]);

  const reasonText = forecast && forecast.status === "unavailable"
    ? t(REASON_KEYS[forecast.reason] || "reasonUnavailable", { min: forecast.minWeeks ?? 8, n: forecast.weeks ?? 0 })
    : "";
  const backtestRows = ok ? [...ok.backtest].reverse() : [];

  return (
    <div className="space-y-4" data-testid="item-demand-page">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4">
          <p className="py-2 text-xs leading-5" style={{ color: A.sub }}>{t("subtitle")}{shown?.includesImportedHistory ? ` ${t("importedNote")}` : ""}</p>
          <PageHelp
            page="demand"
            item={itemId || undefined}
            question={shown ? text("ai.v2.page.demand.askItem", { sku: shown.item.sku }) : undefined}
            waiting={Boolean(itemId) && !shown}
            testId="item-demand-method"
            notes={<p>{itemId
              ? t("method", { model: modelName(ok?.model) || t("modelFallback"), history: Math.floor((demand?.historyDays ?? 728) / 7), backtest: ok?.summary.weeks || 12 })
              : t("overviewMethod", { weeks: OVERVIEW_WEEKS, min: MIN_PATTERN_WEEKS })}</p>}
          />
        </div>
        {itemId && (
          <button onClick={() => setReload((n) => n + 1)} aria-label={t("refresh")} title={t("refresh")} className="rounded-md p-2" style={{ color: A.blue }}>
            <RefreshCw size={16} />
          </button>
        )}
      </div>

      {!itemId && (
        <Card className="p-4" data-testid="item-demand-picker">
          <label className="block text-sm font-semibold" style={{ color: A.label }} htmlFor="item-demand-search">{t("search")}</label>
          <input
            id="item-demand-search"
            value={query}
            onChange={(event) => setParams({ q: event.target.value })}
            placeholder={t("searchPlaceholder")}
            className="mt-2 w-full max-w-md rounded-md px-3 py-2 text-sm"
            style={inputStyle}
          />
          <p className="mt-2 text-xs" style={{ color: A.sub }}>{t("pickHint")}</p>
          {itemsFailed && <p className="mt-3 text-sm" style={{ color: A.danger }}>{t("itemsFailed")}</p>}
          {!itemsFailed && !items && <p className="mt-3 text-sm" style={{ color: A.sub }}>{t("loading")}</p>}
          {items && query.trim() && matches.total === 0 && <p className="mt-3 text-sm" style={{ color: A.sub }}>{t("noMatch", { q: query.trim() })}</p>}
          {items && query.trim() && matches.shown.length > 0 && (
            <ul className="mt-3 divide-y rounded-md border" style={{ borderColor: A.border }} data-testid="item-demand-matches">
              {matches.shown.map((item) => (
                <li key={item.id}>
                  <button
                    onClick={() => setParams({ item: item.id, q: "" })}
                    className="flex min-h-10 w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50"
                  >
                    <span className="font-semibold" style={{ color: A.blue }}>{item.sku}</span>
                    <span className="truncate" style={{ color: A.label }}>{item.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {items && query.trim() && matches.total > matches.shown.length && (
            <p className="mt-2 text-xs" style={{ color: A.sub }}>{t("moreMatches", { shown: matches.shown.length, n: matches.total })}</p>
          )}
        </Card>
      )}

      {!itemId && <ItemDemandOverview hidden={Boolean(query.trim())} onPick={(id) => setParams({ item: id, q: "" })} />}

      {itemId && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {demand && <h2 className="text-base font-semibold" style={{ color: A.label }}>{demand.item.sku} · {demand.item.name}</h2>}
          {demand && <Link to={itemHref(demand.item.itemId)} className="max-sm:inline-flex max-sm:min-h-9 max-sm:items-center" style={{ color: A.blue }}>{t("openItem")}</Link>}
          {demand && <Link to={`/app/inventory/reorder?q=${encodeURIComponent(demand.item.sku)}`} className="max-sm:inline-flex max-sm:min-h-9 max-sm:items-center" style={{ color: A.blue }}>{t("openReorder")}</Link>}
          <button onClick={() => setParams({ item: "" })} className="max-sm:inline-flex max-sm:min-h-9 max-sm:items-center" style={{ color: A.blue }} data-testid="item-demand-other">{t("otherItem")}</button>
        </div>
      )}

      {itemId && state === "loading" && <p className="text-sm" style={{ color: A.sub }}>{t("loading")}</p>}
      {state === "error" && <p className="text-sm" style={{ color: A.danger }}>{t("loadFailed")}</p>}
      {state === "unavailable" && <p className="text-sm" style={{ color: A.sub }}>{t("notAvailable")}</p>}
      {state === "not_found" && <p className="text-sm" style={{ color: A.sub }}>{t("notFound")}</p>}

      {state === "ready" && demand && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="item-demand-tiles">
            {ok && (
              <Tile label={t("tileNext", { start: ok.next.start, end: ok.next.end })} value={withUnit(ok.next.median)} note={t("tileNextUpper", { upper: withUnit(ok.next.upper) })} />
            )}
            {ok && (
              <Tile
                label={ok.summary.weeks === 1 ? t("tileErrorOne") : t("tileError", { n: ok.summary.weeks })}
                value={percent(ok.summary.wape)}
                note={t("tileErrorNote", { naive: percent(ok.summary.naiveWape) })}
              />
            )}
            {ok && (
              <Tile label={t("tileCover")} value={t("tileCoverValue", { covered: ok.summary.coveredWeeks, n: ok.summary.weeks })} note={t("tileCoverNote")} />
            )}
            {points && (
              <Tile
                label={t("tileReorder")}
                value={points.recorded === null ? t("tileReorderNone") : withUnit(points.recorded)}
                note={[
                  points.suggested !== null ? t("tileSuggested", { value: withUnit(points.suggested) }) : "",
                  points.forecast !== null ? t("tileForecastPoint", { value: withUnit(points.forecast) }) : "",
                ].filter(Boolean).join("\n")}
              />
            )}
          </div>

          {forecastLoading && <p className="text-sm" style={{ color: A.sub }} data-testid="item-demand-forecast-loading">{t("forecastLoading")}</p>}
          {reasonText && <p className="text-sm" style={{ color: A.sub }} data-testid="item-demand-reason">{reasonText}</p>}

          <Card className="p-4">
            {option
              ? <EChart option={option} height={phone ? 240 : 300} language={t.language} label={t("chartLabel", { sku: demand.item.sku })} />
              : <p className="text-sm" style={{ color: A.sub }}>{t("noShipments")}</p>}
          </Card>

          {ok && backtestRows.length > 0 && (
            <Card className="p-4" data-testid="item-demand-backtest">
              <h3 className="text-sm font-semibold" style={{ color: A.label }}>{t("tableTitle")}</h3>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="text-left text-xs" style={{ color: A.sub }}>
                      {(["colWeek", "colShipped", "colForecast", "colUpper", "colNaive", "colWithin"] as const).map((key) => (
                        <th key={key} className={`py-2 pr-3 font-medium whitespace-nowrap ${key === "colWeek" ? "" : "text-right"}`}>{t(key)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {backtestRows.map((row) => (
                      <tr key={row.end} className="border-t" style={{ borderColor: A.border }}>
                        <td className="py-2 pr-3 whitespace-nowrap">{t("weekRange", { start: row.start, end: row.end })}</td>
                        <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">{withUnit(row.actual)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">{withUnit(row.median)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">{withUnit(row.upper)}</td>
                        <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">{withUnit(row.naive)}</td>
                        <td className="py-2 pr-3 text-right whitespace-nowrap">{row.upper === null ? "—" : t(row.actual <= row.upper ? "yes" : "no")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card className="p-3">
      <p className="text-xs" style={{ color: A.sub }}>{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums" style={{ color: A.label }}>{value}</p>
      {note && <p className="mt-1 whitespace-pre-line text-xs leading-5" style={{ color: A.sub }}>{note}</p>}
    </Card>
  );
}
