import assert from "node:assert/strict";
import test from "node:test";
import { belowRecordedMinimum, daysAfterNeeded, lowestQuotedTotal, quoteExpired, rfqLineMarkers, rfqMarkerKey, rfqPriceGaps, savingsAgainstLastPaid } from "../../shared/rfq-line-markers.mjs";

const line = (rfqLineId, unitPrice, deliveryDate, extra = {}) => ({ rfqLineId, lineAuthorityState: "exact_target_rfq_line", unitPrice, deliveryDate, quantity: "10.0000", ...extra });
const response = (supplierId, lines, { eligibility = "eligible", currency = "GBP", quotedAmount = null, deliveryDate = null } = {}) => ({
  supplierId,
  comparisonEligibility: eligibility,
  latestRevision: { currency, quotedAmount, deliveryDate, lines },
});
const comparison = (responses, availability = "side_by_side_available") => ({
  comparisonAvailability: availability,
  lines: [{ rfqLineId: "L1" }, { rfqLineId: "L2" }],
  responses,
});

test("marks the lowest unit price and the earliest delivery on each line", () => {
  const markers = rfqLineMarkers(comparison([
    response("S1", [line("L1", "0.2200", "2026-12-30"), line("L2", "1.0000", "2027-01-05")]),
    response("S2", [line("L1", "0.2000", "2027-01-02"), line("L2", "1.0000", "2027-01-03")]),
  ]));
  assert.deepEqual(markers.get(rfqMarkerKey("L1", "S1")), { lowestPrice: false, earliestDelivery: true });
  assert.deepEqual(markers.get(rfqMarkerKey("L1", "S2")), { lowestPrice: true, earliestDelivery: false });
  // Equal prices on L2: a marker every quote carries says nothing.
  assert.deepEqual(markers.get(rfqMarkerKey("L2", "S1")), { lowestPrice: false, earliestDelivery: false });
  assert.deepEqual(markers.get(rfqMarkerKey("L2", "S2")), { lowestPrice: false, earliestDelivery: true });
});

test("ties share the marker, and the revision's date stands in for a line without one", () => {
  const markers = rfqLineMarkers(comparison([
    response("S1", [line("L1", "0.2000", null)], { deliveryDate: "2027-01-01T00:00:00.000Z" }),
    response("S2", [line("L1", "0.2000", "2027-01-09")]),
    response("S3", [line("L1", "0.3000", "2027-01-01")]),
  ]));
  assert.equal(markers.get(rfqMarkerKey("L1", "S1")).lowestPrice, true);
  assert.equal(markers.get(rfqMarkerKey("L1", "S2")).lowestPrice, true);
  assert.equal(markers.get(rfqMarkerKey("L1", "S3")).lowestPrice, false);
  assert.equal(markers.get(rfqMarkerKey("L1", "S1")).earliestDelivery, true);
  assert.equal(markers.get(rfqMarkerKey("L1", "S3")).earliestDelivery, true);
  assert.equal(markers.get(rfqMarkerKey("L1", "S2")).earliestDelivery, false);
});

test("no markers unless two eligible quotes share one currency", () => {
  const quotes = [response("S1", [line("L1", "0.2200", "2026-12-30")]), response("S2", [line("L1", "0.2000", "2027-01-02")])];
  assert.equal(rfqLineMarkers(comparison(quotes, "multi_currency_unconverted")).size, 0);
  assert.equal(rfqLineMarkers(comparison(quotes, "single_eligible_response")).size, 0);
  // A non-eligible quote and a line matched to another RFQ line are left out.
  const markers = rfqLineMarkers(comparison([
    response("S1", [line("L1", "0.2200", "2026-12-30")]),
    response("S2", [line("L1", "0.1000", "2026-12-01")], { eligibility: "withdrawn" }),
    response("S3", [line("L1", "0.0500", "2026-12-01", { lineAuthorityState: "different_rfq_line" })]),
    response("S4", [line("L1", "0.3000", "2027-01-30")]),
  ]));
  assert.equal(markers.has(rfqMarkerKey("L1", "S2")), false);
  assert.equal(markers.has(rfqMarkerKey("L1", "S3")), false);
  assert.equal(markers.get(rfqMarkerKey("L1", "S1")).lowestPrice, true);
});

test("what each quote asks over the lowest, per line and in total", () => {
  const { lines, totals } = rfqPriceGaps(comparison([
    response("S1", [line("L1", "0.2200", null), line("L2", "3.0000", null)], { quotedAmount: "32.2000" }),
    response("S2", [line("L1", "0.2000", null), line("L2", "3.0000", null)], { quotedAmount: "32.0000" }),
    response("S3", [line("L1", "0.3000", null), line("L2", "1.0000", null)], { quotedAmount: "13.0000" }),
  ]));
  assert.deepEqual(lines.get(rfqMarkerKey("L1", "S1")), { amount: "0.0200", percent: 10 });
  assert.deepEqual(lines.get(rfqMarkerKey("L1", "S3")), { amount: "0.1000", percent: 50 });
  assert.deepEqual(lines.get(rfqMarkerKey("L2", "S1")), { amount: "2.0000", percent: 200 });
  // The lowest itself has no gap.
  assert.equal(lines.has(rfqMarkerKey("L1", "S2")), false);
  assert.equal(lines.has(rfqMarkerKey("L2", "S3")), false);
  assert.deepEqual([...totals], [["S1", { amount: "19.2000", percent: 147.7 }], ["S2", { amount: "19.0000", percent: 146.2 }]]);
});

