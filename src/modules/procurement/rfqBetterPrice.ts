import { rfqQuotedLine } from "../../../shared/rfq-line-markers.mjs";
import type { PriceHistory } from "../../../shared/price-history.mjs";
import type { RfqComparisonLine, RfqComparisonResponse, RfqSupplierComparison } from "./procurementTypes";

// The lines of a request for a better price (rfqBetterPriceText): each line
// this supplier priced, with the price it was last ordered from at when that
// was less than it now quotes. An order with another supplier is never
// mentioned. No lines, no note: a price the reader may not see is not there.
export function betterPriceLines({ comparison, response, historyOf, money, quantity, unit }: {
  comparison: RfqSupplierComparison;
  response: RfqComparisonResponse;
  historyOf?: (line: RfqComparisonLine) => PriceHistory | null | undefined;
  money: (value: string | null | undefined, currency?: string | null) => string;
  quantity: (value: string | null | undefined) => string;
  unit: (unit: string | null | undefined, count: string) => string;
}) {
  if (response.comparisonEligibility !== "eligible") return [];
  const currency = response.latestRevision?.currency;
  return comparison.lines.flatMap((line) => {
    const quoted = rfqQuotedLine(response, line.rfqLineId);
    if (!quoted?.unitPrice || !(Number(quoted.unitPrice) > 0)) return [];
    const history = historyOf?.(line);
    const last = [history?.latest, ...(history?.earlier || [])].find((fact) => fact && fact.supplierId === response.supplierId);
    const lower = last?.unitPrice && Number(last.unitPrice) > 0 && Number(last.unitPrice) < Number(quoted.unitPrice);
    const count = quoted.quantity || "";
    return [{
      label: [line.sku, line.itemName].filter(Boolean).join(" · ") || line.itemId || line.rfqLineId,
      quantity: count ? quantity(count) : "",
      unit: unit(quoted.unit || line.unit, count),
      price: money(quoted.unitPrice, currency),
      lastPrice: lower ? money(last.unitPrice, last.currency) : "",
    }];
  });
}
