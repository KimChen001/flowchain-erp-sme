import { expect, test, type Page } from "@playwright/test";

// The US trial screens in English. Run by scripts/run-product-recovery-playwright.mjs
// with PLAYWRIGHT_US_TRIAL=true (the US trial capability set, so finance, sales
// and inventory operations are on) in two phases: on the walkthrough data and,
// with PLAYWRIGHT_PRODUCT_RECOVERY_EMPTY=true, on an empty workspace. Each
// screen must render (its records or its empty state, not "Capability
// unavailable") and show no Chinese in its text or in the labels, placeholders
// and titles of its controls.
const CJK = /[㐀-鿿]/;
// Language names are shown in their own language on purpose.
const ALLOWED = [/^中文$/, /^简体中文/];

const ROUTES = [
  "/app/overview",
  "/app/overview/risks",
  "/app/procurement/workbench",
  "/app/procurement/requests",
  "/app/procurement/orders",
  "/app/procurement/receiving",
  "/app/procurement/bills",
  "/app/procurement/three-way-match",
  "/app/inventory/stock",
  // With filter chips: their labels are copy, their values are as given.
  "/app/inventory/movements?movementType=receipt&status=posted",
  "/app/inventory/lots",
  "/app/inventory/serials",
  "/app/inventory/transfers",
  "/app/inventory/transfers/new",
  "/app/inventory/counts",
  "/app/inventory/counts/new",
  "/app/inventory/adjustments",
  "/app/inventory/adjustments/new",
  "/app/sales/risks",
  // Without an order selected: the evidence graph of an order carries the
  // server's Chinese risk summaries (docs/interface-language-policy.md).
  "/app/sales/evidence",
  "/app/sales/invoices",
  "/app/finance/overview",
  "/app/finance/payables",
  "/app/finance/receivables",
  "/app/finance/aging",
  "/app/reports/overview",
  "/app/sales/orders",
  "/app/sales/orders/new",
];

async function signIn(page: Page, language: "en-US" | "zh-CN" = "en-US") {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "English trial", company: "FlowChain" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route("**/api/me/localization", (route) => route.fulfill({
    json: { languagePreference: language, defaultLanguage: "en-US", effectiveLanguage: language, locale: "en-US", timezone: "America/New_York" },
  }));
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/^(Checking access|Loading\b.*)$/)).toHaveCount(0);
}

// The read-only notices a screen shows when its capability is off.
const CAPABILITY_OFF = /Page not available|An administrator has not enabled|This capability is not enabled|This feature is not enabled/;

// The page rendered its records or its empty state, with its capability on.
async function expectRendered(page: Page, path: string) {
  await expect(page.getByTestId("capability-route-blocked"), path).toHaveCount(0);
  await expect(page.getByTestId("not-found-recovery"), path).toHaveCount(0);
  const main = page.locator("main").first();
  await expect(main, path).toBeVisible();
  const text = (await main.innerText()).trim();
  expect(text.length, path).toBeGreaterThan(0);
  expect(text, path).not.toMatch(CAPABILITY_OFF);
}

// No Chinese in the page text or in the visible controls' aria-label,
// placeholder and title (the pattern of operations-language.spec.ts).
async function expectEnglish(page: Page) {
  const text = await page.locator("body").innerText();
  const lines = [...new Set(text.split(/\n+/).map((line) => line.trim())
    .filter((line) => CJK.test(line) && !ALLOWED.some((allowed) => allowed.test(line))))];
  expect(lines).toEqual([]);
  const attributes = await page.locator("input,select,textarea,button,a,[role]").evaluateAll((nodes) => nodes
    .filter((node) => node.getClientRects().length)
    .flatMap((node) => ["aria-label", "placeholder", "title"].map((key) => node.getAttribute(key) || "")));
  expect(attributes.filter((value) => CJK.test(value))).toEqual([]);
}

for (const path of ROUTES) {
  test(`English trial: ${path} renders in English`, async ({ page }) => {
    await signIn(page);
    await page.goto(path);
    await settle(page);
    await expectRendered(page, path);
    await expectEnglish(page);
  });
}

