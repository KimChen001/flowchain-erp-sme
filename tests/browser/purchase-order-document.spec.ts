import { expect, test, type Page } from "@playwright/test";
import { PDFParse } from "pdf-parse";

// The PO document on the walkthrough scenario: LOCAL-DEMO-PO-021 is an
// approved Acme order of 25 × TST-002 at 100.00 USD for the seeded walkthrough warehouse,
// with no supplier SKU and no approval step recorded; LOCAL-DEMO-PO-024 is
// still pending approval. The document is printed or saved as PDF by a
// person, who sends it; FlowChain sends nothing. Printing shows the document
// alone, and switching the document to Chinese changes its labels but not
// one number or date.

async function signIn(page: Page) {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "PO document", company: "FlowChain" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route("**/api/me/localization", (route) => route.fulfill({
    json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" },
  }));
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
}

// The walkthrough warehouse as seeded: LOCAL-DEMO-WH-001 = { code: "TEST-WH", name: "Test Warehouse" }.
const SHIP_TO = { code: "TEST-WH", name: "Test Warehouse" }; // LOCAL-DEMO-WH-001

const figures = async (page: Page) => ({
  quantity: await page.getByTestId("po-document-line-quantity").first().innerText(),
  unitPrice: await page.getByTestId("po-document-line-unit-price").first().innerText(),
  amount: await page.getByTestId("po-document-line-amount").first().innerText(),
  total: await page.getByTestId("po-document-total").first().innerText(),
  expected: await page.getByTestId("po-document-expected-date").innerText(),
  sku: await page.getByTestId("po-document-line-sku").first().innerText(),
  supplierSku: await page.getByTestId("po-document-line-supplier-sku").first().innerText(),
  number: await page.getByTestId("po-document-number").innerText(),
  currency: await page.getByTestId("po-document-currency").innerText(),
});

test("an approved PO opens as a document to print or save, which prints alone and keeps its figures in Chinese", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-021");
  await page.getByTestId("po-open-document").click();
  await expect(page).toHaveURL(/\/app\/procurement\/orders\/LOCAL-DEMO-PO-021\/document$/);
  // The way back is this PO, never the /orders/:id pattern.
  await expect(page.locator('main a[href="/app/procurement/orders/LOCAL-DEMO-PO-021"]').first()).toBeVisible();
  await expect(page.locator('main a[href*=":id"]')).toHaveCount(0);

  const sheet = page.getByTestId("business-document-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId("po-document-title")).toHaveText("Purchase Order");
  await expect(page.getByTestId("po-document-supplier")).toContainText("Supplier");
  await expect(page.getByTestId("business-document-send-note")).toContainText("FlowChain does not send this document.");
  await expect(page.getByTestId("business-document-print")).toBeEnabled();
  await expect(page.getByTestId("business-document-blocked")).toHaveCount(0);

  const english = await figures(page);
  expect(english).toMatchObject({ quantity: "25", unitPrice: "100.00", amount: "2,500.00", total: "2,500.00", currency: "USD", number: "LOCAL-DEMO-PO-021", sku: "TST-002" });
  // Ship to is the warehouse's code and name; it has no address.
  await expect(page.getByTestId("po-document-ship-to")).toContainText(SHIP_TO.name);
  await expect(page.getByTestId("po-document-ship-to")).toContainText(SHIP_TO.code);
  // A value the PO does not record prints "—", never a guess.
  expect(english.supplierSku).toBe("—");
  // Not issued yet, and no approval step recorded: neither date is printed.
  await expect(page.getByTestId("po-document-issue-date")).toHaveCount(0);
  await expect(page.getByTestId("po-document-approved-on")).toHaveCount(0);
  await expect(page.getByTestId("business-document-language-hint")).toContainText("For this print only");
  await expect(page.getByTestId("po-document-totals")).toContainText("Total (USD)");

  // Printing shows the document alone: no navigation, header, toolbar or assistant.
  await page.emulateMedia({ media: "print" });
  await expect(sheet).toBeVisible();
  await expect(page.locator("aside").first()).toBeHidden();
  await expect(page.locator("header").first()).toBeHidden();
  await expect(page.getByTestId("business-document-toolbar")).toBeHidden();
  await expect(page.getByTestId("ai-assistant-root")).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await expect(page.getByTestId("business-document-toolbar")).toBeVisible();

  // The document language changes the labels, never the PO number, a SKU, a
  // number, a date or the currency.
  await page.getByTestId("business-document-language").selectOption("zh-CN");
  await expect(page.getByTestId("po-document-title")).toHaveText("采购订单");
  await expect(page.getByTestId("po-document-totals")).toContainText("合计（USD）");
  expect(await figures(page)).toEqual(english);
  await expect(page.getByTestId("po-document-ship-to")).toContainText(SHIP_TO.name);
  // The interface stays in English.
  await expect(page.getByTestId("business-document-print")).toHaveText("Print or save as PDF");
});

// A long PO prints on as many pages as it needs, every line once, each page
// numbered at its foot from the browser's counters in the document language
// (design audit L11-17, as the receive sheet).
test("a 60-line PO prints across pages, each page numbered in the document language", async ({ page }) => {
  await signIn(page);
  const sku = (n: number) => `PO-PRINT-${String(n).padStart(2, "0")}`;
  await page.route("**/api/procurement/orders/LOCAL-DEMO-PO-021/document", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const line = body.document.lines[0];
    body.document.lines = Array.from({ length: 60 }, (_, index) => ({ ...line, lineNo: index + 1, sku: sku(index + 1) }));
    await route.fulfill({ response, json: body });
  });
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-021/document");
  await expect(page.getByTestId("po-document-line-60")).toBeVisible();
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

test("a PO pending approval cannot be printed and says why", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-024/document");
  await expect(page.getByTestId("business-document-blocked")).toHaveText("Only approved purchase orders can be printed for sending.");
  await expect(page.getByTestId("business-document-print")).toBeDisabled();
  // Printed anyway from the browser, only the notice prints.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("business-document-sheet")).toBeHidden();
  await expect(page.getByTestId("business-document-blocked")).toBeVisible();
});

test("a PO is copied to a new request with its item, quantity and supplier, and nothing is saved", async ({ page }) => {
  await signIn(page);
  const writes: string[] = [];
  page.on("request", (sent) => { if (sent.method() !== "GET" && sent.url().includes("/api/procurement/")) writes.push(sent.url()); });
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-021");
  await page.getByTestId("po-more").locator("summary").click();
  await page.getByTestId("po-copy").click();
  await expect(page).toHaveURL(/\/app\/procurement\/requests\?origin=earlier_document/);
  await expect(page.getByTestId("prefill-banner")).toHaveAttribute("data-prefill-origin", "earlier_document");
  await expect(page.locator("main")).toContainText("Same supplier as before");
  // The order was for 25; the supplier's minimum of today is 50, and the form says so.
  await expect(page.getByRole("spinbutton", { name: "Quantity" })).toHaveValue("50");
  await expect(page.locator("main")).toContainText("Raised to the minimum order quantity");
  expect(writes).toEqual([]);
});

test("a PO that does not exist shows the page's own notice inside the app", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/orders/NO-SUCH-PO/document");
  await expect(page.getByTestId("app-main")).toBeVisible();
  await expect(page.getByTestId("po-document-unavailable")).toHaveText("This purchase order was not found in this workspace.");
  await expect(page.getByTestId("not-found-recovery")).toHaveCount(0);
});
