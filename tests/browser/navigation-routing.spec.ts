import { expect, test, type Page } from "@playwright/test";

// The manager seeded by scripts/browser-product-recovery-api.mjs. The workspace
// defaults to Chinese, so the shell labels below are the Chinese ones.
async function authenticate(page: Page) {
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

test("deep links, refresh, browser history and registry-driven shell stay synchronized", async ({ page }) => {
  await authenticate(page);
  await page.goto("/app/inventory/warnings");
  await expect(page).toHaveURL(/\/app\/inventory\/warnings$/);
  await expect(page.getByTestId("module-title")).toHaveText("库存");
  await expect(page.getByTestId("page-title")).toHaveText("库存预警");
  await expect(page.getByTestId("module-subnav").getByRole("link", { name: "库存预警" })).toHaveAttribute("aria-current", "page");
  // The tab names the page: no trail, and the title is read out, not drawn.
  await expect(page.getByTestId("app-breadcrumb")).toHaveCount(0);
  await expect(page.getByTestId("page-title")).toHaveClass(/sr-only/);
  await expect(page).toHaveTitle("库存预警 · FlowChain");
  await page.reload();
  await expect(page).toHaveURL(/\/app\/inventory\/warnings$/);
  await expect(page.getByTestId("page-title")).toHaveText("库存预警");
  await page.getByTestId("module-subnav").getByRole("link", { name: "库存流水", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/inventory\/movements$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/inventory\/warnings$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/app\/inventory\/movements$/);
});

test("a page is named once, and its numbers stand in one row above the list (owner 12/26)", async ({ page }) => {
  await authenticate(page);
  await page.setViewportSize({ width: 1010, height: 900 });
  await page.goto("/app/procurement/workbench");
  const subnav = page.getByTestId("module-subnav");
  await expect(subnav.getByRole("link", { name: "采购工作台", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("app-breadcrumb")).toHaveCount(0);
  await expect(page.getByTestId("page-title")).toHaveClass(/sr-only/);
  // Every card shares the first card's row, so none stands alone.
  const cards = page.getByTestId("metric-card");
  await expect(cards.first()).toBeVisible();
  const tops = await cards.evaluateAll((all) => all.map((card) => Math.round(card.getBoundingClientRect().top)));
  expect(tops.length).toBeGreaterThan(2);
  expect(new Set(tops).size).toBe(1);
  // A page no tab names keeps its title.
  await page.goto("/app/inventory/transfers");
  await expect(page.getByTestId("page-title")).toBeVisible();
  await expect(page.getByTestId("page-title")).not.toHaveClass(/sr-only/);
});

test("unknown child paths offer module-aware recovery to the default route", async ({ page }) => {
  await authenticate(page);
  await page.goto("/app/inventory/not-a-real-page");
  await expect(page.getByTestId("not-found-recovery")).toContainText("库存");
  await page.getByRole("button", { name: /返回库存.*默认页面/ }).click();
  await expect(page).toHaveURL(/\/app\/inventory\/stock$/);
  await expect(page.getByTestId("page-title")).toHaveText("库存查询");
});

test("all available primary modules render through the same ModuleShell", async ({ page }) => {
  await authenticate(page);
  const routes = [
    ["overview", "今日"], ["master-data", "基础资料"], ["procurement", "采购"], ["sales", "销售"],
    ["inventory", "库存"], ["reports", "报表"], ["settings", "系统管理"],
  ];
  for (const [path, label] of routes) {
    await page.goto(`/app/${path}`);
    await expect(page.getByTestId("module-shell")).toBeVisible();
    await expect(page.getByTestId("module-title")).toHaveText(label);
    await expect(page.getByTestId("capability-route-blocked")).toHaveCount(0);
  }
});
