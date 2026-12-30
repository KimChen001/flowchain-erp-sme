// What each customer still owes, by how late it is, worked out from the open
// receivables GET /api/finance/aging lists. Amounts add up in 1/10000 units,
// exactly, and never across currencies: a customer owing in two currencies
// has two rows. No imports, so the unit test can load it as it is.
export const AGING_KEYS = ["current", "1_30", "31_60", "61_90", "90_plus"] as const;
export type AgingKey = (typeof AGING_KEYS)[number];

export type AgingItem = {
  id: string;
  obligationNumber: string;
  customerInvoiceId?: string | null;
  customerInvoiceNumber?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  // Null when the reader may not see amounts.
  outstandingAmount: string | null;
  currency: string;
  dueDate: string;
  overdueDays: number;
  agingBucket: AgingKey;
};
export type AgingPart = { count: number; amount: bigint };
export type CustomerAging = {
  key: string;
  name: string;
  currency: string;
  total: AgingPart;
  overdue: AgingPart;
  buckets: Record<AgingKey, AgingPart>;
  // The most days any of its invoices is past due; 0 when none is.
  oldestDays: number;
  items: AgingItem[];
};

export function agingUnits(value: string | null | undefined): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? "").trim());
  if (!match) return 0n;
  const units = BigInt(match[2]) * 10000n + BigInt(((match[3] || "") + "0000").slice(0, 4));
  return match[1] ? -units : units;
}
export const agingNumber = (units: bigint) => Number(units) / 10000;

const part = (): AgingPart => ({ count: 0, amount: 0n });
const emptyBuckets = () => Object.fromEntries(AGING_KEYS.map((key) => [key, part()])) as Record<AgingKey, AgingPart>;
const add = (to: AgingPart, amount: bigint) => { to.count += 1; to.amount += amount; };

// The larger amount first; with amounts hidden every amount is 0, so the
// number of invoices decides.
const larger = (a: AgingPart, b: AgingPart) => (a.amount === b.amount ? b.count - a.count : a.amount > b.amount ? -1 : 1);

export function agingByCustomer(items: readonly AgingItem[]): CustomerAging[] {
  const rows = new Map<string, CustomerAging>();
  for (const item of items) {
    const name = String(item.customerName || "").trim();
    const key = `${item.currency}|${item.customerId || name}`;
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { key, name, currency: item.currency, total: part(), overdue: part(), buckets: emptyBuckets(), oldestDays: 0, items: [] }));
    const amount = agingUnits(item.outstandingAmount);
    add(row.total, amount);
    add(row.buckets[item.agingBucket], amount);
    if (item.agingBucket !== "current") add(row.overdue, amount);
    row.oldestDays = Math.max(row.oldestDays, item.overdueDays || 0);
    row.items.push(item);
  }
  for (const row of rows.values()) row.items.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || a.id.localeCompare(b.id));
  return [...rows.values()];
}

// The rows the filters leave, currency by currency: with a bucket picked, who
// owes the most in it; otherwise who is the most overdue, then who owes most.
export function agingRows(rows: readonly CustomerAging[], filter: { bucket?: AgingKey | ""; currency?: string; matches?: (name: string) => boolean } = {}) {
  const { bucket = "", currency = "", matches = () => true } = filter;
  return rows
    .filter((row) => (!currency || row.currency === currency) && (!bucket || row.buckets[bucket].count > 0) && matches(row.name))
    .sort((a, b) =>
      a.currency.localeCompare(b.currency)
      || (bucket ? larger(a.buckets[bucket], b.buckets[bucket]) : larger(a.overdue, b.overdue))
      || larger(a.total, b.total)
      || a.name.localeCompare(b.name));
}

// What each currency's customers owe together.
export function agingTotals(rows: readonly CustomerAging[]) {
  const totals = new Map<string, { currency: string; total: AgingPart; buckets: Record<AgingKey, AgingPart>; largest: AgingPart }>();
  for (const row of rows) {
    let sum = totals.get(row.currency);
    if (!sum) totals.set(row.currency, (sum = { currency: row.currency, total: part(), buckets: emptyBuckets(), largest: part() }));
    const join = (to: AgingPart, from: AgingPart) => { to.count += from.count; to.amount += from.amount; };
    join(sum.total, row.total);
    for (const key of AGING_KEYS) join(sum.buckets[key], row.buckets[key]);
    if (larger(row.total, sum.largest) < 0) sum.largest = row.total;
  }
  return [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
