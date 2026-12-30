import { expect, test, type Page } from "@playwright/test";
import { invoiceMenuAction } from "./invoice-page";

// Bills start from a purchase order, before or after its goods arrive, and
// invoices from shipped goods (docs/bills-invoices-and-accounting-handoff.md):
// the entry forms open with the source document chosen. A bill recorded
// before the goods waits for its receipt, which is linked once posted; only
// then is it matched and approved. An invoice is submitted, approved and
// issued on screen until its receivable opens. The "Record bill" and "Create
// invoice" buttons on receipts, orders and shipments need the receiving and
// outbound read models, which this finance-only database does not serve.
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

async function run(page: Page, id: string) {
  // A status-only step runs on one click (D4); the step is done when its button goes.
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

test("a bill opened from its purchase order starts with the received goods", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/procurement/bills/new?po=finance-browser-po");
  await expect(page.getByTestId("supplier-invoice-supplier")).toHaveValue("finance-browser-supplier");
  await expect(page.getByTestId("supplier-invoice-receipt")).toHaveValue("finance-browser-grn");
  await expect(page.getByTestId("supplier-invoice-po")).toHaveValue("finance-browser-po");
  // The received quantity is offered; the server still checks what is left.
  // 2 of the 10 received went back on the seeded supplier return
  // RR-FIN-BROWSER-SUP with no credit memo yet, so 8 are offered: what
  // three-way matching expects (design audit L2-06).
  await expect(page.getByTestId("supplier-invoice-line").first().locator("input").first()).toHaveValue("8");
  await page.getByTestId("supplier-invoice-number").fill("UI-BILL-FROM-PO");
  await page.getByTestId("supplier-invoice-due").fill("2026-11-01");
  await expect(page.getByTestId("supplier-invoice-create")).toBeEnabled();
  await page.getByTestId("supplier-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("supplier-invoice-sources")).toContainText("finance-browser-po");
});

test("an unknown purchase order is explained, not billed", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/procurement/bills/new?po=NO-SUCH-PO");
  await expect(page.getByRole("alert").filter({ hasText: "NO-SUCH-PO" })).toBeVisible();
  // Save says what is missing, under its field, and stays on the form. The
  // seeded workspace reads Chinese; the messages are matched in either language.
  await page.getByTestId("supplier-invoice-create").click();
  await expect(page.getByTestId("supplier-invoice-po")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("supplier-invoice-errors")).toContainText(/Check the highlighted fields\.|请检查标出的字段。/);
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/new\?po=NO-SUCH-PO$/);
});

test("save names a missing field under it, and the server's limit under its line", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/procurement/bills/new?po=finance-browser-po");
  await expect(page.getByTestId("supplier-invoice-receipt")).toHaveValue("finance-browser-grn");
  await page.getByTestId("supplier-invoice-due").fill("");
  await page.getByTestId("supplier-invoice-create").click();
  const number = page.getByTestId("supplier-invoice-number");
  await expect(number).toHaveAttribute("aria-invalid", "true");
  await expect(number).toBeFocused();
  await expect(page.getByText(/^(Enter the supplier’s invoice number\.|请输入供应商的发票编号。)$/)).toBeVisible();
  await expect(page.getByText(/^(Enter the due date\.|请输入到期日。)$/)).toBeVisible();
  await number.fill("UI-BILL-TOO-MANY");
  await page.getByTestId("supplier-invoice-due").fill("2026-11-01");
  // Ten were received: eleven is refused by the server's plan, on that line.
  const line = page.getByTestId("supplier-invoice-line").first();
  await line.locator("input").first().fill("11");
  await page.getByTestId("supplier-invoice-create").click();
  await expect(line.locator("input").first()).toHaveAttribute("aria-invalid", "true");
  await expect(line).toContainText(/More than was received and not yet invoiced|超过已收、尚未开票的数量/);
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/new\?po=finance-browser-po$/);
});

