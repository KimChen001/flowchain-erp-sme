import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";
import { formatCalendarDay, formatLocaleAmount } from "../../lib/format";
import { fillPrices, priceKey, type Filled, type LastPrice, type PricedLine } from "./lastPriceFill";
import { quantityWithUnit } from "./salesOrderFacts";

// The unit price of a new order line, from the last sale
// (server/domain/sales-last-price.mjs): this customer's own last price, or
// the latest anyone paid. It is filled in once for each item, customer and
// currency, only where nothing was typed, and the line says which order it
// comes from.

// undefined while it is read or when it cannot be read; null for an item
// never sold.
export function useLastPrices(customerId: string, currency: string, itemIds: string[]) {
  const [prices, setPrices] = useState<Record<string, LastPrice | null>>({});
  const asked = useRef(new Set<string>());
  const wanted = [...new Set(itemIds.filter(Boolean))].sort().join(",");
  useEffect(() => {
    // An order's customer comes first: until one is chosen, no price is looked up.
    const missing = customerId && currency ? wanted.split(",").filter((itemId) => itemId && !asked.current.has(priceKey(customerId, currency, itemId))) : [];
    if (!missing.length) return;
    for (const itemId of missing) asked.current.add(priceKey(customerId, currency, itemId));
    apiJson<{ prices: Record<string, LastPrice | null> }>(`/api/sales/last-prices?${new URLSearchParams({ customerId, currency, itemIds: missing.join(",") })}`)
      .then((answer) => setPrices((all) => ({ ...all, ...Object.fromEntries(missing.map((itemId) => [priceKey(customerId, currency, itemId), answer.prices[itemId] ?? null])) })))
      .catch(() => {});
  }, [customerId, currency, wanted]);
  return (itemId: string) => prices[priceKey(customerId, currency, itemId)];
}

export function useFilledPrices({ customerId, currency, lines, onFill }: { customerId: string; currency: string; lines: PricedLine[]; onFill: (changes: Record<string, string>) => void }) {
  const priceOf = useLastPrices(customerId, currency, lines.map((line) => line.itemId));
  const filled = useRef<Filled>(new Map());
  useEffect(() => {
    const changes = fillPrices(lines, filled.current, customerId, currency, priceOf);
    if (Object.keys(changes).length) onFill(changes);
  });
  return priceOf;
}

export function LastPriceNote({ last, currency, testId }: { last?: LastPrice | null; currency: string; testId?: string }) {
  const { language, locale } = useI18n();
  if (!last) return null;
  const say = (english: string, chinese: string) => (language === "zh-CN" ? chinese : english);
  const price = formatLocaleAmount(Number(last.unitPrice), currency, locale, { maximumFractionDigits: 4 });
  const quantity = quantityWithUnit(last.quantity, last.unit, language);
  return (
    <span className="text-slate-500" data-testid={testId}>
      {last.sameCustomer
        ? say(`Last price for this customer: ${price} for ${quantity}`, `这个客户上次的价格：${price}，${quantity}`)
        : say(`New for this customer. Last sold at ${price} for ${quantity}`, `这个客户没买过。最近一次卖价：${price}，${quantity}`)}
      {" · "}
      <a className="text-blue-600 hover:underline" href={`/app/sales/orders/${encodeURIComponent(last.orderId)}`} target="_blank" rel="noreferrer">{last.orderNumber}</a>
      {" · "}
      {formatCalendarDay(last.day, locale)}
    </span>
  );
}
