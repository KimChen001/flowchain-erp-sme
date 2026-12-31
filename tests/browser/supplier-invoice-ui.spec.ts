import { expect, test, type Page } from "@playwright/test";
import { invoiceMenuAction } from "./invoice-page";

// A finance user takes a posted receipt through the supplier invoice screens:
// enter the invoice, submit, match, approve, hold the payable; an
// overcharge whose variance is rejected is cancelled instead of approved; and a
// bill that repeats another bill's number is approved only after its duplicate
// flag is dismissed with a reason.
test.setTimeout(150_000);

async function signIn(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { data: { email, name: "Ignored", company: "Ignored" } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
}

async function enterInvoice(page: Page, number: string, quantity: string, unitPrice?: string) {
  await page.goto("/app/procurement/bills");
  await page.getByTestId("supplier-invoice-new").click();
  await expect(page.getByTestId("new-supplier-invoice")).toBeVisible();
  await page.getByTestId("supplier-invoice-supplier").selectOption({ index: 1 });
  await page.getByTestId("supplier-invoice-receipt").selectOption({ index: 1 });
  await page.getByTestId("supplier-invoice-number").fill(number);
  await page.getByTestId("supplier-invoice-due").fill("2026-11-01");
  const line = page.getByTestId("supplier-invoice-line").first();
  await line.locator("input").nth(0).fill(quantity);
  if (unitPrice) await line.locator("input").nth(1).fill(unitPrice);
  await expect(page.getByTestId("supplier-invoice-create")).toBeEnabled();
  await page.getByTestId("supplier-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("supplier-invoice-detail")).toContainText(number);
}

async function run(page: Page, id: string, reason?: string) {
  // A status-only step runs on one click (D4); the step is done when its button goes.
  if ((await page.getByTestId(id).getAttribute("data-one-step")) === "true") {
    await page.getByTestId(id).click();
    await expect(page.getByTestId(id)).toHaveCount(0);
    return;
  }
  await page.getByTestId(id).click();
  if (reason) await page.getByTestId(`${id}-reason`).fill(reason);
  await page.getByTestId(`${id}-preview`).click();
  await expect(page.getByTestId(`${id}-confirm`)).toBeEnabled();
  await page.getByTestId(`${id}-confirm`).click();
  await expect(page.getByTestId(`${id}-panel`)).toHaveCount(0);
}

test("a supplier invoice goes from receipt to an approved, held payable on screen", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await enterInvoice(page, "UI-INV-001", "2");
  await run(page, "invoice-submit");
  await run(page, "invoice-match");
  await expect(page.getByTestId("supplier-invoice-match")).toBeVisible();
  await run(page, "invoice-approve");
  const payable = page.getByTestId("supplier-invoice-payable");
  await expect(payable).toContainText("AP-UI-INV-001");
  // A hold is asked for in a dialog; its reason can be left out.
  await page.getByTestId("payable-hold").click();
  const hold = page.getByTestId("payable-hold-dialog");
  await expect(hold).toContainText("UI-INV-001");
  await expect(hold.getByTestId("payable-hold-dialog-confirm")).not.toHaveAttribute("aria-disabled", "true");
  await hold.getByTestId("payable-hold-dialog-field").fill("Waiting for a credit note");
  await hold.getByTestId("payable-hold-dialog-confirm").click();
  await expect(page.getByTestId("payable-release")).toBeVisible();
  await expect(page.getByTestId("supplier-invoice-pay")).toHaveCount(0);
  await page.getByTestId("payable-release").click();
  await page.getByTestId("payable-release-dialog-confirm").click();
  await expect(page.getByTestId("supplier-invoice-pay")).toBeVisible();
  // No step offers anything once the invoice is approved.
  await expect(page.getByTestId("invoice-cancel")).toHaveCount(0);
});

test("a rejected overcharge is not offered for approval and can be cancelled", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await enterInvoice(page, "UI-INV-002", "3", "12");
  await run(page, "invoice-submit");
  await run(page, "invoice-match");
  const exception = page.getByTestId("match-exception").first();
  await expect(exception).toBeVisible();
  const reject = exception.locator('[data-testid^="exception-reject-"]').first();
  const rejectId = await reject.getAttribute("data-testid");
  await run(page, String(rejectId), "Price above the PO");
  await expect(page.getByTestId("invoice-approve")).toHaveCount(0);
  // Cancelling asks why in a dialog (design audit U-17).
  await invoiceMenuAction(page, "invoice-cancel");
  const cancel = page.getByTestId("invoice-cancel-dialog");
  await expect(cancel).toContainText("UI-INV-002");
  await cancel.getByTestId("invoice-cancel-dialog-field").fill("Supplier billed above the PO price");
  await cancel.getByTestId("invoice-cancel-dialog-confirm").click();
  await expect(page.getByTestId("supplier-invoice-actions")).not.toContainText(/Cancel invoice|取消发票/);
  await expect(page.getByTestId("supplier-invoice-detail")).toContainText(/Cancelled|已取消/);
});