test("a bill that arrives before the goods is recorded and waits for its receipt", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/procurement/bills/new?po=finance-browser-po-awaiting");
  await expect(page.getByTestId("supplier-invoice-po")).toHaveValue("finance-browser-po-awaiting");
  await expect(page.getByTestId("supplier-invoice-receipt")).toHaveValue("");
  await expect(page.getByTestId("supplier-invoice-before-receipt")).toBeVisible();
  // What was ordered and not yet billed is offered.
  await expect(page.getByTestId("supplier-invoice-line").first().locator("input").first()).toHaveValue("6");
  await page.getByTestId("supplier-invoice-number").fill("UI-BILL-EARLY");
  await page.getByTestId("supplier-invoice-due").fill("2026-11-01");
  await expect(page.getByTestId("supplier-invoice-create")).toBeEnabled();
  await page.getByTestId("supplier-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("supplier-invoice-awaiting-receipt")).toBeVisible();
  await expect(page.getByTestId("link-receipt-none")).toContainText("finance-browser-po-awaiting");
  await run(page, "invoice-submit");
  // Nothing to match against yet, so nothing to approve or pay.
  await expect(page.getByTestId("supplier-invoice-awaiting-receipt")).toBeVisible();
  await expect(page.getByTestId("invoice-match")).toHaveCount(0);
  await page.goto("/app/procurement/bills");
  await expect(page.getByRole("row").filter({ hasText: "UI-BILL-EARLY" }).getByTestId("bill-awaiting-receipt")).toBeVisible();
});

test("the form does not show under its own buttons, and Tab stops clear of them", async ({ page }) => {
  await signIn(page, "manager@example.com");
  for (const size of [{ width: 1280, height: 720 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(size);
    await page.goto("/app/procurement/bills/new?po=finance-browser-po-awaiting");
    const bar = page.locator(".form-action-bar");
    await expect(bar).toBeVisible();
    await expect(page.getByTestId("supplier-invoice-supplier")).toHaveValue("finance-browser-supplier");
    // While the bar is stuck, only the bar, its strip and the assistant's button are there.
    await expect.poll(() => bar.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const showing = new Set<string>();
      for (let y = box.top + 14; y < window.innerHeight - 6; y += 4) {
        for (let x = box.left + 14; x < box.right - 14; x += 20) {
          const top = document.elementFromPoint(x, y);
          if (top && !el.contains(top) && !top.closest("button.fixed")) showing.add(top.tagName);
        }
      }
      return [...showing];
    })).toEqual([]);
    // Every field reached with Tab can be seen.
    await page.getByTestId("supplier-invoice-supplier").focus();
    for (let step = 0; step < 24; step += 1) {
      await page.keyboard.press("Tab");
      const where = await bar.evaluate((el) => {
        const field = document.activeElement as HTMLElement;
        if (el.contains(field)) return "bar";
        return field.getBoundingClientRect().bottom <= el.getBoundingClientRect().top ? "clear" : `${field.tagName} under the bar`;
      });
      if (where === "bar") break;
      expect(where).toBe("clear");
    }
    await expect(bar.locator(":focus")).toHaveCount(1);
  }
});

test("the account menu opens over a list's column names", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.goto("/app/procurement/bills");
  const heading = page.locator("table[data-list-cards] thead th").first();
  await expect(heading).toBeVisible();
  await page.getByTestId("app-main").evaluate((el) => {
    el.scrollTo(0, document.querySelector("table[data-list-cards] thead th")!.getBoundingClientRect().top - 100);
  });
  await page.locator("header").getByRole("button", { name: "Finance Manager" }).click();
  const signOut = page.locator("header").getByRole("button", { name: /退出登录|Sign out|Log out/ });
  const [row, last] = [await heading.boundingBox(), await signOut.boundingBox()];
  // The menu's last entry does lie over the column names here.
  expect(last!.y + last!.height).toBeGreaterThan(row!.y);
  expect(await signOut.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + 20, box.bottom - 2));
  })).toBe(true);
});

