import assert from "node:assert/strict";
import test from "node:test";
import { planPurchaseOrderDraftEdit } from "./purchase-order-draft-edit.mjs";
import { draftChanges, draftFields, draftLineErrors, draftTotal, returnedForChanges, typed } from "../../src/modules/purchasing/draftOrderForm.ts";

const line = (id, orderedQuantity, unitPrice, amount, promisedDate = "2027-01-20") => ({ id, sku: id, itemName: id, unit: "EA", orderedQuantity, unitPrice, amount, promisedDate });
const lines = [line("a", "10.0000", "10.0000", "100.0000"), line("b", "3.0000", "3.3333", "10.0000")];
const form = (patch = {}) => Object.fromEntries(lines.map((entry) => [entry.id, { ...draftFields(entry), ...(patch[entry.id] || {}) }]));

test("the dialog starts with the order's own values and nothing to send", () => {
  assert.deepEqual(draftFields(lines[0]), { quantity: "10", unitPrice: "10", promisedDate: "2027-01-20", removed: false });
  assert.deepEqual([typed("9.5000"), typed("0.0500"), typed("100.0000"), typed(null)], ["9.5", "0.05", "100", ""]);
  assert.deepEqual(draftChanges(lines, form()), []);
  assert.deepEqual(draftChanges(lines, form({ a: { quantity: "10.0" } })), []);
  assert.equal(draftTotal(lines, form()), "110.0000");
});

test("the total shown is the one the server records", () => {
  for (const patch of [{ a: { quantity: "12.5", unitPrice: "9.3333" } }, { a: { quantity: "0.5", unitPrice: "0.0001" } }, { b: { quantity: "7" } }, { a: { removed: true } }, { a: { promisedDate: "2027-02-01" } }]) {
    const changes = draftChanges(lines, form(patch));
    const order = { id: "PO", amount: "110.0000", expectedDate: "2027-01-20", lines: lines.map((entry) => ({ ...entry, version: 0, metadata: {} })) };
    assert.equal(planPurchaseOrderDraftEdit(order, changes).order.amount, draftTotal(lines, form(patch)), JSON.stringify(patch));
  }
});

test("only what differs is sent, and a hidden price never is", () => {
  assert.deepEqual(draftChanges(lines, form({ a: { quantity: "12", promisedDate: "2027-02-01" }, b: { removed: true } })), [{ purchaseOrderLineId: "a", quantity: "12", promisedDate: "2027-02-01" }, { purchaseOrderLineId: "b", remove: true }]);
  assert.deepEqual(draftChanges(lines, form({ a: { quantity: "12", unitPrice: "1" } }), true), [{ purchaseOrderLineId: "a", quantity: "12" }]);
});

test("a field that cannot be saved is named; one left as it was is not", () => {
  const errors = (patch, hidden) => draftLineErrors(lines[0], { ...draftFields(lines[0]), ...patch }, hidden);
  assert.deepEqual(errors({}), []);
  for (const quantity of ["", "0", "-1", "1.00001", "abc", "1e3"]) assert.deepEqual(errors({ quantity }), ["quantity"], quantity);
  assert.deepEqual(errors({ unitPrice: "0", promisedDate: "" }), ["unitPrice", "promisedDate"]);
  assert.deepEqual(errors({ unitPrice: "0" }, true), []);
  assert.deepEqual(errors({ quantity: "", removed: true }), []);
  assert.deepEqual(draftLineErrors({ ...lines[0], unitPrice: null, promisedDate: null }, { quantity: "4", unitPrice: "", promisedDate: "", removed: false }), []);
  assert.equal(draftTotal(lines, form({ a: { quantity: "" } })), null);
});

test("the reason an order came back shows until it is submitted again", () => {
  const back = { action: "return_for_revision", reason: "Pipe is not needed", at: "2026-12-22T10:00:00Z" };
  assert.deepEqual(returnedForChanges([{ action: "submit" }, back, { action: "edit_draft" }]), { reason: "Pipe is not needed", at: "2026-12-22T10:00:00Z" });
  assert.equal(returnedForChanges([{ action: "submit" }, back, { action: "submit" }]), null);
  assert.equal(returnedForChanges([]), null);
  assert.equal(returnedForChanges(null), null);
});
