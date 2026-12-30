import { useEffect, useRef, useState } from "react";
import { apiJson } from "../../lib/api-client";
import { A, Field, inputStyle } from "../../components/ui";
import { ListCard, ListSearchCard, ListStateBlock, RecordCell, RefreshButton, ResetButton, StatusChip, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, statusToneOf } from "../../components/ui/listLayout";
import {
  tableBodyTextClass,
  tableLinkClass,
  tableScrollClass,
  tdNameClass,
  tdNowrapClass,
  tdNumericRightClass,
  thClass,
  thRightClass,
} from "../../components/ui/workbenchTable";
import { EntityLink } from "../../components/business/EntityLink";
import { DataImportLink } from "./DataImportLink";
import { ListPager } from "../procurement/listPaging";
import { formatLocaleAmount } from "../../lib/format";
import { NOT_PROVIDED, useMasterDataCopy } from "./masterDataCopy";
import { usePlaceState } from "../../components/navigation/usePlaceMemory";

// Supplier prices (owner decision 2026-10-09): every item-supplier link across
// items, from GET /api/master-data/item-suppliers. Read only; links are
// edited where they are today. A reference price the reader may not see
// (procurement.prices.read) comes back null and is shown as hidden, never 0.

type LinkRow = {
  relationshipId: string;
  itemId: string;
  supplierId: string;
  supplierSku: string;
  active: boolean;
  approved: boolean;
  preferred: boolean;
  leadTimeDays: number | null;
  minimumOrderQuantity: number | null;
  referencePrice: number | null;
  currency: string;
  restrictedFields?: string[];
  item: { itemId: string; sku: string; itemName: string; status: string | null };
  supplier: { supplierId: string; supplierCode: string; supplierName: string; status: string | null };
};
type ItemOption = { id: string; sku: string; itemName: string };
type SupplierOption = { id: string; supplierCode: string; supplierName: string };
type LinkPage = {
  rows: LinkRow[];
  total: number;
  limit: number;
  offset: number;
  truncated: boolean;
  options?: { items: ItemOption[]; suppliers: SupplierOption[] };
  visibility: { prices: boolean };
};

// The server pages the links (offset / limit); the list shows 50 at a time,
// with the shared pager, like the other long lists.
const PAGE_SIZE = 50;

