import assert from "node:assert/strict";
import test from "node:test";
import { rfqBetterPriceText, rfqDeclineText, rfqInvitationText, rfqReminderText, rfqRequestNote } from "../../shared/rfq-supplier-messages.mjs";

const lines = [
  { label: "16014 · Small chinese style scissor", quantity: "1,200", unit: "pcs", needBy: "Jan 9, 2027" },
  { label: "21977", quantity: "", unit: "", needBy: "" },
];

test("the invitation lists each line and asks for price, delivery and terms by the due date", () => {
  assert.equal(rfqInvitationText({ language: "en-US", supplierName: "Acme Ltd", rfqNumber: "RFQ-202612-0001", title: "Scissors", dueDate: "Dec 30, 2026", lines }), [
    "Hello Acme Ltd,",
    "",
    "We would like your quote for RFQ-202612-0001 (Scissors):",
    "- 16014 · Small chinese style scissor: 1,200 pcs, needed by Jan 9, 2027",
    "- 21977",
    "",
    "Please reply with your unit price, delivery date and payment terms by Dec 30, 2026.",
    "",
    "Thank you.",
  ].join("\n"));
});

test("the invitation in Chinese, and without a due date, title or supplier name", () => {
  const zh = rfqInvitationText({ language: "zh-CN", supplierName: "甲公司", rfqNumber: "RFQ-1", dueDate: "2026年12月30日", lines: lines.slice(0, 1) });
  assert.match(zh, /^甲公司，您好：/);
  assert.match(zh, /我们想就询价单 RFQ-1 请您报价：/);
  assert.match(zh, /- 16014 · Small chinese style scissor：1,200 pcs，需要日期 Jan 9, 2027/);
  assert.match(zh, /请在 2026年12月30日 前回复单价、交货日期和付款条件。/);
  const bare = rfqInvitationText({ language: "en-US", rfqNumber: "RFQ-1", title: "RFQ-1", lines: [] });
  assert.match(bare, /^Hello,\n/);
  assert.match(bare, /We would like your quote for RFQ-1:\n/);
  assert.match(bare, /payment terms\.\n/);
  assert.match(rfqInvitationText({ language: "zh-CN", rfqNumber: "RFQ-1" }), /^您好：\n/);
});

test("the reminder says the quote is missing, lists the lines again and lets the supplier say no", () => {
  const rfq = { supplierName: "Acme Ltd", rfqNumber: "RFQ-1", title: "Scissors", lines: lines.slice(0, 1) };
  assert.equal(rfqReminderText({ ...rfq, language: "en-US", dueDate: "Dec 30, 2026", overdue: true }), [
    "Hello Acme Ltd,",
    "",
    "We asked for your quote for RFQ-1 (Scissors) by Dec 30, 2026 and have not received it yet:",
    "- 16014 · Small chinese style scissor: 1,200 pcs, needed by Jan 9, 2027",
    "",
    "If you can still quote, please reply with your unit price, delivery date and payment terms. If you will not quote, please let us know.",
    "",
    "Thank you.",
  ].join("\n"));
  const early = rfqReminderText({ ...rfq, language: "en-US", dueDate: "Dec 30, 2026" });
  assert.match(early, /We are still waiting for your quote for RFQ-1 \(Scissors\), due by Dec 30, 2026:\n/);
  assert.match(early, /\nPlease reply with your unit price/);
  assert.match(rfqReminderText({ ...rfq, language: "zh-CN", dueDate: "2026年12月30日", overdue: true }), /我们曾请您在 2026年12月30日 前就询价单 RFQ-1（Scissors）报价，目前还没有收到：[\s\S]*如果仍可报价，请回复单价、交货日期和付款条件；如果不报价，也请告诉我们。/);
  assert.match(rfqReminderText({ ...rfq, language: "zh-CN", dueDate: "2026年12月30日" }), /我们还在等您对询价单 RFQ-1（Scissors）的报价，请在 2026年12月30日 前回复：/);
});

test("a supplier asked earlier is reminded from the day before the reply date, and nobody is invited by a past date", () => {
  const note = (dueDay, askedDay, today = "2026-12-31") => rfqRequestNote({ language: "en-US", rfqNumber: "RFQ-1", lines, dueDay, askedDay, today, formatDay: (day) => `<${day}>` });
  // Two days ahead it is still the invitation; the day before, on the day and after, the reminder.
  assert.deepEqual(["2027-01-02", "2027-01-01", "2026-12-31", "2026-12-30"].map((due) => note(due, "2026-12-20").kind), ["invitation", "reminder", "reminder", "reminder"]);
  assert.match(note("2027-01-02", "2026-12-20").text, /by <2027-01-02>\./);
  assert.match(note("2026-12-31", "2026-12-20").text, /still waiting for your quote for RFQ-1, due by <2026-12-31>:/);
  assert.match(note("2026-12-30", "2026-12-20").text, /by <2026-12-30> and have not received it yet:/);
  // Asked today or never: an invitation, without the date once it has passed.
  for (const asked of ["2026-12-31", ""]) {
    assert.equal(note("2026-12-30", asked).kind, "invitation");
    assert.match(note("2026-12-30", asked).text, /payment terms\.\n/);
    assert.match(note("2026-12-31", asked).text, /by <2026-12-31>\./);
  }
  // No reply date, or the workspace's day not known yet.
  assert.equal(note("", "2026-12-20").kind, "invitation");
  assert.match(note("2026-12-30", "2026-12-20", "").text, /We would like your quote[\s\S]*by <2026-12-30>\./);
});