test("a waiting bill is linked to its receipt, then matched and approved", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/procurement/bills/new?po=finance-browser-po");
  await expect(page.getByTestId("supplier-invoice-receipt")).toHaveValue("finance-browser-grn");
  // The supplier's bill came first: record it without the receipt.
  await page.getByTestId("supplier-invoice-receipt").selectOption("");
  await expect(page.getByTestId("supplier-invoice-before-receipt")).toBeVisible();
  await page.getByTestId("supplier-invoice-line").first().locator("input").first().fill("4");
  await page.getByTestId("supplier-invoice-number").fill("UI-BILL-LINK");
  await page.getByTestId("supplier-invoice-due").fill("2026-11-01");
  await expect(page.getByTestId("supplier-invoice-create")).toBeEnabled();
  await page.getByTestId("supplier-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/[0-9a-f-]{36}$/);
  await run(page, "invoice-submit");
  await expect(page.getByTestId("invoice-match")).toHaveCount(0);
  // The warehouse posted the receipt: link it.
  await page.getByTestId("link-receipt").click();
  await expect(page.getByTestId("link-receipt-select")).toHaveValue("finance-browser-grn");
  await page.getByTestId("link-receipt-preview").click();
  await expect(page.getByTestId("link-receipt-confirm")).toBeEnabled();
  await page.getByTestId("link-receipt-confirm").click();
  await expect(page.getByTestId("supplier-invoice-awaiting-receipt")).toHaveCount(0);
  // The receipt shows by its GRN number, not its stored id.
  await expect(page.getByTestId("supplier-invoice-sources")).toContainText("GRN-FIN-BROWSER");
  await expect(page.getByTestId("supplier-invoice-sources")).not.toContainText("finance-browser-grn");
  await run(page, "invoice-match");
  await expect(page.getByTestId("supplier-invoice-match")).toBeVisible();
  await run(page, "invoice-approve");
  await expect(page.getByTestId("supplier-invoice-payable")).toContainText("AP-UI-BILL-LINK");
});

test("an invoice opened from its shipment is submitted, approved and issued on screen", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-USD");
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveValue("finance-browser-shipment-USD");
  await expect(page.getByTestId("customer-invoice-line").first().locator("input").first()).toHaveValue("10");
  // No number to type: the server assigns CI-YYYYMM-NNNN when the draft is saved.
  await expect(page.getByTestId("customer-invoice-number-on-save")).toHaveText(/Invoice number: assigned when you save|发票编号：保存时自动生成/);
  await page.getByTestId("customer-invoice-due").fill("2026-11-15");
  // Create draft checks the form, previews the invoice and creates it in one click.
  await page.getByTestId("customer-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}$/);
  const detail = page.getByTestId("customer-invoice-detail");
  const numberHeading = detail.getByRole("heading", { name: /^CI-\d{6}-\d{4,}$/ });
  await expect(numberHeading).toBeVisible();
  const invoiceNumber = (await numberHeading.innerText()).trim();
  await expect(page.getByTestId("customer-invoice-sources")).toContainText("SHIP-FIN-BROWSER-USD");
  await run(page, "customer-invoice-submit");
  await run(page, "customer-invoice-approve");
  await run(page, "customer-invoice-issue");
  // Issuing opens the receivable; nothing here collects money.
  await expect(page.getByTestId("customer-invoice-receivable")).toContainText(`AR-${invoiceNumber}`);
  // What is left is the payment, one button that opens its form, and the
  // reminder for the customer, since this invoice is past its due date.
  await expect(page.getByTestId("customer-invoice-actions").getByRole("button")).toHaveCount(2);
  await expect(page.getByTestId("customer-invoice-remind")).toBeVisible();
  await expect(page.getByTestId("customer-invoice-pay")).toBeVisible();
  // Each step said so in a toast.
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: new RegExp(`Issued ${invoiceNumber}|已开具 ${invoiceNumber}`) })).toBeVisible();

  // Everything shipped on SHIP-FIN-BROWSER-USD is now on that invoice: the
  // shipment is no longer offered, and opened from it the form says so.
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-USD");
  await expect(page.getByTestId("customer-invoice-already-invoiced")).toContainText(invoiceNumber);
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveValue("");
  await expect(page.getByTestId("customer-invoice-shipment").locator('option[value="finance-browser-shipment-USD"]')).toHaveCount(0);
});

