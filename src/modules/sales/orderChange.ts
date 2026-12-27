import { decimalText, decimalUnits, typed } from "../purchasing/draftOrderForm.ts";

// The "Change order" dialog of a confirmed sales order: what its fields hold,
// what is wrong with them, what to send, and the sentences a recorded change
// reads as. The server's rules are in server/domain/sales-order-revision.mjs
// and it checks again. No React, so tests run it under Node.

export type OrderLine = { id: string; sku: string; itemName: string; unit: string; orderedQuantity: string; reservedQuantity: string; fulfilledQuantity: string; unitPrice?: string | null };
export type LineFields = { quantity: string; unitPrice: string; removed: boolean };
export type NewLine = { key: string; item: { id: string; sku: string; name: string; unit?: string | null } | null; quantity: string; unitPrice: string };
export type OrderFields = { lines: Record<string, LineFields>; added: NewLine[]; promisedDate: string };
export type LineProblem = "item" | "quantity" | "unitPrice" | "belowShipped";

type LineFacts = { salesOrderLineId: string; sku: string; itemName: string; unit: string };
type Pair<T> = { from: T; to: T };
export type OrderChanges = {
  lines: Array<LineFacts & { quantity: Pair<string>; unitPrice: Pair<string | null> }>;
  added: Array<LineFacts & { quantity: string; unitPrice: string }>;
  removed: Array<LineFacts & { quantity: string }>;
  promisedDate: Pair<string | null> | null;
};

const LIMIT = 10n ** 18n;
const units = (value: string | null | undefined) => decimalUnits(value) ?? 0n;
const quantityWrong = (value: string) => { const parsed = decimalUnits(value); return parsed === null || parsed <= 0n || parsed >= LIMIT; };
// 0 is a price: a free item.
const priceWrong = (value: string) => { const parsed = decimalUnits(value); return parsed === null || parsed >= LIMIT; };
const amount = (quantity: string, price: string) => { const [a, b] = [decimalUnits(quantity), decimalUnits(price)]; return a === null || b === null ? null : (a * b + 5_000n) / 10_000n; };

export const lineFields = (line: OrderLine): LineFields => ({ quantity: typed(line.orderedQuantity), unitPrice: typed(line.unitPrice), removed: false });
export const orderFields = (lines: OrderLine[], promisedDate: string): OrderFields => ({ lines: Object.fromEntries(lines.map((line) => [line.id, lineFields(line)])), added: [], promisedDate });

/** What is wrong with a line's fields. A field left as it was is never wrong. */
export function lineProblems(line: OrderLine, fields: LineFields): LineProblem[] {
  if (fields.removed) return [];
  const before = lineFields(line);
  return [
    ...(fields.quantity === before.quantity ? [] : quantityWrong(fields.quantity) ? ["quantity" as const] : units(fields.quantity) < units(line.fulfilledQuantity) ? ["belowShipped" as const] : []),
    ...(fields.unitPrice !== before.unitPrice && priceWrong(fields.unitPrice) ? ["unitPrice" as const] : []),
  ];
}
export const newLineProblems = (line: NewLine): LineProblem[] => [
  ...(line.item ? [] : ["item" as const]),
  ...(quantityWrong(line.quantity) ? ["quantity" as const] : []),
  ...(priceWrong(line.unitPrice) ? ["unitPrice" as const] : []),
];

export const lineAmount = (fields: { quantity: string; unitPrice: string }) => { const value = amount(fields.quantity, fields.unitPrice); return value === null ? null : decimalText(value); };

/** What the order adds up to with these fields; null while a field cannot be read. */
export function orderTotal(lines: OrderLine[], fields: OrderFields): string | null {
  let total = 0n;
  for (const entry of [...lines.map((line) => fields.lines[line.id]).filter((line) => !line.removed), ...fields.added]) {
    const value = amount(entry.quantity, entry.unitPrice);
    if (value === null) return null;
    total += value;
  }
  return decimalText(total);
}

/** Reserved stock the line no longer needs at this quantity; the server releases it. */
export function releasedByChange(line: OrderLine, fields: LineFields): string | null {
  const quantity = fields.removed ? 0n : decimalUnits(fields.quantity);
  if (quantity === null || quantity < units(line.fulfilledQuantity)) return null;
  const extra = units(line.reservedQuantity) - (quantity - units(line.fulfilledQuantity));
  return extra > 0n ? decimalText(extra) : null;
}

type LineChange = { salesOrderLineId: string; quantity?: string; unitPrice?: string; remove?: true };

/** What to send; null when nothing differs from the order. */
export function changeRequest(lines: OrderLine[], fields: OrderFields, promisedDateNow: string) {
  const changed = lines.flatMap((line): LineChange[] => {
    const now = fields.lines[line.id], before = lineFields(line);
    if (now.removed) return [{ salesOrderLineId: line.id, remove: true }];
    const differs = (from: string, to: string) => { const [a, b] = [decimalUnits(from), decimalUnits(to)]; return a === null || b === null ? from !== to : a !== b; };
    const change = {
      ...(differs(before.quantity, now.quantity) ? { quantity: now.quantity.trim() } : {}),
      ...(differs(before.unitPrice, now.unitPrice) ? { unitPrice: now.unitPrice.trim() } : {}),
    };
    return Object.keys(change).length ? [{ salesOrderLineId: line.id, ...change }] : [];
  });
  const addedLines = fields.added.map((line) => ({ itemId: line.item?.id || "", quantity: line.quantity.trim(), unitPrice: line.unitPrice.trim() }));
  const promised = fields.promisedDate !== promisedDateNow;
  if (!changed.length && !addedLines.length && !promised) return null;
  return { lines: changed, addedLines, ...(promised ? { promisedDate: fields.promisedDate } : {}) };
}

