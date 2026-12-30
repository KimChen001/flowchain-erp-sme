import { useState } from "react";
import { toast } from "sonner";
import { useConfirm } from "../../../components/ui/ConfirmDialog";
import { useI18n } from "../../../i18n/I18n";
import { ApiError, apiJson } from "../../../lib/api-client";
import { usePermissionSet } from "../../../lib/usePermissionSet";
import { RowMenu, rowMenuItemClass } from "../../../components/ui/listLayout";
import { procurementErrorCode, procurementErrorText } from "../../procurement/procurementErrors";

// "Close remainder", behind the dots of one line of an issued order: the supplier will not
// send the rest of it while other lines are still coming. Asks for a reason,
// as Close PO does, and takes the same permission. The server checks again.

const COPY: Record<string, [string, string]> = {
  more: ["More for {item}", "{item} 的更多操作"],
  close: ["Close remainder", "关闭剩余"],
  title: ["Close what is left of this line?", "关闭该行的剩余数量？"],
  body: ["The remaining {quantity} of {item} will not be received. Goods already received stay in stock, and the other lines are not affected.", "{item} 剩余的 {quantity} 将不再收货；已收货物仍保留在库存中，其他行不受影响。"],
  reason: ["Why is it closed?", "关闭原因"],
  goBack: ["Go back", "返回"],
  done: ["Closed the remaining {quantity} of {item}", "已关闭 {item} 剩余的 {quantity}"],
  failed: ["The line could not be closed", "未能关闭该行"],
  changed: ["This purchase order was changed elsewhere, so nothing was done. It has been reloaded; check it and try again.", "该采购订单已在别处被更改，本次操作未执行。页面已重新加载，请核对后重试。"],
};
const STALE_CODES = new Set(["SYNC_VERSION_CONFLICT", "PURCHASE_ORDER_WORKFLOW_CONFLICT", "PURCHASE_ORDER_LINE_ALREADY_CLOSED", "PURCHASE_ORDER_LINE_NOTHING_OPEN"]);
const CLOSABLE_STATUSES = new Set(["issued", "partially_received"]);

// The lines that offer it: something is still to arrive, and not only on
// this line (Close PO ends the order when this is the last one).
export function closableLineIds(status: string, lines: Array<{ poLineId: string; remainingQty: number }>) {
  const open = CLOSABLE_STATUSES.has(status) ? lines.filter((line) => line.remainingQty > 0) : [];
  return new Set(open.length > 1 ? open.map((line) => line.poLineId) : []);
}

export function PurchaseOrderLineClose({ poId, version, lineId, item, quantity, onChanged }: { poId: string; version?: number; lineId: string; item: string; quantity: string; onChanged: () => void }) {
  const { language } = useI18n();
  const tr = (key: string) => COPY[key][language === "en-US" ? 0 : 1].replace("{quantity}", quantity).replace("{item}", item);
  const permissions = usePermissionSet();
  const confirmDialog = useConfirm();
  const [busy, setBusy] = useState(false);
  if (!Number.isInteger(version) || !permissions?.has("procurement.purchase_order.reject")) return null;
  const run = async () => {
    const reason = await confirmDialog.prompt({ title: tr("title"), description: tr("body"), field: { label: tr("reason") }, confirmLabel: tr("close"), cancelLabel: tr("goBack"), tone: "danger" });
    if (!reason) return;
    setBusy(true);
    try {
      await apiJson(`/api/procurement/orders/${encodeURIComponent(poId)}/lines/${encodeURIComponent(lineId)}/close`, { method: "POST", body: JSON.stringify({ expectedVersion: version, reason }) });
      toast.success(tr("done"));
      onChanged();
    } catch (error) {
      if (error instanceof ApiError && STALE_CODES.has(error.code || "")) {
        toast.error(tr("changed"));
        onChanged();
      } else {
        toast.error(tr("failed"), { description: <span title={procurementErrorCode(error)}>{procurementErrorText(error, language, ["Try again in a moment.", "请稍后重试。"])}</span> });
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="inline-flex">
        <RowMenu label={tr("more")} testId={`po-line-more-${lineId}`}>
          <button type="button" disabled={busy} onClick={() => void run()} data-testid={`po-line-close-${lineId}`} className={rowMenuItemClass}>{tr("close")}</button>
        </RowMenu>
      </div>
      {confirmDialog.element}
    </>
  );
}
