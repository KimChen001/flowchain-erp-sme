import { decimalText, decimalUnits, draftChanges, draftFields, draftLineAmount, draftLineErrors, draftTotal, type DraftFieldName, type DraftLineFields, type DraftOrderLine } from "./draftOrderForm.ts";

// The rules of the "Change order" dialog on an approved or issued order, and
// the sentences a recorded change reads as. The server's rules are in
// server/domain/purchase-order-revision.mjs and it checks again. No other
// imports, so tests run it under Node.

export type ChangeOrderLine = DraftOrderLine & { receivedQuantity: string | null; closedAt?: string | null };
export type NewLineFields = { key: string; item: { id: string; sku: string; name: string; unit?: string | null } | null; quantity: string; unitPrice: string; promisedDate: string };
export type NewLineFieldName = "item" | "quantity" | "unitPrice" | "promisedDate";
export type ChangeFields = { lines: Record<string, DraftLineFields>; added: NewLineFields[]; warehouseId: string };

type Pair<T> = { from: T; to: T };
type LineFacts = { purchaseOrderLineId: string; sku: string | null; itemName: string | null; unit: string | null };
export type RecordedChanges = {
  lines: Array<LineFacts & { quantity: Pair<string>; unitPrice: Pair<string | null> | null }>;
  added: Array<LineFacts & { quantity: string; unitPrice: string | null; promisedDate: string | null }>;
  removed: Array<LineFacts & { quantity: string }>;
  warehouse: { from: { id: string; name: string | null } | null; to: { id: string; name: string | null } } | null;
};
export type OrderRevision = {
  id: string; number: number | null; status: "pending" | "applied" | "rejected" | "withdrawn"; reason: string; changes: RecordedChanges;
  amountBefore: string | null; amountAfter: string | null;
  requestedByName: string | null; requestedAt: string; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; effectiveAt: string | null; sentAt: string | null;
};

const above = (value: string) => { const units = decimalUnits(value); return units !== null && units > 0n; };
const units = (value: string | null | undefined) => decimalUnits(value) ?? 0n;

/** A line that can change: what was left of it is not closed. */
export const changeable = (line: ChangeOrderLine) => !line.closedAt;

/** What is wrong with a line's fields; "belowReceived" when less than what arrived. */
export function changeLineErrors(line: ChangeOrderLine, fields: DraftLineFields, pricesHidden = false): Array<DraftFieldName | "belowReceived"> {
  const wrong: Array<DraftFieldName | "belowReceived"> = draftLineErrors(line, fields, pricesHidden);
  if (!fields.removed && !wrong.includes("quantity") && fields.quantity !== draftFields(line).quantity && units(fields.quantity) < units(line.receivedQuantity)) wrong.push("belowReceived");
  return wrong;
}

export function newLineErrors(line: NewLineFields): NewLineFieldName[] {
  return [
    ...(line.item ? [] : ["item" as const]),
    ...(above(line.quantity) ? [] : ["quantity" as const]),
    ...(above(line.unitPrice) ? [] : ["unitPrice" as const]),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(line.promisedDate) ? [] : ["promisedDate" as const]),
  ];
}

export const newLineAmount = (line: NewLineFields) => {
  const [quantity, price] = [decimalUnits(line.quantity), decimalUnits(line.unitPrice)];
  return quantity === null || price === null ? null : decimalText((quantity * price + 5_000n) / 10_000n);
};

/** What to send; null when nothing differs from the order. */
export function changeRequest(lines: ChangeOrderLine[], fields: ChangeFields, warehouseNow: string, pricesHidden = false) {
  const changed = draftChanges(lines, fields.lines, pricesHidden);
  const addedLines = fields.added.map((line) => ({ itemId: line.item?.id || "", quantity: line.quantity.trim(), unitPrice: line.unitPrice.trim(), promisedDate: line.promisedDate }));
  const warehouseId = fields.warehouseId && fields.warehouseId !== warehouseNow ? fields.warehouseId : null;
  if (!changed.length && !addedLines.length && !warehouseId) return null;
  return { lines: changed, addedLines, ...(warehouseId ? { warehouseId } : {}) };
}