test("English trial: the assistant opens in English", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/overview/risks");
  await settle(page);
  await page.getByTestId("ai-assistant-toggle").click();
  const panel = page.getByTestId("ai-assistant-panel");
  await expect(panel).toBeVisible();
  // The starter cards, or, on a server with no model (as in CI), the notice
  // that says why the assistant cannot answer, shown before any question.
  await expect(panel.getByTestId("ai-empty-prompt-chip").or(panel.getByTestId("ai-readiness-notice")).first()).toBeVisible();
  await expectEnglish(page);
});

test("English trial: global search answers in English", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/overview");
  await settle(page);
  await page.getByRole("button", { name: "Search business records" }).click();
  const panel = page.getByRole("dialog", { name: "Search business records" });
  await panel.getByRole("combobox").fill("PO");
  await expect(panel.getByRole("option").first()).toBeVisible();
  await expect(panel.getByRole("option", { name: "Ask the assistant: “PO”" })).toBeVisible();
  await settle(page);
  await expectEnglish(page);
  // Results show records, not internal source names or matched-field codes.
  await expect(page.getByText(/inventoryRuntime|procurementRuntime|itemRuntime|runtimeRecord|entityId/)).toHaveCount(0);
});

// The sales orders the harness adds under PLAYWRIGHT_US_TRIAL on the
// walkthrough data: LOCAL-TRIAL-SO-101 (Harbor Supply Co) has three lines;
// LOCAL-TRIAL-SO-102 (Lakeside Outfitters) is on hold. Both have a customer
// from Customers and a price on every line, as confirming requires (design
// audit C5). The read API sends their labels in Chinese; the page translates
// them when shown.
// "View order" goes to the sales order workbench, and a sales order focus is
// routed to /app/sales/orders/:id; these pages have no order drawer.
test.describe("sales delivery risks with the trial orders", () => {
  test.skip(process.env.PLAYWRIGHT_PRODUCT_RECOVERY_EMPTY === "true", "the trial orders are seeded on the walkthrough data only");

  // UI review 8, findings 13 and 31: a customer's page lists its orders,
  // invoices and balance and starts a new order; an item's page shows its
  // stock, movements and the orders still to ship it, with filtered links.
  // LOCAL-TRIAL-SO-101 is Harbor Supply Co's order (from Customers) for
  // TST-001 among others.
  test("the customer and item pages show their related records in English", async ({ page }) => {
    await signIn(page);
    const session = await (await page.request.post("/api/auth/login", { data: { email: "admin@flowchain.local", name: "English trial", company: "FlowChain" } })).json();
    const headers = { Authorization: `Bearer ${session.token}` };
    const listed = await (await page.request.get("/api/master-data/customers?query=Harbor%20Supply%20Co", { headers })).json();
    let customer = (listed.customers || []).find((row: { name: string }) => row.name === "Harbor Supply Co");
    if (!customer) {
      const created = await page.request.post("/api/master-data/customers", { headers, data: { code: `TRIAL-HARBOR-${Date.now()}`, name: "Harbor Supply Co", currency: "USD" } });
      expect(created.ok()).toBeTruthy();
      customer = (await created.json()).customer;
    }
    await page.goto(`/app/master-data/customers/${encodeURIComponent(customer.code)}`);
    await settle(page);
    await expect(page.getByTestId("customer-orders").getByRole("link", { name: "LOCAL-TRIAL-SO-101" })).toHaveAttribute("href", "/app/sales/orders/LOCAL-TRIAL-SO-101");
    await expect(page.getByTestId("customer-invoices")).toBeVisible();
    await expect(page.getByTestId("customer-balance")).toContainText("Open balance");
    await expect(page.getByTestId("customer-new-sales-order")).toHaveAttribute("href", `/app/sales/orders/new?customerId=${encodeURIComponent(customer.id)}`);
    // "Back to customers" once, above the record.
    await expect(page.getByRole("link", { name: "Back to customers" })).toHaveCount(1);
    await expectEnglish(page);

    await page.goto("/app/master-data/items/TST-001");
    await settle(page);
    await expect(page.getByTestId("item-stock").getByRole("link", { name: "Stock records" })).toHaveAttribute("href", "/app/inventory/stock?sku=TST-001");
    // Part of its purchase order was received, so the item has movements.
    await expect(page.getByTestId("item-movement-row").first()).toBeVisible();
    await expect(page.getByTestId("item-open-orders").getByRole("link", { name: "LOCAL-TRIAL-SO-101" })).toBeVisible();
    await expect(page.getByTestId("item-stock").getByRole("link", { name: "Open purchase orders" })).toHaveAttribute("href", "/app/procurement/orders?item=TST-001&status=open");
    await expectEnglish(page);
  });

  test("a trial sales order opens in English", async ({ page }) => {
    await signIn(page);
    await page.goto("/app/sales/orders/LOCAL-TRIAL-SO-101");
    await settle(page);
    await expect(page.getByTestId("outbound-order-workbench")).toBeVisible();
    await expectEnglish(page);
  });

  test("English: server labels, the order on hold and the multi-line item are translated", async ({ page }) => {
    await signIn(page);
    await page.goto("/app/sales/risks");
    await settle(page);
    const multiLine = page.getByTestId("delivery-risk-LOCAL-TRIAL-SO-101");
    await expect(multiLine).toContainText("Harbor Supply Co");
    // Closed, a line says how many of its lines are short; it opens to them.
    await expect(multiLine).toContainText("3 of 3 lines short");
    await page.getByTestId("delivery-risk-open-LOCAL-TRIAL-SO-101").click();
    // UI review 8b, finding 15: each short line with its own SKU and
    // quantities, never three SKUs added up; plain words.
    for (const sku of ["TST-001", "TST-002", "TST-003"]) await expect(page.getByTestId("delivery-risk-lines-LOCAL-TRIAL-SO-101")).toContainText(sku);
    await expect(multiLine).toContainText("Flow Controller");
    await expect(multiLine).not.toContainText("and 2 more");
    // Every order here is at risk; only a blocked one carries a word for it.
    await expect(multiLine).not.toContainText("High risk");
    await expect(multiLine).toContainText("Part of the order is not yet reserved or shipped.");
    // Said once above the list, not on every row.
    await expect(page.getByText("Open an order to see the stock and the purchase orders that can fill it.")).toHaveCount(1);
    await expect(multiLine).not.toContainText("Data limitations");
    // All three are in stock: the next step is to reserve, not to reorder.
    await expect(page.getByTestId("delivery-risk-lines-LOCAL-TRIAL-SO-101").getByText("In stock", { exact: true })).toHaveCount(3);
    await expect(page.getByTestId("delivery-risk-reserve-LOCAL-TRIAL-SO-101")).toHaveAttribute("href", "/app/sales/orders/LOCAL-TRIAL-SO-101?step=reserve");
    await expect(page.getByTestId("delivery-risk-reorder-LOCAL-TRIAL-SO-101")).toHaveCount(0);
    const onHold = page.getByTestId("delivery-risk-LOCAL-TRIAL-SO-102");
    await expect(onHold).toContainText("Lakeside Outfitters");
    await expect(onHold).toContainText("Blocked");
    await page.getByTestId("delivery-risk-open-LOCAL-TRIAL-SO-102").click();
    await expect(onHold).toContainText("The order is on hold.");
    // The list says how many it holds; the workspace's order total is on Sales orders.
    await expect(page.getByTestId("delivery-risk-list").getByTestId("list-count")).toHaveText(/^\d+ total$/);
    await expect(page.getByRole("link", { name: /^Sales orders: / })).toHaveCount(0);
    await expectEnglish(page);

    await page.goto("/app/sales/evidence");
    await settle(page);
    const evidenceRow = page.getByRole("row", { name: /LOCAL-TRIAL-SO-102/ });
    await expect(evidenceRow).toContainText("Lakeside Outfitters");
    await expect(evidenceRow).toContainText("Shortage risk");
    await expect(evidenceRow).toContainText("Blocked");
    await expect(page.getByRole("row", { name: /LOCAL-TRIAL-SO-101/ })).toContainText("Flow Controller and 2 more");
    await expectEnglish(page);
    // A shipped order reads "Fulfilled", as on the sales order list and detail.
    await page.getByLabel("Status filter").selectOption("fulfilled");
    await settle(page);
    await expect(page.locator("tbody").getByText("Fulfilled", { exact: true }).first()).toBeVisible();
    await expect(page.locator("tbody")).not.toContainText("Completed");

    // The sales order list: one status per order, with its amount and promised date.
    await page.goto("/app/sales/orders?search=LOCAL-TRIAL-SO-10");
    await settle(page);
    await expect(page.getByTestId("sales-order-status-LOCAL-TRIAL-SO-102")).toHaveText("On hold");
    await expect(page.getByTestId("sales-order-status-LOCAL-TRIAL-SO-101")).toHaveText("Confirmed");
    const listed = page.getByRole("row", { name: /LOCAL-TRIAL-SO-101/ });
    // 12 × $58 + 8 × $26.50 + 20 × $12.
    await expect(listed).toContainText("$1,148.00");
    await expect(listed).not.toContainText("Not set");
    await expect(page.getByRole("columnheader")).toHaveText(["Order number", "Status", "Order amount", "Promised date", "Shipped / invoiced"]);
    await expectEnglish(page);
  });

  test("Chinese: the same page shows the Chinese halves", async ({ page }) => {
    await signIn(page, "zh-CN");
    await page.goto("/app/sales/risks");
    await settle(page);
    await expect(page.getByText("交付风险查询", { exact: true })).toBeVisible();
    const multiLine = page.getByTestId("delivery-risk-LOCAL-TRIAL-SO-101");
    await page.getByTestId("delivery-risk-open-LOCAL-TRIAL-SO-101").click();
    // Each line by its SKU, as in English (UI review 8b, finding 15).
    for (const sku of ["TST-001", "TST-002", "TST-003"]) await expect(page.getByTestId("delivery-risk-lines-LOCAL-TRIAL-SO-101")).toContainText(sku);
    await expect(multiLine).not.toContainText("高风险");
    await expect(multiLine).toContainText("订单有部分数量尚未预留或发货。");
    await expect(page.getByText("展开订单可查看能补上缺口的现货和在途采购。")).toHaveCount(1);
    await expect(multiLine).toContainText("有现货");
    await expect(multiLine).toContainText("预留库存");
    const onHold = page.getByTestId("delivery-risk-LOCAL-TRIAL-SO-102");
    await expect(onHold).toContainText("Lakeside Outfitters");
    await expect(onHold).toContainText("已阻塞");
    await page.getByTestId("delivery-risk-open-LOCAL-TRIAL-SO-102").click();
    await expect(onHold).toContainText("订单已暂停。");
    await expect(page.locator("main").first()).not.toContainText(/Unnamed customer|Blocked|and 2 more/);

    await page.goto("/app/sales/evidence");
    await settle(page);
    await expect(page.getByRole("row", { name: /LOCAL-TRIAL-SO-102/ })).toContainText("缺货风险");
    await page.getByLabel("状态筛选").selectOption("fulfilled");
    await settle(page);
    await expect(page.locator("tbody").getByText("已履约", { exact: true }).first()).toBeVisible();
    await expect(page.locator("tbody")).not.toContainText("已完成");

    await page.goto("/app/sales/orders?search=LOCAL-TRIAL-SO-10");
    await settle(page);
    await expect(page.getByTestId("sales-order-status-LOCAL-TRIAL-SO-102")).toHaveText("暂停");
    await expect(page.getByTestId("sales-order-status-LOCAL-TRIAL-SO-101")).toHaveText("已确认");
    await expect(page.getByRole("row", { name: /LOCAL-TRIAL-SO-101/ })).toContainText("$1,148.00");
  });
});
