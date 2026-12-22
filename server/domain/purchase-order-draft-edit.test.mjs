import assert from "node:assert/strict";
import test from "node:test";
import { planPurchaseOrderDraftEdit } from "./purchase-order-draft-edit.mjs";
import { approvalAuthorIds } from "./self-approval.mjs";

const line = (id, quantity, unitPrice, amount, more = {}) => ({ id, sku: `SKU-${id}`, version: 1, orderedQuantity: quantity, unitPrice, amount, metadata: {}, ...more });
const order = (lines, more = {}) => ({ id: "PO-1", status: "draft", amount: "150.0000", expectedDate: new Date("2027-01-20T12:00:00Z"), lines, ...more });
const two = () => order([line("a", "10.0000", "10.0000", "100.0000"), line("b", "5.0000", "10.0000", "50.0000", { metadata: { promisedDate: "2027-01-25", note: "keep" } })]);
const refuses = (run, code, field) => assert.throws(run, (error) => { assert.equal(error.code, code, error.message); assert.equal(error.status, 422); if (field) assert.equal(error.details[0].field, field); return true; });

test("a changed quantity or price recalculates that line and the order total", () => {
  const plan = planPurchaseOrderDraftEdit(two(), [{ purchaseOrderLineId: "a", quantity: "12.5", unitPrice: "9.3333" }]);
  assert.deepEqual(plan.updates, [{ id: "a", version: 1, data: { orderedQuantity: "12.5000", unitPrice: "9.3333", amount: "116.6663" } }]);
  assert.equal(plan.order.amount, "166.6663");
  assert.equal(plan.pricesChanged, true);
  assert.deepEqual(plan.summary.changed, [{ purchaseOrderLineId: "a", sku: "SKU-a", quantity: { from: "10.0000", to: "12.5000" }, unitPrice: { from: "10.0000", to: "9.3333" } }]);
  assert.deepEqual(plan.summary.amount, { from: "150.0000", to: "166.6663" });
});

test("a half in the last place rounds up, and an untouched line keeps its recorded amount", () => {
  const plan = planPurchaseOrderDraftEdit(order([line("a", "1.0000", "1.0000", "1.0000"), line("b", "3.0000", "3.3333", "10.0000")]), [{ purchaseOrderLineId: "a", quantity: "0.5", unitPrice: "0.0001" }]);
  assert.equal(plan.updates[0].data.amount, "0.0001");
  assert.equal(plan.order.amount, "10.0001");
});

test("a quantity change alone is not a price change, and needs no price", () => {
  const plan = planPurchaseOrderDraftEdit(two(), [{ purchaseOrderLineId: "a", quantity: "8" }]);
  assert.equal(plan.pricesChanged, false);
  assert.equal(plan.updates[0].data.amount, "80.0000");
  const unpriced = planPurchaseOrderDraftEdit(order([line("a", "10.0000", null, "0.0000")], { amount: "0.0000" }), [{ purchaseOrderLineId: "a", quantity: "8" }]);
  assert.deepEqual(unpriced.updates[0].data, { orderedQuantity: "8.0000", unitPrice: null, amount: "0.0000" });
});

test("the order's date follows its earliest line, and a line without its own date does not move with it", () => {
  const plan = planPurchaseOrderDraftEdit(two(), [{ purchaseOrderLineId: "b", promisedDate: "2027-01-10" }]);
  assert.equal(plan.order.expectedDate.toISOString(), "2027-01-10T12:00:00.000Z");
  assert.deepEqual(plan.updates.map((update) => [update.id, update.data.metadata]), [["a", { promisedDate: "2027-01-20" }], ["b", { promisedDate: "2027-01-10", note: "keep" }]]);
  assert.deepEqual(plan.summary.changed.map((entry) => entry.purchaseOrderLineId), ["b"]);
  assert.equal(plan.order.amount, "150.0000");
});

test("removing a line takes its amount and date off the order", () => {
  const plan = planPurchaseOrderDraftEdit(two(), [{ purchaseOrderLineId: "a", remove: true }]);
  assert.deepEqual(plan.removedLineIds, ["a"]);
  assert.equal(plan.order.amount, "50.0000");
  assert.equal(plan.order.expectedDate.toISOString(), "2027-01-25T12:00:00.000Z");
  assert.deepEqual(plan.summary.removed, [{ purchaseOrderLineId: "a", sku: "SKU-a", quantity: "10.0000", unitPrice: "10.0000" }]);
  assert.deepEqual(plan.updates, []);
});

test("an order with no dates stays without one", () => {
  const plan = planPurchaseOrderDraftEdit(order([line("a", "1.0000", "1.0000", "1.0000"), line("b", "1.0000", "1.0000", "1.0000")], { expectedDate: null }), [{ purchaseOrderLineId: "a", remove: true }]);
  assert.equal(plan.order.expectedDate, null);
});

test("what cannot be saved is refused, naming the field", () => {
  const edit = (...changes) => () => planPurchaseOrderDraftEdit(two(), changes);
  refuses(edit(), "PURCHASE_ORDER_DRAFT_UNCHANGED");
  refuses(edit({ purchaseOrderLineId: "a", quantity: "10", unitPrice: "10.00", promisedDate: "2027-01-20" }), "PURCHASE_ORDER_DRAFT_UNCHANGED");
  refuses(edit({ purchaseOrderLineId: "z", quantity: "1" }), "PURCHASE_ORDER_LINE_NOT_FOUND", "lines.0.purchaseOrderLineId");
  refuses(edit({ purchaseOrderLineId: "a", quantity: "1" }, { purchaseOrderLineId: "a", quantity: "2" }), "PURCHASE_ORDER_LINE_DUPLICATED", "lines.1.purchaseOrderLineId");
  for (const quantity of ["", "0", "-1", "abc", "1.00001", "1e3", "100000000000000"]) refuses(edit({ purchaseOrderLineId: "a", quantity }), "PURCHASE_ORDER_QUANTITY_INVALID", "lines.0.quantity");
  refuses(edit({ purchaseOrderLineId: "a", unitPrice: "0" }), "PURCHASE_ORDER_PRICE_INVALID", "lines.0.unitPrice");
  refuses(edit({ purchaseOrderLineId: "a", quantity: "99999999999999", unitPrice: "2" }), "PURCHASE_ORDER_QUANTITY_INVALID");
  for (const promisedDate of ["", "2027-02-30", "soon"]) refuses(edit({ purchaseOrderLineId: "a", promisedDate }), "PROMISED_DATE_INVALID", "lines.0.promisedDate");
  refuses(edit({ purchaseOrderLineId: "a", remove: true }, { purchaseOrderLineId: "b", remove: true }), "PURCHASE_ORDER_LINE_REQUIRED");
});

test("everyone who edited the draft counts as an author when it is approved", () => {
  const timeline = [{ action: "edit_draft", actorId: "u2" }, { action: "submit", actorId: "u3" }, { action: "return_for_revision", actorId: "u4" }, { action: "edit_draft", actorId: "u5" }, { action: "submit", actorId: "u6" }];
  assert.deepEqual(approvalAuthorIds("purchase_order", { metadata: { createdById: "u1", approvalTimeline: timeline } }), ["u1", "u6", "u2", "u5"]);
  assert.deepEqual(approvalAuthorIds("purchase_order", { metadata: { createdById: "u1" } }), ["u1"]);
});
