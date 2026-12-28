import { expect, test, type Page } from "@playwright/test";

// A US viewer of the walkthrough must not see Chinese. Language names are shown
// in their own language on purpose (the language selector offers 中文).
const CJK = /[㐀-鿿]/;
const ALLOWED = [/^中文$/, /^简体中文/];

// Pages on the US walkthrough, including list, detail and settings views that
// were translated. Each entry must render real seeded data or its own empty
// state; a page that is still loading fails the test instead of passing it.
const ROUTES = [
  "/app/overview/risks",
  "/app/overview/ai",
  "/app/procurement/workbench",
  "/app/procurement/orders",
  "/app/procurement/orders/LOCAL-DEMO-PO-002",
  "/app/procurement/orders/LOCAL-DEMO-PO-021/document",
  "/app/procurement/requests",
  "/app/procurement/requests/LOCAL-DEMO-PR-001",
  "/app/procurement/rfq",
  "/app/procurement/rfq/LOCAL-DEMO-RFQ-AWARD-001",
  "/app/procurement/rfq/LOCAL-DEMO-RFQ-AWARD-001/comparison",
  "/app/procurement/receiving",
  "/app/procurement/receiving/new",
  "/app/procurement/order-lines",
  "/app/procurement/bills",
  "/app/procurement/bills/LOCAL-DEMO-INV-001",
  "/app/procurement/three-way-match",
  "/app/inventory/stock",
  "/app/inventory/movements",
  "/app/inventory/warnings",
  "/app/sales/orders",
  "/app/master-data/items",
  "/app/master-data/item-suppliers",
  "/app/master-data/suppliers",
  "/app/master-data/suppliers/LOCAL-DEMO-SUP-001",
  "/app/master-data/supplier-evaluation",
  "/app/master-data/supplier-risks",
  // Contracts are on in the walkthrough (PLAYWRIGHT_CONTRACTS=true).
  "/app/contracts/list",
  "/app/contracts/ending",
  "/app/contracts/new",
  "/app/contracts/LOCAL-DEMO-CT-001",
  "/app/contracts/LOCAL-DEMO-CT-002",
  "/app/master-data/customers",
  "/app/master-data/warehouses",
  "/app/master-data/payment-terms",
  "/app/master-data/tax-codes",
  "/app/master-data/print-templates",
  "/app/master-data/bins",
  "/app/master-data/import",
  "/app/reports/overview",
  "/app/reports/procurement",
  "/app/settings/numbering",
  "/app/settings/review",
  "/app/settings/ai",
  "/app/settings/audit",
];

async function signIn(page: Page) {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "English walkthrough", company: "FlowChain" },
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

// The bearer token signIn stored, for API reads made from the test itself.
async function authHeaders(page: Page) {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "English walkthrough", company: "FlowChain" },
  });
  return { authorization: `Bearer ${(await response.json()).token}` };
}

async function settledChineseLines(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/^(Checking access|Loading\b.*)$/)).toHaveCount(0);
  const text = await page.locator("body").innerText();
  return [...new Set(text.split(/\n+/).map((line) => line.trim())
    .filter((line) => CJK.test(line) && !ALLOWED.some((allowed) => allowed.test(line))))];
}

for (const path of ROUTES) {
  test(`English walkthrough shows no Chinese on ${path}`, async ({ page }) => {
    await signIn(page);
    await page.goto(path);
    expect(await settledChineseLines(page)).toEqual([]);
  });
}

test("the tax code table keeps every stored digit and shows the recorded tax type", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/master-data/tax-codes");
  const row = page.getByRole("row", { name: /SALES825/ });
  await expect(row).toContainText("8.25%");
  await expect(row).toContainText("Sales tax");
  await expect(row).toContainText("US");
  await expect(page.getByRole("row", { name: /TAXEXEMPT/ })).toContainText("Exempt");
});

