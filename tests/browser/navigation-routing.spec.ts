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

// The purchase orders the search finds, as the server answers it.
async function searchedOrders(page: Page) {
  await page.goto("/app/overview");
  await expect(page.getByTestId("open-search")).toBeVisible();
  return page.evaluate(async () => {
    const response = await fetch("/api/search?perKind=5&q=PO-", { headers: { Authorization: `Bearer ${localStorage.getItem("flowchain:auth-token")}` } });
    const { results } = await response.json();
    return (results as Array<{ type: string; entityId: string; number: string }>).filter((result) => result.type === "purchase_order");
  });
}

test("the search opens from the keyboard, answers as the person types and never opens the search before", async ({ page }) => {
  await authenticate(page);
  const orders = await searchedOrders(page);
  expect(orders.length).toBeGreaterThan(1);
  const panel = page.getByRole("dialog", { name: "搜索业务记录" });
  const field = panel.getByRole("combobox");
  await page.keyboard.press("/");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // A page by its name, chosen with the arrows alone.
  await page.keyboard.press("Control+k");
  await field.fill("采购订单");
  await expect(panel.getByTestId("search-group-pages").getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(panel.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/procurement\/orders$/);
  await expect(panel).toHaveCount(0);

  // In a field, / is a character.
  await page.getByRole("searchbox").or(page.locator("main input[type=text], main input:not([type])")).first().click();
  await page.keyboard.press("/");
  await expect(panel).toHaveCount(0);

  // The records answer without Enter; the words changed and Enter pressed at
  // once opens what the new words find, not the row still listed.
  await page.getByTestId("open-search").click();
  await field.fill(orders[0].number);
  await expect(panel.getByTestId("search-group-purchase_order").getByRole("option").first()).toContainText(orders[0].number);
  await field.fill(orders[1].number);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/procurement/orders/${orders[1].entityId}\\?`));
});

test("the search lists the records opened last and forgets them at sign-out", async ({ page }) => {
  await authenticate(page);
  const [order] = await searchedOrders(page);
  const panel = page.getByRole("dialog", { name: "搜索业务记录" });
  await page.goto(`/app/procurement/orders/${order.entityId}`);
  await expect(page.locator("main")).toContainText(order.number);
  await page.goto("/app/overview");
  await page.getByTestId("open-search").click();
  const recent = panel.getByTestId("search-group-recent").getByRole("option", { name: new RegExp(order.number) });
  await expect(recent).toContainText("采购订单");
  await recent.click();
  await expect(page).toHaveURL(new RegExp(`/app/procurement/orders/${order.entityId}$`));
  await page.getByRole("button", { name: /Kim/ }).click();
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByTestId("open-search")).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("flowchain:recent-records:")))).toEqual([]);
});

test("a phone has the same search, over the whole screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page);
  await page.goto("/app/overview");
  await page.getByTestId("open-search").click();
  const panel = page.getByTestId("search-panel");
  await panel.getByRole("combobox").fill("采购");
  await expect(panel.getByRole("option").first()).toBeVisible();
  // Nothing floats over the rows, the assistant's button included.
  await expect.poll(async () => { const box = await panel.boundingBox(); return [box?.x, box?.y, box?.width, box?.height]; }).toEqual([0, 0, 390, 844]);
  expect(await page.evaluate(() => document.elementFromPoint(360, 810)?.closest("[data-testid=search-panel]") !== null)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await panel.getByRole("button", { name: "关闭搜索" }).click();
  await expect(panel).toHaveCount(0);
});
