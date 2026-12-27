// The rules of the "Edit order" dialog on a draft purchase order: what each
// line's fields hold, what is wrong with them, the total they add up to and
// the changes to send. The server's rules are the same
// (server/domain/purchase-order-draft-edit.mjs) and it checks again; amounts
// are exact four-decimal numbers here too, so the dialog shows the total the
// server will record. No imports, so tests run it under Node.

export type DraftOrderLine = { id: string; sku: string | null; itemName: string | null; orderedQuantity: string | null; unit: string | null; unitPrice: string | null; amount: string | null; promisedDate: string | null };
export type DraftLineFields = { quantity: string; unitPrice: string; promisedDate: string; removed: boolean };
export type DraftFieldName = "quantity" | "unitPrice" | "promisedDate";
export type DraftLineChange = { purchaseOrderLineId: string; quantity?: string; unitPrice?: string; promisedDate?: string; remove?: true };

// What a "Change order" window opens with when the change was asked for in the
// chat: by line id, the fields that differ; the new lines; the promised date
// (a sales order's); and why, when the person said so.
export type OrderChangeStart = {
  lines: Record<string, { quantity?: string; unitPrice?: string; removed?: boolean }>;
  added: Array<{ item: { id: string; sku: string; name: string; unit?: string | null }; quantity: string; unitPrice: string }>;
  promisedDate?: string;
  reason?: string;
};

/** The lines' fields with what the window was asked to start with; a line no longer on the order is left out. */
export const startedLines = <Fields extends { quantity: string; unitPrice: string; removed: boolean }>(fields: Record<string, Fields>, start?: OrderChangeStart): Record<string, Fields> =>
  Object.fromEntries(Object.entries(fields).map(([id, line]) => [id, { ...line, ...start?.lines[id] }]));

const SCALE = 10_000n;
const LIMIT = 10n ** 18n;

/** "12.5" → 125000n; null when it is not a number with at most four decimals. */
export function decimalUnits(value: string | null | undefined): bigint | null {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(String(value ?? "").trim());
  if (!match || /[1-9]/.test((match[2] || "").slice(4))) return null;
  return BigInt(match[1]) * SCALE + BigInt((match[2] || "").slice(0, 4).padEnd(4, "0"));
}

export const decimalText = (units: bigint) => `${units / SCALE}.${String(units % SCALE).padStart(4, "0")}`;

/** A stored number as a person types it: "10.0000" → "10", "9.5000" → "9.5". */
export const typed = (value: string | null | undefined) => {
  const units = decimalUnits(value);
  return units === null ? "" : decimalText(units).replace(/\.?0+$/, "");
};

export const draftFields = (line: DraftOrderLine): DraftLineFields => ({ quantity: typed(line.orderedQuantity), unitPrice: typed(line.unitPrice), promisedDate: line.promisedDate || "", removed: false });

const positive = (value: string) => { const units = decimalUnits(value); return units !== null && units > 0n && units < LIMIT; };

/** The fields of a line that cannot be saved. A field left as it was is never wrong. */
export function draftLineErrors(line: DraftOrderLine, fields: DraftLineFields, pricesHidden = false): DraftFieldName[] {
  if (fields.removed) return [];
  const before = draftFields(line);
  const wrong: DraftFieldName[] = [];
  if (fields.quantity !== before.quantity && !positive(fields.quantity)) wrong.push("quantity");
  if (!pricesHidden && fields.unitPrice !== before.unitPrice && !positive(fields.unitPrice)) wrong.push("unitPrice");
  if (fields.promisedDate !== before.promisedDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.promisedDate)) wrong.push("promisedDate");
  return wrong;
}

/** What to send: only the lines and fields that differ from the order. */
export function draftChanges(lines: DraftOrderLine[], fields: Record<string, DraftLineFields>, pricesHidden = false): DraftLineChange[] {
  return lines.flatMap((line) => {
    const now = fields[line.id];
    if (!now) return [];
    if (now.removed) return [{ purchaseOrderLineId: line.id, remove: true as const }];
    const before = draftFields(line);
    const differs = (from: string, to: string) => { const [a, b] = [decimalUnits(from), decimalUnits(to)]; return a === null || b === null ? from !== to : a !== b; };
    const change: DraftLineChange = {
      purchaseOrderLineId: line.id,
      ...(differs(before.quantity, now.quantity) ? { quantity: now.quantity.trim() } : {}),
      ...(!pricesHidden && differs(before.unitPrice, now.unitPrice) ? { unitPrice: now.unitPrice.trim() } : {}),
      ...(before.promisedDate !== now.promisedDate ? { promisedDate: now.promisedDate } : {}),
    };
    return Object.keys(change).length > 1 ? [change] : [];
  });
}

/** A line's amount as the server will record it; null while a field cannot be read. */
export function draftLineAmount(line: DraftOrderLine, fields: DraftLineFields): string | null {
  const [quantity, price] = [decimalUnits(fields.quantity), decimalUnits(fields.unitPrice)];
  if (quantity === decimalUnits(line.orderedQuantity) && price === decimalUnits(line.unitPrice)) return line.amount;
  return quantity === null || price === null ? null : decimalText((quantity * price + SCALE / 2n) / SCALE);
}

/** The order's total with these fields; null while a line's amount is not known. */
export function draftTotal(lines: DraftOrderLine[], fields: Record<string, DraftLineFields>): string | null {
  let total = 0n;
  for (const line of lines) {
    const now = fields[line.id];
    if (!now || now.removed) continue;
    const amount = decimalUnits(draftLineAmount(line, now));
    if (amount === null) return null;
    total += amount;
  }
  return decimalText(total);
}

type TimelineEntry = { action?: string; reason?: string | null; at?: string | null };

/** Why a draft came back from approval: the last return, unless it was submitted again since. */
export function returnedForChanges(timeline: TimelineEntry[] | null | undefined): { reason: string; at: string | null } | null {
  const last = [...(timeline || [])].reverse().find((entry) => entry?.action === "submit" || entry?.action === "return_for_revision");
  return last?.action === "return_for_revision" && last.reason ? { reason: last.reason, at: last.at || null } : null;
}