test("Supplier risks lists the walkthrough's open issues, the earliest date first, with links", async ({ page }) => {
  await signIn(page);
  const risks = await (await page.request.get("/api/master-data/supplier-risks", { headers: await authHeaders(page) })).json();
  expect(risks.issues.length).toBeGreaterThan(0);
  await page.goto("/app/master-data/supplier-risks");
  const rows = page.getByTestId("supplier-risk-row");
  await expect(rows).toHaveCount(risks.issues.length);
  await expect(page.getByTestId("supplier-risks-count")).toHaveText(`${risks.issues.length} issues, ${risks.issues.length} shown`);
  // By date, never by a score: the dated rows ascend.
  const dates = (await page.getByTestId("supplier-risk-date").evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-date") || ""))).filter(Boolean);
  expect(dates).toEqual([...dates].sort());
  // Each row links its supplier and its document; an overdue order says by how many days.
  const first = rows.first();
  await expect(first.locator('a[href^="/app/master-data/suppliers/"]')).toHaveCount(1);
  await expect(first.locator('a[href^="/app/procurement/"]')).toHaveCount(1);
  const overdue = risks.issues.find((issue: { type: string }) => issue.type === "po_overdue");
  await page.getByLabel("Issue type filter", { exact: true }).selectOption("po_overdue");
  await expect(rows).toHaveCount(risks.issues.filter((issue: { type: string }) => issue.type === "po_overdue").length);
  const overdueRow = rows.filter({ hasText: overdue.label }).first();
  await expect(overdueRow.locator("td").last()).toHaveText(String(overdue.when.days));
  await expect(overdueRow.getByRole("link", { name: overdue.label })).toHaveAttribute("href", new RegExp(`^/app/procurement/orders/${overdue.entityId}\\?returnTo=`));
  // Search by supplier narrows to that supplier's rows.
  await page.getByLabel("Issue type filter", { exact: true }).selectOption("");
  await page.getByLabel("Search suppliers", { exact: true }).fill(overdue.supplierName);
  await expect(rows).toHaveCount(risks.issues.filter((issue: { supplierName: string }) => issue.supplierName.toLowerCase().includes(overdue.supplierName.toLowerCase())).length);
});

test("the walkthrough's contracts: notice due and ending soon on Ending soon, earliest key date first, and one in force", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/contracts/ending");
  const rows = page.getByTestId("contract-row");
  // Horizon's notice is due in 20 days, before Acme's end date in 45.
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("CT-DE000002");
  await expect(rows.nth(0).getByTestId("contract-state-chip")).toHaveText("Notice due");
  await expect(rows.nth(0)).toContainText("Notice by");
  await expect(rows.nth(1)).toContainText("CT-DE000001");
  await expect(rows.nth(1).getByTestId("contract-state-chip")).toHaveText("Ending soon");
  await page.goto("/app/contracts/list");
  await expect(page.getByTestId("contracts-count")).toHaveText("3 contracts, 3 shown");
  await expect(page.getByTestId("contract-row").filter({ hasText: "CT-DE000003" }).getByTestId("contract-state-chip")).toHaveText("Active");
  await page.goto("/app/contracts/LOCAL-DEMO-CT-002");
  await expect(page.getByTestId("contract-dates")).toContainText("Renews automatically");
  await expect(page.getByTestId("contract-history")).toContainText("Activated");
  await expect(page.getByTestId("contract-renewals")).toContainText("No renewal recorded.");
});

test("variance types show as labels, not stored codes", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-001");
  await expect(page.getByText("LOCAL-DEMO-INV-001", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Price variance", { exact: true }).first()).toBeVisible();
  await expect(page.locator("body")).not.toContainText("price_variance");
});

// Stored status and type codes such as "issued" or "partially_received".
const RAW_CODE_LINE = /[a-z]+_[a-z]+|^(draft|submitted|pending|approved|rejected|cancelled|issued|received|partial|posted|mismatch|matched|active|available|open|closed)$/;

async function rawCodeLines(page: Page, root = page.locator("main").first()) {
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/^(Checking access|Loading\b.*)$/)).toHaveCount(0);
  const text = await root.innerText();
  return [...new Set(text.split(/\n+/).map((line) => line.trim()).filter((line) => RAW_CODE_LINE.test(line)))];
}

