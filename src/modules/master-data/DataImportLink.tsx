import { useEffect, useState } from "react";
import { readAuthorizationContext } from "../../lib/authorizationContext";
import { Link } from "react-router";
import { Upload } from "lucide-react";
import { apiJson, AUTH_TOKEN_KEY } from "../../lib/api-client";
import { useDataImportCopy } from "./dataImportCopy";

export type DataImportType = "items" | "suppliers" | "customers" | "item-suppliers" | "opening-stock" | "open-purchase-orders" | "purchase-order-history" | "sales-order-history";

// The permission of the manual form for each record type; the server checks
// it again on every request.
export const DATA_IMPORT_PERMISSION: Record<DataImportType, string> = {
  items: "master_data.item.manage",
  "item-suppliers": "master_data.item.manage",
  suppliers: "master_data.supplier.manage",
  customers: "master_data.customer.manage",
  "opening-stock": "inventory.adjustment.create",
  "open-purchase-orders": "procurement.purchase_order.approve",
  "purchase-order-history": "procurement.purchase_order.approve",
  "sales-order-history": "sales_order.submit",
};

// `loaded` tells "not allowed" from "not read yet".
type Access = { loaded: boolean; enabled: boolean; permissions: Set<string> };
const NONE: Access = { loaded: false, enabled: false, permissions: new Set() };
// One read per session token, shared by every button on the page.
let cached: { token: string; access: Promise<Access> } | null = null;

function loadAccess(): Promise<Access> {
  const token = typeof window !== "undefined" ? localStorage.getItem(AUTH_TOKEN_KEY) || "" : "";
  if (cached?.token === token) return cached.access;
  const access = Promise.all([
    apiJson<{ capabilities: Array<{ id: string; enabled: boolean }> }>("/api/capabilities"),
    readAuthorizationContext(),
  ])
    .then(([capabilities, context]) => ({
      loaded: true,
      enabled: capabilities.capabilities.some((entry) => entry.id === "data-import" && entry.enabled),
      permissions: new Set(context.effectivePermissions || []),
    }))
    .catch(() => {
      cached = null;
      return NONE;
    });
  cached = { token, access };
  return access;
}

// Offers nothing until the capability and permissions load, or when they
// cannot be read.
export function useDataImportAccess(): Access {
  const [access, setAccess] = useState<Access>(NONE);
  useEffect(() => {
    let alive = true;
    void loadAccess().then((value) => { if (alive) setAccess(value); });
    return () => { alive = false; };
  }, []);
  return access;
}

// In a list's search row it folds to its icon on a narrow window, like Refresh
// and Export beside it: with its words, the row broke in two and left the
// second half empty. `named` keeps the words, where the card has nothing else.
export function DataImportLink({ type, className, named = false }: { type: DataImportType; className?: string; named?: boolean }) {
  const { copy } = useDataImportCopy();
  const access = useDataImportAccess();
  if (!access.enabled || !access.permissions.has(DATA_IMPORT_PERMISSION[type])) return null;
  const name = copy(type === "opening-stock" ? "Import opening stock" : type === "open-purchase-orders" ? "Import open orders" : type === "sales-order-history" ? "Import past orders" : "Import");
  return (
    <Link
      to={`/app/master-data/import?type=${type}`}
      data-testid={`data-import-link-${type}`}
      title={named ? undefined : name}
      className={`${className || "inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"} ${named ? "" : "max-lg:w-8 max-lg:justify-center max-lg:!bg-transparent max-lg:!px-0 max-lg:hover:!bg-slate-100 max-sm:w-9"}`}
    >
      <Upload size={named ? 13 : 14} />
      <span className={named ? undefined : "max-lg:sr-only"}>{name}</span>
    </Link>
  );
}
