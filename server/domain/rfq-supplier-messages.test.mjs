import assert from "node:assert/strict";
import test from "node:test";
import { rfqDeclineText, rfqInvitationText } from "../../shared/rfq-supplier-messages.mjs";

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

test("the decline note thanks the supplier and names no other supplier or price", () => {
  const en = rfqDeclineText({ language: "en-US", supplierName: "Acme Ltd", rfqNumber: "RFQ-1", title: "Scissors" });
  assert.equal(en, "Hello Acme Ltd,\n\nThank you for your quote for RFQ-1 (Scissors). This time we chose another quote. We will keep your offer in mind for future orders.\n\nThank you.");
  const zh = rfqDeclineText({ language: "zh-CN", supplierName: "甲公司", rfqNumber: "RFQ-1" });
  assert.equal(zh, "甲公司，您好：\n\n感谢您为询价单 RFQ-1 报价。本次我们选择了其他报价，今后有需要时会再联系您。\n\n谢谢。");
});

test("a supplier never reads our purchase request's number, nor RFQ twice", () => {
  for (const write of [rfqInvitationText, rfqDeclineText]) {
    const en = write({ language: "en-US", rfqNumber: "RFQ-202612-0001", title: "RFQ for PR-202611-0008" });
    assert.match(en, / RFQ-202612-0001[:.]/);
    assert.doesNotMatch(en, /PR-|RFQ RFQ/);
    assert.doesNotMatch(write({ language: "zh-CN", rfqNumber: "RFQ-202612-0001", title: "PR-202611-0008 询价" }), /PR-/);
  }
  // A number without the prefix still says what it is.
  assert.match(rfqInvitationText({ language: "en-US", rfqNumber: "Q-7" }), /quote for RFQ Q-7:/);
});
