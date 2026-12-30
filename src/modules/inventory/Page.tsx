import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { AlertTriangle, Boxes, ListChecks, PackageOpen, Warehouse } from "lucide-react";
import { apiJson } from "../../lib/api-client";
import { STOCK_SIGNAL_FILTERS, inventoryStockSignals, stockSignalCounts, stockSignalMatches, stockStateOf as stockSignalState } from "../../../shared/inventory-stock-signals.mjs";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import { formatDateTimeInTimeZone, formatQuantity } from "../../lib/format";
import { movementTypeLabel, statusCodeLabel } from "../../i18n/statusLabels";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { A, Card, Chip, Field, inputStyle } from "../../components/ui";
import { ActionableMetricCard } from "../../components/cards/ActionableMetricCard";
import { EntityLink } from "../../components/business/EntityLink";
import { ExportButton, ListCard, ListSearchCard, ListStateRow, NothingYet, RecordCell, RefreshButton, ResetButton, StatusChip, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, statusToneOf } from "../../components/ui/listLayout";
import { DataImportLink } from "../master-data/DataImportLink";
import { exportRowsToCsv } from "../../lib/data-export";
import { worthFiltering } from "../../lib/worthFiltering";
import { fetchAllListRows } from "../../lib/listExport";
import { toast } from "sonner";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdNameClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { useWorkspaceCopy } from "../../i18n/useWorkspaceCopy";
import { useReorderListCopy } from "./reorderListCopy";
import { useRouteAvailability } from "../../app/routeAvailability";
import { ListPager, usePagedRows } from "../procurement/listPaging";
import { usePlaceState } from "../../components/navigation/usePlaceMemory";

type Item = {
  id?: string;
  itemId?: string;
  sku: string;
  itemName?: string;
  name?: string;
  category?: string;
  availableQuantity?: number | string;
  onHandQuantity?: number | string;
  reservedQuantity?: number | string;
  safetyStock?: number | string;
  reorderPoint?: number | string;
  status?: string;
  riskLevel?: string;
  defaultWarehouseId?: string;
  warehouseId?: string;
  location?: string;
  locationKey?: string;
  unit?: string;
};
type Lot = {
  lotId?: string;
  lot?: string;
  sku: string;
  itemName?: string;
  quantity?: number;
  expiryDate?: string;
  status?: string;
  warehouseId?: string;
};
type Serial = {
  serialId?: string;
  sn?: string;
  sku: string;
  status?: string;
  warehouseId?: string;
};
type Movement = {
  movementId?: string;
  movementType?: string;
  reason?: string | null;
  sourceDocumentType?: string | null;
  sourceDocumentId?: string;
  // The source document's number (a receipt, shipment, adjustment...), when the server found it.
  sourceDocumentNumber?: string | null;
  relatedSalesOrderId?: string | null;
  relatedSalesOrderNumber?: string | null;
  postingBatchId?: string | null;
  relatedGrnId?: string;
  sku?: string;
  itemName?: string;
  warehouseId?: string;
  location?: string;
  quantityIn?: string | number;
  quantityOut?: string | number;
  adjustmentQty?: string | number;
  // The unit the movement was recorded in, shown with its quantities.
  unit?: string | null;
  date?: string;
  sourceDocument?: string;
  status?: string;
};
type InventoryException = {
  id: string;
  sku?: string;
  itemName?: string;
  quantityImpact?: number;
  status?: string;
  reason?: string;
};
type Focus = {
  entityType: string;
  entityId: string;
  entityLabel?: string;
} | null;

// Stock records are read 200 at a time, up to 50 pages (10,000 records).
const BALANCE_PAGE_SIZE = 200;
const BALANCE_PAGE_LIMIT = 50;
// Movements are paged on the server (there can be tens of thousands): one
// page of 50 at a time, as on the other long lists, with the type, warehouse
// and search applied there.
const MOVEMENT_PAGE_SIZE = 50;
// The other lists (balances, warnings, lots, serials) hold every row in the
// browser, so search and the cards count them all, and draw 50 at a time.
const LIST_PAGE_SIZE = 50;
const RECORD_WIDTH = "w-[40%] min-w-[156px]";
// Every type and warehouse in the list, from the server, for the menus.
type MovementFacets = { movementTypes: Array<{ code: string; count: number }>; warehouseIds: string[] };

// A movement's source document opens on its own page, by its type.
const SOURCE_ROUTES: Array<{ types: string[]; routeId: string; path: (id: string) => string }> = [
  { types: ["receiving_document", "ReceivingDocument", "receipt"], routeId: "procurement:receiving-detail", path: (id) => `/app/procurement/receiving/${encodeURIComponent(id)}` },
  { types: ["ShipmentDocument", "shipment"], routeId: "sales:shipment-detail", path: (id) => `/app/sales/shipments/${encodeURIComponent(id)}` },
  { types: ["InventoryAdjustmentDocument"], routeId: "inventory:adjustment-detail", path: (id) => `/app/inventory/adjustments/${encodeURIComponent(id)}` },
  { types: ["StockTransferDocument"], routeId: "inventory:transfer-detail", path: (id) => `/app/inventory/transfers/${encodeURIComponent(id)}` },
  { types: ["CycleCountSession"], routeId: "inventory:count-detail", path: (id) => `/app/inventory/counts/${encodeURIComponent(id)}` },
  { types: ["ReturnPostingDocument"], routeId: "inventory:return-posting-detail", path: (id) => `/app/inventory/returns/postings/${encodeURIComponent(id)}` },
];
// Internal ids are never shown; a filter on one names what it is instead.
const INTERNAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const endpointFor: Record<string, { url: string; key: string }> = {
  overview: { url: "/api/inventory/balances", key: "balances" },
  warnings: { url: "/api/inventory/balances", key: "balances" },
  lots: { url: "/api/inventory/lots", key: "lots" },
  serials: { url: "/api/inventory/serials", key: "serials" },
  movements: { url: "/api/inventory/movements", key: "movements" },
  exceptions: { url: "/api/inventory/exceptions", key: "exceptions" },
};