test("purchase order detail shows the translated status, not the stored code", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-022");
  await expect(page.getByText("LOCAL-DEMO-PO-022", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible();
  expect(await rawCodeLines(page)).toEqual([]);
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-002");
  await expect(page.getByText("Issued", { exact: true }).first()).toBeVisible();
  expect(await rawCodeLines(page)).toEqual([]);
});

for (const path of [
  "/app/procurement/requests/LOCAL-DEMO-PR-001",
  "/app/procurement/rfq/LOCAL-DEMO-RFQ-AWARD-001",
  "/app/procurement/receiving/LOCAL-DEMO-GRN-001",
  "/app/procurement/bills/LOCAL-DEMO-INV-001",
  "/app/procurement/three-way-match/MATCH-LOCAL-DEMO-INV-001",
]) {
  test(`detail page ${path} shows labels, not stored status or type codes`, async ({ page }) => {
    await signIn(page);
    await page.goto(path);
    const shown = path.endsWith("/MATCH-LOCAL-DEMO-INV-001") ? "Three-way match · LOCAL-DEMO-INV-001" : path.split("/").pop()!;
    await expect(page.getByText(shown, { exact: true }).first()).toBeVisible();
    expect(await rawCodeLines(page)).toEqual([]);
  });
}

for (const path of [
  "/app/procurement/orders/LOCAL-DEMO-PO-002",
  "/app/procurement/rfq/LOCAL-DEMO-RFQ-AWARD-001",
  "/app/procurement/receiving/LOCAL-DEMO-GRN-001",
]) {
  test(`${path} names the warehouse instead of showing its id`, async ({ page }) => {
    await signIn(page);
    const { options } = await (await page.request.get("/api/master-data/warehouses/select", { headers: await authHeaders(page) })).json();
    const warehouse = options.find((option: { id: string }) => option.id === "LOCAL-DEMO-WH-001").label;
    await page.goto(path);
    await expect(page.getByText(warehouse).first()).toBeVisible();
    await expect(page.locator("main").first()).not.toContainText("LOCAL-DEMO-WH-001");
  });
}

// With one warehouse the rows leave its name out: it would stand on every one.
for (const path of ["/app/inventory/stock", "/app/inventory/movements"]) {
  test(`${path} names the warehouse in its filter and never shows its id`, async ({ page }) => {
    await signIn(page);
    const { options } = await (await page.request.get("/api/master-data/warehouses/select", { headers: await authHeaders(page) })).json();
    const warehouse = options.find((option: { id: string }) => option.id === "LOCAL-DEMO-WH-001").label;
    await page.goto(path);
    await expect(page.locator("main tbody tr a[href]").first()).toBeVisible();
    await expect(page.locator('main option[value="LOCAL-DEMO-WH-001"]').first()).toHaveText(warehouse);
    await expect(page.locator("main").first()).not.toContainText("LOCAL-DEMO-WH-001");
  });
}

test("the new purchase request defaults to the workspace currency and lists it first", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/requests?mode=create");
  const currency = page.getByRole("combobox", { name: "Default currency" });
  await expect(currency).toHaveValue("USD");
  const codes = await currency.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value).filter(Boolean));
  expect(codes[0]).toBe("USD");
  expect(codes.indexOf("CNY")).toBeGreaterThan(codes.indexOf("EUR"));
});

test("purchase request amounts use the document currency", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/requests");
  await expect(page.getByRole("row", { name: /LOCAL-DEMO-PR-001/ })).toContainText("$5,000.00");
  await page.goto("/app/procurement/requests/LOCAL-DEMO-PR-001");
  await expect(page.getByText("$5,000.00").first()).toBeVisible();
  await page.goto("/app/overview/risks");
  // Today lists the request among the day's work, one line per kind (owner
  // 11/13): open the requests' line, and all its rows.
  const requests = page.locator('[data-testid="today-work-group"][data-kind="purchase_request_to_approve"]');
  await requests.getByTestId("today-work-group-toggle").click();
  const showAll = requests.getByTestId("today-work-group-all");
  if (await showAll.count()) await showAll.click();
  await expect(requests.getByText("Request amount $5,000.00")).toBeVisible();
  // Recent documents of every type show the amount in the document's
  // currency; on the walkthrough the bills written last lead the list.
  await expect(page.getByTestId("recent-documents").locator("tbody tr").first()).toContainText(/\$\d{1,3}(,\d{3})*\.\d{2}/);
  await expect(page.locator("main").first()).not.toContainText(/Request amount 5000|\b\d+\.\d{4}\b/);
});

