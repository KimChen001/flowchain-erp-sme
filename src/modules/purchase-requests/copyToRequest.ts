import { PREFILL_LINES_MAX, prefillLineValue } from "../../lib/prefill";

// "Copy to new request" on an order or a request: a link that opens the
// request form with the same items, quantities and supplier. Prices and dates
// are not copied: the form takes them from the supplier's terms of today, as
// for any request. Nothing is saved until the person saves the form.

export type CopiedLine = { itemId?: string | null; quantity?: number | string | null; unit?: string | null; supplierId?: string | null };

/** Null when a line cannot be copied: one that is not in Items, or an item
 * asked of two suppliers. A copy that left lines out would pass for whole. */
export function copyToRequestPath(lines: CopiedLine[]): string | null {
  const byItem = new Map<string, { itemId: string; quantity: number; unit: string; supplierId: string }>();
  for (const line of lines) {
    const itemId = String(line.itemId || "").trim();
    const quantity = Number(line.quantity);
    const unit = String(line.unit || "").trim();
    const supplierId = String(line.supplierId || "").trim();
    if (!itemId || !(quantity > 0)) return null;
    const same = byItem.get(itemId);
    if (!same) byItem.set(itemId, { itemId, quantity, unit, supplierId });
    else if (same.supplierId !== supplierId || same.unit !== unit) return null;
    // An item on two lines (two dates, two warehouses) is asked for once.
    else same.quantity = Number((same.quantity + quantity).toFixed(6));
  }
  if (!byItem.size || byItem.size > PREFILL_LINES_MAX) return null;
  const params = new URLSearchParams({ origin: "earlier_document" });
  for (const line of byItem.values()) params.append("line", prefillLineValue(line));
  return `/app/procurement/requests?${params}`;
}
