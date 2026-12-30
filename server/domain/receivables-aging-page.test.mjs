import assert from "node:assert/strict";
import test from "node:test";
import { agingByCustomer, agingNumber, agingRows, agingTotals, agingUnits } from "../../src/modules/finance/receivablesAging.ts";

const item = (id, customerId, name, amount, overdueDays, extra = {}) => ({
  id, obligationNumber: `AR-${id}`, customerInvoiceId: id, customerInvoiceNumber: `INV-${id}`, customerId, customerName: name, currency: "GBP",
  dueDate: new Date(Date.UTC(2026, 11, 29 - overdueDays)).toISOString(), outstandingAmount: amount, overdueDays: Math.max(0, overdueDays),
  agingBucket: overdueDays <= 0 ? "current" : overdueDays <= 30 ? "1_30" : overdueDays <= 60 ? "31_60" : overdueDays <= 90 ? "61_90" : "90_plus", ...extra,
});
const items = [
  item("1", "A", "Alder Ltd", "100.1000", -5),
  item("2", "A", "Alder Ltd", "0.2000", 12),
  item("3", "B", "Birch Ltd", "50.0000", 45),
  item("4", "C", "Cedar Ltd", "900.0000", -1),
  item("5", "A", "Alder Ltd", "7.5000", 3, { currency: "USD" }),
];
const names = (rows) => rows.map((row) => `${row.name} ${row.currency}`);

test("each customer's open invoices add up exactly, a row per currency", () => {
  const alder = agingByCustomer(items).find((row) => row.name === "Alder Ltd" && row.currency === "GBP");
  assert.deepEqual(alder.total, { count: 2, amount: 1_003_000n });
  assert.deepEqual(alder.overdue, { count: 1, amount: 2_000n });
  assert.deepEqual(alder.buckets.current, { count: 1, amount: 1_001_000n });
  assert.equal(alder.oldestDays, 12);
  // The oldest due first.
  assert.deepEqual(alder.items.map((row) => row.id), ["2", "1"]);
  assert.equal(agingNumber(alder.total.amount), 100.3);
  assert.deepEqual([agingUnits("1.23456"), agingUnits("-2.5"), agingUnits(null), agingUnits("x")], [12_345n, -25_000n, 0n, 0n]);
});

test("the most overdue customer comes first, and a picked age keeps who owes in it", () => {
  const rows = agingByCustomer(items);
  assert.deepEqual(names(agingRows(rows)), ["Birch Ltd GBP", "Alder Ltd GBP", "Cedar Ltd GBP", "Alder Ltd USD"]);
  assert.deepEqual(names(agingRows(rows, { bucket: "current" })), ["Cedar Ltd GBP", "Alder Ltd GBP"]);
  assert.deepEqual(names(agingRows(rows, { bucket: "1_30", currency: "USD" })), ["Alder Ltd USD"]);
  assert.deepEqual(names(agingRows(rows, { matches: (name) => name.startsWith("C") })), ["Cedar Ltd GBP"]);
});

test("the split on top is the customers' sum, each currency on its own", () => {
  const [gbp, usd] = agingTotals(agingByCustomer(items));
  assert.deepEqual([gbp.currency, gbp.total, gbp.largest.amount], ["GBP", { count: 4, amount: 10_503_000n }, 9_000_000n]);
  assert.deepEqual(Object.values(gbp.buckets).map((part) => part.count), [2, 1, 1, 0, 0]);
  assert.deepEqual([usd.currency, usd.total], ["USD", { count: 1, amount: 75_000n }]);
});

test("without the right to see amounts the number of invoices orders the list", () => {
  const rows = agingRows(agingByCustomer(items.filter((row) => row.currency === "GBP").map((row) => ({ ...row, outstandingAmount: null }))));
  assert.deepEqual(names(rows), ["Alder Ltd GBP", "Birch Ltd GBP", "Cedar Ltd GBP"]);
  assert.equal(rows[0].total.amount, 0n);
});
