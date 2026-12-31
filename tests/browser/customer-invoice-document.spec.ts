import { expect, test, type Page } from "@playwright/test";
import { PDFParse } from "pdf-parse";
import { invoiceMenuAction } from "./invoice-page";

// The customer invoice document on the operational finance scenario: an
// invoice drafted from the posted USD shipment (10 x FIN-BROWSER at 12.50 USD,
// no tax) for "Finance Browser Customer USD", who has no customer master
// record. Approved, the document can be checked on screen but not printed;
// issued, it prints alone. A person sends it; FlowChain sends nothing.
// Switching the document to Chinese changes its labels, not one number or date.
test.setTimeout(180_000);

async function signIn(page: Page) {
  const response = await page.request.post("/api/auth/login", { data: { email: "manager@example.com", name: "Ignored", company: "Ignored" } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  // The scenario workspace is a Chinese one; this check reads the English interface.
  await page.route("**/api/me/localization", (route) => route.fulfill({
    json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" },
  }));
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
}

// A status-only action takes one click once it is marked one-step (#189);
// otherwise it opens the panel: preview, then confirm.
async function run(page: Page, id: string) {
  if ((await page.getByTestId(id).getAttribute("data-one-step")) === "true") {
    await page.getByTestId(id).click();
    await expect(page.getByTestId(id)).toHaveCount(0);
    return;
  }
  await page.getByTestId(id).click();
  await page.getByTestId(`${id}-preview`).click();
  await expect(page.getByTestId(`${id}-confirm`)).toBeEnabled();
  await page.getByTestId(`${id}-confirm`).click();
  await expect(page.getByTestId(`${id}-panel`)).toHaveCount(0);
}

const figures = async (page: Page) => ({
  number: await page.getByTestId("invoice-document-number").innerText(),
  date: await page.getByTestId("invoice-document-date").innerText(),
  due: await page.getByTestId("invoice-document-due-date").innerText(),
  currency: await page.getByTestId("invoice-document-currency").innerText(),
  sku: await page.getByTestId("invoice-document-line-sku").first().innerText(),
  quantity: await page.getByTestId("invoice-document-line-quantity").first().innerText(),
  unitPrice: await page.getByTestId("invoice-document-line-unit-price").first().innerText(),
  amount: await page.getByTestId("invoice-document-line-amount").first().innerText(),
  subtotal: await page.getByTestId("invoice-document-subtotal").innerText(),
  tax: await page.getByTestId("invoice-document-tax").innerText(),
  total: await page.getByTestId("invoice-document-total").innerText(),
  balance: await page.getByTestId("invoice-document-balance-due").innerText(),
});

test("an invoice is checked as a document when approved and printed alone once issued", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-USD");
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveValue("finance-browser-shipment-USD");
  // No number to type: the server assigns CI-YYYYMM-NNNN when the draft is saved.
  await page.getByTestId("customer-invoice-due").fill("2026-11-15");
  // Create draft checks the form, previews the invoice and creates it in one click.
  await page.getByTestId("customer-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}$/);
  const invoiceUrl = page.url();
  const numberHeading = page.getByTestId("customer-invoice-detail").getByRole("heading", { name: /^CI-\d{6}-\d{4,}$/ });
  await expect(numberHeading).toBeVisible();
  const invoiceNumber = (await numberHeading.innerText()).trim();
  // A draft has no document to open yet.
  await expect(page.getByTestId("customer-invoice-open-document")).toHaveCount(0);
  await run(page, "customer-invoice-submit");
  await run(page, "customer-invoice-approve");

  // Approved: the document opens to be checked, says not to send it, and cannot be printed.
  await invoiceMenuAction(page, "customer-invoice-open-document");
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}\/document$/);
  await expect(page.getByTestId("business-document-blocked")).toHaveText("Not issued — do not send.");
  await expect(page.getByTestId("business-document-print")).toBeDisabled();
  await expect(page.getByTestId("business-document-sheet")).toBeVisible();
  await expect(page.getByTestId("invoice-document-title")).toHaveText("Invoice");
  // Printed anyway from the browser, only the notice prints.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("business-document-sheet")).toBeHidden();
  await expect(page.getByTestId("business-document-blocked")).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  // Issued: the document is one to send.
  await page.goto(invoiceUrl);
  await run(page, "customer-invoice-issue");
  await invoiceMenuAction(page, "customer-invoice-open-document");
  await expect(page).toHaveURL(/\/document$/);
  const sheet = page.getByTestId("business-document-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId("business-document-blocked")).toHaveCount(0);
  await expect(page.getByTestId("business-document-print")).toBeEnabled();
  await expect(page.getByTestId("business-document-send-note")).toContainText("FlowChain does not send this document.");

  const english = await figures(page);
  expect(english).toMatchObject({ number: invoiceNumber, currency: "USD", sku: "FIN-BROWSER", quantity: "10", unitPrice: "12.50", amount: "125.00", subtotal: "125.00", tax: "0.00", total: "125.00", balance: "125.00" });
  // The due date entered is the day printed, whatever the time zone.
  expect(english.due).toBe("Nov 15, 2026");
  await expect(page.getByTestId("invoice-document-totals")).toContainText("Total (USD)");
  await expect(page.getByTestId("invoice-document-payment-summary")).toContainText("Balance due");
  // The customer has no master record: only the name on the invoice, no
  // contact lines and no payment terms, nothing filled in.
  await expect(page.getByTestId("invoice-document-bill-to")).toContainText("Finance Browser Customer USD");
  await expect(page.getByTestId("invoice-document-bill-to").locator("p")).toHaveCount(1);
  await expect(page.getByTestId("invoice-document-payment-terms")).toHaveCount(0);
  // Tax per line is off by default.
  await expect(page.getByTestId("invoice-document-line-tax")).toHaveCount(0);

  // Printing shows the document alone.
  await page.emulateMedia({ media: "print" });
  await expect(sheet).toBeVisible();
  await expect(page.locator("aside").first()).toBeHidden();
  await expect(page.getByTestId("business-document-toolbar")).toBeHidden();
  await page.emulateMedia({ media: "screen" });

  // The document language changes the labels, never a number, a date, the
  // invoice number, a SKU or the currency.
  await page.getByTestId("business-document-language").selectOption("zh-CN");
  await expect(page.getByTestId("invoice-document-title")).toHaveText("销售发票");
  await expect(page.getByTestId("invoice-document-totals")).toContainText("合计（USD）");
  await expect(page.getByTestId("invoice-document-payment-summary")).toContainText("应收余额");
  expect(await figures(page)).toEqual(english);
  // The interface stays in English.
  await expect(page.getByTestId("business-document-print")).toHaveText("Print or save as PDF");

  // On a phone the A4 sheet is scaled to the screen: nothing scrolls
  // sideways and the totals are in view across. Printing keeps its own size.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => Number(await page.locator(".business-document-stage").getAttribute("data-scale"))).toBeLessThan(0.5);
  const sheetBox = await sheet.boundingBox();
  expect(sheetBox && sheetBox.x >= 0 && sheetBox.x + sheetBox.width <= 390).toBe(true);
  const totalsBox = await page.getByTestId("invoice-document-totals").boundingBox();
  expect(totalsBox && totalsBox.x + totalsBox.width <= 390).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.locator(".business-document-stage").evaluate((stage) => stage.scrollWidth <= stage.clientWidth)).toBe(true);
  await page.emulateMedia({ media: "print" });
  expect(await sheet.evaluate((element) => getComputedStyle(element).zoom)).toBe("1");
  await page.emulateMedia({ media: "screen" });

  // A long invoice prints across pages, every line once, each page numbered
  // at its foot from the browser's counters in the document language (design
  // audit L11-17). The issued invoice is served with 60 lines.
  await page.setViewportSize({ width: 1280, height: 720 });
  const sku = (n: number) => `CI-PRINT-${String(n).padStart(2, "0")}`;
  await page.route("**/api/finance/customer-invoices/*/document", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const line = body.document.lines[0];
    body.document.lines = Array.from({ length: 60 }, (_, index) => ({ ...line, lineNo: index + 1, sku: sku(index + 1) }));
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await expect(page.getByTestId("invoice-document-line-60")).toBeVisible();
  // The PDF text may read 页 as the radical ⻚, so any non-digit stands for it.
  for (const [language, number] of [["en-US", (n: number, m: number) => new RegExp(`Page${n}of${m}(?!\\d)`)], ["zh-CN", (n: number, m: number) => new RegExp(`第${n}\\D/共${m}\\D`)]] as const) {
    await page.getByTestId("business-document-language").selectOption(language);
    await page.emulateMedia({ media: "print" });
    const parser = new PDFParse({ data: new Uint8Array(await page.pdf({ preferCSSPageSize: true })) });
    try {
      const { text, total } = await parser.getText();
      expect(total, language).toBeGreaterThan(1);
      // Compared without spaces: a narrow cell can wrap inside a SKU.
      const compact = text.replace(/\s+/g, "");
      for (let n = 1; n <= 60; n += 1) expect(compact.split(sku(n)).length - 1, sku(n)).toBe(1);
      expect(compact, language).toMatch(number(total, total));
      expect(compact, language).not.toMatch(number(1, 1));
    } finally {
      await parser.destroy();
    }
    await page.emulateMedia({ media: "screen" });
  }
});

test("an invoice that does not exist shows the page's own notice inside the app", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/sales/invoices/NO-SUCH-INVOICE/document");
  await expect(page.getByTestId("app-main")).toBeVisible();
  await expect(page.getByTestId("invoice-document-unavailable")).toHaveText("This invoice was not found in this workspace.");
  await expect(page.getByTestId("not-found-recovery")).toHaveCount(0);
});