const COPY = {
  stockedItems: ["Stocked items", "有库存的物料"],
  stockedItemsNote: ["SKUs with a posted balance", "已过账余额的 SKU"],
  // A row's status, as the reorder list words it, and the count of those
  // rows, as Reports, Purchasing and Today word it (product review 2026-11-20).
  short: ["Order now", "立即下单"],
  shortCount: ["Items to reorder", "待补货物料"],
  shortNote: ["Same count as the reorder list", "与补货清单一致"],
  positionUnknown: ["The reorder list cannot judge your view, so only stock on hand is shown", "补货清单无法判断你可见的库存，因此只显示现有库存信号"],
  reserved: ["Reserved lines", "有预留的行"],
  reservedNote: ["Balances with stock held for orders", "为订单预留了库存的余额"],
  warehouses: ["Warehouses", "仓库"],
  warehousesNote: ["Warehouses holding stock you can see", "你可查看且有库存的仓库"],
  // The warnings page counts its own warnings rather than repeating the stock page's cards.
  belowSafety: ["Below safety stock (on hand)", "低于安全库存（现有）"],
  // On a row: the longer label pushed the Actions column out of view at 1440 px.
  belowSafetyRow: ["Below safety stock", "低于安全库存"],
  belowSafetyNote: ["Orders on the way are not counted", "未计入在途采购"],
  covered: ["Covered by open orders", "已有在途采购覆盖"],
  coveredNote: ["Low now, with enough on order", "现有量偏低，但在途采购足够"],
  coveredShort: ["covered by open orders", "已有在途采购覆盖"],
  noneAvailable: ["Nothing available", "无可用库存"],
  noneAvailableNote: ["Items with a warning and no stock available", "有预警且没有可用库存的物料"],
  searchBalances: ["Inventory search", "库存查询"],
  searchBalancesSubtitle: ["Only posted stock is shown.", "仅显示已过账的库存记录。"],
  searchWarnings: ["Warning search", "预警查询"],
  searchWarningsSubtitle: ["Items to reorder, and items below their safety stock.", "需要补货的物料，以及低于安全库存的物料。"],
  searchMovements: ["Movement search", "流水查询"],
  searchMovementsSubtitle: ["Posted receipts, shipments, transfers and adjustments.", "已过账的入库、出库、调拨和调整。"],
  searchLots: ["Lot search", "批次查询"],
  searchSerials: ["Serial number search", "序列号查询"],
  searchExceptions: ["Exception search", "异常查询"],
  searchTrackedSubtitle: ["Records appear once tracked stock is posted.", "启用追踪并完成过账后才会出现记录。"],
  search: ["Search", "搜索"],
  searchItem: ["SKU or item name", "SKU 或物料名称"],
  searchMovement: ["SKU, item or source document", "SKU、物料或来源单据"],
  searchRecord: ["Number, SKU or item", "编号、SKU 或物料"],
  warehouse: ["Warehouse", "仓库"],
  allWarehouses: ["All warehouses", "全部仓库"],
  stockStatus: ["Stock status", "库存状态"],
  allStock: ["All stock", "全部库存"],
  sufficient: ["Sufficient", "库存充足"],
  // The export's own columns (product review 2026-11-20, item 30).
  exportSku: ["SKU", "SKU"],
  exportItemName: ["Item name", "物料名称"],
  exportLocation: ["Location", "库位"],
  exportUnit: ["Unit", "单位"],
  exportSafety: ["Safety stock", "安全库存"],
  exportReorderPoint: ["Reorder point", "再订货点"],
  exportDateTime: ["Date and time", "日期时间"],
  exportMovementsCut: ["Exported the first {shown} of {total} movements. Narrow the filters to export the rest.", "已导出 {total} 条流水中的前 {shown} 条。请缩小筛选范围以导出其余流水。"],
  // Under the reorder point on hand, with open purchase orders keeping the position above it (design audit L7-22).
  onOrder: ["On order", "已有在途采购"],
  onOrderNote: ["Stock on hand is at or below the reorder point; open purchase orders keep the position above it", "现有量等于或低于再订货点，在途采购使库存头寸高于再订货点"],
  stockSignal: ["Stock signal", "库存信号"],
  outOfStock: ["Out of stock", "缺货"],
  movementType: ["Movement type", "流水类型"],
  allTypes: ["All types", "全部类型"],
  status: ["Status", "状态"],
  allStatuses: ["All statuses", "全部状态"],
  balanceList: ["Inventory balance list", "库存余额列表"],
  warningList: ["Warning list", "预警列表"],
  movementList: ["Movement list", "库存流水列表"],
  lotList: ["Lot list", "批次列表"],
  serialList: ["Serial number list", "序列号列表"],
  exceptionList: ["Exception list", "异常列表"],
  skuItem: ["SKU / item", "SKU / 物料"],
  onHand: ["On hand", "在手量"],
  reservedQty: ["Reserved", "预留量"],
  available: ["Available", "可用量"],
  safetyReorder: ["Safety stock / reorder point", "安全库存 / 再订货点"],
  safetyReorderShort: ["Safety / reorder", "安全 / 再订货"],
  type: ["Type", "类型"],
  source: ["Source document", "来源单据"],
  quantityIn: ["In", "入库"],
  quantityOut: ["Out", "出库"],
  date: ["Date", "日期"],
  lot: ["Lot", "批次"],
  quantity: ["Quantity", "数量"],
  expiry: ["Expiry date", "到期日"],
  serial: ["Serial number", "序列号"],
  exception: ["Exception", "异常单号"],
  impact: ["Quantity impact", "数量影响"],
  reason: ["Reason", "原因"],
  loadFailed: ["Inventory could not be loaded", "库存数据加载失败"],
  noMatch: ["Nothing matches these filters", "没有符合筛选条件的记录"],
  reorderList: ["Open the reorder list", "打开补货清单"],
  activeFilters: ["Filtered by", "当前筛选"],
  clearFilters: ["Clear filters", "清除筛选"],
  closeDetail: ["Close", "关闭"],
  // Filter values that are internal ids, named instead of shown.
  selectedOrder: ["selected order", "所选订单"],
  selectedDocument: ["selected document", "所选单据"],
  selectedLine: ["selected line", "所选单据行"],
  selectedPosting: ["selected posting", "所选过账"],
  selectedRecord: ["selected record", "所选记录"],
} as const;

