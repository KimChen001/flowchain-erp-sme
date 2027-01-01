import { expect, test } from "@playwright/test";

async function login(request: any, email: string) {
  const response = await request.post("/api/auth/login", {
    data: { email, name: "Ignored", company: "Ignored" },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}
async function session(page: any, value: any) {
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, value);
}

// Pictures for a review: a phone, half a laptop screen and a whole one.
const SHOTS = process.env.FLOWCHAIN_SHOTS || "";
async function shoot(page: any, name: string, only = ["c", "a", "b"]) {
  if (!SHOTS) return;
  const before = page.viewportSize();
  for (const [tag, width, height] of [["c", 1366, 760], ["a", 728, 900], ["b", 390, 900]] as const) {
    if (!only.includes(tag)) continue;
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${SHOTS}/${name}-${tag}.png` });
  }
  if (before) await page.setViewportSize(before);
}

test("inventory operations workbench closes transfer, count, and adjustment through PostgreSQL", async ({
  page,
  request,
  browser,
}) => {
  const kim = await login(request, "kim@example.com");
  await session(page, kim);
  await page.goto("/app/inventory/operations");
  await expect(page.getByTestId("inventory-operations-landing")).toBeVisible();
  await expect(page.getByTestId("inventory-operations-links").getByRole("link")).toHaveCount(3);

  await page.getByRole("link", { name: /库存调拨/ }).click();
  await page.getByRole("link", { name: "新建" }).click();
  // Save checks the rules first: the missing source warehouse and item are
  // said under their fields, the first gets the focus, and nothing is sent.
  await page.getByTestId("create-transfer").click();
  await expect(page.getByText("请选择调出仓库。")).toBeVisible();
  await expect(page.getByText("请选择物料。")).toBeVisible();
  await expect(page.getByLabel("来源仓库 1")).toBeFocused();
  await expect(page.getByTestId("transfer-create-errors")).toContainText(
    "请检查标出的字段。",
  );
  await expect(page).toHaveURL(/\/app\/inventory\/transfers\/new$/);
  // Quantities are typed left-aligned, as on every entry form.
  await expect(page.getByLabel("调拨数量 1")).not.toHaveClass(/text-right/);
  await page.getByLabel("来源仓库 1").selectOption("inventory-browser-a");
  // The item menu lists what warehouse A holds, with what is available.
  await expect(
    page.getByLabel("调拨物料 1").locator("option", { hasText: "INV-BROWSER-SKU" }),
  ).toHaveText(/可用 8/);
  await page.getByLabel("调拨物料 1").selectOption("inventory-browser-item");
  // The item has one stock record there, so its location is chosen.
  await expect(page.getByLabel("来源库位 1")).toHaveValue("inventory-browser-balance-a");
  await page.getByLabel("调拨数量 1").fill("3.0000");
  await page.getByLabel("目标仓库 1").selectOption("inventory-browser-b");
  // Target locations are the warehouse's known ones; a new one is typed only
  // after choosing "New location…".
  await expect(page.getByLabel("新库位 1")).toHaveCount(0);
  await page.getByLabel("目标库位 1").selectOption("__new_location__");
  await expect(page.getByLabel("新库位 1")).toBeVisible();
  await page.getByLabel("目标库位 1").selectOption("B-01");
  await expect(page.getByLabel("新库位 1")).toHaveCount(0);
  await page.getByRole("button", { name: "添加行" }).click();
  await page.getByLabel("来源仓库 2").selectOption("inventory-browser-a");
  await page.getByLabel("调拨物料 2").selectOption("inventory-browser-item");
  await page.getByLabel("调拨数量 2").fill("1.0000");
  await page.getByLabel("目标仓库 2").selectOption("inventory-browser-b");
  await page.getByLabel("目标库位 2").selectOption("B-01");
  await page.getByTestId("create-transfer").click();
  await expect(page.getByTestId("inventory-transfer-workbench")).toBeVisible();
  await expect(
    page.getByTestId("inventory-transfer-workbench").locator("h1"),
  ).toHaveText(/^TR-\d{6}-\d{4,}$/);
  const transferUrl = page.url();
  // Nothing has moved yet, so there is nothing to reconcile.
  await expect(page.getByTestId("inventory-reconciliation")).toHaveCount(0);
  await page.getByTestId("operation-ready").click();
  // Posting is one step: the dialog shows each stock record before → after.
  await page.getByTestId("operation-post").click();
  const postDialog = page.getByTestId("inventory-operation-confirm");
  await expect(postDialog.getByTestId("inventory-operation-stock-change-row")).toHaveCount(2);
  await expect(
    postDialog.getByTestId("inventory-operation-stock-change-row").filter({ hasText: "A-01" }),
  ).toContainText(/10\s*个\s*6\s*个/);
  await expect(
    postDialog.getByTestId("inventory-operation-stock-change-row").filter({ hasText: "B-01" }),
  ).toContainText(/5\s*个\s*9\s*个/);
  await shoot(page, "transfer-post-dialog", ["a"]);
  await page.getByTestId("inventory-operation-confirm-confirm").click();
  // The movements are one line, how many of each kind and whether they
  // match, until opened.
  await expect(page.getByTestId("operation-movements-summary")).toContainText("调拨出库 2");
  await expect(page.getByTestId("operation-movement-stock_transfer_out")).toHaveCount(0);
  await expect(page.getByTestId("inventory-reconciliation")).toContainText("与本单一致");
  await shoot(page, "transfer-posted");
  await page.getByTestId("operation-movements-toggle").click();
  await expect(
    page
      .getByTestId("operation-movement-stock_transfer_out")
      .filter({ hasText: "−3" }),
  ).toHaveCount(1);
  await expect(
    page
      .getByTestId("operation-movement-stock_transfer_in")
      .filter({ hasText: "+3" }),
  ).toHaveCount(1);
  let balances = await request.get(
    "/api/inventory/balances?sku=INV-BROWSER-SKU",
    { headers: { Authorization: `Bearer ${kim.token}` } },
  );
  let balanceData = await balances.json();
  expect(
    balanceData.balances.find(
      (row: any) => row.id === "inventory-browser-balance-a",
    ).onHandQuantity,
  ).toBe("6.0000");
  expect(
    balanceData.balances.find(
      (row: any) => row.id === "inventory-browser-balance-b",
    ).onHandQuantity,
  ).toBe("9.0000");
  // A reversal asks for its reason in the dialog; nothing is prefilled.
  await page.getByTestId("operation-more").locator("summary").click();
  await page.getByTestId("operation-reverse").click();
  await expect(page.getByTestId("inventory-operation-confirm-field")).toHaveValue("");
  await page.getByTestId("inventory-operation-confirm-field").fill("浏览器测试冲销");
  await page.getByTestId("inventory-operation-confirm-confirm").click();
  // The reason typed for the reversal is one of the facts, and the open list
  // of movements now holds both the posting and its reversal.
  await expect(page.getByTestId("inventory-operation-facts")).toContainText("浏览器测试冲销");
  await expect(
    page.getByTestId("operation-movement-stock_transfer_reversal_in").first(),
  ).toBeVisible();
  await page.getByTestId("operation-activity-toggle").click();
  await expect(page.getByTestId("inventory-operation-activity").getByRole("listitem")).toHaveCount(4);
  await shoot(page, "transfer-reversed");
  balances = await request.get("/api/inventory/balances?sku=INV-BROWSER-SKU", {
    headers: { Authorization: `Bearer ${kim.token}` },
  });
  balanceData = await balances.json();
  expect(
    balanceData.balances.find(
      (row: any) => row.id === "inventory-browser-balance-a",
    ).onHandQuantity,
  ).toBe("10.0000");

  await page.goto("/app/inventory/counts/new");
  await page.getByTestId("create-count").click();
  await expect(page.getByText("请选择盘点仓库。")).toBeVisible();
  await expect(page.getByLabel("盘点仓库")).toBeFocused();
  await page.getByLabel("盘点仓库").selectOption("inventory-browser-a");
  await page.getByTestId("count-create-balances").getByRole("checkbox").first().check();
  await page.getByTestId("create-count").click();
  await expect(page.getByTestId("inventory-count-workbench")).toBeVisible();
  // A blind count says so once and has no column for what is on record.
  await expect(page.getByTestId("count-blind")).toContainText("盲盘");
  await expect(page.getByTestId("count-recorded")).toHaveCount(0);
  const countUrl = page.url();
  const specialist = await login(request, "specialist@example.com"),
    specialistContext = await browser.newContext({
      baseURL: new URL(page.url()).origin,
    }),
    specialistPage = await specialistContext.newPage();
  await session(specialistPage, specialist);
  await specialistPage.goto(countUrl);
  await expect(specialistPage.getByTestId("count-blind")).toBeVisible();
  // Nothing typed, nothing to save, and nothing to submit yet.
  await expect(specialistPage.getByTestId("save-counts")).toBeDisabled();
  await expect(specialistPage.getByTestId("count-submit")).toHaveCount(0);
  await specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU").fill("12");
  await specialistPage.getByTestId("save-counts").click();
  await expect(specialistPage.getByTestId("count-submit")).toBeVisible();
  await expect(specialistPage.getByTestId("inventory-operation-facts")).toContainText("进行中");
  await expect(specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU")).toHaveValue("12");
  // An emptied quantity is not a count of 0.
  await specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU").fill("");
  await specialistPage.getByTestId("save-counts").click();
  await expect(specialistPage.getByTestId("count-error")).toContainText("请填写 INV-BROWSER-SKU 的数量");
  // The same count open in a second window is saved there first: what was
  // typed here stays, and it saves once the count has been read again.
  const secondPage = await specialistContext.newPage();
  await session(secondPage, specialist);
  await secondPage.goto(countUrl);
  await secondPage.getByLabel("实盘数量 INV-BROWSER-SKU").fill("7");
  await secondPage.getByTestId("save-counts").click();
  await expect(secondPage.getByTestId("save-counts")).toBeDisabled();
  await specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU").fill("8");
  await specialistPage.getByTestId("save-counts").click();
  await expect(specialistPage.getByTestId("count-error")).toHaveText("其他人先做了更改，请查看最新内容后重试。");
  await expect(specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU")).toHaveValue("8");
  // What is typed while the save is still under way stays, and is submitted
  // with the count.
  await specialistPage.route(/\/api\/inventory\/counts\/[^/]+\/workbench/, async (route) => { await new Promise((done) => setTimeout(done, 800)); await route.continue(); }, { times: 1 });
  await specialistPage.getByTestId("save-counts").click();
  await expect(specialistPage.getByTestId("save-counts")).toBeDisabled();
  await specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU").fill("11.0000");
  await expect(specialistPage.getByTestId("save-counts")).toBeEnabled();
  await expect(specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU")).toHaveValue("11.0000");
  await expect(specialistPage.getByTestId("count-error")).toHaveCount(0);
  await shoot(specialistPage, "count-entry");
  await specialistPage.getByTestId("count-submit").click();
  await expect(specialistPage.getByLabel("实盘数量 INV-BROWSER-SKU")).toHaveCount(0);
  await expect(specialistPage.getByTestId("inventory-operation-line")).toContainText("11");
  await expect(specialistPage.getByTestId("count-blind")).toBeVisible();
  await expect(specialistPage.getByTestId("count-recorded")).toHaveCount(0);
  // Still open for counting in the second window: saving there says the count
  // was submitted, and shows it as it is now.
  await secondPage.getByLabel("实盘数量 INV-BROWSER-SKU").fill("5");
  await secondPage.getByTestId("save-counts").click();
  await expect(secondPage.getByTestId("inventory-operation-error")).toContainText("此盘点已提交");
  await expect(secondPage.getByTestId("save-counts")).toHaveCount(0);
  await specialistContext.close();
  await page.goto(countUrl);
  await expect(page.getByTestId("count-recorded")).toContainText(/^10\s*个$/);
  await shoot(page, "count-review");
  await page.getByTestId("count-review").click();
  await page.getByTestId("operation-post").click();
  await page.getByTestId("inventory-operation-confirm-confirm").click();
  await page.getByTestId("operation-movements-toggle").click();
  await expect(
    page.getByTestId("operation-movement-cycle_count_adjustment"),
  ).toContainText("+1");

  // A new adjustment starts neutral: no reason, no quantity. Save says what
  // is missing, the reason first.
  await page.goto("/app/inventory/adjustments/new");
  await expect(page.getByLabel("调整原因")).toHaveValue("");
  await expect(page.getByLabel("调整数量 1")).toHaveValue("");
  await expect(page.getByLabel("调整数量 1")).not.toHaveClass(/text-right/);
  await page.getByTestId("create-adjustment").click();
  await expect(page.getByText("请选择调整原因。")).toBeVisible();
  await expect(page.getByText("请选择库存余额。")).toBeVisible();
  await expect(page.getByLabel("调整原因")).toBeFocused();
  await page.getByLabel("调整原因").selectOption({ label: "损坏" });
  await page
    .getByLabel("调整余额 1")
    .selectOption("inventory-browser-balance-b");
  await page.getByLabel("调整数量 1").fill("-1.0000");
  // The line says the stock change it makes before it is saved.
  await expect(page.getByTestId("adjustment-line-change-1")).toContainText(/5\s*个\s*4\s*个/);
  await page.getByTestId("create-adjustment").click();
  await expect(page.getByTestId("inventory-adjustment-workbench")).toBeVisible();
  // No reason box on the document: only cancel and reverse ask for one.
  await expect(page.getByLabel("操作原因")).toHaveCount(0);
  await expect(page.getByTestId("inventory-reconciliation")).toHaveCount(0);
  await shoot(page, "adjustment-draft");
  await page.getByTestId("operation-ready").click();
  await page.getByTestId("operation-post").click();
  await expect(
    page.getByTestId("inventory-operation-confirm").getByTestId("inventory-operation-stock-change-row"),
  ).toContainText(/5\s*个\s*4\s*个/);
  await page.getByTestId("inventory-operation-confirm-confirm").click();
  await page.getByTestId("operation-movements-toggle").click();
  await expect(
    page.getByTestId("operation-movement-inventory_adjustment"),
  ).toContainText("−1");
  await expect(page.getByTestId("inventory-reconciliation")).toBeVisible();
  await page.getByTestId("operation-more").locator("summary").click();
  await page.getByTestId("operation-reverse").click();
  await page.getByTestId("inventory-operation-confirm-field").fill("浏览器测试冲销");
  await page.getByTestId("inventory-operation-confirm-confirm").click();
  await expect(
    page.getByTestId("operation-movement-inventory_adjustment_reversal"),
  ).toBeVisible();

  // Found stock: a key that already has a stock record points to it, and
  // switching to Damage restores the picker; the quantity stays as typed.
  await page.goto("/app/inventory/adjustments/new");
  await page.getByLabel("调整原因").selectOption({ label: "盘盈" });
  await expect(page.getByLabel("调整数量 1")).toHaveValue("");
  await page.getByTestId("adjustment-line-mode-1").selectOption("new");
  await page.getByLabel("调整物料 1").selectOption("inventory-browser-item");
  await page.getByLabel("调整仓库 1").selectOption("inventory-browser-b");
  await page.getByLabel("调整库位 1").fill("B-01");
  await expect(page.getByTestId("adjustment-line-existing-1")).toBeVisible();
  await page.getByLabel("调整原因").selectOption({ label: "损坏" });
  await expect(page.getByLabel("调整余额 1")).toBeVisible();
  await expect(page.getByLabel("调整数量 1")).toHaveValue("");

  // Opening stock for a location with no stock record: posting creates it.
  // A key that already has a stock record is flagged before saving.
  await page.goto("/app/inventory/adjustments/new");
  await page.getByLabel("调整原因").selectOption({ label: "期初库存" });
  await page.getByLabel("调整物料 1").selectOption("inventory-browser-item");
  await page.getByLabel("调整仓库 1").selectOption("inventory-browser-b");
  await page.getByLabel("调整库位 1").fill("B-01");
  await expect(page.getByTestId("adjustment-line-existing-1")).toContainText(
    "期初库存",
  );
  await page.getByLabel("调整库位 1").fill("OPEN-01");
  await expect(page.getByTestId("adjustment-line-existing-1")).toHaveCount(0);
  await page.getByLabel("调整数量 1").fill("5.0000");
  await page.getByTestId("create-adjustment").click();
  await expect(page.getByTestId("adjustment-line-new-record")).toBeVisible();
  await page.getByTestId("operation-ready").click();
  await page.getByTestId("operation-post").click();
  // A location with no stock record starts from 0 and is marked as new.
  await expect(
    page.getByTestId("inventory-operation-confirm").getByTestId("inventory-operation-stock-change-row"),
  ).toContainText(/OPEN-01[\s\S]*0\s*个\s*5\s*个/);
  await page.getByTestId("inventory-operation-confirm-confirm").click();
  await page.getByTestId("operation-movements-toggle").click();
  await expect(
    page.getByTestId("operation-movement-inventory_adjustment"),
  ).toContainText("+5");

  const viewer = await login(request, "viewer@example.com");
  const denied = await request.post("/api/inventory/counts", {
    headers: { Authorization: `Bearer ${viewer.token}` },
    data: {
      warehouseId: "inventory-browser-a",
      balanceIds: ["inventory-browser-balance-a"],
      idempotencyKey: "viewer-denied",
    },
  });
  expect(denied.status()).toBe(403);
  const noScope = await login(request, "readonly@example.com");
  const hidden = await request.get(
    new URL(transferUrl).pathname.replace("/app/", "/api/") + "/workbench",
    { headers: { Authorization: `Bearer ${noScope.token}` } },
  );
  expect(hidden.status()).toBe(404);
});

// "改数量" on the item's page: type what was counted, say why, save. The
// stock the other test left is read first, so the two run in any order.
test("a counted quantity is changed from the item page, and someone who may not post asks for it", async ({
  page,
  request,
  browser,
}) => {
  const counts = async (who: any) => {
    const response = await request.get("/api/inventory/stock-counts?sku=INV-BROWSER-SKU", {
      headers: { Authorization: `Bearer ${who.token}` },
    });
    expect(response.ok()).toBeTruthy();
    const answer = await response.json();
    return { posts: answer.posts, record: answer.records.find((row: any) => row.id === "inventory-browser-balance-b") };
  };
  const open = async (target: any) => {
    await target.goto("/app/master-data/items/INV-BROWSER-SKU");
    await target.getByTestId("item-stock-row").filter({ hasText: "华南仓" }).getByTestId("stock-count-open").click();
    await expect(target.getByTestId("stock-count-form")).toBeVisible();
    // The other test may have left a second location in this warehouse.
    if (await target.getByTestId("stock-count-location").isVisible())
      await target.getByTestId("stock-count-location").selectOption("inventory-browser-balance-b");
  };
  const kim = await login(request, "kim@example.com");
  const before = Number((await counts(kim)).record.onHandQuantity);

  await session(page, kim);
  await open(page);
  await expect(page.getByTestId("stock-count-typed")).toBeVisible();
  await expect(page.getByTestId("stock-count-save")).toBeDisabled();
  await page.getByTestId("stock-count-typed").fill(String(before));
  await expect(page.getByTestId("stock-count-same")).toBeVisible();
  await page.getByTestId("stock-count-typed").fill(String(before + 4));
  await expect(page.getByTestId("stock-count-preview")).toContainText("多 4");
  // Only what can explain more is offered.
  await expect(page.getByTestId("stock-count-reason-damage")).toHaveCount(0);
  await expect(page.getByTestId("stock-count-save")).toBeDisabled();
  await page.getByTestId("stock-count-reason-found_stock").click();
  await shoot(page, "stock-count");
  await page.getByTestId("stock-count-save").click();
  await expect(page.getByTestId("stock-count-form")).toHaveCount(0);
  await expect.poll(async () => Number((await counts(kim)).record.onHandQuantity)).toBe(before + 4);
  await page.getByRole("button", { name: /^打开 ADJ-/ }).click();
  await expect(page).toHaveURL(/\/app\/inventory\/adjustments\/[^/]+$/);

  // A specialist's count waits, and the item page says what it waits for.
  const specialist = await login(request, "specialist@example.com");
  expect((await counts(specialist)).posts).toBe(false);
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const theirs = await context.newPage();
  await session(theirs, specialist);
  await open(theirs);
  await theirs.getByTestId("stock-count-typed").fill(String(before + 3));
  await theirs.getByTestId("stock-count-reason-damage").click();
  await expect(theirs.getByTestId("stock-count-save")).toHaveText("提交审批");
  await theirs.getByTestId("stock-count-save").click();
  await expect(theirs.getByTestId("stock-count-form")).toHaveCount(0);
  const asked = (await counts(specialist)).record;
  expect(Number(asked.onHandQuantity)).toBe(before + 4);
  expect(asked.waiting.adjustmentNumber).toMatch(/^ADJ-\d{6}-\d{4,}$/);
  await open(theirs);
  await expect(theirs.getByTestId("stock-count-blocked")).toContainText(asked.waiting.adjustmentNumber);
  await expect(theirs.getByTestId("stock-count-save")).toHaveCount(0);
  await context.close();

  // A viewer sees the stock and no way to change it.
  const viewer = await login(request, "viewer@example.com");
  const readOnly = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const seen = await readOnly.newPage();
  await session(seen, viewer);
  await seen.goto("/app/master-data/items/INV-BROWSER-SKU");
  await expect(seen.getByTestId("item-stock-row").first()).toBeVisible();
  await expect(seen.getByTestId("stock-count-open")).toHaveCount(0);
  await readOnly.close();
});
