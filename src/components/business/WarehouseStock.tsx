import { useEffect, useState } from "react";
import { Link } from "react-router";
import { apiJson } from "../../lib/api-client";
import { formatQuantity } from "../../lib/format";
import { useRouteAvailability } from "../../app/routeAvailability";
import { useI18n } from "../../i18n/I18n";
import { unitLabel } from "../../i18n/unitLabels";
import { A } from "../ui";
import { ListCard, ListStateRow, RecordCell, listHeadRowStyle, listRowClass, listRowStyle } from "../ui/listLayout";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdNumericRightClass, thClass, thRightClass } from "../ui/workbenchTable";
import { EntityLink } from "./EntityLink";
import { RecentMovements } from "./RecentMovements";
import { lowestFirst, stockedItems, type StockRecord } from "./stockedItems";

// A warehouse's page: the items that run out first and its latest movements,
// each with a link to the whole list filtered to it. Nothing in stock: nothing
// is drawn.
const SHOWN = 6;
const PAGE = 200;

export function WarehouseStock({ warehouseId }: { warehouseId: string }) {
  const { language } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const canOpenRoute = useRouteAvailability();
  const [stock, setStock] = useState<{ state: "loading" | "ready" | "error"; rows: StockRecord[]; whole: boolean }>({ state: "loading", rows: [], whole: true });
  useEffect(() => {
    let alive = true;
    setStock({ state: "loading", rows: [], whole: true });
    // Every stock record of the warehouse, a page of 200 at a time (ten at most:
    // past that the list does not claim to be the lowest).
    (async () => {
      const rows: StockRecord[] = [];
      let total = 0;
      for (let page = 1; page <= 10; page += 1) {
        const payload = await apiJson<{ balances?: StockRecord[]; total?: number }>(`/api/inventory/balances?warehouseId=${encodeURIComponent(warehouseId)}&page=${page}&pageSize=${PAGE}`);
        rows.push(...(payload.balances || []));
        total = Number(payload.total || 0);
        if ((payload.balances || []).length < PAGE || rows.length >= total) break;
      }
      return { rows, whole: rows.length >= total };
    })()
      .then(({ rows, whole }) => { if (alive) setStock({ state: "ready", rows, whole }); })
      .catch(() => { if (alive) setStock({ state: "error", rows: [], whole: true }); });
    return () => { alive = false; };
  }, [warehouseId]);
  const items = stockedItems(stock.rows);
  const rows = lowestFirst(items).slice(0, SHOWN);
  const quantity = (value: number, unit = "") => `${formatQuantity(value.toFixed(4))}${unit ? ` ${unitLabel(unit, language, value)}` : ""}`;
  const stockPath = `/app/inventory/stock?warehouseId=${encodeURIComponent(warehouseId)}`;
  return (
    <>
      {(stock.state !== "ready" || rows.length > 0) && (
        <ListCard
          title={stock.whole ? say("Lowest stock", "库存最低的物料") : say("Stock here", "这里的库存")}
          testId="warehouse-stock"
          right={canOpenRoute("inventory:stock") ? <Link to={stockPath} className="text-xs font-medium text-blue-600 hover:underline max-sm:inline-flex max-sm:min-h-9 max-sm:items-center">{items.length && stock.whole ? say(`All ${formatQuantity(items.length)} items`, `全部 ${formatQuantity(items.length)} 种物料`) : say("All items", "全部物料")}</Link> : null}
        >
          <div className={tableScrollClass}>
            <table className={`w-full min-w-[520px] text-left ${tableBodyTextClass}`}>
              <thead>
                <tr style={listHeadRowStyle}>
                  <th className={thClass} style={{ color: A.gray1 }}>{say("Item", "物料")}</th>
                  {[say("On hand", "在库"), say("Reserved", "已预留"), say("Available", "可用"), say("Reorder point", "再订货点")].map((label) => <th key={label} className={thRightClass} style={{ color: A.gray1 }}>{label}</th>)}
                </tr>
              </thead>
              <tbody>
                {stock.state === "loading" ? <ListStateRow colSpan={5} state="loading" rows={3} />
                  : stock.state === "error" ? <ListStateRow colSpan={5} state="error" title={say("This list could not be loaded.", "列表加载失败。")} />
                    : rows.map((item, index) => (
                      <tr key={item.sku} className={listRowClass} style={listRowStyle(index, rows.length)} data-testid="warehouse-stock-row">
                        <td className="max-w-[260px] px-4 py-3"><RecordCell title={[item.itemName, item.sku].filter(Boolean).join(" · ")} under={[item.itemName ? item.sku : ""]}><EntityLink kind="item" id={item.sku} className={tableLinkClass}>{item.itemName || item.sku}</EntityLink></RecordCell></td>
                        <td className={tdNumericRightClass}>{quantity(item.onHand, item.unit)}</td>
                        <td className={tdNumericRightClass}>{quantity(item.reserved)}</td>
                        <td className={`${tdNumericRightClass} font-semibold`}>{quantity(item.available)}</td>
                        <td className={tdNumericRightClass} style={{ color: A.sub }}>{item.reorderPoint ? quantity(item.reorderPoint) : say("Not set", "未设置")}</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        </ListCard>
      )}
      <RecentMovements by="warehouseId" value={warehouseId} testId="warehouse-movements" />
    </>
  );
}
