import { useEffect, useState } from "react";
import { apiJson } from "../../lib/api-client";

// Each supplier's minimum order quantity for the RFQ's items, as its price
// list records it (GET /api/master-data/item-suppliers, one read per item).
// Read only. A link without a minimum, or a reader who cannot read the price
// list, adds nothing.
type LinkRow = { itemId: string; supplierId: string; minimumOrderQuantity: number | null };
type LinkPage = { rows?: LinkRow[] };

export const recordedMinimumKey = (itemId: string, supplierId: string) => `${itemId}::${supplierId}`;

export function useRecordedMinimums(itemIds: Array<string | null | undefined>) {
  const key = [...new Set(itemIds.filter((id): id is string => Boolean(id)))].sort().join("\n");
  const [minimums, setMinimums] = useState<Map<string, number>>(() => new Map());
  useEffect(() => {
    let live = true;
    const ids = key ? key.split("\n") : [];
    if (!ids.length) {
      setMinimums(new Map());
      return;
    }
    void Promise.all(ids.map((itemId) => apiJson<LinkPage>(`/api/master-data/item-suppliers?${new URLSearchParams({ itemId, limit: "200" })}`).catch(() => null)))
      .then((pages) => {
        if (!live) return;
        const next = new Map<string, number>();
        for (const page of pages) {
          for (const row of page?.rows || []) {
            const minimum = Number(row.minimumOrderQuantity);
            if (row.itemId && row.supplierId && Number.isFinite(minimum) && minimum > 0) next.set(recordedMinimumKey(row.itemId, row.supplierId), minimum);
          }
        }
        setMinimums(next);
      });
    return () => {
      live = false;
    };
  }, [key]);
  return minimums;
}
