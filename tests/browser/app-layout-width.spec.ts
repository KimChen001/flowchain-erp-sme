import { expect, test, type Page } from "@playwright/test";

// The manager seeded by scripts/browser-product-recovery-api.mjs.
async function openLoggedInApp(page: Page) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const response = await page.request.post("/api/auth/login", {
    data: { email: "kim@example.com", name: "Kim", company: "FlowChain" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
}

async function expectWorkbenchWidth(page: Page) {
  const scope = page.getByTestId("module-export-scope");
  await expect(scope).toBeVisible();
  const box = await scope.boundingBox();
  expect(box?.width || 0).toBeGreaterThan(1180);
  expect(box?.width || 0).toBeLessThanOrEqual(1602);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);
}

test("wide workbench layout is available across operational pages without page overflow", async ({ page }) => {
  await openLoggedInApp(page);
  for (const path of [
    "/app/overview/risks", "/app/overview/ai", "/app/master-data/items", "/app/master-data/suppliers",
    "/app/procurement/workbench", "/app/procurement/orders", "/app/procurement/receiving",
    "/app/sales/orders", "/app/inventory/stock", "/app/reports/overview", "/app/settings/company",
  ]) {
    await page.goto(path);
    await expectWorkbenchWidth(page);
  }
});

// Half a screen, or the page beside the assistant, leaves a list about 700 px.
test("on a phone a row's facts run on and its menu stands in the corner", async ({ page }) => {
  await openLoggedInApp(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/procurement/orders");
  const row = page.getByTestId("po-list-table").locator('tr[data-card-row="record"]').first();
  await expect(row).toBeVisible();
  const box = async (selector: string) => (await row.locator(selector).first().boundingBox())!;
  const [card, title, status, menu] = [(await row.boundingBox())!, await box('[data-card-role="title"]'), await box('[data-card-role="status"]'), await box("summary")];
  // Number, status and menu on the first line, the menu last.
  expect(status.y).toBeLessThan(title.y + title.height);
  expect(menu.y).toBeLessThan(title.y + title.height);
  expect(menu.x).toBeGreaterThanOrEqual(status.x + status.width);
  expect(menu.x + menu.width).toBeLessThanOrEqual(card.x + card.width);
  expect(menu.height).toBeGreaterThanOrEqual(36);
  // The first two facts share a line under it.
  const facts = row.locator("[data-label]");
  const [first, second] = [(await facts.nth(0).boundingBox())!, (await facts.nth(1).boundingBox())!];
  expect(first.y).toBeGreaterThanOrEqual(title.y + title.height);
  expect(Math.abs(first.y - second.y)).toBeLessThanOrEqual(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("the lists of a 750 px window fit it, and a click anywhere on a row opens its record", async ({ page }) => {
  await openLoggedInApp(page);
  await page.setViewportSize({ width: 750, height: 900 });
  for (const list of [
    ...["requests", "orders", "rfq", "receiving", "three-way-match", "bills"].map((name) => `procurement/${name}`),
    "inventory/stock", "inventory/warnings", "inventory/movements",
  ]) {
    await page.goto(`/app/${list}`);
    const table = page.locator("main table[data-list-cards]").first();
    await expect(table).toBeVisible();
    await expect(table).not.toContainText(/Loading|加载中/);
    expect(await table.evaluate((node) => node.scrollWidth - node.parentElement!.clientWidth), list).toBeLessThanOrEqual(1);
  }
  await page.goto("/app/procurement/orders");
  const row = page.getByTestId("po-list-table").locator('tr[data-card-row="record"]').first();
  const number = await row.getByRole("link").first().innerText();
  // The amount is no link; the row takes the click. Its menu keeps its own.
  await row.locator("summary").click();
  await expect(page).toHaveURL(/\/app\/procurement\/orders$/);
  await page.keyboard.press("Escape");
  await row.locator("td").nth(2).click();
  await expect(page).toHaveURL(/\/app\/procurement\/orders\/[^/]+$/);
  await expect(page.locator("main")).toContainText(number);
});