test("the request for a better price says what this supplier quoted, and its own earlier price when there is one", () => {
  const quoted = [
    { label: "16014 · Small chinese style scissor", quantity: "1,200", unit: "pcs", price: "£0.42", lastPrice: "£0.38" },
    { label: "21977", quantity: "", unit: "", price: "£1.10", lastPrice: "" },
  ];
  assert.equal(rfqBetterPriceText({ language: "en-US", supplierName: "Acme Ltd", rfqNumber: "RFQ-1", title: "Scissors", lines: quoted }), [
    "Hello Acme Ltd,",
    "",
    "Thank you for your quote for RFQ-1 (Scissors). Before we decide, could you do better on the price?",
    "- 16014 · Small chinese style scissor: 1,200 pcs, quoted at £0.42; our last order with you was at £0.38",
    "- 21977: quoted at £1.10",
    "",
    "Please reply with your best unit price.",
    "",
    "Thank you.",
  ].join("\n"));
  const zh = rfqBetterPriceText({ language: "zh-CN", supplierName: "甲公司", rfqNumber: "RFQ-1", lines: quoted });
  assert.match(zh, /感谢您为询价单 RFQ-1 报价。在我们决定之前，请问价格能否再优惠一些？/);
  assert.match(zh, /：1,200 pcs，报价 £0\.42；上次向您采购的价格是 £0\.38\n- 21977：报价 £1\.10\n/);
});

// What an expired quote's supplier is asked.
import { rfqStillValidText } from "../../shared/rfq-supplier-messages.mjs";

test("an expired quote's note asks whether its own prices still stand, without what was last paid", () => {
  const lines = [{ label: "21977", quantity: "1,200", unit: "pcs", price: "£0.42", lastPrice: "£0.38" }];
  assert.equal(rfqStillValidText({ language: "en-US", supplierName: "Acme Ltd", rfqNumber: "RFQ-1", title: "Scissors", validUntil: "Dec 20, 2026", lines }), [
    "Hello Acme Ltd,",
    "",
    "Your quote for RFQ-1 (Scissors) was valid until Dec 20, 2026. Do these prices still stand?",
    "- 21977: 1,200 pcs, quoted at £0.42",
    "",
    "If they do, please reply with a new valid-until date. If not, please send your new unit price and delivery date.",
    "",
    "Thank you.",
  ].join("\n"));
  const zh = rfqStillValidText({ language: "zh-CN", supplierName: "甲公司", rfqNumber: "RFQ-1", validUntil: "2026年12月20日", lines });
  assert.match(zh, /^甲公司，您好：\n\n您为询价单 RFQ-1 的报价有效期到 2026年12月20日，已经过期。请问下面的价格现在还有效吗？\n- 21977：1,200 pcs，报价 £0\.42\n/);
  assert.doesNotMatch(zh, /0\.38/);
  // Our own purchase request's number is never in it, nor RFQ twice.
  const ours = rfqStillValidText({ language: "en-US", rfqNumber: "RFQ-202612-0001", title: "RFQ for PR-202611-0008", validUntil: "Dec 20, 2026", lines });
  assert.match(ours, /^Hello,\n\nYour quote for RFQ-202612-0001 was valid/);
});

test("the decline note thanks the supplier and names no other supplier or price", () => {
  const en = rfqDeclineText({ language: "en-US", supplierName: "Acme Ltd", rfqNumber: "RFQ-1", title: "Scissors" });
  assert.equal(en, "Hello Acme Ltd,\n\nThank you for your quote for RFQ-1 (Scissors). This time we chose another quote. We will keep your offer in mind for future orders.\n\nThank you.");
  const zh = rfqDeclineText({ language: "zh-CN", supplierName: "甲公司", rfqNumber: "RFQ-1" });
  assert.equal(zh, "甲公司，您好：\n\n感谢您为询价单 RFQ-1 报价。本次我们选择了其他报价，今后有需要时会再联系您。\n\n谢谢。");
});

test("a supplier never reads our purchase request's number, nor RFQ twice", () => {
  for (const write of [rfqInvitationText, rfqReminderText, rfqBetterPriceText, rfqDeclineText]) {
    const en = write({ language: "en-US", rfqNumber: "RFQ-202612-0001", title: "RFQ for PR-202611-0008" });
    assert.match(en, / RFQ-202612-0001[:.,]/);
    assert.doesNotMatch(en, /PR-|RFQ RFQ/);
    assert.doesNotMatch(write({ language: "zh-CN", rfqNumber: "RFQ-202612-0001", title: "PR-202611-0008 询价" }), /PR-/);
  }
  // A number without the prefix still says what it is.
  assert.match(rfqInvitationText({ language: "en-US", rfqNumber: "Q-7" }), /quote for RFQ Q-7:/);
});
