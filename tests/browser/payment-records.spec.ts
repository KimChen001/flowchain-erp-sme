import { expect, test, type Page } from "@playwright/test";
import { payButton } from "./invoice-page";

// Payments made or received outside FlowChain are recorded on the bill or the
// invoice they settle (docs/bills-invoices-and-accounting-handoff.md, step 2):
// a partial payment leaves the rest outstanding, the last one settles it, and
// a wrong record is voided with a reason. Nothing here moves money.
test.setTimeout(180_000);

async function signIn(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { data: { email, name: "Ignored", company: "Ignored" } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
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

// Opens the payment form, optionally changes the amount it offers (what is
// outstanding), reads what it would leave and records it: one step, no
// separate Preview (round 8b).
async function recordPayment(page: Page, { amount, reference, status }: { amount?: (offered: number) => string; reference: string; status: RegExp }) {
  await payButton(page).click();
  await expect(page.getByTestId("payment-preview")).toHaveCount(0);
  // Also straight after Cancel, the form offers what is outstanding.
  const field = page.getByTestId("payment-amount");
  await expect(field).not.toHaveValue("");
  if (amount) await field.fill(amount(Number(await field.inputValue())));
  await page.getByTestId("payment-method").selectOption("check");
  await page.getByTestId("payment-reference").fill(reference);
  await expect(page.getByTestId("payment-preview-result")).toContainText(status);
  await page.getByTestId("payment-confirm").click();
  await expect(page.getByTestId("payment-record-panel")).toHaveCount(0);
}

test("a bill to pay is paid in two parts and a wrong payment is voided", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/procurement/bills/new?po=finance-browser-po");
  await expect(page.getByTestId("supplier-invoice-receipt")).toHaveValue("finance-browser-grn");
  await page.getByTestId("supplier-invoice-number").fill("UI-PAY-BILL");
  // Due in a month: not paid, and not overdue.
  await page.getByTestId("supplier-invoice-due").fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10));
  await expect(page.getByTestId("supplier-invoice-create")).toBeEnabled();
  await page.getByTestId("supplier-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/[0-9a-f-]{36}$/);
  await run(page, "invoice-submit");
  await run(page, "invoice-match");
  await run(page, "invoice-approve");

  const payable = page.getByTestId("supplier-invoice-payable");
  // Nothing paid yet: the payable's number and what is owed, on one line.
  await expect(payable.getByTestId("payment-totals")).toHaveText(/^AP-UI-PAY-BILL · (Outstanding|未结) \S+$/);
  // One state, said once: "To pay" at the top of the invoice, not on its payable again.
  await expect(page.getByTestId("supplier-invoice-status")).toContainText(/To pay|待付款/);
  await expect(page.getByTestId("supplier-invoice-status")).not.toContainText(/Approved|已批准/);
  await expect(payable.getByTestId("supplier-invoice-payable-status")).toHaveCount(0);
  // With nothing left to do on the invoice itself, its step is the payment:
  // the button at the top opens the same form below.
  await expect(page.getByTestId("supplier-invoice-pay")).toHaveText(/^(Record payment|登记付款)$/);
  await page.getByTestId("supplier-invoice-pay").click();
  await expect(payable.getByTestId("payment-record-panel")).toBeVisible();
  await payable.getByTestId("payment-record-panel").getByRole("button", { name: /^(Cancel|取消)$/ }).click();
  // The form follows the form standard: required marks, the amount as the
  // currency writes it, a bank transfer by default, and Confirm that checks
  // the fields itself, with the message under the field.
  await payButton(page).click();
  await expect(page.getByTestId("payment-amount")).toHaveValue(/^\d+\.\d{2}$/);
  await expect(page.getByTestId("payment-amount")).toHaveAttribute("aria-required", "true");
  // A bank transfer first; outside US dollars, no ACH.
  await expect(page.getByTestId("payment-method")).toHaveValue("wire");
  await expect(page.getByTestId("payment-method").locator("option").first()).toHaveAttribute("value", "wire");
  await expect(page.getByTestId("payment-method").locator('option[value="ach"]')).toHaveCount(0);
  await expect(page.getByTestId("payment-reference")).toHaveAttribute("placeholder", /^(Bank or payment reference|银行流水号或付款参考号)$/);
  await page.getByTestId("payment-amount").fill("");
  await expect(page.getByTestId("payment-confirm")).toBeEnabled();
  await page.getByTestId("payment-confirm").click();
  await expect(page.getByTestId("payment-amount")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("payment-record-panel")).toContainText(/Enter the amount\.|请输入金额。/);
  // Cancel · Record payment, on the right: Cancel closes the form.
  await page.getByTestId("payment-record-panel").getByRole("button", { name: /^(Cancel|取消)$/ }).click();
  await recordPayment(page, { amount: (offered) => (offered / 2).toFixed(2), reference: "CHK-1001", status: /Partly paid|部分付款/ });
  // The form closes and a toast says what was recorded.
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Payment of .+ recorded|已登记付款 / })).toBeVisible();
  await expect(payable.getByTestId("payment-row")).toHaveCount(1);
  await expect(page.getByTestId("supplier-invoice-status")).toContainText(/Partly paid|部分付款/);
  // The form offers what is still outstanding: paying it settles the bill.
  await recordPayment(page, { reference: "CHK-1002", status: /Paid|已结清/ });
  await expect(payable.getByTestId("payment-row")).toHaveCount(2);
  await expect(payButton(page)).toHaveCount(0);
  // Paid in full shows on the invoice too.
  await expect(page.getByTestId("supplier-invoice-status")).toContainText(/Paid|已结清/);

  // The second check bounced: void it, and the amount is owed again.
  const bounced = payable.getByTestId("payment-row").filter({ hasText: "CHK-1002" });
  const voidId = await bounced.locator('[data-testid^="payment-void-"]').first().getAttribute("data-testid");
  await run(page, String(voidId), "Check bounced");
  await expect(bounced).toContainText(/Voided|已作废/);
  await expect(bounced).toContainText("Check bounced");
  await expect(page.getByTestId("supplier-invoice-status")).toContainText(/Partly paid|部分付款/);
  await expect(payButton(page)).toBeVisible();

  // The supplier invoice list says where the payment stands, not "Approved",
  // and its Partly paid card lists it.
  await page.goto("/app/procurement/bills?status=partially_settled");
  const billRow = page.getByTestId("operational-finance-invoice-list").locator("tbody tr").filter({ hasText: "UI-PAY-BILL" });
  await expect(billRow).toContainText(/Partly paid|部分付款/);
  await expect(page.getByTestId("supplier-invoice-metrics")).toContainText(/Partly paid|部分付款/);

  // Bills to pay link back to their bill, which opens at its payment card
  // and links back to the payables.
  await page.goto("/app/finance/payables");
  await page.getByTestId("operational-finance-payable-list").getByRole("link", { name: "UI-PAY-BILL" }).click();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/[0-9a-f-]{36}\?returnTo=%2Fapp%2Ffinance%2Fpayables$/);
  await expect(page.getByTestId("supplier-invoice-payable")).toBeInViewport();
  await page.getByTestId("back-to-payables").click();
  await expect(page).toHaveURL(/\/app\/finance\/payables$/);
});

