import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parsePrefillLines, planPurchaseRequestPrefill, prefillLineQuery, prefillLineValue } from "../../shared/purchase-request-prefill.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("a copied line carries its unit; a reorder list line is written as before", () => {
  assert.equal(prefillLineValue({ itemId: "I-1", quantity: 12, supplierId: "S-1", unit: "box" }), "I-1~12~S-1~~box");
  assert.equal(prefillLineValue({ itemId: "I-1", quantity: 12, supplierId: "S-1", shortfall: 3 }), "I-1~12~S-1~3");
  assert.deepEqual(parsePrefillLines(["I-1~12~S-1~~box"]), [{ itemId: "I-1", quantity: "12", supplierId: "S-1", shortfall: "", unit: "box" }]);
});

test("a copied request takes quantity and supplier from the earlier document, and today's price and lead time", () => {
  const [line] = parsePrefillLines(["I-1~12~S-2~~pcs"]);
  const suppliers = [{ id: "S-1", name: "A", preferred: true, referencePrice: "3" }, { id: "S-2", name: "B", referencePrice: "5", currency: "USD", leadTimeDays: 7 }];
  const plan = planPurchaseRequestPrefill({ query: prefillLineQuery({ origin: "earlier_document" }, line), item: { itemId: "I-1" }, suppliers, today: "2026-12-27", defaultDate: "" });
  assert.deepEqual([plan.values.quantity, plan.values.supplierId, plan.values.estimatedUnitPrice, plan.values.needByDate], ["12", "S-2", "5", "2027-01-03"]);
  assert.deepEqual([plan.fields.quantity.ref, plan.fields.supplierId.ref], ["earlier_document:gap", "earlier_document:supplier"]);
});

test("copying opens a form and saves nothing itself", () => {
  const link = read("src/modules/purchase-requests/copyToRequest.ts");
  assert.doesNotMatch(link, /apiJson|fetch\(/);
  // A line that cannot be copied hides the action: a copy without it would pass for whole.
  assert.match(link, /if \(!itemId \|\| !\(quantity > 0\)\) return null;/);
  assert.match(read("src/modules/purchasing/Page.tsx"), /testId: "po-copy"/);
  assert.match(read("src/modules/purchase-requests/CanonicalProcurementPanel.tsx"), /data-testid="pr-copy"/);
  assert.match(read("src/modules/sales/OutboundWorkbench.tsx"), /testId: "copy-sales-order"/);
});