// The form standard (formLayout.tsx): Create draft is always clickable; it
// checks the form with the server's rules and says what is missing under the
// field, and a refusal from the server's preview goes under its line.
test("the new customer invoice form says what is missing under each field", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/sales/invoices/new");
  const form = page.getByTestId("new-customer-invoice");
  await expect(form.getByTestId("customer-invoice-number-on-save")).toHaveText(/Invoice number: assigned when you save|发票编号：保存时自动生成/);
  // The shipment menu says what to choose rather than showing a dash.
  await expect(page.getByTestId("customer-invoice-shipment").locator("option").first()).toHaveText(/Choose a posted shipment|选择正式发货单/);
  await expect(page.getByTestId("customer-invoice-create")).toBeEnabled();
  await page.getByTestId("customer-invoice-create").click();
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveAccessibleDescription(/Choose the posted shipment to invoice\.|请选择要开票的正式发货单。/);
  await expect(page.getByTestId("customer-invoice-due")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("customer-invoice-shipment")).toBeFocused();
  await expect(page.getByTestId("customer-invoice-form-errors")).toContainText(/Check the highlighted fields\.|请检查标出的字段。/);
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/new$/);

  // More than is left to invoice is refused under the quantity, before
  // anything is sent. (The USD shipment was invoiced in full above, so the
  // CNY one is used; each line says what is shipped, invoiced and left. 2 of
  // its 10 came back on the seeded customer return RR-FIN-BROWSER-CUST, not
  // yet credited, so 8 are left: design audit L8-08.)
  await page.getByTestId("customer-invoice-shipment").selectOption("finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-line-progress").first()).toContainText(/Shipped 10 .* · already invoiced 0 .* · returned, not credited 2 .* · left to invoice 8|已发货 10 .* · 已开票 0 .* · 已退回未贷记 2 .* · 可开票 8/);
  await page.getByTestId("customer-invoice-due").fill("2026-11-15");
  const quantity = page.getByTestId("customer-invoice-line").first().locator("input").first();
  await expect(quantity).toHaveValue("8");
  await quantity.fill("999");
  let created = false;
  page.on("request", (request) => { if (request.method() === "POST" && /\/api\/finance\/customer-invoices$/.test(request.url())) created = true; });
  await page.getByTestId("customer-invoice-create").click();
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  await expect(quantity).toHaveAccessibleDescription(/More than the 8 .*left to invoice|超过可开票数量 8/);
  await expect(quantity).toBeFocused();

  // A refusal from the server's preview goes under the line it names.
  await quantity.fill("1");
  await page.route("**/api/finance/customer-invoices/preview", (route) => route.fulfill({ json: { allowed: false, blockingIssues: [{ code: "SALES_PRICE_FACT_REQUIRED", message: "Line 1 has no authoritative sales-order price and cannot be invoiced." }] } }));
  await page.getByTestId("customer-invoice-create").click();
  await expect(page.getByTestId("customer-invoice-line").first()).toContainText(/no sales order price|没有销售订单单价/);
  await expect(page.getByTestId("customer-invoice-form-errors")).toContainText(/Check the highlighted fields\.|请检查标出的字段。/);
  expect(created).toBe(false);
  await page.unroute("**/api/finance/customer-invoices/preview");

  // Cancel leaves without saving; opened directly, it goes to the invoice list.
  await page.getByRole("button", { name: /^(Cancel|取消)$/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: /^(Discard changes|放弃修改)$/ }).click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices$/);
  expect(created).toBe(false);
});

test("an invoice opened from a sales order lists only that order's shipments", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/sales/invoices/new?salesOrder=finance-browser-sales-order-CNY");
  // The order by its number, linked to it; never its id.
  const filter = page.getByTestId("customer-invoice-order-filter");
  await expect(filter.getByRole("link", { name: "SO-FIN-BROWSER-CNY", exact: true })).toHaveAttribute("href", /^\/app\/sales\/orders\/finance-browser-sales-order-CNY(\?|$)/);
  await expect(filter).not.toContainText("finance-browser-sales-order-CNY");
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveValue("finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-shipment").locator("option")).toHaveCount(2);
});

