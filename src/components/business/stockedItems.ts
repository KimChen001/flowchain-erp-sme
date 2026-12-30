// What a warehouse's page says about its stock, from its stock records
// (one per item and location). Import-free, so its unit test runs it as is.
export type StockRecord = { sku: string; itemName?: string | null; location?: string | null; onHandQuantity?: string | null; reservedQuantity?: string | null; availableQuantity?: string | null; reorderPoint?: string | null; unit?: string | null };
export type StockedItem = { sku: string; itemName: string; onHand: number; reserved: number; available: number; reorderPoint: number | null; unit: string };

// A record's locations add up to one line per item. A reorder point is the
// item's own, the same on each of its records.
export function stockedItems(records: StockRecord[]): StockedItem[] {
  const items = new Map<string, StockedItem>();
  for (const record of records) {
    const point = record.reorderPoint == null || record.reorderPoint === "" ? null : Number(record.reorderPoint);
    const item = items.get(record.sku) || { sku: record.sku, itemName: record.itemName || "", onHand: 0, reserved: 0, available: 0, reorderPoint: point || null, unit: record.unit || "" };
    item.onHand += Number(record.onHandQuantity || 0);
    item.reserved += Number(record.reservedQuantity || 0);
    item.available += Number(record.availableQuantity || 0);
    items.set(record.sku, item);
  }
  return [...items.values()];
}

// The items that run out first: the smallest share of the reorder point still
// available; those without a point come last, by what is available.
export function lowestFirst(items: StockedItem[]): StockedItem[] {
  const share = (item: StockedItem) => (item.reorderPoint ? item.available / item.reorderPoint : Infinity);
  return [...items].sort((a, b) => (share(a) === share(b) ? a.available - b.available : share(a) - share(b)) || a.sku.localeCompare(b.sku));
}