test("the purchase orders header totals committed orders only, per currency", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/orders");
  // 26 committed orders; the 35 loaded include drafts, pending approvals and cancellations.
  const committed = page.getByRole("link", { name: /Committed PO value/ });
  await expect(committed).toContainText("$79,692.50");
  await expect(committed).toHaveAttribute("title", /26 committed orders/);
  await expect(page.locator("main").first()).not.toContainText("$116,795.00");
  // Open purchase orders match the open purchase orders report.
  await expect(page.getByRole("link", { name: /Open purchase orders/ })).toContainText("15");
});

test("frozen and unavailable modules have no entry point and show Page not available", async ({ page }) => {
  await signIn(page);
  for (const path of ["/app/finance/settlement", "/app/finance/reconciliation", "/app/mobile/settlements/any", "/app/imports/failed"]) {
    await page.goto(path);
    await expect(page.getByTestId("capability-route-blocked"), path).toBeVisible();
    await expect(page.getByText("Page not available", { exact: true })).toBeVisible();
  }
  await page.goto("/app/overview/risks");
  const links = await page.locator("a[href], [href]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") || ""));
  expect(links.filter((href) => /\/app\/(finance\/settlement|finance\/reconciliation|mobile\/settlements|forecast|imports)\b/.test(href))).toEqual([]);
  await expect(page.locator("aside, nav").first()).not.toContainText(/Settlement|Cashbook|Forecast|MRP|Imports/);
});

test("an unknown address offers English recovery to the module and to home", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/inventory/not-a-real-page");
  const recovery = page.getByTestId("not-found-recovery");
  await expect(recovery).toContainText("Page not found");
  await expect(recovery).toContainText("Inventory has no page at this address.");
  expect(await settledChineseLines(page)).toEqual([]);
  await page.getByRole("button", { name: "Go to Inventory" }).click();
  await expect(page).toHaveURL(/\/app\/inventory\/stock$/);
  await page.goto("/app/not-a-real-module");
  await expect(page.getByTestId("not-found-recovery")).toContainText("This link does not exist or has been removed.");
  await page.getByRole("button", { name: "Go to home" }).click();
  await expect(page).toHaveURL(/\/app\/overview(\/|$)/);
  // Under the home module there is one way back, not a second "Go to Home".
  await page.goto("/app/overview/not-a-real-page");
  await expect(page.getByTestId("not-found-recovery").getByRole("button")).toHaveText(["Go to home"]);
});

// The short English check of the walkthrough pages: no Chinese, no stored
// status or type codes, no raw UUIDs and no unformatted money.
const RAW_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
// A database decimal such as 2460.0000, or an amount label with a bare number.
const UNFORMATTED_MONEY = /\b\d+\.\d{4}\b|\b(amount|total|price|value)\s+\d{3,}(\.\d+)?$/i;
const RAW_FLAG = /^(true|false|null|undefined|NaN)$|\bisOpen\b/;

for (const path of [
  "/app/overview/risks",
  "/app/procurement/requests",
  "/app/procurement/orders",
  "/app/procurement/orders/LOCAL-DEMO-PO-001",
  "/app/procurement/receiving",
  "/app/procurement/bills",
  "/app/procurement/three-way-match",
  "/app/inventory/stock",
  "/app/inventory/movements",
  "/app/master-data/supplier-evaluation",
  "/app/master-data/supplier-risks",
  "/app/master-data/item-suppliers",
  "/app/contracts/list",
  "/app/contracts/ending",
  "/app/contracts/LOCAL-DEMO-CT-002",
  "/app/reports/overview",
  "/app/finance/overview",
]) {
  test(`English check of ${path}: no raw codes, ids or unformatted money`, async ({ page }) => {
    await signIn(page);
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/^(Checking access|Loading\b.*)$/)).toHaveCount(0);
    const cells = await page.locator("main").first().evaluate((root) => {
      const texts: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = (node.textContent || "").trim();
        if (value && (node.parentElement?.offsetParent !== null)) texts.push(value);
      }
      return texts;
    });
    const lines = [...new Set([...(await page.locator("main").first().innerText()).split(/\n+/), ...cells].map((line) => line.trim()).filter(Boolean))];
    const problems = lines.filter((line) =>
      (CJK.test(line) && !ALLOWED.some((allowed) => allowed.test(line))) ||
      RAW_CODE_LINE.test(line) || RAW_UUID.test(line) || UNFORMATTED_MONEY.test(line) || RAW_FLAG.test(line));
    expect(problems).toEqual([]);
  });
}
