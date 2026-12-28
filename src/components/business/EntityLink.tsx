import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { isDocumentNumberType, useDocumentNumber } from "../../lib/documentNumbers";
import { useReturnQuery } from "../navigation/returnTo";

export type EntityKind = "item" | "sales_order" | "purchase_request" | "rfq" | "purchase_order" | "supplier" | "customer" | "receiving_doc" | "supplier_invoice" | "contract";

const routeFor: Record<EntityKind, (id: string) => string> = {
  item: (id) => `/app/master-data/items/${encodeURIComponent(id)}`,
  sales_order: (id) => `/app/sales/orders/${encodeURIComponent(id)}`,
  purchase_request: (id) => `/app/procurement/requests/${encodeURIComponent(id)}`,
  rfq: (id) => `/app/procurement/rfq/${encodeURIComponent(id)}`,
  purchase_order: (id) => `/app/procurement/orders/${encodeURIComponent(id)}`,
  supplier: (id) => `/app/master-data/suppliers/${encodeURIComponent(id)}`,
  customer: (id) => `/app/master-data/customers/${encodeURIComponent(id)}`,
  receiving_doc: (id) => `/app/procurement/receiving/${encodeURIComponent(id)}`,
  supplier_invoice: (id) => `/app/procurement/bills/${encodeURIComponent(id)}`,
  contract: (id) => `/app/contracts/${encodeURIComponent(id)}`,
};

// `number`: the document number people read, when the payload carries it.
export function EntityLink({ kind, id, number, children, className = "" }: { kind: EntityKind; id?: string | null; number?: string | null; children?: ReactNode; className?: string }) {
  const value = String(id || "").trim();
  const { pathname } = useLocation();
  const returnQuery = useReturnQuery();
  // Purchase requests, RFQs and purchase orders are shown by their number, looked up when the payload has none;
  // any other record by the number it is given (a supplier invoice in the workbench). The id stays in the link.
  const documentNumber = useDocumentNumber(isDocumentNumberType(kind) ? kind : null, value, number);
  const shown = (isDocumentNumberType(kind) ? documentNumber : String(number || "").trim()) || value;
  const text = children === undefined || children === null || children === value ? shown : children;
  if (!value) return <span className={className}>{children}</span>;
  // Opened from any page but its own list, the record's Back leads to that page.
  const path = routeFor[kind](value);
  const to = path.startsWith(`${pathname}/`) ? path : `${path}${returnQuery()}`;
  return <Link className={`fc-entity-link font-semibold text-blue-600 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${className}`} to={to}>{text}</Link>;
}