export default function ItemSupplierPricesPage() {
  const { copy, locale } = useMasterDataCopy();
  const [rows, setRows] = useState<LinkRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = usePlaceState("page", 1);
  const [truncated, setTruncated] = useState(false);
  const [pricesVisible, setPricesVisible] = useState(true);
  const [loading, setLoading] = useState(true);
  // The count reads "—" until the first page arrives, never "0 links".
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [query, setQuery] = usePlaceState("query", "");
  const [supplierId, setSupplierId] = usePlaceState("supplierId", "");
  const [itemId, setItemId] = usePlaceState("itemId", "");
  // The filters' options come with an unfiltered read and are kept, so
  // choosing one never empties the lists.
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [items, setItems] = useState<ItemOption[]>([]);
  const sequence = useRef(0);
  const loadedOnce = useRef(false);

  const load = async (nextPage = 1) => {
    const current = ++sequence.current;
    setLoading(true);
    setError(false);
    setPage(nextPage);
    try {
      const params = new URLSearchParams({ query, supplierId, itemId, limit: String(PAGE_SIZE), offset: String((nextPage - 1) * PAGE_SIZE) });
      const page = await apiJson<LinkPage>(`/api/master-data/item-suppliers?${params}`);
      if (current !== sequence.current) return;
      setRows(page.rows);
      setTotal(page.total);
      setReady(true);
      setTruncated(Boolean(page.truncated));
      setPricesVisible(page.visibility?.prices !== false);
      if (page.options) {
        setSuppliers(page.options.suppliers);
        setItems(page.options.items);
      }
    } catch {
      if (current === sequence.current) setError(true);
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  };
  // Filters apply as they change; typing waits for a short pause. The first
  // read is of the page the reader was on.
  useEffect(() => {
    const first = !loadedOnce.current;
    const timer = setTimeout(() => load(first ? page : 1), first ? 0 : 300);
    loadedOnce.current = true;
    return () => clearTimeout(timer);
  }, [query, supplierId, itemId]);

  const filtered = Boolean(query || supplierId || itemId);
  const resetFilters = () => { setQuery(""); setSupplierId(""); setItemId(""); };
  const number = (value: number, digits = 0) => value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 4) });
  const muted = (title: string) => <span title={title} style={{ color: A.gray2 }}>{NOT_PROVIDED}</span>;
  const price = (row: LinkRow) => {
    if (row.referencePrice !== null) return formatLocaleAmount(row.referencePrice, row.currency, locale, { minimumFractionDigits: 2 });
    return row.restrictedFields?.includes("referencePrice") ? muted(copy("Hidden for your role")) : muted(copy("Not recorded"));
  };

  return (
    <div className="space-y-5" data-testid="item-supplier-prices">
      <ListSearchCard
        title={copy("Supplier price search")}
        subtitle={copy("Read only. Search every item's suppliers by item, supplier or supplier SKU.")}
        activeFilters={[supplierId, itemId].filter(Boolean).length}
        actions={<>
          <ResetButton onClick={resetFilters} />
          <RefreshButton onClick={() => load(page)} />
          <DataImportLink type="item-suppliers" className={listButtonClass.secondary} />
        </>}
      >
          <Field label={copy("Search")}>
            <input aria-label={copy("Search supplier prices")} placeholder={copy("SKU, item, supplier or supplier SKU")} value={query} onChange={(event) => setQuery(event.target.value)} style={inputStyle} />
          </Field>
          <Field label={copy("Supplier")}>
            <select aria-label={copy("Filter by supplier")} value={supplierId} onChange={(event) => setSupplierId(event.target.value)} style={inputStyle}>
              <option value="">{copy("All suppliers")}</option>
              {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.supplierName} · {supplier.supplierCode}</option>)}
            </select>
          </Field>
          <Field label={copy("Item")}>
            <select aria-label={copy("Filter by item")} value={itemId} onChange={(event) => setItemId(event.target.value)} style={inputStyle}>
              <option value="">{copy("All items")}</option>
              {items.map((item) => <option key={item.id} value={item.id}>{item.sku}{item.itemName ? ` · ${item.itemName}` : ""}</option>)}
            </select>
          </Field>
      </ListSearchCard>

      <ListCard title={copy("Supplier price list")} total={ready ? total : undefined} shown={rows.length}>
        {!pricesVisible && <p className="px-4 pt-3 text-[11px] sm:px-5" style={{ color: A.sub }} data-testid="item-supplier-prices-hidden">{copy("Reference prices are hidden for your role.")}</p>}
        {truncated && <p className="px-4 pt-1 text-[11px] text-amber-700 sm:px-5">{copy("Not every link could be read at once. Choose a supplier or an item to see all of its links.")}</p>}
        {/* Loading, a load error and nothing to show as every list shows them. */}
        {error ? (
          <ListStateBlock state="error" title={copy("Could not load supplier prices.")} onRetry={() => load(page)} />
        ) : loading && rows.length === 0 ? (
          <ListStateBlock state="loading" />
        ) : rows.length === 0 ? (
          <ListStateBlock state="empty" title={copy(filtered ? "No supplier prices match these filters" : "No supplier prices yet")} detail={copy(filtered ? "Reset the filters to see every link." : "Link items to a supplier under Supplied items on the supplier's page, or import a file of item–supplier links.")} testId="item-supplier-prices-empty" />
        ) : (
          <div className={tableScrollClass}>
            <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`} data-testid="item-supplier-prices-table">
              <thead>
                <tr style={listHeadRowStyle}>
                  <th className={`${thClass} w-[34%]`} style={{ color: A.gray1 }}>{copy("Item")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{copy("Supplier")}</th>
                  <th className={thRightClass} style={{ color: A.gray1 }}>{copy("Reference price")}</th>
                  <th className={thClass} style={{ color: A.gray1 }}>{copy("Status")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  // Only what is recorded, under the price it goes with.
                  const terms = [
                    row.minimumOrderQuantity === null ? "" : `${copy("MOQ")} ${number(row.minimumOrderQuantity)}`,
                    row.leadTimeDays === null ? "" : copy("{count} days", { count: number(row.leadTimeDays) }),
                  ].filter(Boolean).join(" · ");
                  return (
                    <tr key={row.relationshipId} data-testid="item-supplier-price-row" className={listRowClass} style={listRowStyle(index, rows.length)}>
                      <td className={`${tdNameClass} w-[34%] min-w-[156px] max-w-0`}>
                        <RecordCell title={[row.item.sku, row.item.itemName].filter(Boolean).join(" · ")} under={[row.item.itemName]}>
                          <EntityLink kind="item" id={row.itemId} className={tableLinkClass}>{row.item.sku}</EntityLink>
                        </RecordCell>
                      </td>
                      <td className={`${tdNameClass} w-[34%] min-w-[156px] max-w-0`}>
                        <RecordCell title={[row.supplier.supplierName, row.supplier.supplierCode, row.supplierSku].filter(Boolean).join(" · ")} under={[row.supplier.supplierCode, row.supplierSku]}>
                          <EntityLink kind="supplier" id={row.supplierId} className={tableLinkClass}>{row.supplier.supplierName}</EntityLink>
                        </RecordCell>
                      </td>
                      <td className={tdNumericRightClass}>
                        <div className="font-semibold" data-testid="item-supplier-price">{price(row)}</div>
                        {terms ? <div className="text-xs font-normal" style={{ color: A.sub }}>{terms}</div> : null}
                      </td>
                      {/* What sets a link apart; one that is simply approved says so. */}
                      <td className={tdNowrapClass}>
                        <div className="flex flex-wrap items-center gap-1">
                          {row.preferred && <StatusChip label={copy("Preferred")} tone="info" />}
                          {!row.approved && <StatusChip label={copy("Not approved")} tone="warning" />}
                          {!row.active && <StatusChip label={copy("Inactive")} tone={statusToneOf("inactive")} />}
                          {row.approved && row.active && !row.preferred && <StatusChip label={copy("Approved")} tone="success" />}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!error && rows.length > 0 && <ListPager page={page} pageSize={PAGE_SIZE} total={total} onPage={(next) => void load(next)} testId="item-supplier-prices-pager" />}
      </ListCard>
    </div>
  );
}
