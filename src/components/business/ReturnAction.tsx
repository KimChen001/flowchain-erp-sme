import { Undo2 } from "lucide-react";
import { Link } from "react-router";
import { useRouteAvailability } from "../../app/routeAvailability";
import { useI18n } from "../../i18n/I18n";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { listButtonClass, useActionClass } from "../ui/listLayout";

// Goods go back from the document that moved them: a posted receipt to the
// supplier, a posted shipment from the customer. The button opens a new
// return with that document already chosen; the server checks again what can
// still go back.

// English source copy with its Chinese translation.
const COPY = {
  toSupplier: ["Return to supplier", "退给供应商"],
  fromCustomer: ["Customer return", "客户退货"],
} as const;

/** Whether this reader may start a return from a receipt or a shipment. */
export function useMayReturn(from: "receipt" | "shipment") {
  const permissions = usePermissionSet();
  const canOpenRoute = useRouteAvailability();
  return Boolean(permissions?.has("returns.request.create") && (from === "receipt" || permissions.has("returns.customer_request.manage")))
    && canOpenRoute("inventory:return-request-new");
}

export function ReturnAction({ receiptId, shipmentId }: { receiptId?: string; shipmentId?: string }) {
  const { language } = useI18n();
  const allowed = useMayReturn(receiptId ? "receipt" : "shipment");
  const actionClass = useActionClass(`${listButtonClass.secondary} max-sm:h-9`);
  const source = receiptId ? `receipt=${encodeURIComponent(receiptId)}` : shipmentId ? `shipment=${encodeURIComponent(shipmentId)}` : "";
  if (!source || !allowed) return null;
  return (
    <Link to={`/app/inventory/returns/requests/new?${source}`} className={actionClass} data-testid="start-return">
      <Undo2 size={13} />
      {COPY[receiptId ? "toSupplier" : "fromCustomer"][language === "en-US" ? 0 : 1]}
    </Link>
  );
}
