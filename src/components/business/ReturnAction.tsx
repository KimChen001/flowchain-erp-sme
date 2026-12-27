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

export function ReturnAction({ receiptId, shipmentId }: { receiptId?: string; shipmentId?: string }) {
  const { language } = useI18n();
  const permissions = usePermissionSet();
  const canOpenRoute = useRouteAvailability();
  const actionClass = useActionClass(`${listButtonClass.secondary} max-sm:h-9`);
  const source = receiptId ? `receipt=${encodeURIComponent(receiptId)}` : shipmentId ? `shipment=${encodeURIComponent(shipmentId)}` : "";
  const allowed = permissions?.has("returns.request.create") && (receiptId || permissions.has("returns.customer_request.manage"));
  if (!source || !allowed || !canOpenRoute("inventory:return-request-new")) return null;
  return (
    <Link to={`/app/inventory/returns/requests/new?${source}`} className={actionClass} data-testid="start-return">
      <Undo2 size={13} />
      {COPY[receiptId ? "toSupplier" : "fromCustomer"][language === "en-US" ? 0 : 1]}
    </Link>
  );
}
