import { expect, test, type Browser, type Page } from "@playwright/test";
import { receiptMenuAction } from "./receipt-page";

test.setTimeout(120_000);

const SKU = "RET-BROWSER-SKU";
const SHOTS = process.env.FLOWCHAIN_SHOTS || "";

async function login(request: any, email: string) {
  const response = await request.post("/api/auth/login", {
    data: { email, name: "Ignored", company: "Ignored" },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function session(page: Page, value: any) {
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, value);
}

// Pictures for a review: a phone, half a laptop screen and a whole one.
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  const before = page.viewportSize();
  for (const [tag, width, height] of [["c", 1366, 760], ["a", 728, 900], ["b", 390, 900]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${SHOTS}/${name}-${tag}.png`, fullPage: false });
  }
  if (before) await page.setViewportSize(before);
}

const stock = async (request: any, token: string, id: string) => {
  const response = await request.get(`/api/inventory/balances?sku=${SKU}`, { headers: { Authorization: `Bearer ${token}` } });
  return (await response.json()).balances.find((row: any) => row.id === id);
};
const status = (page: Page) => page.getByTestId("return-status");
const history = (page: Page) => page.getByTestId("return-history");

/** The new-return page a receipt or shipment opened: how many, why, submit. */
async function fillAndSubmit(page: Page, quantity: string, reason: string) {
  await expect(page.getByTestId("return-request-create")).toBeVisible();
  await page.getByLabel(`退货数量 ${SKU}`).fill(quantity);
  await page.getByLabel("原因").selectOption(reason);
  await page.getByTestId("submit-return").click();
  await expect(status(page)).toHaveText("待审批");
  return page.url();
}

/** Carries out what was approved and waits until it is listed as posted. */
async function carryOut(page: Page, posted: number) {
  await page.getByTestId("carry-out-return").click();
  await page.getByTestId("return-execution-confirm").click();
  await expect(history(page).getByText("已过账")).toHaveCount(posted);
}

async function reverse(page: Page, reason: string) {
  await expect(page.getByTestId("return-reconciliation")).toContainText("库存流水与本次退货一致。");
  await page.getByTestId("return-more").locator("summary").click();
  await page.getByTestId("reverse-return").click();
  await page.getByTestId("reverse-return-field").fill(reason);
  await page.getByTestId("reverse-return-confirm").click();
  await expect(page.getByTestId("posting-status")).toHaveText("已冲销");
  await expect(page.getByTestId("return-reconciliation")).toContainText("库存流水与本次退货一致。");
}

async function as(browser: Browser, request: any, origin: string, email: string) {
  const value = await login(request, email);
  const context = await browser.newContext({ baseURL: origin });
  const page = await context.newPage();
  await session(page, value);
  return { page, token: value.token, close: () => context.close() };
}

test("goods come back from a customer, wait in quarantine and are released; goods go back to a supplier", async ({ page, request, browser }) => {
  const manager = await login(request, "manager@example.com");
  await session(page, manager);

  // From the list: the shipment is found by what was in it or who had it,
  // and its lines come once it is chosen.
  await page.goto("/app/inventory/returns/requests/new");
  const source = page.getByTestId("return-source");
  await source.click();
  await expect(page.getByRole("option", { name: /SHIP-RET-BROWSER/ })).toBeVisible();
  await source.fill("没有这张单");
  await expect(page.getByText("没有匹配的结果")).toBeVisible();
  await source.fill("浏览器客户");
  await expect(page.getByRole("option", { name: /SHIP-RET-BROWSER/ })).toBeVisible();
  await source.press("Enter");
  await expect(source).toHaveValue("SHIP-RET-BROWSER · 浏览器客户");
  await expect(page.getByLabel(`退货数量 ${SKU}`)).toBeVisible();
  // The other type starts over, with the receipts.
  await page.getByLabel("退货类型").selectOption("supplier_return");
  await expect(page.getByLabel(`退货数量 ${SKU}`)).toHaveCount(0);
  await expect(source).toHaveValue("");
  await source.fill("grn-ret");
  await expect(page.getByRole("option", { name: /GRN-RET-BROWSER.*浏览器供应商/ })).toBeVisible();

  // From the shipment: the document is already chosen and no number is asked.
  await page.goto("/app/sales/shipments/returns-browser-shipment");
  await page.getByTestId("shipment-more").locator("summary").click();
  await page.getByTestId("start-return").click();
  await expect(page).toHaveURL(/\/returns\/requests\/new\?shipment=returns-browser-shipment$/);
  await expect(page.getByLabel(/单号/)).toHaveCount(0);
  await page.getByLabel(`退货数量 ${SKU}`).fill("9");
  await page.getByTestId("submit-return").click();
  await expect(page.getByTestId("return-request-create")).toContainText("最多可退 8。");
  await expect(page.getByTestId("return-request-create")).toContainText("请选择原因。");
  await shot(page, "zh-new-checked");
  const customerUrl = await fillAndSubmit(page, "4", "damaged");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^RR-\d{6}-0001$/);

  // Approved for what was asked, then received into quarantine.
  await expect(page.getByLabel(`批准数量 ${SKU}`)).toHaveValue("4");
  await shot(page, "zh-awaiting-approval");
  await page.getByTestId("approve-return").click();
  await expect(status(page)).toHaveText("已批准");
  await expect(page.getByLabel(`出入库数量 ${SKU}`)).toHaveValue("4");
  await expect(page.getByLabel(`库存位置 ${SKU}`)).toHaveValue("returns-browser-quarantine");
  await shot(page, "zh-receive");
  await carryOut(page, 1);
  await expect(status(page)).toHaveText("已完成");
  await expect(history(page)).toContainText(/RA-\d{6}-0001/);
  await expect(history(page)).toContainText(/RP-\d{6}-0001/);
  // Available stock did not move: the goods wait in quarantine.
  expect((await stock(request, manager.token, "returns-browser-available-source")).onHandQuantity).toBe("20.0000");

  // Half of it is released to stock.
  await page.getByLabel(`批准数量 ${SKU}`).fill("2");
  await page.getByTestId("approve-return").click();
  await page.getByLabel(`目标库位 ${SKU}`).selectOption("returns-browser-available-destination");
  await shot(page, "zh-release");
  await carryOut(page, 2);
  expect((await stock(request, manager.token, "returns-browser-available-destination")).availableQuantity).toBe("2.0000");
  await page.goto(`/app/inventory/quarantine?sku=${SKU}`);
  await expect(page.getByTestId("quarantine-inventory-workbench").getByRole("row", { name: new RegExp(SKU) })).toContainText("2");
  await shot(page, "zh-quarantine");

  // An approval's own page: what it covers and how much of it was done.
  await page.goto(customerUrl);
  await shot(page, "zh-done");
  await history(page).getByRole("link", { name: /^RA-\d{6}-0002$/ }).click();
  await expect(page.getByTestId("return-authorization-workbench").getByRole("row", { name: new RegExp(SKU) })).toContainText("2");
  await shot(page, "zh-approval");

  // The release is taken back.
  await page.goto(customerUrl);
  await history(page).getByRole("link", { name: /^RP-\d{6}-0002$/ }).click();
  await expect(page.getByTestId("return-posting-workbench")).toBeVisible();
  await shot(page, "zh-movement");
  await reverse(page, "Playwright release reversal");
  await page.goto(`/app/inventory/quarantine?sku=${SKU}`);
  await expect(page.getByTestId("quarantine-inventory-workbench").getByRole("row", { name: new RegExp(SKU) })).toContainText("4");

  // From the receipt: goods leave available stock and never touch what is
  // reserved for customers.
  await page.goto("/app/procurement/receiving/returns-browser-receiving");
  await receiptMenuAction(page, "start-return");
  await expect(page).toHaveURL(/\/returns\/requests\/new\?receipt=returns-browser-receiving$/);
  await expect(page.getByTestId("return-resolution")).toHaveValue("credit");
  const supplierUrl = await fillAndSubmit(page, "3", "quality");
  await expect(page.getByLabel("货物出自")).toHaveValue("return_from_available");
  await page.getByTestId("approve-return").click();
  await expect(page.getByLabel(`库存位置 ${SKU}`)).toHaveValue("returns-browser-available-source");
  await carryOut(page, 1);
  const after = await stock(request, manager.token, "returns-browser-available-source");
  expect([after.onHandQuantity, after.reservedQuantity]).toEqual(["17.0000", "2.0000"]);
  await history(page).getByRole("link", { name: /^RP-\d{6}-0003$/ }).click();
  await expect(page.getByTestId("return-posting-workbench")).toBeVisible();
  const postingPath = new URL(page.url()).pathname;
  const origin = new URL(page.url()).origin;

  // A viewer reads it and changes nothing; the server says the same.
  const viewer = await as(browser, request, origin, "viewer@example.com");
  await viewer.page.goto(postingPath);
  await expect(viewer.page.getByTestId("return-posting-workbench")).toBeVisible();
  await expect(viewer.page.getByTestId("reverse-return")).toHaveCount(0);
  await expect(viewer.page.getByTestId("return-more")).toHaveCount(0);
  await viewer.page.goto("/app/sales/shipments/returns-browser-shipment");
  await expect(viewer.page.getByTestId("shipment-workbench")).toBeVisible();
  await expect(viewer.page.getByTestId("start-return")).toHaveCount(0);
  const denied = await request.post("/api/returns/requests", {
    headers: { Authorization: `Bearer ${viewer.token}` },
    data: {
      returnType: "customer_return",
      contextDocumentType: "ShipmentDocument",
      contextDocumentId: "returns-browser-shipment",
      reasonCode: "damaged",
      lines: [{ sourceDocumentLineId: "returns-browser-shipment-line", requestedQuantity: "1.0000" }],
      idempotencyKey: "viewer-denied",
    },
  });
  expect(denied.status()).toBe(403);
  await viewer.close();

  // Without the warehouse the return does not exist for them.
  const noScope = await login(request, "readonly@example.com");
  const hidden = await request.get(new URL(supplierUrl).pathname.replace("/app/inventory/", "/api/") + "/workbench", {
    headers: { Authorization: `Bearer ${noScope.token}` },
  });
  expect(hidden.status()).toBe(404);

  await reverse(page, "Playwright supplier reversal");
  expect((await stock(request, manager.token, "returns-browser-available-source")).onHandQuantity).toBe("20.0000");
});

test("a draft is changed, sent and rejected; each module lists its own returns, in English too", async ({ page, request }) => {
  const manager = await login(request, "manager@example.com");
  await session(page, manager);
  await page.route("**/api/me/localization", (route) => route.fulfill({ json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" } }));

  // The old sales address opens the same form; the receipt is chosen here.
  await page.goto("/app/sales/returns/new");
  await expect(page).toHaveURL(/\/app\/inventory\/returns\/requests\/new\?type=customer_return$/);
  await page.getByLabel("Return type").selectOption("supplier_return");
  await page.getByLabel("Receipt").click();
  await page.getByRole("option", { name: /GRN-RET-BROWSER/ }).click();
  await page.getByLabel("Reason").selectOption("wrong_item");
  await page.getByLabel(`Return quantity ${SKU}`).fill("2");
  await page.getByLabel("Supplier gives").selectOption("replacement");
  await shot(page, "en-new");
  await page.getByTestId("save-return-draft").click();
  await expect(status(page)).toHaveText("Draft");
  const number = await page.getByRole("heading", { level: 1 }).textContent();

  await page.getByTestId("edit-return-draft").click();
  await page.getByLabel(`Return quantity ${SKU}`).fill("1");
  await shot(page, "en-edit");
  await page.getByTestId("save-return-changes").click();
  await expect(page.getByTestId("return-resolution-shown")).toHaveText("Replacement goods");
  await expect(page.getByRole("row", { name: new RegExp(SKU) })).toContainText("1 ea");
  await page.getByTestId("submit-return").click();
  await expect(status(page)).toHaveText("Awaiting approval");
  await shot(page, "en-approve");
  await page.getByTestId("reject-return").click();
  await page.getByTestId("reject-return-field").fill("Keep it, the price was reduced");
  await page.getByTestId("reject-return-confirm").click();
  await expect(status(page)).toHaveText("Rejected");
  await expect(page.getByTestId("return-request-workbench")).toContainText("Keep it, the price was reduced");
  await expect(page.getByTestId("return-evidence")).toContainText("Return rejected");

  // Returns to suppliers under Purchasing, customer returns under Sales, both
  // under Inventory.
  await page.goto("/app/procurement/returns");
  const purchasing = page.getByTestId("supplier_return-list");
  await expect(purchasing.getByRole("link", { name: String(number) })).toBeVisible();
  await expect(purchasing).not.toContainText("SHIP-RET-BROWSER");
  await shot(page, "en-purchasing-list");
  await page.goto("/app/sales/returns");
  await expect(page.getByTestId("customer_return-list")).toBeVisible();
  await expect(page.getByTestId("customer_return-list").getByRole("link", { name: String(number) })).toHaveCount(0);
  await page.goto("/app/inventory/returns");
  const all = page.getByTestId("return-requests-list");
  await expect(all.getByRole("link", { name: String(number) })).toBeVisible();
  await shot(page, "en-list");
  await page.getByTestId("returns-tabs").getByRole("link", { name: "Stock movements" }).click();
  await expect(page.getByTestId("return-postings-list")).toBeVisible();
  await page.getByLabel("Status").selectOption("reversed");
  await expect(page).toHaveURL(/postingStatus=reversed/);
  await shot(page, "en-movements");
});

test("a receipt its invoice holds cannot be reversed, and offers the return instead", async ({ page, request }) => {
  await session(page, await login(request, "manager@example.com"));
  // The server's answer once a supplier invoice claims the receipt; this
  // workspace has no invoices of its own.
  await page.route(/\/impact-preview\?operation=reverse/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, allowed: false, blockingIssues: [{ code: "RECEIVING_REVERSAL_BLOCKED_BY_INVOICE", message: "A supplier invoice already claims this receipt." }] } });
  });
  await page.goto("/app/procurement/receiving/returns-browser-receiving");
  await receiptMenuAction(page, "receiving-primary-action");
  const dialog = page.getByTestId("impact-preview");
  await expect(dialog).toContainText("请先在该采购发票上处理。");
  await expect(page.getByTestId("confirm-receiving-action")).toHaveCount(0);
  await expect(page.getByTestId("reversal-reason")).toHaveCount(0);
  await page.waitForTimeout(SHOTS ? 400 : 0);
  await shot(page, "blocked-reversal");
  await dialog.getByTestId("start-return").click();
  await expect(page).toHaveURL(/\/returns\/requests\/new\?receipt=returns-browser-receiving$/);
});
