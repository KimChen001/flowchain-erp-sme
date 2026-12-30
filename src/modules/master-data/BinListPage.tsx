import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { A, Field, inputStyle } from "../../components/ui";
import { ListCard, ListSearchCard, NothingYet, ListStateBlock, RefreshButton, ResetButton, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle } from "../../components/ui/listLayout";
import {
  tableBodyTextClass,
  tableLinkClass,
  tableScrollClass,
  tdIdClass,
  tdNowrapClass,
  tdNumericRightClass,
  thClass,
  thRightClass,
} from "../../components/ui/workbenchTable";
import { apiJson } from "../../lib/api-client";
import { worthFiltering, worthSearching } from "../../lib/worthFiltering";
import { formatDateTimeInTimeZone, formatQuantity } from "../../lib/format";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import { useI18n } from "../../i18n/I18n";
import { NOT_PROVIDED, useMasterDataCopy } from "./masterDataCopy";
import { useRouteAvailability } from "../../app/routeAvailability";
import { usePlaceState } from "../../components/navigation/usePlaceMemory";

// Bins are not kept as records of their own: a bin is the location on a
// posted stock balance (GET /api/inventory/balances, scoped to the warehouses
// the reader may see). This list groups those balances by warehouse and bin,
// so a bin that never held stock is not listed.

type Balance = {
  sku: string;
  warehouseId: string;
  location?: string | null;
  locationKey?: string | null;
  onHandQuantity?: string | number | null;
  availableQuantity?: string | number | null;
  unit?: string | null;
  updatedAt?: string | null;
};
type BalancePage = { balances?: Balance[]; total?: number };
type Bin = {
  key: string;
  warehouseId: string;
  location: string;
  locationKey: string;
  skus: Set<string>;
  onHand: Map<string, bigint>;
  available: Map<string, bigint>;
  updatedAt: string;
};

const PAGE_SIZE = 200;
// At most this many pages are read; the list says so when stock has more rows.
const MAX_PAGES = 10;
const SCALE = 10_000n;

// Quantities are decimal strings with up to four places; they are added as
// whole ten-thousandths so no rounding creeps in.
function toUnits(value: string | number | null | undefined) {
  const match = /^(-?)(\d+)(?:\.(\d{0,4}))?/.exec(String(value ?? "0").trim());
  if (!match) return 0n;
  const units = BigInt(match[2]) * SCALE + BigInt((match[3] || "").padEnd(4, "0") || "0");
  return match[1] ? -units : units;
}
function fromUnits(units: bigint) {
  const sign = units < 0n ? "-" : "";
  const absolute = units < 0n ? -units : units;
  return `${sign}${absolute / SCALE}.${String(absolute % SCALE).padStart(4, "0")}`;
}
const add = (totals: Map<string, bigint>, unit: string, value: string | number | null | undefined) =>
  totals.set(unit, (totals.get(unit) || 0n) + toUnits(value));

