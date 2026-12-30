import type { LucideIcon } from "lucide-react";
import { Boxes, Building2, ClipboardList, FileText, Package, ReceiptText, Users, Warehouse } from "lucide-react";

export type GlobalSearchResult = {
  id: string;
  type: string;
  label: string;
  // A purchase request's, RFQ's or order's document number.
  number?: string;
  // An imported order's number in the system used before, when the search matched it.
  earlierNumber?: string;
  // The code a person knows a master record by (SKU, supplier code).
  code?: string;
  // The record's own page, when it has one.
  deepLink?: string;
  subtitle: string;
  status: string;
  moduleId: string;
  entityType: string;
  entityId: string;
  entityLabel: string;
  evidence: Array<{ label: string; value: string }>;
  score: number;
  matchedFields: string[];
};

// The kinds of record the search lists, each with the name of its list: what
// words name first (items, partners), then the documents that carry them.
export const SEARCH_KINDS: Array<{ type: string; label: { en: string; zh: string }; icon: LucideIcon }> = [
  { type: "item", label: { en: "Items", zh: "物料" }, icon: Package },
  { type: "supplier", label: { en: "Suppliers", zh: "供应商资料" }, icon: Building2 },
  { type: "customer", label: { en: "Customers", zh: "客户" }, icon: Users },
  { type: "sales_order", label: { en: "Sales orders", zh: "销售订单" }, icon: ClipboardList },
  { type: "purchase_order", label: { en: "Purchase orders", zh: "采购订单" }, icon: ClipboardList },
  { type: "purchase_request", label: { en: "Purchase requests", zh: "采购申请" }, icon: FileText },
  { type: "rfq", label: { en: "RFQs / sourcing", zh: "询价单 / 寻源" }, icon: FileText },
  { type: "supplier_invoice", label: { en: "Supplier invoices", zh: "采购发票" }, icon: ReceiptText },
  { type: "receiving_doc", label: { en: "Receipts", zh: "采购收货单" }, icon: ReceiptText },
  { type: "inventory_item", label: { en: "Inventory", zh: "库存" }, icon: Boxes },
  { type: "warehouse", label: { en: "Warehouses / locations", zh: "仓库 / 库位" }, icon: Warehouse },
];

const kindOf = (type: string) => (type === "bin" ? "warehouse" : type);

// The kind that answers best goes first: an order whose number was typed comes
// before an item. Kinds that answer equally keep the order above.
export function searchGroups(results: GlobalSearchResult[]) {
  return SEARCH_KINDS
    .map((kind) => ({ ...kind, results: results.filter((result) => kindOf(result.type) === kind.type) }))
    .filter((group) => group.results.length > 0)
    .sort((a, b) => Math.max(...b.results.map((result) => result.score)) - Math.max(...a.results.map((result) => result.score)));
}