// Built when the page renders, so the copy follows the interface language.
const emptyStateFor = (copy: (label: string) => string): Record<string, { title: string; description: string }> => ({
  overview: {
    title: copy("当前工作区暂无库存余额"),
    description: copy("尚未读取到当前用户有权查看的仓库库存余额。"),
  },
  movements: {
    title: copy("暂无库存流水"),
    description: copy("收货、发货、调拨或调整过账后，会显示在这里。"),
  },
  warnings: {
    title: copy("当前没有库存预警"),
    description: copy("当前可见库存余额未低于安全库存或再订货点。"),
  },
  lots: {
    title: copy("当前工作区暂无批次记录"),
    description: copy("只有启用批次管理并完成正式库存过账后才会出现批次记录。"),
  },
  serials: {
    title: copy("当前工作区暂无序列号记录"),
    description: copy("只有启用序列号管理并完成正式库存过账后才会出现序列号记录。"),
  },
  exceptions: {
    title: copy("当前没有库存异常"),
    description: copy("当前可见库存记录未产生需要处理的异常。"),
  },
});

function quantity(item: Item) {
  return Number(item.availableQuantity ?? item.onHandQuantity ?? 0);
}
// A threshold as recorded on the item, or "—" when none is: an empty reorder
// point read as the safety stock and an empty one as 0, while the reorder
// list said "not set" (design audit L3-21).
function threshold(value?: number | string | null) {
  const number = thresholdNumber(value);
  return number === null ? "—" : formatQuantity(number);
}
// A safety stock or reorder point as set: null when not set (none, or 0, which
// the list shows as "—"), for the list and its export alike.
function thresholdNumber(value?: number | string | null) {
  const number = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(number) || number <= 0 ? null : number;
}
// Stock signals per item (shared/inventory-stock-signals.mjs): "need
// replenishment" is the reorder list's own "order now" (the stock position,
// with every open purchase order line), and "below safety stock (on hand)" is
// the shelf, covered or not by open orders. The safety stock and reorder point
// are one figure for the whole item, so the stock is added over every location
// shown; a location's row is never judged on its own.
const contains = (needle: string, ...values: unknown[]) =>
  !needle.trim() || values.some((value) => String(value ?? "").toLowerCase().includes(needle.trim().toLowerCase()));