test("a customer payment settles the receivable of an issued invoice", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-USD");
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveValue("finance-browser-shipment-USD");
  // No number to type: the server assigns CI-YYYYMM-NNNN when the draft is saved.
  await page.getByTestId("customer-invoice-due").fill("2026-11-15");
  // Create draft checks the form, previews the invoice and creates it in one click.
  await page.getByTestId("customer-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}$/);
  const numberHeading = page.getByTestId("customer-invoice-detail").getByRole("heading", { name: /^CI-\d{6}-\d{4,}$/ });
  await expect(numberHeading).toBeVisible();
  const invoiceNumber = (await numberHeading.innerText()).trim();
  await run(page, "customer-invoice-submit");
  await run(page, "customer-invoice-approve");
  await run(page, "customer-invoice-issue");

  const receivable = page.getByTestId("customer-invoice-receivable");
  await expect(receivable).toContainText(`AR-${invoiceNumber}`);
  // Issued, nothing received and past due: the invoice reads Overdue and points to the payment.
  await expect(page.getByTestId("customer-invoice-status")).toHaveText(/^(Overdue|已逾期)$/);
  await expect(page.getByTestId("customer-invoice-pay")).toBeVisible();
  // Past due: the reminder to copy for the customer, gone once it is paid.
  const remind = page.getByTestId("customer-invoice-remind");
  await expect(remind).toHaveText(/^(Copy payment reminder|复制催款邮件)$/);
  await expect(remind).toHaveAttribute("data-note", new RegExp(`- ${invoiceNumber}[:：] ?\\S+[,，] ?(due Nov 15, 2026|到期日 2026年11月15日)`));
  if (process.env.PAY_SHOTS) for (const width of [728, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByTestId("customer-invoice-actions").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.PAY_SHOTS}/invoice-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await recordPayment(page, { reference: "WIRE-77", status: /Paid|已结清/ });
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Customer payment of .+ recorded|已登记收款 / })).toBeVisible();
  await expect(receivable.getByTestId("payment-row")).toHaveCount(1);
  await expect(page.getByTestId("customer-invoice-status")).toContainText(/Paid|已结清/);
  // Paid in full shows on the invoice itself, once, and in its history.
  await expect(page.getByTestId("customer-invoice-status")).toContainText(/Paid|已结清/);
  await expect(page.getByTestId("customer-invoice-status")).not.toContainText(/Issued|已开具/);
  await expect(page.getByTestId("customer-invoice-pay")).toHaveCount(0);
  await expect(page.getByTestId("customer-invoice-remind")).toHaveCount(0);
  await page.getByTestId("customer-invoice-history-toggle").click();
  await expect(page.getByTestId("customer-invoice-history-payment")).toContainText("WIRE-77");

  // The invoice list says Paid too, and its Paid filter lists it.
  await page.goto("/app/sales/invoices?status=settled");
  const invoiceRow = page.getByTestId("customer-invoice-row").filter({ hasText: invoiceNumber });
  await expect(invoiceRow).toContainText(/Paid|已结清/);

  await page.goto("/app/finance/receivables");
  const row = page.getByTestId("receivables-workbench").getByRole("row").filter({ hasText: invoiceNumber });
  await expect(row).toContainText(/Paid|已结清/);
  await row.getByRole("link", { name: invoiceNumber, exact: true }).click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}$/);
});
