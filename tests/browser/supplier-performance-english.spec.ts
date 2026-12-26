import { expect, test, type Page } from "@playwright/test";

// The supplier Performance tab and the Suppliers performance table in English,
// on the walkthrough scenario (seeded for today by the product recovery API).
// Northstar has 6 deliveries (one PO line each) in the last 90 days: 4 on time
// against the date first on the PO and 6 against the current date (OTIF 3
// against 5), because two orders were re-promised and arrived on the new date.
// PO-023, approved and due yesterday, was never sent to the supplier and has
// nothing received: it is in no figure and is listed as not sent (owner
// decision 2026-10-06).
const CJK = /[㐀-鿿]/;

async function signIn(page: Page, language: "en-US" | "zh-CN" = "en-US") {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "Supplier performance", company: "FlowChain" },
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

test("the supplier Performance tab shows on time against the date on the PO and the current date, with the deliveries behind it", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/master-data/suppliers/LOCAL-DEMO-SUP-005");
  await page.getByTestId("supplier-tab-performance").click();
  const panel = page.getByTestId("supplier-performance-panel");
  // The tab is its title, so the panel says it to a screen reader only.
  await expect(panel).toHaveAccessibleName("Supplier performance");
  await expect(panel.getByRole("heading")).toHaveCount(0);
  // Until suppliers confirm dates, the measure names the date on the PO.
  await expect(panel.getByTestId("supplier-performance-basis")).toHaveText("It may be the buyer's need date, not one the supplier confirmed.");
  const onTime = panel.getByTestId("supplier-performance-on-time");
  await expect(onTime).toContainText("On time vs the date on the PO");
  await expect(onTime).toContainText("66.7%");
  // Against the current date only where a revised date makes it another rate.
  await expect(onTime).toContainText("4/6 · vs current date 100% (6/6)");
  await expect(onTime).not.toContainText("overdue");
  const otif = panel.getByTestId("supplier-performance-otif");
  await expect(otif).toContainText("OTIF vs the date on the PO");
  await expect(otif).toContainText("50%");
  await expect(otif).toContainText("vs current date 83.3% (5/6)");
  await expect(panel).toContainText("2 lines had their promised date revised after the PO was issued.");

  // A figure opens in place to its deliveries and their lines, the ones that
  // missed it first; the re-promised orders are marked. One is open at a time.
  const drilldownOf = (metric: string) => panel.locator(`[data-testid="supplier-performance-drilldown"][data-metric="${metric}"]`);
  await onTime.click();
  await expect(onTime).toHaveAttribute("aria-expanded", "true");
  let drilldown = drilldownOf("onTime");
  await expect(drilldown).toHaveAccessibleName("Deliveries behind On time vs the date on the PO");
  await expect(drilldown.locator("li")).toHaveCount(6);
  await expect(drilldown.locator("li").first()).toContainText(/\d+ days? late/);
  await expect(drilldown.locator("li").last()).toContainText(/On time|Early/);
  // How sure the rate is shows with its deliveries, not under every figure.
  await expect(drilldown.getByTestId("supplier-performance-range")).toHaveText(/^From 6 deliveries, the true rate is likely between [\d.]+% and [\d.]+% \(95% range\)\.$/);
  await panel.getByTestId("supplier-performance-lines").click();
  await expect(drilldown).toHaveCount(0);
  drilldown = drilldownOf("all");
  const revised = drilldown.getByTestId("supplier-performance-line-LOCAL-DEMO-PO-033-LINE-001");
  await expect(revised).toContainText("Revised to");
  await expect(drilldown.locator("li").filter({ has: page.getByTestId("supplier-performance-line-LOCAL-DEMO-PO-033-LINE-001") })).toContainText(/\d+ days? late/);
  await expect(drilldown.getByTestId("supplier-performance-line-LOCAL-DEMO-PO-023-LINE-001")).toHaveCount(0);

  // PO-023 is listed apart, as not sent to the supplier.
  await panel.getByTestId("supplier-performance-not-sent").click();
  await expect(panel.getByTestId("supplier-performance-not-sent")).toHaveText("Not sent to supplier1");
  drilldown = drilldownOf("notSent");
  await expect(drilldown).toHaveAccessibleName("Not sent to supplier");
  await expect(drilldown.getByTestId("supplier-performance-not-sent-LOCAL-DEMO-PO-023-LINE-001")).toContainText("TST-005");

  // Where the assistant does not answer, the definition unfolds on the page.
  await panel.getByTestId("supplier-performance-definition-toggle").click();
  await expect(panel.getByTestId("supplier-performance-definition")).toContainText("original promised date");
  await expect(panel.getByTestId("supplier-performance-definition")).toContainText("may be the buyer's need date");

  // A shorter period has too few deliveries for percentages.
  await panel.getByRole("button", { name: "30 days", exact: true }).click();
  await expect(panel.getByTestId("supplier-performance-insufficient")).toHaveText("Fewer than 5 deliveries, so no percentages.");
  await expect(panel.getByTestId("supplier-performance-lines")).toContainText("3");
  await expect(panel.getByTestId("supplier-performance-on-time")).toContainText("—");
  await expect(panel.getByTestId("supplier-performance-on-time")).not.toContainText("%");

  // The dates themselves, and the grace days, open from the period's button.
  await panel.getByTestId("supplier-performance-scope").click();
  await panel.getByLabel("Grace days").selectOption("3");
  await expect(panel.getByTestId("supplier-performance-scope")).toContainText("3 grace days");

  const text = await panel.innerText();
  expect(text.split(/\n+/).filter((line) => CJK.test(line))).toEqual([]);
});