// An approval made by mistake is taken back while nothing has followed it (order
// changes and reverse flows design, decision RV4): the invoice goes back to its
// match, to be approved again, on the same bill to pay, or cancelled.
test("an approval is reversed with a reason, then given again or the invoice cancelled", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await enterInvoice(page, "UI-INV-UNDO", "1");
  await run(page, "invoice-submit");
  await run(page, "invoice-match");
  await run(page, "invoice-approve");
  const payable = page.getByTestId("supplier-invoice-payable");
  await expect(payable).toContainText("AP-UI-INV-UNDO");
  const status = page.getByTestId("supplier-invoice-status");
  await expect(status).toContainText(/Overdue|已逾期/);

  const shot = async (name: string) => {
    if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/${name}.png`, fullPage: true });
  };
  await shot("supplier-approved");
  const reverse = async (reason: string) => {
    await invoiceMenuAction(page, "invoice-reverse-approval");
    const dialog = page.getByTestId("invoice-reverse-approval-dialog");
    await expect(dialog).toContainText("UI-INV-UNDO");
    await expect(dialog.getByTestId("invoice-reverse-approval-dialog-confirm")).toHaveAttribute("aria-disabled", "true");
    await dialog.getByTestId("invoice-reverse-approval-dialog-field").fill(reason);
    await shot("supplier-reverse-dialog");
    await dialog.getByTestId("invoice-reverse-approval-dialog-confirm").click();
    await expect(page.getByTestId("invoice-reverse-approval")).toHaveCount(0);
  };
  await reverse("Approved the wrong invoice");
  await expect(status).toContainText(/Matched|已匹配/);
  await expect(page.getByTestId("supplier-invoice-payable-cancelled")).toContainText("Approved the wrong invoice");
  await shot("supplier-reversed");
  await expect(page.getByTestId("payable-hold")).toHaveCount(0);

  await run(page, "invoice-approve");
  await expect(status).toContainText(/Overdue|已逾期/);
  await expect(payable).toContainText("AP-UI-INV-UNDO");
  await expect(page.getByTestId("supplier-invoice-payable-cancelled")).toHaveCount(0);

  await reverse("Sent to us twice");
  await invoiceMenuAction(page, "invoice-cancel");
  const cancel = page.getByTestId("invoice-cancel-dialog");
  await cancel.getByTestId("invoice-cancel-dialog-field").fill("Sent to us twice");
  await cancel.getByTestId("invoice-cancel-dialog-confirm").click();
  await expect(status).toContainText(/Cancelled|已取消/);
  await expect(page.getByTestId("invoice-approve")).toHaveCount(0);
});

// A price difference is one difference: the match does not raise it again as
// an amount difference (design audit B2, L2-03).
test("a price difference is one difference, approved with one note", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/procurement/bills");
  await page.getByTestId("supplier-invoice-new").click();
  await page.getByTestId("supplier-invoice-supplier").selectOption({ index: 1 });
  await page.getByTestId("supplier-invoice-receipt").selectOption({ index: 1 });
  await page.getByTestId("supplier-invoice-number").fill("UI-INV-PRICE");
  await page.getByTestId("supplier-invoice-due").fill("2026-11-01");
  const line = page.getByTestId("supplier-invoice-line").first();
  await line.locator("input").nth(0).fill("2");
  await line.locator("input").nth(1).fill("12");
  // A hint, not a refusal: the price is above the order's.
  await expect(line.getByTestId("supplier-invoice-price-above")).toContainText(/above the PO price|比采购单价高/);
  await page.getByTestId("supplier-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/[0-9a-f-]{36}$/);
  // The header says when the invoice was issued and is due; the total shows the currency.
  await expect(page.getByTestId("supplier-invoice-due-date")).not.toHaveText("—");
  await expect(page.getByTestId("supplier-invoice-total-fact")).toContainText(/[$£€¥]/);
  await run(page, "invoice-submit");
  await run(page, "invoice-match");
  const match = page.getByTestId("supplier-invoice-match");
  const price = match.locator('[data-testid="match-exception"][data-type="price"]');
  const amount = match.locator('[data-testid="match-exception"][data-type="amount"]');
  await expect(price).toContainText(/Price difference|价格差异/);
  await expect(amount).toHaveCount(0);
  // The line it is on says what was expected, under the invoiced price.
  await expect(page.getByTestId("invoice-line-expected-price")).toHaveCount(1);
  await expect(page.getByTestId("invoice-line-expected-price")).toContainText(/^(Expected|应为) /);
  // What is left to do stands above the lines.
  const above = async () => (await match.boundingBox())!.y < (await page.getByTestId("supplier-invoice-lines-table").boundingBox())!.y;
  expect(await above()).toBe(true);
  await expect(match.getByTestId("supplier-invoice-match-summary")).toContainText(/1 line difference to review|1 处行差异待复核/);
  const approve = price.locator('[data-testid^="exception-approve-"]').first();
  const approveId = String(await approve.getAttribute("data-testid"));
  await approve.click();
  // Confirm works before Preview; an empty note is named under its field.
  await expect(page.getByTestId(`${approveId}-confirm`)).toBeEnabled();
  await page.getByTestId(`${approveId}-confirm`).click();
  await expect(page.getByTestId(`${approveId}-reason`)).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId(`${approveId}-reason-error`)).toContainText(/Enter why you accept this difference\.|请填写处理说明。/);
  await page.getByTestId(`${approveId}-reason`).fill("Supplier raised the price; buyer agreed");
  await page.getByTestId(`${approveId}-confirm`).click();
  await expect(page.getByTestId(`${approveId}-panel`)).toHaveCount(0);
  // It is approved with the note, and the match is no longer an exception.
  await expect(match.locator('[data-testid^="exception-approve-"]')).toHaveCount(0);
  await expect(price).toContainText("Supplier raised the price; buyer agreed");
  await expect(match).toContainText(/Variance approved|差异已批准/);
  // The header no longer reads "Exception", and a toast leads back up to Approve.
  await expect(page.getByTestId("supplier-invoice-ready-to-approve")).toHaveText(/Variance approved, ready to approve|差异已批准，待批准/);
  await expect(page.getByTestId("supplier-invoice-status")).not.toContainText(/^(Exception|异常)$/);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: /Differences approved\. Next: approve the invoice|差异已批准，下一步：批准发票/ });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: /Go to Approve|前往批准/ }).click();
  await expect(page.getByTestId("invoice-approve")).toBeFocused();
  await run(page, "invoice-approve");
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Approved UI-INV-PRICE|已批准 UI-INV-PRICE/ })).toBeVisible();
  await expect(page.getByTestId("supplier-invoice-payable")).toBeVisible();
  // Settled, the differences are a record below the lines.
  expect(await above()).toBe(false);
  // Due 2026-11-01 and not paid: overdue, as the list calls it, and how late.
  await expect(page.getByTestId("supplier-invoice-status")).toContainText(/Overdue|已逾期/);
  await expect(page.getByTestId("supplier-invoice-days-late")).toHaveText(/^([\d,]+ days late|逾期 [\d,]+ 天)$/);
  await expect(page.getByTestId("supplier-invoice-payable-status")).toHaveCount(0);
  await expect(page.getByTestId("supplier-invoice-pay")).toBeVisible();
});

test("a second bill numbered as a format variant is flagged, dismissed with a reason, then approved", async ({ page }) => {
  await signIn(page, "manager@example.com");
  // The supplier sends invoice 7 twice, written differently.
  await enterInvoice(page, "UI-DUP-007", "1");
  const original = page.url().split("/").at(-1);
  await enterInvoice(page, "ui dup 7", "1");
  const checks = page.getByTestId("supplier-invoice-duplicates");
  await expect(checks).toContainText(/Likely duplicate: same invoice number|疑似重复：.*发票号相同/);
  await expect(checks).toContainText("ui dup 7");
  await expect(checks).toContainText("UI-DUP-007");
  await expect(checks.getByRole("link", { name: "UI-DUP-007" })).toHaveAttribute("href", `/app/procurement/bills/${original}`);
  await run(page, "invoice-submit");
  await run(page, "invoice-match");

  // Approval asks for the review first.
  await page.getByTestId("invoice-approve").click();
  await page.getByTestId("invoice-approve-preview").click();
  await expect(page.getByTestId("invoice-approve-panel")).toContainText(/Dismiss each open duplicate flag with a reason|批准前请逐条填写原因排除重复标记/);
  await expect(page.getByTestId("invoice-approve-confirm")).toBeDisabled();
  // The flag is listed at the approval step with the other bill.
  await expect(page.getByTestId("invoice-approve-duplicate")).toHaveAttribute("data-kind", "likely");
  await expect(page.getByTestId("invoice-approve-duplicates").getByRole("link", { name: "UI-DUP-007" })).toHaveAttribute("href", `/app/procurement/bills/${original}`);
  await page.getByTestId("invoice-approve-panel").getByRole("button", { name: /^(Close|关闭)$/ }).click();

  // A reason is required; the dismissal shows who and why.
  await page.getByTestId("duplicate-dismiss-likely").click();
  await page.getByTestId("duplicate-dismiss-likely-preview").click();
  await expect(page.getByTestId("duplicate-dismiss-likely-panel")).toContainText(/Enter why this supplier invoice is not a duplicate|请填写不是重复的原因/);
  await page.getByTestId("duplicate-dismiss-likely-reason").fill("The draft UI-DUP-007 was entered by mistake");
  await page.getByTestId("duplicate-dismiss-likely-preview").click();
  await expect(page.getByTestId("duplicate-dismiss-likely-confirm")).toBeEnabled();
  await page.getByTestId("duplicate-dismiss-likely-confirm").click();
  await expect(page.getByTestId("duplicate-dismissal")).toContainText("The draft UI-DUP-007 was entered by mistake");
  await expect(page.getByTestId("duplicate-flag")).toHaveAttribute("data-status", "dismissed");

  await run(page, "invoice-approve");
  await expect(page.getByTestId("supplier-invoice-payable")).toBeVisible();
});

// The assistant's invoice card (offer_record_actions on a supplier invoice):
// the answer is stubbed, the card reads and changes the real invoice with the
// user's own clicks.
test("a held invoice is reviewed and approved from its card in the chat", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await enterInvoice(page, "UI-INV-CHAT", "2", "12");
  const id = String(new URL(page.url()).pathname.split("/").at(-1));
  await run(page, "invoice-submit");
  await run(page, "invoice-match");

  const invoiceRef = { type: "supplier_invoice", id, label: "UI-INV-CHAT" };
  const parts = [
    { type: "text_delta", partId: "p1", text: "The price on UI-INV-CHAT is above the order's. You can review it in the card below." },
    { type: "ui", partId: "p2", component: "invoice_actions", schemaVersion: 1, props: { ref: invoiceRef, steps: ["review"] }, refs: [invoiceRef] },
    { type: "answer", status: 200, body: { answerSource: "assistant_v2", language: "en-US", conclusion: { title: "", summary: "" }, parts: [{ id: "p1", type: "text" }, { id: "p2", type: "ui", component: "invoice_actions" }] } },
  ];
  const stream = [{ type: "start", threadId: "thr_card", messageId: "msg_card", model: "stub", language: "en-US" }, ...parts].map((event, seq) => JSON.stringify({ v: 2, seq, ...event })).join("\n");
  await page.route("**/api/ai-runtime/readiness", (route) => route.fulfill({ json: { assistantV2: true, setup: null } }));
  await page.route("**/api/ai-runtime/respond", (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: `${stream}\n` }));
  await page.goto("/app/procurement/bills");
  await page.getByTestId("ai-assistant-toggle").click();
  await page.getByTestId("ai-assistant-input").fill("Why is UI-INV-CHAT held?");
  await page.getByTestId("ai-assistant-send").click();

  const card = page.getByTestId("ai-v2-invoice-actions");
  await expect(card.getByTestId("supplier-invoice-match-summary")).toContainText(/1 line difference to review|1 处行差异待复核/);
  await expect(card.getByTestId("ai-v2-invoice-approve")).toHaveCount(0);
  // The card fits the panel: nothing in it scrolls sideways.
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  if (process.env.INVOICE_CARD_SHOTS) await page.screenshot({ path: `${process.env.INVOICE_CARD_SHOTS}/card-1.png` });
  const approve = String(await card.locator('[data-testid^="exception-approve-"]').first().getAttribute("data-testid"));
  await card.getByTestId(approve).click();
  if (process.env.INVOICE_CARD_SHOTS) await page.screenshot({ path: `${process.env.INVOICE_CARD_SHOTS}/card-2.png` });
  await card.getByTestId(`${approve}-reason`).fill("Buyer agreed the new price");
  await card.getByTestId(`${approve}-confirm`).click();

  // The difference is approved with the note; approving the invoice asks once more.
  await expect(card).toContainText("Buyer agreed the new price");
  await expect(card).toContainText(/Variance approved, ready to approve|差异已批准，待批准/);
  // UI-INV-PRICE above has the same amount and day: the flag that approval
  // waits for is dismissed in the card too.
  const duplicate = card.getByTestId("duplicate-flag");
  await expect(duplicate).toContainText("UI-INV-PRICE");
  if (process.env.INVOICE_CARD_SHOTS) await page.screenshot({ path: `${process.env.INVOICE_CARD_SHOTS}/card-3.png` });
  await duplicate.getByTestId("duplicate-dismiss-possible").click();
  await duplicate.getByTestId("duplicate-dismiss-possible-reason").fill("A second delivery at the same price");
  await duplicate.getByTestId("duplicate-dismiss-possible-confirm").click();
  await expect(duplicate).toHaveCount(0);
  await card.getByTestId("ai-v2-invoice-approve").click();
  await card.getByTestId("ai-v2-invoice-approve-confirm").click();
  await expect(card).toContainText(/No step left for you here|这里没有需要您处理的步骤了/);
  if (process.env.INVOICE_CARD_SHOTS) await page.screenshot({ path: `${process.env.INVOICE_CARD_SHOTS}/card-4.png` });

  // The invoice itself is approved, with its payable.
  await page.goto(`/app/procurement/bills/${id}`);
  await expect(page.getByTestId("supplier-invoice-payable")).toContainText("AP-UI-INV-CHAT");
});