export default function InventoryPage({
  initialView = "overview",
  focus,
}: {
  initialView?: string;
  focus?: Focus;
  onNavigate?: (...args: any[]) => void;
  onActiveContextChange?: (...args: any[]) => void;
}) {
  const view = endpointFor[initialView] ? initialView : "empty";
  const copy = useWorkspaceCopy();
  const warehouseName = useWarehouseNames();
  const { language, locale, timezone } = useI18n();
  const tr = (key: keyof typeof COPY) => COPY[key][language === "en-US" ? 0 : 1];
  const statusLabel = (code?: string) => (code ? statusCodeLabel(code, language) || copy(code) : "—");
  const reorderCopy = useReorderListCopy();
  const [searchParams, setSearchParams] = useSearchParams();
  const [rows, setRows] = useState<any[]>([]);
  // The server's count for the list's filters, when it pages the list.
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  // The reorder list beside the stock records, for each item's stock
  // position; null when it could not be read.
  const [reorderList, setReorderList] = useState<{ rows?: unknown[]; notJudged?: unknown[] } | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [selectedSku, setSelectedSku] = useState(focus?.entityId || "");
  const [query, setQuery] = usePlaceState("query", "");
  // Movements are searched on the server (there can be tens of thousands),
  // a moment after the person stops typing.
  const [movementQuery, setMovementQuery] = usePlaceState("movementQuery", "");
  // Each load takes the next number; only the latest may show its rows, so a
  // slow earlier response never replaces a newer one.
  const loadRequest = useRef(0);
  const [warehouse, setWarehouse] = usePlaceState("warehouse", "");
  const [stockStatus, setStockStatus] = usePlaceState("stockStatus", "");
  const [movementType, setMovementType] = usePlaceState("movementType", "");
  const [status, setStatus] = usePlaceState("status", "");
  const [facets, setFacets] = useState<MovementFacets | null>(null);
  const canOpenRoute = useRouteAvailability();
  const detailRef = useRef<HTMLDivElement>(null);
  const supportedFilterNames =
    view === "movements"
      ? [
          "relatedSalesOrderId",
          "sourceDocumentId",
          "sourceDocumentLineId",
          "postingBatchId",
          "sku",
          "warehouseId",
          "locationKey",
          "movementType",
          "page",
          "pageSize",
          "sort",
          "direction",
        ]
      : view === "overview"
        ? [
            "itemId",
            "sku",
            "warehouseId",
            "locationKey",
            "status",
            "page",
            "pageSize",
            "sort",
            "direction",
          ]
        : [];
  const queryString = supportedFilterNames
    .reduce((next, name) => {
      const value = searchParams.get(name);
      if (value) next.set(name, value);
      return next;
    }, new URLSearchParams())
    .toString();
  // The movement page goes back to 1 whenever the filters or search change.
  const movementFilterKey = [queryString, movementQuery, movementType, warehouse].join("|");
  const [movementPageState, setMovementPageState] = usePlaceState("movementPageState", { key: movementFilterKey, page: 1 });
  const movementPage = movementPageState.key === movementFilterKey ? movementPageState.page : 1;
  const setMovementPage = (page: number) => setMovementPageState({ key: movementFilterKey, page });
  // Movements on screen stay there while another page or filter of them loads.
  const movementsShown = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const load = () => {
    const request = (loadRequest.current += 1);
    const latest = () => request === loadRequest.current;
    const endpoint = endpointFor[view];
    const stays = view === "movements" && movementsShown.current;
    movementsShown.current = stays;
    setRefreshing(stays);
    if (!stays) setServerTotal(null);
    if (!endpoint) {
      setRows([]);
      setState("ready");
      return;
    }
    if (!stays) setState("loading");
    const read = (params: URLSearchParams) =>
      apiJson<Record<string, any>>(`${endpoint.url}${params.toString() ? `?${params.toString()}` : ""}`);
    const rowsOf = (payload: Record<string, any>) => (Array.isArray(payload[endpoint.key]) ? payload[endpoint.key] : []);
    const totalOf = (payload: Record<string, any>) => (Number.isFinite(Number(payload.total)) ? Number(payload.total) : null);
    let work: Promise<void>;
    if (view === "overview" || view === "warnings") {
      // Every stock record, a page at a time: the search box, the warnings and
      // the cards are worked out over all of them, never over the first page.
      const reorder = apiJson<{ rows?: unknown[]; notJudged?: unknown[] }>("/api/inventory/reorder-list").catch(() => null);
      work = (async () => {
        const all: any[] = [];
        let total: number | null = null;
        for (let page = 1; page <= BALANCE_PAGE_LIMIT; page += 1) {
          const params = new URLSearchParams(queryString);
          params.set("page", String(page));
          params.set("pageSize", String(BALANCE_PAGE_SIZE));
          const payload = await read(params);
          // A newer load has started: stop reading pages for this one.
          if (!latest()) return;
          const pageRows = rowsOf(payload);
          all.push(...pageRows);
          total = totalOf(payload);
          if (pageRows.length < BALANCE_PAGE_SIZE || total === null || all.length >= total) break;
        }
        const list = await reorder;
        if (!latest()) return;
        setRows(all);
        setServerTotal(total);
        setReorderList(list);
      })();
    } else if (view === "movements") {
      const params = new URLSearchParams(queryString);
      params.set("page", String(movementPage));
      params.set("pageSize", String(MOVEMENT_PAGE_SIZE));
      if (movementQuery) params.set("q", movementQuery);
      if (movementType) params.set("movementType", movementType);
      if (warehouse) params.set("warehouseId", warehouse);
      work = read(params).then((payload) => {
        if (!latest()) return;
        setRows(rowsOf(payload));
        setServerTotal(totalOf(payload));
        setFacets(payload.facets && Array.isArray(payload.facets.movementTypes) ? payload.facets : null);
      });
    } else {
      work = read(new URLSearchParams(queryString)).then((payload) => {
        if (latest()) setRows(rowsOf(payload));
      });
    }
    work
      .then(() => { if (latest()) { movementsShown.current = view === "movements"; setState("ready"); } })
      .catch(() => { if (latest()) { movementsShown.current = false; setState("error"); } })
      .finally(() => { if (latest()) setRefreshing(false); });
  };
  useEffect(load, [view, queryString, movementQuery, view === "movements" ? `${movementType}|${warehouse}|${movementPage}` : ""]);
  useEffect(() => {
    if (view !== "movements") return;
    const timer = setTimeout(() => setMovementQuery(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query, view]);
  useEffect(() => {
    if (focus?.entityId) setSelectedSku(focus.entityId);
  }, [focus?.entityId]);
  const items = rows as Item[];
  const signals = useMemo(() => inventoryStockSignals({ balances: items, reorderList }), [items, reorderList]);
  const signalCounts = useMemo(() => stockSignalCounts(signals), [signals]);
  const base = useMemo(
    () => (view === "warnings" ? items.filter((item) => signals.get(item.sku)?.warned) : rows),
    [items, rows, signals, view],
  );
  const stockStateOf = (item: Item) => stockSignalState(signals.get(item.sku), item);
  // ?signal= (a report or card link): the items its card counts, so the rows
  // shown are that count (design audit L6-05). An unknown value is ignored.
  const signalFilter = Object.hasOwn(STOCK_SIGNAL_FILTERS, searchParams.get("signal") || "") ? searchParams.get("signal")! : "";
  const visible = base.filter((row: any) => {
    if (view === "overview" || view === "warnings") {
      const item = row as Item;
      return contains(query, item.sku, item.itemName, item.name)
        && (!warehouse || (item.warehouseId || item.defaultWarehouseId) === warehouse)
        && (!stockStatus || stockStateOf(item) === stockStatus)
        && (!signalFilter || stockSignalMatches(signals.get(item.sku), signalFilter));
    }
    // The server has already searched and filtered the page of movements.
    if (view === "movements") return true;
    return contains(query, row.lotId, row.lot, row.serialId, row.sn, row.id, row.sku, row.itemName)
      && (!status || row.status === status);
  });
  // Balances and warnings: every row the filters show, with the stock
  // status the list shows. Movements come a page at a time from the server,
  // so their export (below) reads every page itself.
  const stockStateText = (item: Item) => {
    const stock = stockStateOf(item);
    return tr(stock === "out" ? "outOfStock" : stock === "replenish" ? "short" : stock === "below_safety" ? "belowSafety" : stock === "on_order" ? "onOrder" : "sufficient");
  };
  // The export rows for every row the filters match (the list draws only a
  // page of them through the pager).
  const stockExportRows = (items: Item[]) => items.map((item) => ({
    [tr("exportSku")]: item.sku,
    [tr("exportItemName")]: item.itemName || item.name || "",
    [tr("warehouse")]: warehouseName(item.warehouseId || item.defaultWarehouseId) || item.warehouseId || item.defaultWarehouseId || "",
    [tr("exportLocation")]: item.location || item.locationKey || "",
    [tr("onHand")]: Number(item.onHandQuantity ?? 0),
    [tr("reservedQty")]: Number(item.reservedQuantity ?? 0),
    [tr("available")]: Number(item.availableQuantity ?? 0),
    [tr("exportUnit")]: item.unit || "",
    // Blank where the list shows "—" (not set).
    [tr("exportSafety")]: thresholdNumber(item.safetyStock) ?? "",
    [tr("exportReorderPoint")]: thresholdNumber(item.reorderPoint) ?? "",
    [tr("status")]: stockStateText(item),
  }));
  const exportStock = () => void exportRowsToCsv(view === "warnings" ? "inventory-warnings-export.csv" : "inventory-balances-export.csv", stockExportRows(visible as Item[]), timezone);
  // Movements: every one the search and filters match, read page after page
  // from the server (fetchAllListRows, up to its limit, as the shipments and
  // sales orders exports read them), worded as the list shows them.
  const exportMovements = async () => {
    const filters = new URLSearchParams(queryString);
    if (query.trim()) filters.set("q", query.trim());
    if (movementType) filters.set("movementType", movementType);
    if (warehouse) filters.set("warehouseId", warehouse);
    const { rows: all, total, truncated } = await fetchAllListRows<Movement>(endpointFor.movements.url, filters, { itemsKey: endpointFor.movements.key });
    const quantity = (value?: string | number) => (Number(value || 0) ? Number(value) : "");
    await exportRowsToCsv("inventory-movements-export.csv", all.map((row) => ({
      [tr("type")]: movementTypeLabel(row.movementType || "", language, row.reason),
      [tr("source")]: row.sourceDocumentNumber || row.sourceDocument || "",
      [tr("exportSku")]: row.sku || "",
      [tr("exportItemName")]: row.itemName || "",
      [tr("warehouse")]: warehouseName(row.warehouseId) || row.warehouseId || "",
      [tr("exportLocation")]: row.location || "",
      [tr("quantityIn")]: quantity(row.quantityIn),
      [tr("quantityOut")]: quantity(row.quantityOut),
      [tr("exportUnit")]: row.unit || "",
      [tr("exportDateTime")]: row.date ? formatDateTimeInTimeZone(row.date, locale, timezone) : "",
      [tr("status")]: row.status ? statusLabel(row.status) : "",
    })), timezone);
    if (truncated) toast.warning(tr("exportMovementsCut").replace("{shown}", String(all.length)).replace("{total}", String(total)));
  };
  // One page of rows is drawn; movements arrive a page at a time already.
  const paged = usePagedRows(visible, LIST_PAGE_SIZE, [view, queryString, query, warehouse, stockStatus, status, signalFilter].join("|"));
  const drawn: any[] = view === "movements" ? visible : paged.pageRows;
  // The count line: every row the view holds, and those the filters match
  // when they narrow it (the server filters movements itself).
  const listAll = view === "movements" && serverTotal !== null ? serverTotal : view === "overview" && serverTotal !== null ? Math.max(serverTotal, base.length) : base.length;
  const narrowed = view !== "movements" && visible.length !== base.length;
  const selected =
    view === "overview" || view === "warnings"
      ? items.find(
          (row) => row.sku === selectedSku || row.itemId === selectedSku,
        )
      : null;
  useEffect(() => {
    if (selected && !focus?.entityId) detailRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectedSku]);
  // Each filter chip names one value, so its label is singular.
  const english = language === "en-US";
  const movements = rows as Movement[];
  const filterValue = (name: string, value: string) => {
    const named = (key: keyof typeof COPY) => (INTERNAL_ID.test(value) ? tr(key) : value);
    if (name === "relatedSalesOrderId") return movements.find((row) => row.relatedSalesOrderId === value)?.relatedSalesOrderNumber || named("selectedOrder");
    if (name === "sourceDocumentId") return movements.find((row) => row.sourceDocumentId === value)?.sourceDocumentNumber || named("selectedDocument");
    // A posting batch is named by the document it posted.
    if (name === "postingBatchId") return movements.find((row) => row.postingBatchId === value)?.sourceDocumentNumber || tr("selectedPosting");
    if (name === "sourceDocumentLineId") return named("selectedLine");
    if (name === "movementType") return movementTypeLabel(value, language);
    if (name === "warehouseId") return warehouseName(value) || named("selectedRecord");
    if (name === "status") return statusLabel(value);
    if (name === "signal") return tr(value === "replenish" ? "short" : value === "below_safety" ? "belowSafety" : "covered");
    return named("selectedRecord");
  };
  const activeFilters = [
    { name: "relatedSalesOrderId", en: "Sales order", zh: "销售订单" },
    { name: "sourceDocumentId", en: "Source document", zh: "来源单据" },
    { name: "sourceDocumentLineId", en: "Source line", zh: "来源行" },
    { name: "postingBatchId", en: "Posting batch", zh: "过账批次" },
    { name: "sku", en: "SKU", zh: "SKU" },
    { name: "warehouseId", en: "Warehouse", zh: "仓库" },
    { name: "locationKey", en: "Location", zh: "库位" },
    { name: "movementType", en: "Movement type", zh: "流水类型" },
    { name: "itemId", en: "Item", zh: "物料" },
    { name: "status", en: "Status", zh: "状态" },
    ...(signalFilter ? [{ name: "signal", en: COPY.stockSignal[0], zh: COPY.stockSignal[1] }] : []),
  ].flatMap(({ name, en, zh }) =>
    searchParams.get(name)
      ? [{ name, label: english ? en : zh, value: filterValue(name, searchParams.get(name)!) }]
      : [],
  );
  const clearFilters = () => {
    const next = new URLSearchParams(searchParams);
    supportedFilterNames.forEach((name) => next.delete(name));
    next.delete("signal");
    setSearchParams(next);
  };
  const reset = () => {
    setQuery("");
    setWarehouse("");
    setStockStatus("");
    setMovementType("");
    setStatus("");
    if (activeFilters.length) clearFilters();
  };
  const emptyState = emptyStateFor(copy)[view] || {
    title: copy("当前工作区暂无库存记录"),
    description: copy("页面不会用固定 SKU、批次、序列号或移动记录补足空数据。"),
  };
  const warehouseIds = view === "movements" && facets
    ? [...new Set([...facets.warehouseIds, warehouse].filter(Boolean))]
    : [...new Set(rows.map((row: any) => row.warehouseId || row.defaultWarehouseId).filter(Boolean))] as string[];
  const movementTypes = view === "movements" && facets
    ? [...new Set([...facets.movementTypes.map((entry) => entry.code), movementType].filter(Boolean))]
    : [...new Set([...(rows as Movement[]).map((row) => row.movementType), movementType].filter(Boolean))] as string[];
  // A movement's source document by its number, linked to its page when that page is open to the user.
  const sourceDocument = (row: Movement) => {
    const route = SOURCE_ROUTES.find((entry) => entry.types.includes(String(row.sourceDocumentType || "")));
    const id = route?.routeId === "procurement:receiving-detail" ? row.relatedGrnId || row.sourceDocumentId : row.sourceDocumentId;
    if (row.sourceDocumentNumber) {
      return route && id && canOpenRoute(route.routeId)
        ? <Link to={route.path(id)} className={`fc-entity-link font-semibold text-blue-600 underline-offset-2 hover:underline ${tableLinkClass}`}>{row.sourceDocumentNumber}</Link>
        : row.sourceDocumentNumber;
    }
    if (row.relatedGrnId) return <EntityLink kind="receiving_doc" id={row.relatedGrnId} className={tableLinkClass}>{row.relatedGrnId}</EntityLink>;
    return row.sourceDocumentId && !INTERNAL_ID.test(row.sourceDocumentId) ? row.sourceDocumentId : <span style={{ color: A.gray2 }}>—</span>;
  };
  const statuses = [...new Set(rows.map((row: any) => row.status).filter(Boolean))] as string[];
  const balances = view === "overview" || view === "warnings";
  const count = (value: number) => (state === "ready" ? String(value) : "—");
  // Items to reorder needs the stock position; without it the card says so.
  const replenishCount = () => (state === "ready" && signalCounts.positionUnknown ? "—" : count(signalCounts.needsReplenishment));
  const stateRow = (colSpan: number) =>
    state === "loading" ? <ListStateRow colSpan={colSpan} state="loading" />
      : state === "error" ? <ListStateRow colSpan={colSpan} state="error" title={tr("loadFailed")} onRetry={load} />
        : visible.length === 0 ? (base.length === 0 && !activeFilters.length && !(view === "movements" && (movementQuery || movementType || warehouse))
          ? <ListStateRow colSpan={colSpan} state="empty" title={emptyState.title} detail={emptyState.description} />
          : <ListStateRow colSpan={colSpan} state="empty" title={tr("noMatch")} />)
          : null;
  // The warehouse and the bin, each only where the rows differ in it: with one
  // warehouse and one bin the same words would stand on every row.
  type Placed = { warehouseId?: string; defaultWarehouseId?: string; location?: string; locationKey?: string };
  const binOf = (row: Placed) => row.location || row.locationKey || "";
  const manyBins = new Set((rows as Placed[]).map(binOf)).size > 1;
  const place = (row: Placed) =>
    [warehouseIds.length > 1 ? warehouseName(row.warehouseId || row.defaultWarehouseId) : "", manyBins ? binOf(row) : ""].filter(Boolean).join(" · ");
  // `record`: the column that says what the row is, and takes the room the others leave.
  const head = (labels: Array<[string, "left" | "right"]>, record = 0) => (
    <thead>
      <tr style={listHeadRowStyle}>
        {labels.map(([label, align], index) => (
          <th
            key={label}
            className={`${align === "right" ? thRightClass : thClass} ${index === record ? RECORD_WIDTH : ""}`}
            style={{ color: A.gray1 }}
          >
            {label}
          </th>
        ))}
      </tr>
    </thead>
  );
  const searchTitle = { overview: "searchBalances", warnings: "searchWarnings", movements: "searchMovements", lots: "searchLots", serials: "searchSerials", exceptions: "searchExceptions" }[view] as keyof typeof COPY | undefined;
  const searchSubtitle = view === "overview" ? tr("searchBalancesSubtitle") : view === "warnings" ? tr("searchWarningsSubtitle") : view === "movements" ? tr("searchMovementsSubtitle") : tr("searchTrackedSubtitle");
  const listTitle = { overview: "balanceList", warnings: "warningList", movements: "movementList", lots: "lotList", serials: "serialList", exceptions: "exceptionList" }[view] as keyof typeof COPY | undefined;

  const reorderLink = (
    <Link to="/app/inventory/reorder" data-testid="inventory-warnings-reorder-link" className={listButtonClass.export} title={reorderCopy("fromWarnings")}>
      <ListChecks size={13} />{tr("reorderList")}
    </Link>
  );
  // Before the first record of a kind, and while no item is short: one card,
  // not zeros over an empty table.
  if (state === "ready" && base.length === 0 && !activeFilters.length && !(view === "movements" && (movementQuery || movementType || warehouse)))
    return (
      <NothingYet title={emptyState.title} detail={view === "overview" ? undefined : emptyState.description} testId={`inventory-${view}-none`}>
        {view === "overview" && <DataImportLink type="opening-stock" className={listButtonClass.secondary} />}
        {view === "warnings" && reorderLink}
      </NothingYet>
    );
  return (
    <div className="space-y-5">
      {view === "warnings" && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="inventory-warning-cards">
          <ActionableMetricCard label={tr("shortCount")} value={replenishCount()} description={signalCounts.positionUnknown ? tr("positionUnknown") : tr("shortNote")} to="/app/inventory/reorder" icon={AlertTriangle} color={A.orange} />
          <ActionableMetricCard label={tr("belowSafety")} value={count(signalCounts.belowSafetyOnHand)} description={tr("belowSafetyNote")} to="/app/inventory/warnings" icon={PackageOpen} color={A.red} />
          <ActionableMetricCard label={tr("covered")} value={state === "ready" && signalCounts.positionUnknown ? "—" : count(signalCounts.coveredByOpenOrders)} description={tr("coveredNote")} to="/app/inventory/warnings" icon={Boxes} color={A.blue} />
          <ActionableMetricCard label={tr("noneAvailable")} value={count(signalCounts.noneAvailable)} description={tr("noneAvailableNote")} to="/app/inventory/warnings" icon={Warehouse} color={A.gray1} />
        </div>
      )}
      {view === "overview" && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <ActionableMetricCard label={tr("stockedItems")} value={count(new Set(items.map((item) => item.sku)).size)} description={tr("stockedItemsNote")} to="/app/inventory/stock" icon={Boxes} color={A.blue} />
          <ActionableMetricCard label={tr("shortCount")} value={replenishCount()} description={signalCounts.positionUnknown ? tr("positionUnknown") : tr("shortNote")} to="/app/inventory/reorder" icon={AlertTriangle} color={A.orange} />
          <ActionableMetricCard label={tr("reserved")} value={count(items.filter((item) => Number(item.reservedQuantity || 0) > 0).length)} description={tr("reservedNote")} to="/app/inventory/stock" icon={PackageOpen} color={A.purple} />
          <ActionableMetricCard label={tr("warehouses")} value={count(warehouseIds.length)} description={tr("warehousesNote")} to="/app/inventory/stock" icon={Warehouse} color={A.gray1} />
        </div>
      )}

      <ListSearchCard
        title={searchTitle ? tr(searchTitle) : tr("search")}
        subtitle={searchSubtitle}
        actions={<>
          <ResetButton onClick={reset} />
          <RefreshButton onClick={load} />
          {(view === "overview" || view === "warnings") && state === "ready" && <ExportButton onClick={exportStock} />}
          {view === "movements" && state === "ready" && <ExportButton onClick={() => void exportMovements()} />}
          {view === "warnings" && reorderLink}
        </>}
      >
        <Field label={tr("search")}>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tr(balances ? "searchItem" : view === "movements" ? "searchMovement" : "searchRecord")}
            style={inputStyle}
          />
        </Field>
        {(balances || view === "movements") && worthFiltering(warehouseIds, warehouse) && (
          <Field label={tr("warehouse")}>
            <select value={warehouse} onChange={(event) => setWarehouse(event.target.value)} style={inputStyle}>
              <option value="">{tr("allWarehouses")}</option>
              {warehouseIds.map((id) => <option key={id} value={id}>{warehouseName(id) || id}</option>)}
            </select>
          </Field>
        )}
        {balances && (
          <Field label={tr("stockStatus")}>
            <select value={stockStatus} onChange={(event) => setStockStatus(event.target.value)} style={inputStyle}>
              <option value="">{tr("allStock")}</option>
              <option value="replenish">{tr("short")}</option>
              <option value="below_safety">{tr("belowSafety")}</option>
              <option value="out">{tr("outOfStock")}</option>
              <option value="on_order">{tr("onOrder")}</option>
              <option value="ok">{tr("sufficient")}</option>
            </select>
          </Field>
        )}
        {view === "movements" && worthFiltering(movementTypes, movementType) && (
          <Field label={tr("movementType")}>
            <select value={movementType} onChange={(event) => setMovementType(event.target.value)} style={inputStyle}>
              <option value="">{tr("allTypes")}</option>
              {movementTypes.map((code) => <option key={code} value={code}>{movementTypeLabel(code, language)}</option>)}
            </select>
          </Field>
        )}
        {!balances && view !== "movements" && worthFiltering(rows.map((row: any) => row.status), status) && (
          <Field label={tr("status")}>
            <select value={status} onChange={(event) => setStatus(event.target.value)} style={inputStyle}>
              <option value="">{tr("allStatuses")}</option>
              {statuses.map((code) => <option key={code} value={code}>{statusLabel(code)}</option>)}
            </select>
          </Field>
        )}
        {activeFilters.length > 0 && (
          <div className="md:col-span-2 lg:col-span-4" data-testid="inventory-active-filters">
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs">
              <span className="font-semibold" style={{ color: A.sub }}>{tr("activeFilters")}</span>
              {activeFilters.map((filter) => (
                <Chip
                  key={filter.name}
                  label={`${filter.label}: ${filter.value}`}
                  color={A.blue}
                  bg="#eef5ff"
                />
              ))}
              <button type="button" className={`ml-auto ${listButtonClass.secondary}`} onClick={clearFilters}>
                {tr("clearFilters")}
              </button>
            </div>
          </div>
        )}
      </ListSearchCard>

      {selected && (
        <div ref={detailRef}>
          <Card className="p-5" data-testid="inventory-local-detail">
            <div className="flex items-center gap-2">
              <AlertTriangle size={15} color={signals.get(selected.sku)?.warned ? A.orange : A.green} />
              <h3 className="fc-section-title" style={{ color: A.label }}>
                {copy("库存详情")} · <EntityLink kind="item" id={selected.itemId || selected.sku}>{selected.sku}</EntityLink>
                <span className="ml-2 font-normal" style={{ color: A.sub }}>{selected.itemName || selected.name || ""}</span>
              </h3>
              <button type="button" className={`ml-auto ${listButtonClass.secondary}`} onClick={() => setSelectedSku("")}>{tr("closeDetail")}</button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-xs md:grid-cols-4">
              {([
                [tr("onHand"), `${formatQuantity(selected.onHandQuantity ?? "0")} ${unitLabel(selected.unit, language, Number(selected.onHandQuantity ?? 0))}`],
                [tr("reservedQty"), formatQuantity(selected.reservedQuantity ?? "0")],
                [tr("available"), view === "overview" ? formatQuantity(selected.availableQuantity ?? "0") : formatQuantity(quantity(selected))],
                [tr("safetyReorder"), `${threshold(selected.safetyStock)} / ${threshold(selected.reorderPoint)}`],
              ] as const).map(([label, value]) => (
                <div key={label}>
                  <div style={{ color: A.sub }}>{label}</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: A.label }}>{value}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {listTitle && (
        <ListCard title={tr(listTitle)} total={state === "ready" ? (narrowed ? visible.length : listAll) : undefined} all={state === "ready" && narrowed ? listAll : undefined} shown={drawn.length} testId={`inventory-${view}-list`}>
          <div className={tableScrollClass}>
            {balances && (
              <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
                {head([[tr("skuItem"), "left"], [tr("onHand"), "right"], [tr("reservedQty"), "right"], [tr("available"), "right"], [tr("safetyReorderShort"), "right"], [tr("status"), "left"]])}
                <tbody>
                  {stateRow(6)}
                  {state === "ready" && (drawn as Item[]).map((item, index) => {
                    const stock = stockStateOf(item);
                    return (
                      <tr
                        key={item.id || `${item.sku}-${item.warehouseId}-${item.locationKey}`}
                        data-testid={`inventory-item-${item.sku}`}
                        className={listRowClass}
                        style={listRowStyle(index, drawn.length)}
                      >
                        <td className={`${tdNameClass} ${RECORD_WIDTH} max-w-0`}>
                          <RecordCell title={[item.sku, item.itemName || item.name, place(item)].filter(Boolean).join(" · ")} under={[item.itemName || item.name]} tail={place(item)}>
                            <EntityLink kind="item" id={item.itemId || item.sku} className={tableLinkClass}>{item.sku}</EntityLink>
                          </RecordCell>
                        </td>
                        <td className={tdNumericRightClass}>{formatQuantity(item.onHandQuantity ?? "0")} {unitLabel(item.unit, language, Number(item.onHandQuantity ?? 0))}</td>
                        <td className={tdNumericRightClass} style={{ color: Number(item.reservedQuantity || 0) ? A.label : A.gray2 }}>{formatQuantity(item.reservedQuantity ?? "0")}</td>
                        <td className={`${tdNumericRightClass} font-semibold`} style={{ color: A.label }}>
                          {view === "overview" ? formatQuantity(item.availableQuantity ?? "0") : formatQuantity(quantity(item))}
                        </td>
                        <td className={tdNumericRightClass} style={{ color: A.sub }}>{threshold(item.safetyStock)} / {threshold(item.reorderPoint)}</td>
                        <td className={tdNowrapClass}>
                          {/* Order now is the reorder list's position; below safety stock is the shelf, with whether open orders cover it. */}
                          {stock === "out"
                            ? <StatusChip label={tr("outOfStock")} tone="danger" />
                            : stock === "replenish"
                              ? <StatusChip label={tr("short")} tone="warning" />
                              : stock === "below_safety"
                                ? <StatusChip label={tr("belowSafetyRow")} tone={signals.get(item.sku)?.coveredByOpenOrders ? "info" : "danger"} />
                                : stock === "on_order"
                                  ? <span title={tr("onOrderNote")} data-testid={`inventory-on-order-${item.sku}`}><StatusChip label={tr("onOrder")} tone="info" /></span>
                                  : <span style={{ color: A.sub }}>{tr("sufficient")}</span>}
                          {stock !== "replenish" && signals.get(item.sku)?.coveredByOpenOrders && (
                            <div className="mt-0.5 text-[11px]" style={{ color: A.sub }} data-testid={`inventory-covered-${item.sku}`}>{tr("coveredShort")}</div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {view === "movements" && (
              <table className={`w-full min-w-[600px] text-left transition-opacity duration-200 ${tableBodyTextClass} ${refreshing ? "opacity-60" : ""}`} aria-busy={refreshing}>
                {head([[tr("type"), "left"], [tr("skuItem"), "left"], [tr("quantity"), "right"], [tr("date"), "left"]], 1)}
                <tbody>
                  {stateRow(4)}
                  {state === "ready" && (drawn as Movement[]).map((row, index) => {
                    // One signed quantity: in is a plus, out a minus.
                    const moved = Number(row.quantityIn || 0) - Number(row.quantityOut || 0);
                    return (
                    <tr key={row.movementId || index} className={listRowClass} style={listRowStyle(index, drawn.length)}>
                      {/* The movement's own id is an internal UUID; show what moved it instead, and its status only when it is not posted. */}
                      <td className={tdNowrapClass}>
                        <RecordCell under={[sourceDocument(row), row.status && row.status !== "posted" ? statusLabel(row.status) : null]}>{movementTypeLabel(row.movementType || "", language, row.reason)}</RecordCell>
                      </td>
                      <td className={`${tdNameClass} ${RECORD_WIDTH} max-w-0`}>
                        <RecordCell title={[row.sku, row.itemName, place(row)].filter(Boolean).join(" · ")} under={[row.itemName]} tail={place(row)}>
                          <EntityLink kind="item" id={row.sku} className={tableLinkClass}>{row.sku}</EntityLink>
                        </RecordCell>
                      </td>
                      <td className={`${tdNumericRightClass} font-semibold`} style={{ color: moved > 0 ? "#0f766e" : moved < 0 ? A.label : A.gray2 }}>
                        {moved ? `${moved > 0 ? "+" : "−"}${formatQuantity(Math.abs(moved))}${row.unit ? ` ${unitLabel(row.unit, language, Math.abs(moved))}` : ""}` : "—"}
                      </td>
                      <td className={tdNowrapClass} style={{ color: A.sub }}>{formatDateTimeInTimeZone(row.date, locale, timezone)}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {view === "lots" && (
              <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
                {head([[tr("lot"), "left"], [tr("warehouse"), "left"], [tr("quantity"), "right"], [tr("expiry"), "left"], [tr("status"), "left"]])}
                <tbody>
                  {stateRow(5)}
                  {state === "ready" && (drawn as Lot[]).map((row, index) => (
                    <tr key={row.lotId || row.lot || index} className={listRowClass} style={listRowStyle(index, drawn.length)}>
                      <td className={`${tdNameClass} ${RECORD_WIDTH} max-w-0`}>
                        <RecordCell title={[row.lotId || row.lot, row.sku, row.itemName].filter(Boolean).join(" · ")} under={[row.sku && <EntityLink kind="item" id={row.sku} className={tableLinkClass}>{row.sku}</EntityLink>, row.itemName]}>{row.lotId || row.lot || "—"}</RecordCell>
                      </td>
                      <td className={tdNowrapClass}>{warehouseName(row.warehouseId) || "—"}</td>
                      <td className={tdNumericRightClass}>{formatQuantity(row.quantity ?? 0)}</td>
                      <td className={tdNowrapClass} style={{ color: A.sub }}>{row.expiryDate ? String(row.expiryDate).slice(0, 10) : "—"}</td>
                      <td className={tdNowrapClass}><StatusChip label={statusLabel(row.status)} tone={statusToneOf(row.status)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {view === "serials" && (
              <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
                {head([[tr("serial"), "left"], [tr("warehouse"), "left"], [tr("status"), "left"]])}
                <tbody>
                  {stateRow(3)}
                  {state === "ready" && (drawn as Serial[]).map((row, index) => (
                    <tr key={row.serialId || row.sn || index} className={listRowClass} style={listRowStyle(index, drawn.length)}>
                      <td className={`${tdNameClass} ${RECORD_WIDTH} max-w-0`}>
                        <RecordCell title={[row.serialId || row.sn, row.sku].filter(Boolean).join(" · ")} under={[row.sku && <EntityLink kind="item" id={row.sku} className={tableLinkClass}>{row.sku}</EntityLink>]}>{row.serialId || row.sn || "—"}</RecordCell>
                      </td>
                      <td className={tdNowrapClass}>{warehouseName(row.warehouseId) || "—"}</td>
                      <td className={tdNowrapClass}><StatusChip label={statusLabel(row.status)} tone={statusToneOf(row.status)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {view === "exceptions" && (
              <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
                {head([[tr("exception"), "left"], [tr("impact"), "right"], [tr("reason"), "left"], [tr("status"), "left"]])}
                <tbody>
                  {stateRow(4)}
                  {state === "ready" && (drawn as InventoryException[]).map((row, index) => (
                    <tr key={row.id || index} className={listRowClass} style={listRowStyle(index, drawn.length)}>
                      <td className={`${tdNameClass} ${RECORD_WIDTH} max-w-0`}>
                        <RecordCell title={[row.id, row.sku, row.itemName].filter(Boolean).join(" · ")} under={[row.sku && <EntityLink kind="item" id={row.sku} className={tableLinkClass}>{row.sku}</EntityLink>, row.itemName]}>{row.id}</RecordCell>
                      </td>
                      <td className={tdNumericRightClass}>{row.quantityImpact === undefined ? "—" : formatQuantity(row.quantityImpact)}</td>
                      <td className={`${tdNameClass} max-w-[220px] truncate`} title={row.reason ? copy(row.reason) : undefined}>{row.reason ? copy(row.reason) : "—"}</td>
                      <td className={tdNowrapClass}><StatusChip label={statusLabel(row.status)} tone={statusToneOf(row.status)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {view === "movements" && state === "ready" && serverTotal !== null && (
            <ListPager page={movementPage} pageSize={MOVEMENT_PAGE_SIZE} total={serverTotal} onPage={setMovementPage} testId="inventory-movement-pager" />
          )}
          {view !== "movements" && state === "ready" && (
            <ListPager page={paged.page} pageSize={LIST_PAGE_SIZE} total={visible.length} onPage={paged.setPage} testId={`inventory-${view}-pager`} />
          )}
        </ListCard>
      )}
    </div>
  );
}
