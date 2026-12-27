import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useI18n } from "../../../../i18n/I18n";
import { apiJson } from "../../../../lib/api-client";
import { apiErrorText } from "../../../../lib/apiErrorText";
import type { OrderChangeStart } from "../../../purchasing/draftOrderForm";
import { PurchaseOrderChangeDialog } from "../../../purchasing/components/PurchaseOrderChange";
import { SalesOrderChangePanel } from "../../../sales/SalesOrderChangePanel";
import type { OrderLine } from "../../../sales/orderChange";

// The order's own "Change order" window, opened from the chat with the change
// filled in. The window reads the order as it is now, checks what is typed and
// saves through the route the order's page uses.

type SalesOrder = { order: { id: string; orderNumber: string; version: number; currency: string; promisedDate?: string | null }; lines: OrderLine[] };
export type OrderChangeWindowProps = {
  type: "purchase_order" | "sales_order";
  id: string;
  number: string;
  start: OrderChangeStart;
  // The save's idempotency key, for the version the window saves against.
  keyFor: (version: number) => string;
  onClose: () => void;
  onSaved: (result: { version: number; waits: boolean }) => void;
  // The order changed elsewhere, so nothing was saved.
  onStale: () => void;
};

export default function OrderChangeWindow({ type, id, number, start, keyFor, onClose, onSaved, onStale }: OrderChangeWindowProps) {
  const { language } = useI18n();
  const say = (en: string, zh: string) => (language === "en-US" ? en : zh);
  const [sales, setSales] = useState<SalesOrder | null>(null);
  useEffect(() => {
    if (type !== "sales_order") return;
    let alive = true;
    apiJson<SalesOrder>(`/api/sales/orders/${encodeURIComponent(id)}/workbench`).then((reply) => { if (alive) setSales(reply); }).catch((error) => {
      if (!alive) return;
      toast.error(apiErrorText(error, language, ["The order could not be read. Try again.", "订单读取失败，请重试。"]));
      onClose();
    });
    return () => { alive = false; };
    // One read per opened window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (type === "purchase_order") return <PurchaseOrderChangeDialog poId={id} number={number} start={start} keyFor={keyFor} onClose={onClose} onSaved={onSaved} onChanged={onStale} />;
  if (!sales) return null;
  return (
    <SalesOrderChangePanel
      order={sales.order}
      lines={sales.lines}
      start={start}
      keyFor={keyFor}
      errorText={(error) => apiErrorText(error, language, ["The order could not be changed. Try again.", "订单修改失败，请重试。"])}
      onClose={onClose}
      onSaved={(version) => {
        toast.success(say(`Changed ${number}`, `已修改 ${number}`));
        onSaved({ version, waits: false });
      }}
      onStale={() => {
        toast.error(say("This order was changed elsewhere, so nothing was saved. Check it and try again.", "该订单已在别处被更改，本次修改未保存。请核对后重试。"));
        onStale();
      }}
    />
  );
}
