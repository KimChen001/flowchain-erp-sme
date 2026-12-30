import type { ReactNode } from "react";
import { A } from "../ui/tokens";
import { EntityLink } from "./EntityLink";

// An item on a document's line, the same on every document: its name, which
// opens the item, with the SKU under it. `under` follows the SKU on its row and
// `children` stand below. A line typed by hand has no item to open, and a form
// shows the name as text (`link={false}`), so a click cannot lose what was typed.
export function ItemCell({ sku, name, itemId, link = true, noSku, under, skuTitle, skuTestId, children }: {
  sku?: string | null;
  name?: string | null;
  itemId?: string | null;
  link?: boolean;
  /** Stands for the SKU of a line without one ("Not in the catalog"). */
  noSku?: string;
  under?: ReactNode;
  skuTitle?: string;
  skuTestId?: string;
  children?: ReactNode;
}) {
  const code = String(sku || "").trim();
  const title = String(name || "").trim() || code || "—";
  const second = code && code !== title ? code : code ? "" : noSku || "";
  const id = String(itemId || "").trim() || code;
  return (
    <div className="min-w-0">
      <div className="line-clamp-2 font-medium max-sm:line-clamp-none" style={{ color: A.label }} title={title}>
        {link && id && code ? <EntityLink kind="item" id={id} className="fc-item-link">{title}</EntityLink> : title}
      </div>
      {(second || under) && (
        <div className="mt-0.5 text-xs tabular-nums" style={{ color: A.sub }}>
          {second && <span title={skuTitle} data-testid={skuTestId}>{second}</span>}
          {second && under ? " · " : null}
          {under}
        </div>
      )}
      {children}
    </div>
  );
}
