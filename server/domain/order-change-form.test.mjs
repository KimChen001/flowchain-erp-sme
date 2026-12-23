import assert from "node:assert/strict";
import test from "node:test";
import { planPurchaseOrderRevision } from "./purchase-order-revision.mjs";
import { draftFields, startedLines } from "../../src/modules/purchasing/draftOrderForm.ts";
import { changeLineErrors, changeRequest, changeSentences, changedTotal, needsApproval, newLineErrors } from "../../src/modules/purchasing/orderChangeForm.ts";

const line = (id, extra = {}) => ({ id, itemId: `I-${id}`, sku: id, itemName: `Item ${id}`, unit: "EA", orderedQuantity: "10.0000", receivedQuantity: "0.0000", unitPrice: "3.3333", amount: "33.3330", promisedDate: "2027-01-20", metadata: {}, ...extra });
const lines = [line("a", { receivedQuantity: "4.0000" }), line("b"), line("c", { closedAt: "2026-12-20T10:00:00Z", metadata: { closedAt: "2026-12-20T10:00:00Z" } })];
const order = { id: "PO-1", status: "partially_received", receivingBaseStatus: "issued", amount: "100.0000", metadata: { targetWarehouseId: "W1" }, lines };
const facts = { invoiced: new Map(), openReceipts: new Map(), items: new Map([["I-N", { id: "I-N", sku: "N", name: "New", unit: "BOX" }]]), warehouses: new Map([["W1", { id: "W1", name: "Main" }], ["W2", { id: "W2", name: "East" }]]) };
const form = (patch = {}, added = [], warehouseId = "W1") => ({ lines: Object.fromEntries(lines.map((entry) => [entry.id, { ...draftFields(entry), ...(patch[entry.id] || {}) }])), added, warehouseId });
const fresh = { key: "new-1", item: { id: "I-N", sku: "N", name: "New", unit: "BOX" }, quantity: "2.5", unitPrice: "0.3333", promisedDate: "2027-01-05" };

test("the total and the need for approval the dialog shows are the server's", () => {
  const cases = [
    [{ b: { quantity: "12" } }], [{ b: { quantity: "7.5" } }], [{ b: { unitPrice: "4" } }], [{ b: { unitPrice: "3" } }], [{ b: { removed: true } }],
    [{ a: { quantity: "4" }, b: { unitPrice: "5" } }], [{ a: { quantity: "11", unitPrice: "1" } }], [{}, [fresh]], [{ b: { removed: true } }, [fresh]],
  ];
  for (const [patch, added] of cases) {
    const fields = form(patch, added);
    const plan = planPurchaseOrderRevision(order, changeRequest(lines, fields, "W1"), facts, { lineIdFactory: () => "L" });
    assert.deepEqual([changedTotal(lines, fields, order.amount), needsApproval(lines, fields)], [plan.amount.to, plan.approvalRequired], JSON.stringify(patch));
  }
});

test("only what differs is sent, and what cannot be saved is named", () => {
  assert.equal(changeRequest(lines, form(), "W1"), null);
  assert.equal(changeRequest(lines, form({ b: { quantity: "10.00" } }), "W1"), null);
  assert.deepEqual(changeRequest(lines, form({ b: { quantity: "8" } }, [], "W2"), "W1"), { lines: [{ purchaseOrderLineId: "b", quantity: "8" }], addedLines: [], warehouseId: "W2" });
  assert.deepEqual(changeLineErrors(lines[0], { ...draftFields(lines[0]), quantity: "3" }), ["belowReceived"]);
  assert.deepEqual(changeLineErrors(lines[0], { ...draftFields(lines[0]), quantity: "4" }), []);
  assert.deepEqual(changeLineErrors(lines[1], { ...draftFields(lines[1]), quantity: "x", unitPrice: "0" }), ["quantity", "unitPrice"]);
  assert.deepEqual(newLineErrors({ key: "k", item: null, quantity: "", unitPrice: "0", promisedDate: "" }), ["item", "quantity", "unitPrice", "promisedDate"]);
  assert.deepEqual(newLineErrors(fresh), []);
});

test("a recorded change reads as one sentence per line, in both languages", () => {
  const { changes } = planPurchaseOrderRevision({ ...order, lines: [line("a"), line("b"), line("d")] }, { lines: [{ purchaseOrderLineId: "a", quantity: "12", unitPrice: "4" }, { purchaseOrderLineId: "b", remove: true }], addedLines: [{ itemId: "I-N", quantity: "3", unitPrice: "2", promisedDate: "2027-01-05" }], warehouseId: "W2" }, facts, { lineIdFactory: () => "L" });
  const words = (english) => ({ english, quantity: (value, unit) => [Number(value), unit].filter(Boolean).join(" "), money: (value) => `$${Number(value).toFixed(2)}`, day: (value) => value });
  const read = (value, english) => changeSentences(value, words(english)).map((change) => `${change.item}: ${change.text}`);
  assert.deepEqual(read(changes, true), ["a: quantity 10 → 12 EA; unit price $3.33 → $4.00", "N: new line, 3 BOX at $2.00, expected 2027-01-05", "b: removed (was 10 EA)", "Warehouse: Main → East"]);
  assert.deepEqual(read(changes, false), ["a: 数量 10 → 12 EA；单价 $3.33 → $4.00", "N: 新增一行，3 BOX，单价 $2.00，预计 2027-01-05 到货", "b: 已移除（原 10 EA）", "收货仓库: Main → East"]);
  // A reader without prices sees that a price changed, not the price.
  const hidden = { ...changes, lines: [{ ...changes.lines[0], quantity: { from: "10", to: "10" }, unitPrice: null }], added: [{ ...changes.added[0], unitPrice: null }], removed: [], warehouse: null };
  assert.deepEqual(read(hidden, true), ["a: unit price changed", "N: new line, 3 BOX, expected 2027-01-05"]);
});

test("a change asked for in the chat fills only the fields it names; a line gone since is left out", () => {
  const plain = Object.fromEntries(lines.map((entry) => [entry.id, draftFields(entry)]));
  assert.deepEqual(startedLines(plain), plain);
  const started = startedLines(plain, { lines: { a: { quantity: "12" }, b: { removed: true }, gone: { quantity: "5" } }, added: [] });
  assert.deepEqual(started, { ...plain, a: { ...plain.a, quantity: "12" }, b: { ...plain.b, removed: true } });
});
