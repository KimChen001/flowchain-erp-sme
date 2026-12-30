import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const screenshotDir = resolve("test-results", "product-recovery");

async function capture(page: Page, name: string) {
  await page.evaluate((url) => {
    document.querySelector("[data-acceptance-url]")?.remove();
    const bar = document.createElement("div");
    bar.dataset.acceptanceUrl = "true";
    bar.textContent = `验收 URL：${url}`;
    Object.assign(bar.style, {
      position: "fixed",
      top: "0",
      left: "50%",
      transform: "translateX(-50%)",
      zIndex: "2147483647",
      padding: "6px 12px",
      borderRadius: "0 0 8px 8px",
      background: "#111827",
      color: "#fff",
      font: "12px sans-serif",
    });
    document.body.appendChild(bar);
  }, page.url());
  await page.screenshot({ path: resolve(screenshotDir, `${name}.png`), fullPage: true });
}

test.beforeAll(async () => {
  await mkdir(screenshotDir, { recursive: true });
});

test("authoritative Product Recovery pages remain useful and truthful", async ({ page, request }) => {
  // The walk visits more than twenty pages and takes 42–48 s on CI, against
  // the 45 s default, so it gets its own limit.
  test.setTimeout(90_000);
  const adminLogin = await request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "Initial Admin", company: "Product Recovery" },
  });
  expect(adminLogin.ok()).toBeTruthy();

  const login = await request.post("/api/auth/login", {
    data: { email: "kim@example.com", name: "Product Recovery", company: "Product Recovery" },
  });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const documentRequests: string[] = [];
  const consoleIssues: string[] = [];
  page.on("request", (browserRequest) => {
    const url = new URL(browserRequest.url());
    if (url.pathname.startsWith("/api/procurement/documents")) {
      documentRequests.push(`${url.pathname}${url.search}`);
    }
  });
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) consoleIssues.push(message.text());
  });
  page.on("pageerror", (error) => consoleIssues.push(error.message));

  await page.goto("/app/procurement/orders");
  await expect(page.getByText("LOCAL-DEMO-PO-001", { exact: true })).toBeVisible();
  await expect(page.getByText("LOCAL-DEMO-PO-002", { exact: true })).toBeVisible();
  await expect(page.getByText("Acme Components").first()).toBeVisible();
  // Read in the list: the Status filter offers "部分收货" (partially received) too.
  await expect(page.locator("tbody").getByText("部分收货").first()).toBeVisible();
  // The invoice's state names the difference itself, not only that there is one.
  await expect(page.locator("tbody").getByText("价格差异").first()).toBeVisible();
  await capture(page, "01-procurement-orders");

  await page.goto("/app/procurement/order-lines");
  const fulfillmentTable = page.getByTestId("order-fulfillment-line-list").getByRole("table");
  await expect(fulfillmentTable).toBeVisible();
  await expect(fulfillmentTable.getByRole("columnheader", { name: "已收", exact: true })).toBeVisible();
  await expect(fulfillmentTable.getByRole("columnheader", { name: "已开票", exact: true })).toBeVisible();
  // Units read in the interface language: pcs is 件 on a Chinese page.
  await expect(page.getByTestId("fulfillment-line-LOCAL-DEMO-PO-001-LINE-001")).toContainText("20 件");
  await expect(page.getByTestId("fulfillment-line-LOCAL-DEMO-PO-002-LINE-001")).toContainText("40 件");
  await capture(page, "01a-order-fulfillment-lines");

  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-001");
  // The PO number is the page's one H1, as on every detail page.
  await expect(page.getByRole("heading", { level: 1, name: "LOCAL-DEMO-PO-001", exact: true })).toBeVisible();
  // A line is named by its item, with the SKU under it; the line's id is for support.
  await expect(page.getByTestId("po-line-name").first()).toHaveText("TST-001");
  await expect(page.getByTestId("po-line-name").first()).toHaveAttribute("title", "LOCAL-DEMO-PO-001-LINE-001");
  await expect(page.locator("main").first()).not.toContainText("LOCAL-DEMO-PO-001-LINE-001");
  await expect(page.getByText("LOCAL-DEMO-GRN-001", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("LOCAL-DEMO-INV-001", { exact: true }).first()).toBeVisible();
  // A line of the match differs, so the match is open from the start.
  await expect(page.getByTestId("po-match-lines")).toContainText("金额差异");
  // LOCAL-DEMO-INV-001 stores the price_variance code; the page shows its label.
  await expect(page.getByText("价格差异", { exact: true }).first()).toBeVisible();
  await expect(page.locator("body")).not.toContainText("price_variance");
  await capture(page, "02-po-001-detail");

  // The receipts, invoices and match are lines of one list that open in place;
  // nothing above the order repeats them as links.
  const records = page.getByTestId("po-records");
  await expect(page.getByTestId("po-header-actions").getByRole("button", { name: /^查看/ })).toHaveCount(0);
  await expect(records.getByTestId("po-invoice-lines-fold")).toContainText("LOCAL-DEMO-INV-001");
  await records.getByTestId("po-invoice-lines-toggle").click();
  await expect(records.getByTestId("po-invoice-lines")).toBeVisible();
  await records.getByTestId("po-receipt-lines-toggle").click();

  // The open price variance on LOCAL-DEMO-INV-001 (no exception approved yet) is
  // what the order waits on; the receipt line is valued at its accepted 20 pcs.
  await expect(page.getByTestId("po-next-action")).toHaveText("复核采购发票的差异");
  await expect(page.getByTestId("po-receipt-amount").first()).toHaveText("$2,000.00");
  await expect(page.getByTestId("po-receipt-invoice").first()).toHaveText("LOCAL-DEMO-INV-001");

  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-002");
  await expect(page.getByTestId("po-line-name").first()).toHaveAttribute("title", "LOCAL-DEMO-PO-002-LINE-001");
  // Nothing is received or invoiced yet: the step line says so, and no empty card repeats it.
  await expect(page.getByTestId("po-match-lines")).toHaveCount(0);
  // Issued and nothing received: the step line says it once, and the blue
  // button is the next step, so neither the lines nor a sentence repeat it.
  await expect(page.getByTestId("po-progress")).toContainText("未收货");
  await expect(page.getByTestId("po-next-action")).toHaveCount(0);
  await expect(page.getByTestId("po-line-cards")).toContainText("40 件");
  await expect(page.getByTestId("po-line-cards")).not.toContainText(/未收货|待收货/);
  // Said once, on the step line; the overview shows payment once there is some.
  await expect(page.getByText("暂无应付", { exact: true })).toHaveCount(1);
  await expect(page.getByTestId("po-progress")).toContainText("暂无应付");
  await expect(page.getByTestId("po-payment-status")).toHaveCount(0);
  await capture(page, "03-po-002-detail");
  // One step stands out; the document waits behind the dots.
  await expect(page.getByTestId("po-open-document")).toBeHidden();
  await page.getByTestId("po-more").click();
  await page.getByTestId("po-open-document").click();
  await expect(page).toHaveURL(/\/app\/procurement\/orders\/LOCAL-DEMO-PO-002\/document$/);

  // An approved invoice with no payment recorded: the payment says so, once.
  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-003");
  await expect(page.getByTestId("po-next-action")).toHaveCount(0);
  await expect(page.getByTestId("po-payment-status")).toHaveText("待付款");
  await expect(page.getByTestId("po-progress")).toContainText("全部收货");
  // Nothing in the match needs anyone, so it is one line until it is opened.
  await expect(page.getByTestId("po-match-lines-fold")).toContainText("已匹配");
  await expect(page.getByTestId("po-match-lines")).toHaveCount(0);
  await page.getByTestId("po-match-lines-toggle").click();
  await expect(page.getByTestId("po-match-lines")).toBeVisible();

  await page.goto("/app/procurement/orders/LOCAL-DEMO-PO-002?focus=receiving-invoice-variance");
  await expect(page.getByTestId("po-fulfillment-focus")).toHaveAttribute("data-focus-highlight", "true");
  await capture(page, "04-ai-po-002-focus");

  // The old supplier invoice address opens the bill under Purchasing.
  await page.goto("/app/procurement/invoices/LOCAL-DEMO-INV-001");
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/LOCAL-DEMO-INV-001$/);
  const invoiceDetail = page.getByTestId("supplier-invoice-detail");
  await expect(invoiceDetail).toContainText("LOCAL-DEMO-INV-001");
  await expect(invoiceDetail.getByRole("link", { name: "采购订单 LOCAL-DEMO-PO-001" })).toBeVisible();
  await expect(invoiceDetail.getByRole("link", { name: "收货单 LOCAL-DEMO-GRN-001" })).toBeVisible();
  await expect(invoiceDetail.getByRole("link", { name: "三单匹配 MATCH-LOCAL-DEMO-INV-001" })).toBeVisible();
  // Operational finance is off in this run, so the bill is read-only.
  await expect(page.getByTestId("supplier-invoice-actions").getByRole("button")).toHaveCount(0);

  documentRequests.length = 0;
  await page.goto("/app/procurement/three-way-match/MATCH-LOCAL-DEMO-INV-001");
  const matchDetail = page.getByTestId("procurement-threeWayMatch-detail");
  await expect(matchDetail).toContainText("三单匹配 · LOCAL-DEMO-INV-001");
  await expect(matchDetail.getByRole("link", { name: "采购发票 LOCAL-DEMO-INV-001" })).toBeVisible();
  expect(documentRequests).toContain("/api/procurement/documents/threeWayMatch/MATCH-LOCAL-DEMO-INV-001");
  expect(documentRequests.some((requestUrl) => requestUrl.includes("?type=threeWayMatch"))).toBeFalsy();
  await page.reload();
  await expect(matchDetail).toContainText("三单匹配 · LOCAL-DEMO-INV-001");
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/procurement\/bills\/LOCAL-DEMO-INV-001/);
  await page.goForward();
  await expect(matchDetail).toContainText("三单匹配 · LOCAL-DEMO-INV-001");
  expect(consoleIssues).toEqual([]);

  // A bill that cannot be read says why instead of showing an empty page.
  for (const [id, status, testId, text] of [
    ["ERROR-404", 404, "supplier-invoice-not-found", "未找到这张采购发票"],
    ["ERROR-401", 401, "supplier-invoice-unauthenticated", "登录状态已失效"],
    ["ERROR-403", 403, "supplier-invoice-forbidden", "没有查看这张采购发票的权限"],
    ["ERROR-500", 500, "supplier-invoice-read-error", "加载失败，可重试"],
  ] as const) {
    await page.route(`**/api/finance/supplier-invoices/${id}`, async (route) => {
      await route.fulfill({ status, contentType: "application/json", body: '{"code":"READ_FAILED"}' });
    });
    await page.goto(`/app/procurement/bills/${id}`);
    await expect(page.getByTestId(testId)).toContainText(text);
  }
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await page.route("**/api/finance/supplier-invoices/ERROR-NETWORK", async (route) => {
    await route.abort("failed");
  });
  await page.goto("/app/procurement/bills/ERROR-NETWORK");
  await expect(page.getByTestId("supplier-invoice-read-error")).toContainText("加载失败，可重试");
  await expect(page.getByText("LOCAL-DEMO-INV-001", { exact: true })).toHaveCount(0);

  await page.goto("/app/sales/orders");
  await expect(page.getByTestId("outbound-order-list")).toBeVisible();
  await expect(page.getByText("LOCAL-DEMO-SO-001", { exact: true })).toBeVisible();
  // Redwood Retail also has shipped orders in the walkthrough's history.
  await expect(page.getByRole("row").filter({ hasText: "LOCAL-DEMO-SO-001" })).toContainText("Redwood Retail");
  await expect(page.getByRole("link", { name: "新建销售订单" })).toHaveCount(0);
  await capture(page, "05-sales-orders-readonly");

  await page.goto("/app/sales/orders/LOCAL-DEMO-SO-001");
  await expect(page.getByTestId("outbound-order-workbench")).toBeVisible();
  const salesLine = page.getByRole("row").filter({ hasText: "TST-001" });
  await expect(salesLine).toContainText("Flow Controller");
  // Ordered quantity, shown without the stored fixed scale ("35.0000").
  await expect(salesLine.getByRole("cell").nth(1)).toHaveText("35");
  await capture(page, "06-sales-order-detail");

  await page.goto("/app/sales/orders/new");
  await expect(page.getByTestId("capability-route-blocked")).toContainText("页面暂不可用");
  await expect(page.getByTestId("create-sales-order")).toHaveCount(0);
  await capture(page, "07-sales-order-create-blocked");

  // Walkthrough receipts and shipments are posted: TST-001 ends at 8 pieces
  // plus 20 received on LOCAL-DEMO-GRN-001, under a safety stock of 30 and
  // reorder point of 40; TST-002 at 60 plus 60 and 30 received. The opening
  // stock also covers what the shipment history took out.
  await page.goto("/app/inventory/stock");
  await expect(page.getByTestId("inventory-item-TST-001")).toContainText("28");
  await expect(page.getByTestId("inventory-item-TST-001")).toContainText("30 / 40");
  await expect(page.getByTestId("inventory-item-TST-002")).toContainText("150");
  await capture(page, "08-inventory-stock");

  // Order now is the reorder list's stock position (on hand -
  // reserved + open purchase order lines). TST-002 is 150 on hand plus 115 on
  // order against a reorder point of 270: order now. TST-001's 28 on hand are
  // below its safety stock of 30, but 70 on order (PO-001's 30 left and
  // PO-015's 40) keep it above its reorder point of 40: below safety stock on
  // hand, covered by open orders. The other items are above theirs.
  await page.goto("/app/inventory/stock?signal=attention");
  await expect(page.getByTestId("inventory-item-TST-001")).toContainText("低于安全库存");
  await expect(page.getByTestId("inventory-item-TST-001")).toContainText("已有在途采购覆盖");
  await expect(page.getByTestId("inventory-item-TST-001")).toContainText("30 / 40");
  await expect(page.getByTestId("inventory-item-TST-002")).toContainText("立即下单");
  await expect(page.getByTestId("inventory-item-TST-002")).toContainText("100 / 270");
  await expect(page.getByTestId("inventory-item-TST-003")).toHaveCount(0);
  await capture(page, "09-inventory-attention");

  await page.goto("/app/procurement/workbench");
  // The walkthrough scenario has one submitted purchase request, 21 purchase
  // orders that still need work (35 orders less 11 fully received and 3
  // cancelled) and one supplier invoice held by a match exception,
  // LOCAL-DEMO-INV-001 on PO-001. Since design audit A6 (L1-18 = L7-02) the
  // held invoice is a row of its own, the "Invoice or match issues" queue,
  // as the supplier invoice list's Match exceptions counts it: 22 became 23.
  // PO-001 stays a row once, as open work, without the invoice's chips.
  await expect(page.getByRole("link", { name: /^全部待办: 23,/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^发票或匹配问题: 1,/ })).toBeVisible();
  const workbenchRow = (id: string) => page.getByRole("row").filter({ has: page.getByText(id, { exact: true }) });
  // Statuses read as labels in the interface language, not stored codes.
  await expect(workbenchRow("LOCAL-DEMO-PO-001")).toContainText("部分收货");
  await expect(workbenchRow("LOCAL-DEMO-PO-001")).not.toContainText("partially_received");
  await expect(workbenchRow("LOCAL-DEMO-PO-002")).toContainText("已下达");
  await expect(workbenchRow("LOCAL-DEMO-PO-002")).not.toContainText("issued");
  // The match exception is on the held invoice's row, which names its order.
  await expect(workbenchRow("LOCAL-DEMO-INV-001").getByText("三单匹配异常", { exact: true })).toBeVisible();
  await expect(workbenchRow("LOCAL-DEMO-INV-001")).toContainText("对应 LOCAL-DEMO-PO-001");
  await expect(workbenchRow("LOCAL-DEMO-PO-001").getByText("三单匹配异常", { exact: true })).toHaveCount(0);
  await expect(workbenchRow("LOCAL-DEMO-PO-002").getByText("三单匹配异常", { exact: true })).toHaveCount(0);
  await expect(page.getByText("LOCAL-DEMO-PO-003", { exact: true })).toHaveCount(0);
  await expect(page.getByText("LOCAL-DEMO-PO-030", { exact: true })).toHaveCount(0);
  await capture(page, "10-procurement-workbench");

  // Each posted walkthrough receipt has a receipt movement. The page lists the
  // latest movements, the walkthrough's daily shipments among them, so the
  // recent receipts are checked: TST-001's and the two TST-004 receipts of the
  // last two days.
  await page.goto("/app/inventory/movements");
  // The movement names its receipt and shows the quantity without the stored
  // scale, with the unit it was recorded in (design audit L3-28): pcs is 件
  // on this Chinese page. Stock in is a plus, stock out a minus.
  const receipt = page.getByRole("row").filter({ hasText: "LOCAL-DEMO-GRN-001" });
  await expect(receipt).toContainText("TST-001");
  await expect(receipt.getByRole("cell", { name: "+20 件", exact: true })).toBeVisible();
  for (const recent of ["LOCAL-DEMO-GRN-012", "LOCAL-DEMO-GRN-013"]) await expect(page.getByRole("row").filter({ hasText: recent })).toContainText("TST-004");
  await expect(page.getByRole("row").filter({ hasText: "TST-004" }).first()).toBeVisible();
  await expect(page.getByText(/STATIC-|SKU-01100/)).toHaveCount(0);

  for (const route of ["lots", "serials", "exceptions"]) {
    await page.goto(`/app/inventory/${route}`);
    await expect(page.getByText(/当前工作区暂无|当前没有库存异常/)).toBeVisible();
    await expect(page.getByText(/STATIC-|SKU-01100/)).toHaveCount(0);
  }
});