test("Reports › Supplier analytics lists every supplier's performance for the period", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/reports/suppliers");
  const table = page.getByTestId("supplier-performance-table");
  await expect(table.getByTestId("supplier-performance-basis")).toContainText("may be the buyer's need date");
  const northstar = table.getByTestId("supplier-performance-row-LOCAL-DEMO-SUP-005");
  await expect(northstar).toContainText("6 deliveries");
  await expect(northstar.getByRole("definition")).toContainText(["66.7%", "50%"]);
  await expect(table.getByTestId("supplier-performance-row-LOCAL-DEMO-SUP-001")).toContainText("too few for percentages");
  // A supplier opens in place to all its figures, against the current date too.
  const open = northstar.getByTestId("supplier-performance-open-LOCAL-DEMO-SUP-005");
  await expect(open).toHaveAccessibleName(/^Show .+'s figures$/);
  await open.click();
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await expect(northstar.getByTestId("supplier-performance-on-time")).toContainText("vs current date 100% (6/6)");
  await expect(northstar.getByTestId("supplier-performance-otif")).toContainText("vs current date 83.3% (5/6)");
  // It fits the page: nothing to scroll sideways to.
  expect(await table.evaluate((node) => [...node.querySelectorAll("*")].filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1).length)).toBe(0);
  const text = await table.innerText();
  expect(text.split(/\n+/).filter((line) => CJK.test(line))).toEqual([]);
});

test("the Performance tab reads in Chinese with the same figures and number format", async ({ page }) => {
  await signIn(page, "zh-CN");
  await page.goto("/app/master-data/suppliers/LOCAL-DEMO-SUP-005");
  await page.getByTestId("supplier-tab-performance").click();
  const panel = page.getByTestId("supplier-performance-panel");
  await expect(panel).toHaveAccessibleName("供应商绩效");
  await expect(panel.getByTestId("supplier-performance-basis")).toContainText("采购方的需求日期");
  const onTime = panel.getByTestId("supplier-performance-on-time");
  await expect(onTime).toContainText("按采购订单日期准时率");
  // Language changes the copy, not the workspace's number format.
  await expect(onTime).toContainText("按当前日期 100%（6/6）");
  await expect(panel.getByTestId("supplier-performance-otif")).toContainText("按采购订单日期 OTIF");
  await expect(panel.getByTestId("supplier-performance-not-sent")).toHaveText("未下达1");
  await panel.getByTestId("supplier-performance-definition-toggle").click();
  await expect(panel.getByTestId("supplier-performance-definition")).toContainText("原始承诺交期");
  await expect(panel.getByTestId("supplier-performance-definition")).toContainText("采购方的需求日期");
  await expect(panel).not.toContainText("On time vs the date on the PO");
});

test("changing a promised date on an issued PO needs a reason and records a revision", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-002");
  const section = page.getByTestId("po-promise-dates");
  await expect(section).toBeVisible();
  // A long order with one unchanged date folds its lines into a sentence.
  const toggle = section.getByTestId("po-promise-toggle");
  if (await toggle.isVisible()) await toggle.click();
  const row = section.getByTestId("po-promise-line-LOCAL-DEMO-PO-002-LINE-001");
  await expect(row).toBeVisible();
  const originalText = await row.locator("td").nth(1).innerText();
  await expect(section.getByText("No revisions")).toBeVisible();
  await section.getByTestId("po-promise-change-LOCAL-DEMO-PO-002-LINE-001").click();
  const form = section.getByTestId("po-promise-form");
  const dateInput = form.getByLabel("New promised date");
  const current = await dateInput.inputValue();
  const later = new Date(Date.parse(`${current}T12:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  await dateInput.fill(later);
  // Without a reason nothing is saved.
  await form.getByRole("button", { name: "Save revision" }).click();
  await expect(page.getByText("Give a reason for the change.")).toBeVisible();
  await expect(section.getByText("No revisions")).toBeVisible();
  await form.getByLabel("Reason").fill("Supplier moved the ship date");
  await form.getByRole("button", { name: "Save revision" }).click();
  const history = section.getByTestId("po-promise-history");
  await expect(history).toContainText("Supplier moved the ship date");
  await expect(history.locator("li")).toHaveCount(1);
  // The original promise stays; the current date moves.
  await expect(row.locator("td").nth(1)).toHaveText(originalText);
  await expect(row.locator("td").nth(2)).not.toHaveText(originalText);
});