export default function BinListPage() {
  const { copy } = useMasterDataCopy();
  // The Settings link only for those who may open that page.
  const canOpenRoute = useRouteAvailability();
  const { locale, timezone } = useI18n();
  const warehouseName = useWarehouseNames();
  const [balances, setBalances] = useState<Balance[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [search, setSearch] = usePlaceState("search", "");
  const [warehouse, setWarehouse] = usePlaceState("warehouse", "");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setState("loading");
    (async () => {
      const rows: Balance[] = [];
      let total = 0;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const result = await apiJson<BalancePage>(`/api/inventory/balances?page=${page}&pageSize=${PAGE_SIZE}`);
        rows.push(...(result.balances || []));
        total = Number(result.total || 0);
        if (rows.length >= total || !(result.balances || []).length) break;
      }
      return { rows, more: rows.length < total };
    })()
      .then(({ rows, more }) => { if (!alive) return; setBalances(rows); setTruncated(more); setState("ready"); })
      .catch(() => { if (alive) setState("error"); });
    return () => { alive = false; };
  }, [reloadKey]);

  const bins = useMemo(() => {
    const grouped = new Map<string, Bin>();
    for (const row of balances) {
      const locationKey = String(row.locationKey || "").trim();
      const key = `${row.warehouseId}\u0000${locationKey}`;
      const bin = grouped.get(key) || {
        key, warehouseId: row.warehouseId, location: String(row.location || row.locationKey || "").trim(), locationKey,
        skus: new Set<string>(), onHand: new Map<string, bigint>(), available: new Map<string, bigint>(), updatedAt: "",
      };
      const unit = String(row.unit || "").trim();
      bin.skus.add(row.sku);
      add(bin.onHand, unit, row.onHandQuantity);
      add(bin.available, unit, row.availableQuantity ?? row.onHandQuantity);
      if (String(row.updatedAt || "") > bin.updatedAt) bin.updatedAt = String(row.updatedAt);
      grouped.set(key, bin);
    }
    // By warehouse, then bin; stock with no bin recorded comes last.
    return [...grouped.values()].sort((a, b) =>
      warehouseName(a.warehouseId).localeCompare(warehouseName(b.warehouseId), locale)
      || Number(!a.locationKey) - Number(!b.locationKey)
      || a.location.localeCompare(b.location, locale, { numeric: true }));
  }, [balances, warehouseName, locale]);

  const warehouses = useMemo(() => [...new Set(bins.map((bin) => bin.warehouseId))], [bins]);
  const query = search.trim().toLowerCase();
  const shown = bins.filter((bin) =>
    (!warehouse || bin.warehouseId === warehouse) &&
    (!query || [bin.location, bin.locationKey, bin.warehouseId, warehouseName(bin.warehouseId)].some((value) => String(value || "").toLowerCase().includes(query))));
  // One total per unit: quantities in different units are never added.
  const totals = (byUnit: Map<string, bigint>) => [...byUnit.entries()]
    .map(([unit, units]) => `${formatQuantity(fromUnits(units))}${unit ? ` ${unit}` : ""}`).join(" · ") || NOT_PROVIDED;
  // The inventory balances list filtered to this bin. Stock with no bin has no
  // such filter, so it gets no link.
  const stockLink = (bin: Bin) => `/app/inventory/stock?${new URLSearchParams({ warehouseId: bin.warehouseId, locationKey: bin.locationKey })}`;

  if (state === "ready" && !bins.length) return (
    <div data-testid="bin-list-page">
      <NothingYet title={copy("No bins yet")} detail={copy("A bin is listed once stock is received or opening stock is posted into it.")} testId="bins-none">
        {canOpenRoute("settings:warehouse-access") && <Link to="/app/settings/warehouse-access" className={listButtonClass.secondary}>{copy("Open Warehouses & access")}</Link>}
      </NothingYet>
    </div>
  );

  // A few bins need no search over them.
  const searchable = state !== "ready" || worthSearching(bins.length, Boolean(query || warehouse));
  return (
    <div className={`space-y-5 ${searchable ? "" : "fc-list-named"}`} data-testid="bin-list-page">
      {searchable && <ListSearchCard
        title={copy("Bin search")}
        subtitle={copy("Bins come from posted stock: every bin that holds a stock record is listed, with its warehouse.")}
        activeFilters={warehouse ? 1 : 0}
        actions={<>
          <ResetButton onClick={() => { setSearch(""); setWarehouse(""); }} />
          <RefreshButton onClick={() => setReloadKey((key) => key + 1)} />
        </>}
      >
        <Field label={copy("Search")}>
          <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label={copy("Bin search")} placeholder={copy("Bin or warehouse")} style={inputStyle} />
        </Field>
        {worthFiltering(warehouses, warehouse) ? (
          <Field label={copy("Warehouse")}>
            <select aria-label={copy("Warehouse")} value={warehouse} onChange={(event) => setWarehouse(event.target.value)} style={inputStyle}>
              <option value="">{copy("All warehouses")}</option>
              {warehouses.map((id) => <option key={id} value={id}>{warehouseName(id)}</option>)}
            </select>
          </Field>
        ) : null}
      </ListSearchCard>}

      <p className="text-sm" style={{ color: A.sub }} data-testid="bin-list-settings-signpost">
        {copy("Bins listed here hold stock. To add a location before stock arrives, use Settings › Warehouses & access.")}
        {canOpenRoute("settings:warehouse-access") && <>{" "}<Link to="/app/settings/warehouse-access" className="font-medium text-blue-600 hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center">{copy("Open Warehouses & access")}</Link></>}
      </p>

      <ListCard title={copy("Bin list")} total={state === "ready" ? shown.length : undefined} all={bins.length} shown={shown.length}>
        {truncated && state === "ready" ? (
          <p className="px-4 pt-3 text-xs" style={{ color: A.orange }} data-testid="bin-list-truncated">
            {copy("Read the first {count} stock records; bins beyond them are not listed.", { count: balances.length })}
          </p>
        ) : null}
        {state === "loading" ? (
          <ListStateBlock state="loading" />
        ) : state === "error" ? (
          <ListStateBlock state="error" title={copy("Could not load the bins.")} onRetry={() => setReloadKey((key) => key + 1)} />
        ) : shown.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm" style={{ color: A.sub }}>
            {copy("No records match these filters")}
          </div>
        ) : (
          <div className={tableScrollClass}>
            <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`} data-testid="bin-list-table">
              <thead>
                <tr style={listHeadRowStyle}>
                  {["Bin", "Warehouse"].map((label) => <th key={label} className={thClass} style={{ color: A.gray1 }}>{copy(label)}</th>)}
                  {["SKUs", "On hand", "Available"].map((label) => <th key={label} className={thRightClass} style={{ color: A.gray1 }}>{copy(label)}</th>)}
                  <th className={thClass} style={{ color: A.gray1 }}>{copy("Last updated")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((bin, index) => (
                  <tr key={bin.key} className={listRowClass} style={listRowStyle(index, shown.length)}>
                    <td className={tdIdClass}>
                      {bin.location
                        ? <Link to={stockLink(bin)} className={tableLinkClass}>{bin.location}</Link>
                        : <span style={{ color: A.sub }}>{copy("No bin recorded")}</span>}
                    </td>
                    <td className={tdNowrapClass} style={{ color: A.sub }}>{warehouseName(bin.warehouseId)}</td>
                    <td className={tdNumericRightClass}>{bin.skus.size}</td>
                    <td className={tdNumericRightClass}>{totals(bin.onHand)}</td>
                    <td className={tdNumericRightClass}>{totals(bin.available)}</td>
                    <td className={tdNowrapClass} style={{ color: A.sub }}>{formatDateTimeInTimeZone(bin.updatedAt || null, locale, timezone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListCard>
    </div>
  );
}