/** The order's amount after the change, from the amount recorded now; null while a field cannot be read. */
export function changedTotal(lines: ChangeOrderLine[], fields: ChangeFields, recorded: string | null): string | null {
  const now = decimalUnits(recorded);
  const kept = decimalUnits(draftTotal(lines, fields.lines));
  const added = fields.added.map(newLineAmount);
  if (now === null || kept === null || added.includes(null)) return null;
  const before = lines.reduce((sum, line) => sum + units(line.amount), 0n);
  const after = now + kept - before + added.reduce((sum, amount) => sum + units(amount), 0n);
  return decimalText(after > 0n ? after : 0n);
}

/** Whether the change waits for approval: more of an item, a new line or a higher amount. */
export function needsApproval(lines: ChangeOrderLine[], fields: ChangeFields): boolean {
  if (fields.added.length) return true;
  let moved = 0n;
  for (const line of lines) {
    const now = fields.lines[line.id];
    if (!now) continue;
    if (now.removed) { moved -= units(line.amount); continue; }
    if (units(now.quantity) > units(line.orderedQuantity)) return true;
    moved += units(draftLineAmount(line, now)) - units(line.amount);
  }
  return moved > 0n;
}

export type ChangeWords = { english: boolean; quantity: (value: string, unit: string | null) => string; money: (value: string) => string; day: (value: string) => string };

/** A recorded change as short sentences, one per line changed. */
export function changeSentences(changes: RecordedChanges, { english, quantity, money, day }: ChangeWords): Array<{ key: string; lineId: string | null; item: string; text: string }> {
  const say = (en: string, zh: string) => (english ? en : zh);
  const item = (line: LineFacts) => line.sku || line.itemName || "—";
  const sentence = (parts: string[]) => parts.join(say("; ", "；"));
  return [
    ...changes.lines.map((line) => {
      const price = line.unitPrice;
      return { key: line.purchaseOrderLineId, lineId: line.purchaseOrderLineId, item: item(line), text: sentence([
        ...(line.quantity.from !== line.quantity.to ? [say(`quantity ${quantity(line.quantity.from, null)} → ${quantity(line.quantity.to, line.unit)}`, `数量 ${quantity(line.quantity.from, null)} → ${quantity(line.quantity.to, line.unit)}`)] : []),
        // Prices hidden from this reader: the change is named without them.
        ...(price === null ? (line.quantity.from === line.quantity.to ? [say("unit price changed", "单价已修改")] : []) : price.from !== price.to ? [say(`unit price ${price.from === null ? "—" : money(price.from)} → ${money(price.to || "0")}`, `单价 ${price.from === null ? "—" : money(price.from)} → ${money(price.to || "0")}`)] : []),
      ]) };
    }),
    ...changes.added.map((line) => ({ key: line.purchaseOrderLineId, lineId: line.purchaseOrderLineId, item: item(line), text: [
      say(`new line, ${quantity(line.quantity, line.unit)}`, `新增一行，${quantity(line.quantity, line.unit)}`),
      ...(line.unitPrice === null ? [] : [say(` at ${money(line.unitPrice)}`, `，单价 ${money(line.unitPrice)}`)]),
      ...(line.promisedDate ? [say(`, expected ${day(line.promisedDate)}`, `，预计 ${day(line.promisedDate)} 到货`)] : []),
    ].join("") })),
    ...changes.removed.map((line) => ({ key: line.purchaseOrderLineId, lineId: line.purchaseOrderLineId, item: item(line), text: say(`removed (was ${quantity(line.quantity, line.unit)})`, `已移除（原 ${quantity(line.quantity, line.unit)}）`) })),
    ...(changes.warehouse ? [{ key: "warehouse", lineId: null, item: say("Warehouse", "收货仓库"), text: `${changes.warehouse.from?.name || changes.warehouse.from?.id || "—"} → ${changes.warehouse.to.name || changes.warehouse.to.id}` }] : []),
  ];
}