test("no gap without two eligible quotes in one currency, nor a share of a lowest price of nothing", () => {
  const quotes = [response("S1", [line("L1", "0.2200", null)]), response("S2", [line("L1", "0.0000", null)])];
  for (const availability of ["multi_currency_unconverted", "single_eligible_response"]) assert.equal(rfqPriceGaps(comparison(quotes, availability)).lines.size, 0);
  assert.deepEqual(rfqPriceGaps(comparison(quotes)).lines.get(rfqMarkerKey("L1", "S1")), { amount: "0.2200", percent: null });
  // A withdrawn quote neither sets the lowest nor is set against it.
  const gaps = rfqPriceGaps(comparison([
    response("S1", [line("L1", "0.2200", null)]),
    response("S2", [line("L1", "0.1000", null)], { eligibility: "withdrawn" }),
    response("S3", [line("L1", "0.2000", null)]),
  ])).lines;
  assert.deepEqual([...gaps], [[rfqMarkerKey("L1", "S1"), { amount: "0.0200", percent: 10 }]]);
});

test("a delivery against the day it is needed, in whole days", () => {
  assert.equal(daysAfterNeeded("2027-01-02", "2027-01-13"), -11);
  assert.equal(daysAfterNeeded("2027-01-16T00:00:00.000Z", "2027-01-13"), 3);
  assert.equal(daysAfterNeeded("2027-01-13", "2027-01-13"), 0);
  // Across the change to summer time a day is still a day.
  assert.equal(daysAfterNeeded("2027-03-15", "2027-03-13"), 2);
  assert.equal(daysAfterNeeded(null, "2027-01-13"), null);
  assert.equal(daysAfterNeeded("2027-01-13", undefined), null);
});

test("the lowest quoted total among eligible quotes", () => {
  const lowest = lowestQuotedTotal(comparison([
    response("S1", [], { quotedAmount: "220.0000" }),
    response("S2", [], { quotedAmount: "200.0000" }),
    response("S3", [], { quotedAmount: "150.0000", eligibility: "not_ready" }),
  ]));
  assert.deepEqual(lowest, { supplierIds: ["S2"], amount: "200.0000", currency: "GBP" });
  assert.equal(lowestQuotedTotal(comparison([response("S1", [], { quotedAmount: "5" }), response("S2", [], { quotedAmount: "5.0000" })])), null);
  assert.equal(lowestQuotedTotal(comparison([response("S1", [], { quotedAmount: "5" }), response("S2", [], { quotedAmount: "4" })], "multi_currency_unconverted")), null);
});

test("savings against the last price paid, on comparable lines only", () => {
  assert.deepEqual(savingsAgainstLastPaid([
    { quantity: "100", unitPrice: "0.2000", lastPaidUnitPrice: "0.2200" },
    { quantity: "3", unitPrice: "1.5000", lastPaidUnitPrice: "1.2500" },
    { quantity: "7", unitPrice: "2.0000", lastPaidUnitPrice: null },
  ]), { amount: "1.2500", comparedLineCount: 2, notComparedLineCount: 1 });
  assert.deepEqual(savingsAgainstLastPaid([{ quantity: "4", unitPrice: "1.0000", lastPaidUnitPrice: "0.5000" }]), { amount: "-2.0000", comparedLineCount: 1, notComparedLineCount: 0 });
  assert.deepEqual(savingsAgainstLastPaid([{ quantity: "4", unitPrice: "1", lastPaidUnitPrice: undefined }]), { amount: null, comparedLineCount: 0, notComparedLineCount: 1 });
  // Exact to the ten-thousandth: 3 x 0.3333 saved.
  assert.equal(savingsAgainstLastPaid([{ quantity: "3", unitPrice: "0.6667", lastPaidUnitPrice: "1.0000" }]).amount, "0.9999");
});

test("a quote is expired from the day after its last valid day", () => {
  assert.equal(quoteExpired("2026-12-20T00:00:00.000Z", "2026-12-21"), true);
  assert.equal(quoteExpired("2026-12-20T00:00:00.000Z", "2026-12-20"), false);
  // No date recorded, or the workspace's day not known yet: nothing is said.
  assert.equal(quoteExpired(null, "2026-12-21"), false);
  assert.equal(quoteExpired("2026-12-20", ""), false);
});

test("a quoted quantity below the price list's minimum order quantity", () => {
  assert.equal(belowRecordedMinimum("50.0000", 60), true);
  assert.equal(belowRecordedMinimum("60.0000", 60), false);
  assert.equal(belowRecordedMinimum("75", "60"), false);
  assert.equal(belowRecordedMinimum("59.9999", 60), true);
  assert.equal(belowRecordedMinimum("50", null), false);
  assert.equal(belowRecordedMinimum("50", 0), false);
  assert.equal(belowRecordedMinimum(null, 60), false);
});
