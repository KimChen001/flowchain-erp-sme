import { useEffect, useState } from "react";
import { Link } from "react-router";
import { apiJson } from "../../lib/api-client";
import { formatDateTimeInTimeZone, formatQuantity } from "../../lib/format";
import { useWarehouseNames } from "../../lib/useWarehouseNames";
import { useRouteAvailability } from "../../app/routeAvailability";
import { useI18n } from "../../i18n/I18n";
import { movementTypeLabel } from "../../i18n/statusLabels";
import { unitLabel } from "../../i18n/unitLabels";
import { A } from "../ui";
import { ListCard, ListStateRow, RecordCell, listHeadRowStyle, listRowClass, listRowStyle } from "../ui/listLayout";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdIdClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../ui/workbenchTable";
import { EntityLink } from "./EntityLink";

// The latest stock movements of one item or of one warehouse, newest first
// (GET /api/inventory/movements), with a link to the rest. Nothing moved yet:
// nothing is drawn.

type Movement = {
  id: string;
  sku?: string | null;
  itemName?: string | null;
  movementType: string;
  reason?: string | null;
  warehouseId: string;
  location?: string | null;
  quantityIn?: string | null;
  quantityOut?: string | null;
  unit?: string | null;
  occurredAt?: string | null;
  sourceDocumentType?: string | null;
  sourceDocumentId?: string | null;
  sourceDocumentNumber?: string | null;
  relatedGrnId?: string | null;
};
const RECENT = 5;
// A movement's document, linked to its page (as on the movements list).
const SOURCE_ROUTES: Array<{ types: string[]; routeId: string; path: (id: string) => string }> = [
  { types: ["receiving_document", "ReceivingDocument", "receipt"], routeId: "procurement:receiving-detail", path: (id) => `/app/procurement/receiving/${encodeURIComponent(id)}` },
  { types: ["ShipmentDocument", "shipment"], routeId: "sales:shipment-detail", path: (id) => `/app/sales/shipments/${encodeURIComponent(id)}` },
  { types: ["InventoryAdjustmentDocument"], routeId: "inventory:adjustment-detail", path: (id) => `/app/inventory/adjustments/${encodeURIComponent(id)}` },
  { types: ["StockTransferDocument"], routeId: "inventory:transfer-detail", path: (id) => `/app/inventory/transfers/${encodeURIComponent(id)}` },
  { types: ["CycleCountSession"], routeId: "inventory:count-detail", path: (id) => `/app/inventory/counts/${encodeURIComponent(id)}` },
];

export function RecentMovements({ by, value, baseUnit, testId }: { by: "sku" | "warehouseId"; value: string; baseUnit?: string; testId: string }) {
  const { language, locale, timezone } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const warehouseName = useWarehouseNames();
  const canOpenRoute = useRouteAvailability();
  const [list, setList] = useState<{ state: "loading" | "ready" | "error"; rows: Movement[]; total?: number }>({ state: "loading", rows: [] });
  const filter = `${by}=${encodeURIComponent(value)}`;
  useEffect(() => {
    let alive = true;
    setList({ state: "loading", rows: [] });
    apiJson<{ movements?: Movement[]; total?: number }>(`/api/inventory/movements?${filter}&page=1&pageSize=${RECENT}&sort=occurredAt&direction=desc`)
      .then((payload) => { if (alive) setList({ state: "ready", rows: payload.movements || [], total: payload.total }); })
      .catch(() => { if (alive) setList({ state: "error", rows: [] }); });
    return () => { alive = false; };
  }, [filter]);
  if (list.state === "ready" && !list.rows.length) return null;

  const documentCell = (row: Movement) => {
    const route = SOURCE_ROUTES.find((entry) => entry.types.includes(String(row.sourceDocumentType || "")));
    const id = route?.routeId === "procurement:receiving-detail" ? row.relatedGrnId || row.sourceDocumentId : row.sourceDocumentId;
    if (!row.sourceDocumentNumber) return <span style={{ color: A.gray2 }}>—</span>;
    return route && id && canOpenRoute(route.routeId)
      ? <Link to={route.path(id)} className={tableLinkClass} style={{ color: A.blue }}>{row.sourceDocumentNumber}</Link>
      : row.sourceDocumentNumber;
  };
  const heads = [say("Date", "日期"), say("Movement", "流水类型"), by === "sku" ? say("Warehouse", "仓库") : say("Item", "物料"), say("Document", "单据")];
  return (
    <ListCard
      title={say("Recent movements", "最近的库存流水")}
      testId={testId}
      right={canOpenRoute("inventory:movements")
        ? <Link to={`/app/inventory/movements?${filter}`} className="text-xs font-medium text-blue-600 hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center">{list.total ? say(`All ${formatQuantity(list.total)} movements`, `全部 ${formatQuantity(list.total)} 条流水`) : say("All movements", "全部流水")}</Link>
        : null}
    >
      <div className={tableScrollClass}>
        <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
          <thead>
            <tr style={listHeadRowStyle}>
              {heads.map((label) => <th key={label} className={thClass} style={{ color: A.gray1 }}>{label}</th>)}
              <th className={thRightClass} style={{ color: A.gray1 }}>{say("Quantity", "数量")}</th>
            </tr>
          </thead>
          <tbody>
            {list.state === "loading" ? <ListStateRow colSpan={5} state="loading" rows={2} />
              : list.state === "error" ? <ListStateRow colSpan={5} state="error" title={say("This list could not be loaded.", "列表加载失败。")} />
                : list.rows.map((row, index) => {
                  // In or out is the sign; stock going out is the normal case, so it is not red.
                  const change = Number(row.quantityIn || 0) - Number(row.quantityOut || 0);
                  const unit = row.unit || baseUnit;
                  return (
                    <tr key={row.id} className={listRowClass} style={listRowStyle(index, list.rows.length)} data-testid={`${testId.replace(/s$/, "")}-row`}>
                      <td className={tdNowrapClass}>{formatDateTimeInTimeZone(row.occurredAt, locale, timezone)}</td>
                      <td className={tdNowrapClass}>{movementTypeLabel(row.movementType, language, row.reason)}</td>
                      {by === "sku"
                        ? <td className={tdNowrapClass} style={{ color: A.sub }}>{[warehouseName(row.warehouseId), row.location].filter(Boolean).join(" / ")}</td>
                        : <td className="max-w-[220px] px-4 py-3"><RecordCell title={[row.itemName, row.sku].filter(Boolean).join(" · ")} under={[row.itemName ? row.sku : ""]}><EntityLink kind="item" id={row.sku} className={tableLinkClass}>{row.itemName || row.sku}</EntityLink></RecordCell></td>}
                      <td className={tdIdClass}>{documentCell(row)}</td>
                      <td className={tdNumericRightClass}>{change > 0 ? "+" : ""}{formatQuantity(change.toFixed(4))}{unit ? ` ${unitLabel(unit, language, change)}` : ""}</td>
                    </tr>
                  );
                })}
          </tbody>
        </table>
      </div>
    </ListCard>
  );
}