/** Whether nothing is left to ship once this is saved, so the order closes. */
export const nothingLeftToShip = (lines: OrderLine[], fields: OrderFields) => !fields.added.length
  && lines.some((line) => units(line.fulfilledQuantity) > 0n)
  && lines.every((line) => fields.lines[line.id].removed || decimalUnits(fields.lines[line.id].quantity) === units(line.fulfilledQuantity));

type Words = { english: boolean; quantity: (value: string, unit: string | null) => string; money: (value: string) => string; day: (value: string) => string };

/** A recorded change, one sentence for each line changed. */
export function changeSentences(changes: OrderChanges, { english, quantity, money, day }: Words): string[] {
  const say = (en: string, zh: string) => (english ? en : zh);
  const line = (entry: LineFacts, text: string) => `${entry.sku || entry.itemName}${say(": ", "：")}${text}`;
  const from = (value: string | null, show: (value: string) => string) => (value === null ? say("not set", "未设置") : show(value));
  return [
    ...changes.lines.map((entry) => line(entry, [
      ...(entry.quantity.from === entry.quantity.to ? [] : [say("quantity", "数量") + ` ${quantity(entry.quantity.from, null)} → ${quantity(entry.quantity.to, entry.unit)}`]),
      ...(entry.unitPrice.from === entry.unitPrice.to ? [] : [say("unit price", "单价") + ` ${from(entry.unitPrice.from, money)} → ${from(entry.unitPrice.to, money)}`]),
    ].join(say("; ", "；")))),
    ...changes.added.map((entry) => line(entry, say(`added, ${quantity(entry.quantity, entry.unit)} at ${money(entry.unitPrice)}`, `新增 ${quantity(entry.quantity, entry.unit)}，单价 ${money(entry.unitPrice)}`))),
    ...changes.removed.map((entry) => line(entry, say(`removed, was ${quantity(entry.quantity, entry.unit)}`, `已移除，原为 ${quantity(entry.quantity, entry.unit)}`))),
    ...(changes.promisedDate ? [`${say("Promised date: ", "承诺交期：")}${from(changes.promisedDate.from, day)} → ${from(changes.promisedDate.to, day)}`] : []),
  ];
}

// What the server refused, with the figures it sends, in both languages. A
// code not listed is said by the page's own messages.
type Refusal = { code?: string; details: Array<Record<string, unknown>> };
export function refusalText({ code, details }: Refusal, sku: string, english: boolean): string | null {
  const detail = details[0] || {};
  const number = (key: string) => typed(String(detail[key] ?? "")) || "—";
  const text = (key: string) => String(detail[key] ?? "") || "—";
  const known: Record<string, [string, string]> = {
    SALES_ORDER_QUANTITY_BELOW_SHIPPED: [`${number("shipped")} have shipped; the quantity cannot go below that.`, `已发货 ${number("shipped")}，数量不能低于此数。`],
    SALES_ORDER_LINE_SHIPPED: [`${number("shipped")} have shipped, so the line cannot be removed. Lower its quantity to ${number("shipped")} instead.`, `已发货 ${number("shipped")}，不能移除该行。请把数量改为 ${number("shipped")}。`],
    SALES_ORDER_LINE_IN_SHIPMENT: [`${number("quantity")} are on shipment ${text("shipment")}, which is not posted. Cancel that shipment first.`, `有 ${number("quantity")} 在未过账的发货单 ${text("shipment")} 上，请先取消该发货单。`],
    SALES_ORDER_PRICE_INVOICED: [`This line is on invoice ${text("invoice")} at the current price. For a new price on the rest, lower this line to what shipped and add a line.`, `该行已按当前单价开在发票 ${text("invoice")} 上。如需为剩余数量改价，请把该行数量改为已发货数量，再新增一行。`],
    SALES_ORDER_ITEM_INVALID: ["Choose an active item.", "请选择启用的物料。"],
    SALES_ORDER_CUSTOMER_RESTRICTED: ["The customer is restricted in Customers, so nothing can be added to the order.", "该客户在客户资料中已受限，不能为其订单增加数量或新行。"],
    WAREHOUSE_SCOPE_DENIED: ["Stock reserved for this order is in a warehouse you cannot work in, so you cannot lower it.", "该订单的预留库存在你无权操作的仓库中，因此不能减少数量。"],
    SALES_ORDER_LINE_REQUIRED: ["An order needs at least one line. Cancel the order instead.", "订单至少需要一行。如不再需要，请取消订单。"],
    SALES_ORDER_NOTHING_OPEN: ["Everything on this order has shipped. Enter a new order for more.", "该订单已全部发货。如需更多，请新建订单。"],
  };
  const message = code ? known[code] : undefined;
  return message ? `${sku ? `${sku}${english ? ": " : "："}` : ""}${message[english ? 0 : 1]}` : null;
}