// A draft that cannot go on (raised twice, or against the wrong shipment) is
// cancelled with a reason; it stays on record and its goods can be invoiced
// again. 2 of the 10 shipped came back on the seeded customer return
// RR-FIN-BROWSER-CUST, with no credit note yet, so 8 are left to invoice
// (design audit L8-08: returned goods are not invoiced).
test("a draft customer invoice is cancelled with a reason and its shipment is free again", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveValue("finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-line").first().locator("input").first()).toHaveValue("8");
  await page.getByTestId("customer-invoice-due").fill("2026-11-15");
  await page.getByTestId("customer-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}$/);
  const numberHeading = page.getByTestId("customer-invoice-detail").getByRole("heading", { name: /^CI-\d{6}-\d{4,}$/ });
  const invoiceNumber = (await numberHeading.innerText()).trim();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: new RegExp(`Draft ${invoiceNumber} created|已创建草稿 ${invoiceNumber}`) })).toBeVisible();
  // The page's facts: the invoice date, the totals, the customer.
  await expect(page.getByTestId("customer-invoice-date")).not.toHaveText("—");
  await expect(page.getByTestId("customer-invoice-totals")).toContainText(/Subtotal|小计/);
  await expect(page.getByTestId("customer-invoice-total")).toContainText("100");

  // While it is a draft, its goods are not offered for a second draft.
  // (Checked through the form's data, so the draft page stays open.)
  const entry = await (await page.request.get("/api/finance/entry-data?shipment=finance-browser-shipment-CNY", { headers: { authorization: `Bearer ${await page.evaluate(() => localStorage.getItem("flowchain:auth-token"))}` } })).json();
  expect(entry.postedShipments[0].invoiceable).toBe(false);

  // Cancel draft asks why; the reason is required (Confirm waits for it).
  await invoiceMenuAction(page, "customer-invoice-cancel");
  const dialog = page.getByTestId("customer-invoice-cancel-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("customer-invoice-cancel-dialog-field")).toHaveAttribute("aria-required", "true");
  await expect(dialog.getByTestId("customer-invoice-cancel-dialog-confirm")).toHaveAttribute("aria-disabled", "true");
  await dialog.getByTestId("customer-invoice-cancel-dialog-field").fill("Raised against the wrong shipment");
  await dialog.getByTestId("customer-invoice-cancel-dialog-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: new RegExp(`Cancelled ${invoiceNumber}|已取消 ${invoiceNumber}`) })).toBeVisible();
  await expect(page.getByTestId("customer-invoice-status")).toContainText(/Cancelled|已取消/);
  await expect(page.getByTestId("customer-invoice-cancel")).toHaveCount(0);
  await expect(page.getByTestId("customer-invoice-submit")).toHaveCount(0);
  // The last step is on the closed history; opening it lists them all.
  await expect(page.getByTestId("customer-invoice-history")).toContainText("Raised against the wrong shipment");
  await page.getByTestId("customer-invoice-history-toggle").click();
  await expect(page.getByTestId("customer-invoice-history-cancelled")).toContainText("Raised against the wrong shipment");

  // The shipment is offered again, at all it has left to invoice.
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-shipment")).toHaveValue("finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-line").first().locator("input").first()).toHaveValue("8");
});

// Before it is issued the customer has nothing, so an approved invoice can
// still be cancelled (order changes and reverse flows design, decision RV4).
test("an approved customer invoice that was never issued is cancelled with a reason", async ({ page }) => {
  await signIn(page, "manager@example.com");
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-line").first().locator("input").first()).toHaveValue("8");
  await page.getByTestId("customer-invoice-due").fill("2026-11-15");
  await page.getByTestId("customer-invoice-create").click();
  await expect(page).toHaveURL(/\/app\/sales\/invoices\/[0-9a-f-]{36}$/);
  await run(page, "customer-invoice-submit");
  await run(page, "customer-invoice-approve");
  await expect(page.getByTestId("customer-invoice-issue")).toBeVisible();
  const cancel = page.getByTestId("customer-invoice-cancel");
  await expect(cancel).toHaveText(/Cancel invoice|取消发票/);
  if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/customer-approved.png` });
  await invoiceMenuAction(page, "customer-invoice-cancel");
  const dialog = page.getByTestId("customer-invoice-cancel-dialog");
  await dialog.getByTestId("customer-invoice-cancel-dialog-field").fill("Price agreed last week is missing");
  await dialog.getByTestId("customer-invoice-cancel-dialog-confirm").click();
  await expect(page.getByTestId("customer-invoice-status")).toContainText(/Cancelled|已取消/);
  await expect(page.getByTestId("customer-invoice-issue")).toHaveCount(0);
  // Its shipment is offered again, at all it has left to invoice.
  await page.goto("/app/sales/invoices/new?shipment=finance-browser-shipment-CNY");
  await expect(page.getByTestId("customer-invoice-line").first().locator("input").first()).toHaveValue("8");
});
