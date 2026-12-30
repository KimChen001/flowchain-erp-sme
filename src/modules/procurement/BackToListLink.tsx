import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";
import { useI18n } from "../../i18n/I18n";
import { useCameFrom } from "../../components/navigation/returnTo";
import { listAddress } from "../../components/navigation/usePlaceMemory";
import { backLinkClass } from "../../components/ui/listLayout";

// The purchasing and sales lists a detail page returns to, with the link's wording.
const LISTS = {
  requests: { to: "/app/procurement/requests", label: ["Back to purchase requests", "返回采购申请列表"] },
  orders: { to: "/app/procurement/orders", label: ["Back to purchase orders", "返回采购订单"] },
  rfq: { to: "/app/procurement/rfq", label: ["Back to RFQs", "返回询价单与报价"] },
  receiving: { to: "/app/procurement/receiving", label: ["Back to receipts", "返回收货记录"] },
  bills: { to: "/app/procurement/bills", label: ["Back to supplier invoices", "返回采购发票"] },
  "sales-orders": { to: "/app/sales/orders", label: ["Back to sales orders", "返回销售订单"] },
  shipments: { to: "/app/sales/shipments", label: ["Back to shipments", "返回发货单"] },
  "customer-invoices": { to: "/app/sales/invoices", label: ["Back to customer invoices", "返回销售发票"] },
  match: { to: "/app/procurement/three-way-match", label: ["Back to three-way match", "返回三单匹配"] },
} as const;

export type RecordList = keyof typeof LISTS;

// The back link's look (listLayout.tsx), also for the pages whose link is not
// to a list: an RFQ's comparison back to the RFQ, a document back to its order.
export { backLinkClass };

// "← Back to <list>" at the top of a purchasing or sales detail page, styled as the
// purchase request page's link.
export function BackToListLink({ list, className = "" }: { list: RecordList; className?: string }) {
  const { language } = useI18n();
  const { to, label } = LISTS[list];
  // Opened from another record, Back goes there; else to the list, with the
  // filters and page it was left with.
  const cameFrom = useCameFrom();
  return (
    <Link to={cameFrom?.to || listAddress(to)} data-testid={`back-to-${list}`} className={`${backLinkClass} ${className}`}>
      <ArrowLeft size={13} />{cameFrom?.label || label[language === "en-US" ? 0 : 1]}
    </Link>
  );
}