// The assistant's invoice card (offer_record_actions on a customer invoice):
// the answer is stubbed, the card reads and changes the real invoice with the
// user's own clicks. It uses the CNY shipment; the test above bills the USD one.
test("a draft customer invoice is submitted, approved and issued from its card in the chat", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-CNY");
  await page.getByTestId("customer-invoice-due").fill("2026-11-15");
  await page.getByTestId("customer-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}$/);
  const id = String(new URL(page.url()).pathname.split("/").at(-1));
  const number = (await page.getByTestId("customer-invoice-detail").getByRole("heading", { name: /^CI-/ }).innerText()).trim();

  const invoiceRef = { type: "customer_invoice", id, label: number };
  const parts = [
    { type: "text_delta", partId: "p1", text: `You can submit ${number} in the card below.` },
    { type: "ui", partId: "p2", component: "invoice_actions", schemaVersion: 1, props: { ref: invoiceRef, steps: ["submit"] }, refs: [invoiceRef] },
    { type: "answer", status: 200, body: { answerSource: "assistant_v2", language: "en-US", conclusion: { title: "", summary: "" }, parts: [{ id: "p1", type: "text" }, { id: "p2", type: "ui", component: "invoice_actions" }] } },
  ];
  const stream = [{ type: "start", threadId: "thr_ci", messageId: "msg_ci", model: "stub", language: "en-US" }, ...parts].map((event, seq) => JSON.stringify({ v: 2, seq, ...event })).join("\n");
  await page.route("**/api/ai-runtime/readiness", (route) => route.fulfill({ json: { assistantV2: true, setup: null } }));
  await page.route("**/api/ai-runtime/respond", (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: `${stream}\n` }));
  await page.goto("/app/sales/invoices");
  await page.getByTestId("ai-assistant-toggle").click();
  await page.getByTestId("ai-assistant-input").fill(`Can ${number} go out?`);
  await page.getByTestId("ai-assistant-send").click();

  const card = page.getByTestId("ai-v2-invoice-actions");
  await expect(card.getByTestId("ai-v2-customer-invoice-line")).toHaveCount(1);
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  // One step at a time, each on its own click.
  await run(page, "ai-v2-customer-invoice-submit");
  await expect(card.getByTestId("ai-v2-customer-invoice-approve")).toBeVisible();
  await run(page, "ai-v2-customer-invoice-approve");
  await expect(card.getByTestId("ai-v2-customer-invoice-issue")).toBeVisible();
  if (process.env.CARD_SHOTS) await page.screenshot({ path: `${process.env.CARD_SHOTS}/ci-issue.png` });
  await run(page, "ai-v2-customer-invoice-issue");
  await expect(card).toContainText("Waiting for the customer's payment");

  // The invoice itself is issued, with its receivable.
  await page.goto(`/app/sales/invoices/${id}`);
  await expect(page.getByTestId("customer-invoice-receivable")).toContainText(`AR-${number}`);
});
