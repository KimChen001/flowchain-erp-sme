import { plainQuantity } from "./salesOrderFacts.ts";

// Which new order lines get a unit price from the last sale (lastPrices.tsx),
// kept free of React so it can be unit tested.

export type LastPrice = { unitPrice: string; quantity: string; unit: string | null; orderId: string; orderNumber: string; day: string; sameCustomer: boolean };
export type PricedLine = { key: string; itemId: string; unitPrice: string };

export const priceKey = (customerId: string, currency: string, itemId: string) => [customerId, currency, itemId].join("|");

// What to change on the lines once their last prices are known. `filled`
// remembers, by line, what was filled in and for which item, customer and
// currency: a price the person typed or cleared is never touched, and one
// filled in earlier goes when it no longer fits.
export type Filled = Map<string, { at: string; value: string }>;
export function fillPrices(lines: PricedLine[], filled: Filled, customerId: string, currency: string, priceOf: (itemId: string) => LastPrice | null | undefined) {
  const changes: Record<string, string> = {};
  for (const line of lines) {
    if (!line.itemId) continue;
    const at = priceKey(customerId, currency, line.itemId), before = filled.get(line.key);
    if (before?.at === at) continue;
    const ours = Boolean(before?.value) && line.unitPrice === before?.value;
    const last = priceOf(line.itemId);
    if (last === undefined) {
      if (ours) { changes[line.key] = ""; filled.delete(line.key); }
      continue;
    }
    const value = last ? plainQuantity(last.unitPrice) : "";
    if (line.unitPrice.trim() && !ours) { filled.set(line.key, { at, value: "" }); continue; }
    filled.set(line.key, { at, value });
    if (value !== line.unitPrice) changes[line.key] = value;
  }
  return changes;
}
