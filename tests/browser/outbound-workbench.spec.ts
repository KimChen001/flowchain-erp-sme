import { test, expect, type Page } from "@playwright/test";
import { moreAction, openRecord } from "./outbound-page";
// The item field searches on the server as it is typed (design audit A4,
// L4-01); the first suggestion is chosen.
async function pickFirstItem(page: Page, label: string | RegExp) {
  await page.getByLabel(label).click();
  await page.getByRole("listbox", { name: /^(Matching items|匹配的物料)$/ }).getByRole("option").first().click();
}


// The server numbers a delivery draft DN-YYYYMM-NNNN when it is saved; the
// order page says which number it got.
async function createdShipmentNumber(page: Page) {
  const notice = page.getByTestId("shipment-created-number");
  await expect(notice).toContainText(/DN-\d{6}-\d{4,}/);
  return /DN-\d{6}-\d{4,}/.exec((await notice.textContent()) || "")?.[0] || "";
}

// The customer is typed and chosen from the matches (CustomerPicker.tsx).
async function chooseCustomer(page: Page, label: string | RegExp, search: string, option: string) {
  const field = page.getByRole("combobox", { name: label });
  await field.click();
  await field.fill(search);
  await page.getByRole("option", { name: option }).click();
}

test.describe.configure({ retries: 0 });

test("sales fulfillment workbench closes reserve, shipment, post, and reverse through PostgreSQL", async ({
  page,
  request,
}) => {
  const login = await request.post("/api/auth/login", {
    data: {
      company: "Forged Browser Company",
      email: "kim@example.com",
      name: "Forged",
      role: "admin",
      tenantId: "forged",
    },
  });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);

  await page.goto("/app/sales/orders");
  await expect(page.getByTestId("outbound-order-list")).toBeVisible();
  await page.getByRole("link", { name: "新建销售订单" }).click();
  await page.getByTestId("create-sales-order").click();
  await expect(page.getByLabel("客户", { exact: true })).toHaveAccessibleDescription("请选择客户。");
  await expect(page.getByTestId("sales-order-entry-errors")).toHaveText("请检查标出的字段。");
  await chooseCustomer(page, "客户", "Playwright", "Playwright Customer · CUST-PW");
  // "Net 30" reads as words.
  await expect(page.getByTestId("sales-order-customer-terms")).toHaveText("付款条款：30 天账期");
  await pickFirstItem(page, "物料（第 1 行）");
  await page.getByLabel("数量（第 1 行）").fill("4.0000");
  // Without a price the draft cannot be saved, because it could never be invoiced.
  await page.getByTestId("create-sales-order").click();
  await expect(page.getByLabel("单价（第 1 行）")).toHaveAccessibleDescription("请输入单价，赠品填 0。");
  await page.getByLabel("单价（第 1 行）").fill("12.5000");
  await page.getByTestId("create-sales-order").click();
  await expect(page.getByTestId("outbound-order-workbench")).toBeVisible();
  await expect(page.getByTestId("sales-order-line-price").first()).toContainText("12.5");
  await expect(page.getByText("Playwright Customer").first()).toBeVisible();
  const orderUrl = page.url();
  await page.getByTestId("confirm-sales-order").click();
  await expect(page.getByText("已确认", { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByText("已确认", { exact: true }).first()).toBeVisible();

  await page.getByTestId("open-reserve").click();
  await page.getByLabel("销售订单行").selectOption({ index: 1 });
  await page.getByLabel("库存余额").selectOption({ index: 1 });
  await page.getByLabel("交易数量").fill("4.0000");
  // The preview says what will happen in plain words, not as raw JSON.
  // The unit reads in Chinese: no English unit inside a Chinese sentence.
  await expect(page.getByTestId("outbound-preview-sentence").first()).toContainText(
    "预留 OUT-BROWSER-SKU 4 个。该库位可用量减少 4。",
  );
  await expect(page.getByTestId("outbound-preview-result")).not.toContainText("inventoryMovements");
  await expect(page.getByTestId("confirm-outbound-action")).toHaveText("确认预留");
  await page.getByTestId("confirm-outbound-action").click();
  // The line says what is available, what makes it up, and where it is.
  const available = page.getByTestId("sales-order-lines-table").locator("tbody tr").first().locator("td").last();
  await expect(available).toContainText(/^6在手 10，已预留 4/);
  await expect(available.getByTestId("availability-balance")).toContainText("A-01");
  // The reservations are one line until they are opened, by keyboard too.
  const reservations = page.getByTestId("record-reservations");
  await expect(reservations.locator("table")).toHaveCount(0);
  await expect(reservations).toContainText("1 条");
  await reservations.getByRole("button", { name: /^预留记录/ }).focus();
  await page.keyboard.press("Enter");
  await expect(reservations.locator("tbody tr")).toHaveCount(1);

  await moreAction(page, "open-release");
  await page.getByLabel("预留记录", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel("交易数量").fill("1.0000");
  // No reason is prefilled: the release asks for one before it runs.
  await expect(page.getByLabel("释放原因")).toHaveValue("");
  await page.getByTestId("confirm-outbound-action").click();
  await expect(page.getByLabel("释放原因")).toHaveAccessibleDescription("请输入释放原因。");
  await expect(page.getByLabel("释放原因")).toBeFocused();
  await page.getByLabel("释放原因").fill("Playwright release");
  await page.getByTestId("confirm-outbound-action").click();
  await expect(available).toContainText(/^7在手 10，已预留 3/);

  await page.getByTestId("open-shipment-draft").click();
  await page.getByLabel("销售订单行").selectOption({ index: 1 });
  await page.getByLabel("预留记录", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel("交易数量").fill("3.0000");
  await page.getByTestId("confirm-outbound-action").click();
  const cancelledNumber = await createdShipmentNumber(page);
  await page.getByText(cancelledNumber, { exact: true }).click();
  await expect(page.getByTestId("shipment-workbench")).toBeVisible();
  await page.getByTestId("shipment-more").locator("summary").click();
  await page.getByTestId("open-cancel-shipment").click();
  await page.getByLabel("操作原因").fill("Playwright draft cancelled");
  await page.getByTestId("confirm-shipment-action").click();
  await expect(page.getByText("已取消", { exact: true }).first()).toBeVisible();

  // Opened from the order, Back goes to the order.
  await page.getByTestId("back-to-shipments").click();
  await page.getByTestId("open-shipment-draft").click();
  await page.getByLabel("销售订单行").selectOption({ index: 1 });
  await page.getByLabel("预留记录", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel("交易数量").fill("3.0000");
  await page.getByTestId("confirm-outbound-action").click();
  const postedNumber = await createdShipmentNumber(page);
  expect(postedNumber).not.toBe(cancelledNumber);
  // Putting the order on hold asks first, as cancelling does.
  await moreAction(page, "hold-sales-order");
  await expect(page.getByTestId("hold-order-dialog")).toContainText("暂停订单 SO-");
  await page.getByTestId("hold-order-dialog-confirm").click();
  await expect(page.getByText("暂停", { exact: true }).first()).toBeVisible();
  await page.getByText(postedNumber, { exact: true }).click();
  await expect(page.getByTestId("open-post")).toHaveCount(0);
  const shipmentId = decodeURIComponent(new URL(page.url()).pathname.split("/").pop() || "");
  const postingStateResponse = await request.get(
    `/api/sales/shipments/${shipmentId}/posting-state`,
    { headers: { Authorization: `Bearer ${session.token}` } },
  );
  expect(postingStateResponse.ok()).toBeTruthy();
  const postingState = await postingStateResponse.json();
  const blockedPost = await request.post(
    `/api/sales/shipments/${shipmentId}/post`,
    {
      headers: { Authorization: `Bearer ${session.token}` },
      data: {
        expectedShipmentVersion: postingState.shipment.version,
        idempotencyKey: "browser-held-post",
      },
    },
  );
  expect(blockedPost.status()).toBe(409);
  expect((await blockedPost.json()).code).toBe("SALES_ORDER_ON_HOLD");
  // Opened from the order, Back goes to the order.
  await page.getByTestId("back-to-shipments").click();
  await page.getByTestId("resume-sales-order").click();
  // Resumed: the order can be held again, and its one status says how far
  // reserving got (design audit L7-42: the header shows one status).
  await expect(page.getByTestId("hold-sales-order")).toHaveCount(1);
  await expect(page.getByTestId("sales-order-statuses")).toContainText("部分预留");
  await page.getByText(postedNumber, { exact: true }).click();
  // Posting is one confirmation: the dialog reads its preview as it opens.
  await page.getByTestId("open-post").click();
  await expect(page.getByTestId("confirm-shipment-action")).toBeEnabled();
  await page.getByTestId("confirm-shipment-action").dblclick();
  await expect(page.getByText("已过账", { exact: true }).first()).toBeVisible();
  await openRecord(page, "movements");
  await expect(page.getByTestId("shipment-movement").first()).toContainText("销售出库");
  const postedShipmentUrl = page.url();

  await page.goto(orderUrl);
  await openRecord(page, "movements");
  await page.getByTestId("order-movements-link").click();
  await expect(page).toHaveURL(
    /\/app\/inventory\/movements\?.*relatedSalesOrderId=/,
  );
  await expect(page.getByTestId("inventory-active-filters")).toContainText(
    "销售订单",
  );
  // Movements are listed by type, not id: the seeded opening balance
  // ("期初余额") is outside the order filter and reappears once it is cleared.
  // Read in the table: the movement type filter lists the same names.
  await expect(page.getByRole("table").getByText("期初余额", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "重置", exact: true }).click();
  await expect(page).not.toHaveURL(/relatedSalesOrderId=/);
  await expect(
    page.getByRole("table").getByText("期初余额", { exact: true }).first(),
  ).toBeVisible();

  await page.goto(orderUrl);
  await page.getByTestId("line-stock-link").click();
  await expect(page).toHaveURL(
    /\/app\/inventory\/stock\?.*sku=OUT-BROWSER-SKU/,
  );
  await expect(page.getByTestId("inventory-active-filters")).toContainText(
    "OUT-BROWSER-SKU",
  );
  await expect(
    page.getByTestId("inventory-item-OUT-BROWSER-SKU"),
  ).toContainText("7 个");
  await page.goto(postedShipmentUrl);

  await page.getByTestId("shipment-more").locator("summary").click();
  await page.getByTestId("open-reverse").click();
  await page.getByLabel("操作原因").fill("Playwright reversal");
  await page.getByTestId("confirm-shipment-action").click();
  await expect(page.getByText("已冲销", { exact: true }).first()).toBeVisible();
  await openRecord(page, "movements");
  await expect(page.getByTestId("shipment-movement").last()).toContainText("出库冲销");
  await expect(page.getByTestId("open-reverse")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("已冲销", { exact: true }).first()).toBeVisible();
});

test("warehouse permissions and stale versions fail closed in the browser runtime", async ({
  page,
  request,
  browser,
}) => {
  const login = async (email: string) => {
    const response = await request.post("/api/auth/login", {
      data: { company: "Ignored", email, name: "Ignored" },
    });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const viewer = await login("viewer@example.com");
  const viewerPreview = await request.post(
    "/api/sales/orders/outbound-browser-permission-order/reservations/preview",
    {
      headers: { Authorization: `Bearer ${viewer.token}` },
      data: {
        allocations: [
          {
            salesOrderLineId: "outbound-browser-permission-line",
            warehouseId: "outbound-browser-warehouse",
            location: "A-01",
            quantity: "1",
          },
        ],
      },
    },
  );
  expect(viewerPreview.ok()).toBeTruthy();
  const viewerMutation = await request.post(
    "/api/sales/orders/outbound-browser-permission-order/reservations/reserve",
    {
      headers: { Authorization: `Bearer ${viewer.token}` },
      data: {
        expectedOrderVersion: 0,
        idempotencyKey: "viewer-denied",
        allocations: [
          {
            salesOrderLineId: "outbound-browser-permission-line",
            warehouseId: "outbound-browser-warehouse",
            location: "A-01",
            quantity: "1",
          },
        ],
      },
    },
  );
  expect(viewerMutation.status()).toBe(403);
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, viewer);
  await page.goto("/app/sales/orders/outbound-browser-permission-order");
  await expect(page.getByTestId("availability-view-only")).toContainText("只读");
  await expect(page.getByTestId("open-reserve")).toHaveCount(0);

  const readManager = await login("readonly@example.com");
  const deniedPreview = await request.post(
    "/api/sales/orders/outbound-browser-permission-order/reservations/preview",
    {
      headers: { Authorization: `Bearer ${readManager.token}` },
      data: {
        allocations: [
          {
            salesOrderLineId: "outbound-browser-permission-line",
            warehouseId: "outbound-browser-warehouse",
            location: "A-01",
            quantity: "1",
          },
        ],
      },
    },
  );
  expect(deniedPreview.status()).toBe(404);

  const kim = await login("kim@example.com");
  const kimContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  const kimPage = await kimContext.newPage();
  await kimPage.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, kim);
  await kimPage.goto("/app/sales/orders/outbound-browser-permission-order");
  await kimPage.getByTestId("open-reserve").click();
  const external = await request.post(
    "/api/sales/orders/outbound-browser-permission-order/reservations/reserve",
    {
      headers: { Authorization: `Bearer ${kim.token}` },
      data: {
        expectedOrderVersion: 0,
        idempotencyKey: "external-reserve",
        allocations: [
          {
            salesOrderLineId: "outbound-browser-permission-line",
            warehouseId: "outbound-browser-warehouse",
            location: "A-01",
            quantity: "1",
          },
        ],
      },
    },
  );
  expect(external.ok()).toBeTruthy();
  await kimPage.getByLabel("销售订单行").selectOption({ index: 1 });
  await kimPage.getByLabel("库存余额").selectOption({ index: 1 });
  await kimPage.getByLabel("交易数量").fill("1.0000");
  await kimPage.getByTestId("confirm-outbound-action").click();
  await expect(kimPage.getByRole("alert")).toContainText("订单已发生变化");
  await kimContext.close();
});

// A US user sees the reserve, delivery draft and post shipment dialogs in
// English: each says what it will do in plain words, names the warehouse
// instead of its id, starts from the only line, balance or reservation with
// the quantity still needed, and confirms with a button that names the action.
test("reserve, delivery draft and post shipment read in English with warehouse names", async ({
  page,
  request,
}) => {
  const login = await request.post("/api/auth/login", {
    data: { company: "Browser Company", email: "kim@example.com", name: "Kim" },
  });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  const headers = { Authorization: `Bearer ${session.token}` };
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  await page.route("**/api/me/localization", (route) =>
    route.fulfill({
      json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" },
    }),
  );
  const created = await request.post("/api/sales/orders", {
    headers,
    data: {
      // Confirming needs a customer from Customers (design audit L4-26).
      customerId: "CUST-PW-ID",
      currency: "USD",
      idempotencyKey: "pw-english-order",
      lines: [{ itemId: "outbound-browser-item", quantity: "2", unitPrice: "5" }],
    },
  });
  expect(created.ok()).toBeTruthy();
  const { order } = await created.json();
  const confirmed = await request.post(`/api/sales/orders/${encodeURIComponent(order.id)}/confirm`, {
    headers,
    data: { expectedOrderVersion: order.version, idempotencyKey: "pw-english-confirm" },
  });
  expect(confirmed.ok()).toBeTruthy();

  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  await page.getByTestId("open-reserve").click();
  const reserve = page.getByRole("dialog", { name: "Reserve inventory" });
  await expect(reserve.getByRole("heading", { name: "Reserve inventory" })).toBeVisible();
  // Each option leads with the figure that decides it, so a phone's narrow
  // dropdown still shows it; the line under it has the rest.
  await expect(reserve.getByLabel(/Sales order line/).locator("option:checked")).toHaveText(
    "OUT-BROWSER-SKU · To reserve 2 ea · 浏览器出库物料",
  );
  await expect(reserve.getByTestId("dialog-line-facts")).toHaveText("Ordered 2 ea");
  // Earlier tests reserve some of the seeded 10, so only the shape is fixed.
  await expect(reserve.getByLabel(/Inventory balance/).locator("option:checked")).toHaveText(/^Available \d+ ea · 华东成品仓 \/ A-01$/);
  await expect(reserve.getByTestId("dialog-balance-facts")).toHaveText(/^On hand 10( · Reserved \d+)?$/);
  // What can be reserved: the smaller of what the line needs and what is available, without trailing zeros.
  await expect(reserve.getByLabel("Quantity", { exact: true })).toHaveValue("2");
  // More than is available is named under the field, with the figure, before any request.
  await reserve.getByLabel("Quantity", { exact: true }).fill("12");
  await expect(reserve.getByTestId("outbound-quantity-error")).toHaveText(/^Only \d+ ea available at 华东成品仓 \/ A-01\. Reserve that much or less\.$/);
  await reserve.getByLabel("Quantity", { exact: true }).fill("2");
  await expect(reserve.getByTestId("outbound-dialog-cancel")).toHaveText("Cancel");
  // What will happen is said without a button to press first.
  await expect(reserve.getByRole("button", { name: "Preview" })).toHaveCount(0);
  await expect(page.getByTestId("outbound-preview-sentence")).toHaveText(
    "Reserves 2 ea of OUT-BROWSER-SKU at 华东成品仓 / A-01. Available stock there goes down by 2.",
  );
  await expect(reserve).not.toContainText("Technical details");
  await expect(reserve).not.toContainText("inventoryMovements");
  await expect(reserve).not.toContainText("确认执行");
  await expect(reserve).not.toContainText("预览");
  await expect(page.getByTestId("confirm-outbound-action")).toHaveText("Reserve");
  await page.getByTestId("confirm-outbound-action").click();
  await expect(reserve).toHaveCount(0);

  const workbench = await (await request.get(`/api/sales/orders/${encodeURIComponent(order.id)}/workbench`, { headers })).json();
  const reservationId = workbench.reservations[0].id as string;
  const reservations = await openRecord(page, "reservations");
  await expect(reservations).toContainText("华东成品仓");
  await expect(reservations).not.toContainText(reservationId);
  await expect(reservations).not.toContainText("outbound-browser-warehouse");
  // One record is open at a time; the timeline's line names the last event.
  await expect(page.getByTestId("record-timeline")).toContainText("Stock reserved");
  await openRecord(page, "timeline");
  await expect(reservations.locator("table")).toHaveCount(0);
  await expect(page.getByTestId("outbound-timeline")).toContainText("Stock reserved");
  // The quantity with its unit, the reservation by where it is.
  await expect(page.getByTestId("outbound-timeline")).toContainText("2 ea · 华东成品仓 / A-01");
  // Each reservation reads once: the order's own "reserved" audit row is folded into it.
  await expect(page.getByTestId("outbound-timeline")).not.toContainText("Stock reserved for the order");
  await expect(page.getByTestId("outbound-timeline")).not.toContainText("库存预留");

  await page.getByTestId("open-shipment-draft").click();
  const draft = page.getByRole("dialog", { name: "Create shipment draft" });
  const reservation = draft.getByLabel("Reservations").locator("option:checked");
  await expect(reservation).toHaveText("Free 2 ea · 华东成品仓 / A-01");
  await expect(reservation).not.toContainText(reservationId);
  await expect(draft.getByLabel("Quantity", { exact: true })).toHaveValue("2");
  await expect(draft).not.toContainText("API");
  await expect(page.getByTestId("outbound-preview-sentence")).toHaveText(
    "Creates a shipment for 2 ea of OUT-BROWSER-SKU from 华东成品仓 / A-01. Stock does not change until the shipment is posted.",
  );
  await expect(page.getByTestId("confirm-outbound-action")).toHaveText("Create shipment draft");
  await expect(page.getByTestId("confirm-outbound-action-post")).toHaveText("Create and post");
  await page.getByTestId("confirm-outbound-action").click();
  await expect(draft).toHaveCount(0);

  const deliveryNumber = await createdShipmentNumber(page);
  await expect(page.getByTestId("shipment-created-number")).toHaveText(`Shipment ${deliveryNumber} created.`);
  await page.getByText(deliveryNumber, { exact: true }).click();
  const shipment = page.getByTestId("shipment-workbench");
  // The header names the order, customer, warehouse and date; no "Posted —" placeholders.
  await expect(page.getByTestId("shipment-sales-order")).toContainText(order.orderNumber);
  await expect(page.getByTestId("shipment-customer")).toContainText("Playwright Customer");
  await expect(page.getByTestId("shipment-warehouse")).toContainText("华东成品仓 / A-01");
  await expect(page.getByTestId("shipment-date")).toContainText("Created");
  await expect(page.getByTestId("shipment-status")).toHaveText("Ready to post");
  await expect(shipment).not.toContainText("Posted —");
  await expect(shipment).not.toContainText("Posted record");
  await expect(shipment).not.toContainText(reservationId);
  // One confirmation: the dialog reads what posting moves as it opens.
  await page.getByTestId("open-post").click();
  const post = page.getByRole("dialog", { name: "Post shipment" });
  await expect(page.getByTestId("outbound-preview-sentence")).toHaveText(
    "Ships 2 ea of OUT-BROWSER-SKU from 华东成品仓 / A-01. On hand and reserved both go down by 2.",
  );
  await expect(post).not.toContainText("确认执行");
  await expect(post).not.toContainText("inventoryMovements");
  await expect(page.getByTestId("confirm-shipment-action")).toHaveText("Post shipment");
  await page.getByTestId("confirm-shipment-action").click();
  await expect(post).toHaveCount(0);
  await expect(page.getByTestId("shipment-status")).toContainText("Posted");
  await expect(page.getByTestId("shipment-date")).toContainText("Posted");
  await expect(page.getByTestId("shipment-workbench")).not.toContainText("Reversed —");
  // Goods that left after the promised day say so under the day they left.
  await expect(page.getByTestId("shipment-late")).toHaveCount(0);
  const lateShipment = "**/api/sales/shipments/*/workbench";
  await page.route(lateShipment, async (route) => {
    const response = await route.fetch();
    const detail = await response.json();
    detail.shipment.postedAt = "2026-12-10T12:00:00.000Z";
    detail.salesOrder.promisedDate = "2026-12-07T12:00:00.000Z";
    await route.fulfill({ response, json: detail });
  });
  await page.reload();
  await expect(page.getByTestId("shipment-late")).toHaveText("3 days late");
  await page.unroute(lateShipment);
  await page.reload();
  await expect(page.getByTestId("shipment-late")).toHaveCount(0);
  // Reversing is an undo: a red line of the menu, never the main action.
  await expect(page.getByTestId("open-reverse")).toBeHidden();
  await page.getByTestId("shipment-more").locator("summary").click();
  await expect(page.getByTestId("open-reverse")).toBeVisible();
  await expect(page.getByTestId("open-reverse")).toHaveClass(/text-red-700/);
  await page.keyboard.press("Escape");
  await openRecord(page, "movements");
  await expect(page.getByTestId("shipment-movement")).toContainText("Shipment");
  await expect(page.getByTestId("shipment-movement")).toContainText("华东成品仓 / A-01 · 2 ea shipped out");
  await expect(page.getByTestId("shipment-movement")).not.toContainText("In 0");
  await openRecord(page, "timeline");
  await expect(page.getByTestId("outbound-timeline")).toContainText("Stock shipped out");
  await expect(page.getByTestId("outbound-timeline")).not.toContainText("发货出库流水已创建");

  // The order's timeline reads in the order things happened, on one clock.
  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  await openRecord(page, "timeline");
  const timeline = await page.getByTestId("outbound-timeline").innerText();
  const at = (title: string) => timeline.indexOf(title);
  expect(at("Stock reserved")).toBeGreaterThanOrEqual(0);
  expect(at("Stock reserved")).toBeLessThan(at("Shipment created"));
  expect(at("Shipment created")).toBeLessThan(at("Stock shipped out"));
  expect(at("Stock shipped out")).toBeLessThan(at("Shipment posted"));
  // Shipped in full: no "Not reserved" chip beside "Fulfilled".
  await expect(page.getByTestId("sales-order-statuses")).toContainText("Fulfilled");
  await expect(page.getByTestId("sales-order-statuses")).not.toContainText("Not reserved");

  // The list shows the order's one status, its amount and its promised date.
  await page.goto("/app/sales/orders");
  const status = page.getByTestId(`sales-order-status-${order.id}`);
  await expect(status).toHaveText("Fulfilled");
  const row = page.getByRole("row").filter({ has: status });
  await expect(row).toContainText("$10.00");
  await expect(row).not.toContainText("Not reserved");
  // On a phone each order is a card whose status is that one status, and the
  // order's lines, reservations and movements are cards too.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(status).toHaveAttribute("data-card-role", "status");
  await expect(status).toBeVisible();
  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  const lines = page.getByTestId("sales-order-lines-table");
  await expect(lines.locator("table")).toHaveAttribute("data-list-cards", "");
  await expect(lines.locator('td[data-card-role="title"]')).toContainText("OUT-BROWSER-SKU");
  await expect(lines.locator('td[data-label="Ordered"]')).toHaveText("2");
  // On half a laptop screen no table of the order runs past its card.
  await page.setViewportSize({ width: 728, height: 900 });
  await expect.poll(() => page.locator("main table").evaluateAll((tables) => Math.max(...tables.map((table) => table.scrollWidth - table.parentElement!.clientWidth)))).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(lines.locator('td[data-label="Fulfilled"]')).toBeVisible();
  await expect((await openRecord(page, "reservations")).locator('td[data-card-role="status"]')).toBeVisible();
  await expect((await openRecord(page, "movements")).locator('td[data-card-role="title"]').first()).toHaveText(deliveryNumber);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);
});

// Design audit L4-08, L4-28, L7-25, L7-42: for a two-line order "Reserve
// all" and "Ship all" make one reservation request and one shipment, not one
// per line; the Shipments tab under Sales lists it with both lines; the
// order's steps show where it stands.
test("a note on an order is written, stays after a reload, and is deleted by its author in two steps", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { email: "kim@example.com", name: "Kim", company: "Browser Company" } });
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const created = await request.post("/api/sales/orders", {
    headers: { Authorization: `Bearer ${session.token}` },
    data: { customerId: "CUST-PW-ID", currency: "USD", idempotencyKey: "browser-note-create", lines: [{ itemId: "outbound-browser-item", quantity: "1", unitPrice: "5" }] },
  });
  const { order } = await created.json();
  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  const line = page.getByTestId("record-notes-row");
  await expect(page.getByTestId("record-notes")).toHaveCount(0);
  await line.locator("button[aria-expanded]").first().click();
  const words = page.getByTestId("record-note-text");
  await expect(page.getByTestId("record-note-save")).toBeHidden();
  await words.fill("客户要求周五前到货。\n电话确认过。");
  await page.getByTestId("record-note-save").click();
  await expect(page.getByTestId("record-note")).toHaveCount(1);
  await expect(words).toHaveValue("");
  await page.reload();
  // The closed line shows the newest note.
  await expect(line).toContainText("客户要求周五前到货。 电话确认过。");
  await line.locator("button[aria-expanded]").first().click();
  await page.getByTestId("record-note-delete").click();
  await expect(page.getByTestId("record-note")).toHaveCount(1);
  await page.getByTestId("record-note-delete-confirm").click();
  await expect(page.getByTestId("record-note")).toHaveCount(0);
});

test("reserve all and ship all make one shipment for a two-line order, listed under Sales", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { email: "kim@example.com", name: "Kim", company: "Browser Company" } });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const headers = { Authorization: `Bearer ${session.token}` };
  const created = await request.post("/api/sales/orders", {
    headers,
    data: {
      customerId: "CUST-PW-ID",
      currency: "USD",
      promisedDate: new Date(Date.now() - 4 * 86_400_000).toISOString().slice(0, 10),
      idempotencyKey: "browser-ship-all-create",
      lines: [
        { itemId: "outbound-browser-item", quantity: "1", unitPrice: "5" },
        { itemId: "outbound-browser-item", quantity: "1", unitPrice: "6" },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const { order } = await created.json();
  const confirmed = await request.post(`/api/sales/orders/${encodeURIComponent(order.id)}/confirm`, {
    headers,
    data: { expectedOrderVersion: order.version, idempotencyKey: "browser-ship-all-confirm" },
  });
  expect(confirmed.ok()).toBeTruthy();

  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  await expect(page.getByTestId("sales-order-progress")).toBeVisible();
  await expect(page.getByTestId("sales-order-step-ordered")).toHaveAttribute("data-status", "done");
  await expect(page.getByTestId("sales-order-step-reserved")).toHaveAttribute("data-status", "current");
  // Promised four days ago (one more or less by the workspace's day) and not
  // shipped: late, here and in the list, with how much is left to ship.
  await expect(page.getByTestId("sales-order-late")).toHaveText(/^([345] days late|逾期 [345] 天)$/);
  await expect(page.getByTestId("sales-order-step-shipped")).toContainText(/2 \S+ to ship|待发货 2/);
  await page.goto("/app/sales/orders");
  await expect(page.getByTestId(`sales-order-late-${order.id}`)).toBeVisible();
  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  // One blue button: the next step. Reserving one line is in the menu.
  await expect(page.getByTestId("sales-order-actions").locator("button.bg-blue-600")).toHaveCount(1);
  await expect(page.getByTestId("open-reserve")).toBeHidden();
  await expect(page.locator("#shipments")).toHaveCount(0);
  await expect(page.getByTestId("record-reservations")).toHaveCount(0);
  await page.getByTestId("open-reserve-all").click();
  await expect(page.getByTestId("bulk-plan").getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId("confirm-reserve-all")).toBeEnabled();
  await page.getByTestId("confirm-reserve-all").click();
  await expect(page.getByTestId("sales-order-step-reserved")).toHaveAttribute("data-status", "done");
  // A finished step does not repeat its own name under it.
  await expect(page.getByTestId("sales-order-step-reserved")).toHaveText(/^(Reserved|预留)$/);

  await page.getByTestId("open-ship-all").click();
  await expect(page.getByTestId("bulk-plan").getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId("confirm-ship-all")).toBeEnabled();
  // Whoever may post it creates and posts it in one go: the shipment opens
  // with what the posting changes. Cancel leaves it to be posted later, and a
  // reload does not ask again.
  await page.getByTestId("confirm-ship-all-post").click();
  await expect(page.getByTestId("shipment-workbench")).toBeVisible();
  await expect(page.getByTestId("confirm-shipment-action")).toBeEnabled();
  const number = (await page.getByTestId("shipment-workbench").getByRole("heading", { level: 1 }).innerText()).trim();
  expect(number).toMatch(/^DN-\d{6}-\d{4,}$/);
  await page.getByRole("dialog").getByRole("button", { name: /^(Cancel|取消)$/ }).click();
  await page.reload();
  await expect(page.getByTestId("open-post")).toBeVisible();
  await expect(page.getByTestId("confirm-shipment-action")).toHaveCount(0);
  await page.getByTestId("back-to-shipments").click();
  // One shipment for the order, not one for each line.
  await expect(page.locator('#shipments a[href*="/app/sales/shipments/"]')).toHaveCount(1);
  await expect(page.getByTestId("open-ship-all")).toHaveCount(0);
  // The next step is now that shipment, on its own page.
  await page.getByTestId("open-draft-shipment").click();
  await expect(page.getByTestId("open-post")).toBeVisible();

  // The Shipments tab under Sales lists it, with both lines.
  await page.getByTestId("module-subnav").getByRole("link", { name: "发货单" }).click();
  await expect(page).toHaveURL(/\/app\/sales\/shipments$/);
  await expect(page.getByTestId("shipment-list")).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: number });
  await expect(row).toContainText(order.orderNumber);
  await expect(row).toContainText("2 行");
  await expect(row).toContainText("待过账");
  await row.getByRole("link", { name: number }).click();
  await expect(page.getByTestId("shipment-workbench")).toBeVisible();

  // The stock goes back for the specs after this one.
  const current = await (await request.get(`/api/sales/orders/${encodeURIComponent(order.id)}/workbench`, { headers })).json();
  const cancelled = await request.post(`/api/sales/orders/${encodeURIComponent(order.id)}/cancel`, {
    headers,
    data: { expectedOrderVersion: current.order.version, reason: "Browser test done", idempotencyKey: "browser-ship-all-cancel" },
  });
  expect(cancelled.ok()).toBeTruthy();
});

// Something chosen in the window is saved by "Create and post", so leaving it
// for the shipment asks nothing about losing it. A line with nothing left to
// ship is not offered, and the only one left is chosen.
test("a shipment for one line, changed in its window, is created and opens to be posted", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { email: "kim@example.com", name: "Kim", company: "Browser Company" } });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const headers = { Authorization: `Bearer ${session.token}` };
  const created = await request.post("/api/sales/orders", {
    headers,
    data: {
      customerId: "CUST-PW-ID",
      currency: "USD",
      idempotencyKey: "browser-ship-one-create",
      lines: [
        { itemId: "outbound-browser-item", quantity: "1", unitPrice: "5" },
        { itemId: "outbound-browser-item", quantity: "2", unitPrice: "6" },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const { order } = await created.json();
  const confirmed = await request.post(`/api/sales/orders/${encodeURIComponent(order.id)}/confirm`, {
    headers,
    data: { expectedOrderVersion: order.version, idempotencyKey: "browser-ship-one-confirm" },
  });
  expect(confirmed.ok()).toBeTruthy();
  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  await page.getByTestId("open-reserve-all").click();
  await page.getByTestId("confirm-reserve-all").click();
  await expect(page.getByTestId("sales-order-step-reserved")).toHaveAttribute("data-status", "done");

  const shipOne = async (choose?: number) => {
    await expect(page.getByTestId("sales-order-progress")).toBeVisible();
    const open = page.getByTestId("open-shipment-draft");
    if (!(await open.isVisible())) await page.getByTestId("sales-order-more").click();
    await open.click();
    const line = page.locator("[role=dialog] select").first();
    if (choose) await line.selectOption({ index: choose });
    return line;
  };
  await shipOne(1);
  await page.getByTestId("confirm-outbound-action-post").click();
  await expect(page.getByTestId("shipment-workbench")).toBeVisible();
  await expect(page.getByTestId("confirm-shipment-action")).toBeEnabled();
  await page.getByTestId("confirm-shipment-action").click();
  await expect(page.getByTestId("shipment-status")).toContainText(/Posted|已过账/);

  // One line left: it is the only choice besides the empty one, and is chosen.
  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  const line = await shipOne();
  await expect(line.locator("option")).toHaveCount(2);
  await expect(line.locator("option:checked")).toContainText(/(To ship|待发货) 2 /);
  await expect(page.getByTestId("confirm-outbound-action-post")).toBeEnabled();
});

test("an order is copied to a new one: customer, items, quantities and prices, no date, nothing saved until asked", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { email: "kim@example.com", name: "Kim", company: "Browser Company" } });
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const headers = { Authorization: `Bearer ${session.token}` };
  const created = await request.post("/api/sales/orders", {
    headers,
    data: { customerId: "CUST-PW-ID", currency: "USD", promisedDate: "2027-03-01", idempotencyKey: "browser-copy-create", lines: [{ itemId: "outbound-browser-item", quantity: "7", unitPrice: "5.25" }] },
  });
  expect(created.status()).toBe(201);
  const { order } = await created.json();
  const writes: string[] = [];
  page.on("request", (sent) => { if (sent.method() !== "GET" && sent.url().includes("/api/sales/")) writes.push(sent.url()); });
  await page.goto(`/app/sales/orders/${encodeURIComponent(order.id)}`);
  await moreAction(page, "copy-sales-order");
  await expect(page).toHaveURL(new RegExp(`/app/sales/orders/new\\?from=${order.id}$`));
  await expect(page.getByRole("combobox", { name: "客户" })).toHaveValue(/Playwright Customer/);
  await expect(page.getByLabel("数量（第 1 行）")).toHaveValue("7");
  await expect(page.getByLabel("单价（第 1 行）")).toHaveValue("5.25");
  await expect(page.getByLabel("承诺交期")).toHaveValue("");
  expect(writes).toEqual([]);
  await page.getByTestId("create-sales-order").click();
  await expect(page.getByTestId("outbound-order-workbench")).toBeVisible();
  expect(page.url()).not.toContain(order.id);
});

// The assistant's sales order card (offer_record_actions on a sales order):
// the answer is stubbed, the card reads and changes the real order with the
// user's own clicks, from the draft to the posted shipment.
test("an order is confirmed, reserved, put on a shipment and posted from its card in the chat", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { email: "kim@example.com", name: "Kim", company: "Browser Company" } });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const headers = { Authorization: `Bearer ${session.token}` };
  const send = async (path: string, data: Record<string, unknown>) => {
    const reply = await request.post(path, { headers, data });
    expect(reply.ok(), `${path}: ${await reply.text()}`).toBeTruthy();
    return reply.json();
  };
  const { order } = await send("/api/sales/orders", {
    customerId: "CUST-PW-ID",
    currency: "USD",
    idempotencyKey: "browser-card-create",
    lines: [
      { itemId: "outbound-browser-item", quantity: "1", unitPrice: "5" },
      { itemId: "outbound-browser-item", quantity: "2", unitPrice: "6" },
    ],
  });
  const orderPath = `/api/sales/orders/${encodeURIComponent(order.id)}`;
  const read = async () => (await request.get(`${orderPath}/workbench`, { headers })).json();

  const orderRef = { type: "sales_order", id: order.id, label: order.orderNumber };
  const parts = [
    { type: "text_delta", partId: "p1", text: `You can confirm ${order.orderNumber} in the card below.` },
    { type: "ui", partId: "p2", component: "sales_order_actions", schemaVersion: 1, props: { ref: orderRef, steps: ["confirm"] }, refs: [orderRef] },
    { type: "answer", status: 200, body: { answerSource: "assistant_v2", language: "en-US", conclusion: { title: "", summary: "" }, parts: [{ id: "p1", type: "text" }, { id: "p2", type: "ui", component: "sales_order_actions" }] } },
  ];
  const stream = [{ type: "start", threadId: "thr_order", messageId: "msg_order", model: "stub", language: "en-US" }, ...parts].map((event, seq) => JSON.stringify({ v: 2, seq, ...event })).join("\n");
  await page.route("**/api/ai-runtime/readiness", (route) => route.fulfill({ json: { assistantV2: true, setup: null } }));
  await page.route("**/api/ai-runtime/respond", (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: `${stream}\n` }));
  await page.goto("/app/sales/orders");
  await page.getByTestId("ai-assistant-toggle").click();
  await page.getByTestId("ai-assistant-input").fill("Can this order ship today?");
  await page.getByTestId("ai-assistant-send").click();

  const card = page.getByTestId("ai-v2-sales-order-actions");
  const shot = async (name: string) => { if (process.env.ORDER_CARD_SHOTS) await page.screenshot({ path: `${process.env.ORDER_CARD_SHOTS}/${name}.png` }); };
  await expect(card.getByTestId("ai-v2-sales-row")).toHaveCount(2);
  // The card fits the panel: nothing in it scrolls sideways.
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot("1-draft");
  await card.getByTestId("ai-v2-sales-confirm").click();
  await expect(card.getByTestId("ai-v2-sales-reserve")).toBeVisible();
  await shot("2-reserve");

  // The order changes elsewhere meanwhile: nothing is reserved from the old
  // reading, the card says so, reads the order again, and the next try works.
  const held = await send(`${orderPath}/hold`, { expectedOrderVersion: (await read()).order.version, idempotencyKey: "browser-card-hold" });
  await send(`${orderPath}/resume`, { expectedOrderVersion: held.order.version, idempotencyKey: "browser-card-resume" });
  await card.getByTestId("ai-v2-sales-reserve").click();
  await expect(card.getByTestId("ai-v2-sales-reserve-panel")).toContainText(/The order has changed|订单已发生变化/);
  expect((await read()).reservations).toHaveLength(0);
  await shot("3-changed-elsewhere");
  await card.getByTestId("ai-v2-sales-reserve-confirm").click();
  await expect(card.getByTestId("ai-v2-sales-ship")).toBeVisible();
  await expect(card.getByTestId("ai-v2-sales-reserve-step")).toHaveCount(0);
  await shot("4-ship");
  await card.getByTestId("ai-v2-sales-ship").click();

  // One shipment for both lines; posting it asks once more.
  const toPost = card.getByTestId("ai-v2-sales-post-step");
  await expect(toPost).toContainText(/DN-\d{6}-\d{4,}/);
  await expect(toPost.getByTestId("ai-v2-sales-row")).toHaveCount(2);
  await toPost.getByTestId("ai-v2-sales-post").click();
  await expect(toPost.getByTestId("ai-v2-sales-post-note")).toBeVisible();
  await shot("5-post");
  expect((await read()).shipments[0].postingStatus).toBe("unposted");
  await toPost.getByTestId("ai-v2-sales-post-confirm").click();
  await expect(card).toContainText(/Shipped in full|已全部发货/);
  await shot("6-done");

  const after = await read();
  expect(after.shipments).toHaveLength(1);
  expect(after.shipments[0].postingStatus).toBe("posted");
  expect(after.lines.map((line: { fulfilledQuantity: string }) => Number(line.fulfilledQuantity))).toEqual([1, 2]);
  // The stock goes back for the specs after this one: reversed, it is still
  // reserved for the order until the order is cancelled.
  await send(`/api/sales/shipments/${encodeURIComponent(after.shipments[0].id)}/reverse`, { expectedShipmentVersion: after.shipments[0].version, reason: "Browser test done", idempotencyKey: "browser-card-reverse" });
  await send(`${orderPath}/cancel`, { expectedOrderVersion: (await read()).order.version, reason: "Browser test done", idempotencyKey: "browser-card-cancel" });
});

// Delivery risk says what can fill each short line (stock, then purchase
// orders, then what is not on order) and takes the reader straight to the
// order's Reserve step.
test("a short order says what is in stock and opens its reserve step", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { company: "Browser Company", email: "kim@example.com", name: "Kim" } });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  const headers = { Authorization: `Bearer ${session.token}` };
  const send = async (path: string, data: Record<string, unknown>) => {
    const response = await request.post(path, { headers, data });
    expect(response.ok(), path).toBeTruthy();
    return response.json();
  };
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  let language = "en-US";
  await page.route("**/api/me/localization", (route) =>
    route.fulfill({ json: { languagePreference: language, defaultLanguage: "en-US", effectiveLanguage: language, locale: "en-US", timezone: "America/New_York" } }));
  const confirmed = async (name: string, quantity: string) => {
    const { order } = await send("/api/sales/orders", { customerId: "CUST-PW-ID", currency: "USD", idempotencyKey: `pw-cover-${name}`, lines: [{ itemId: "outbound-browser-item", quantity, unitPrice: "5" }] });
    await send(`/api/sales/orders/${encodeURIComponent(order.id)}/confirm`, { expectedOrderVersion: order.version, idempotencyKey: `pw-cover-confirm-${name}` });
    return order.id as string;
  };
  const small = await confirmed("small", "1");
  const large = await confirmed("large", "5000");
  try {
    await page.goto("/app/sales/risks");
    // More than there is: what is in stock, what nobody has ordered, and where to order it.
    await page.getByTestId(`delivery-risk-open-${large}`).click();
    await expect(page.getByTestId(`delivery-risk-lines-${large}`)).toContainText(/\d+ in stock · [\d,]+ not on order/);
    await expect(page.getByTestId(`delivery-risk-reorder-${large}`)).toHaveAttribute("href", "/app/inventory/reorder");
    // Stock covers it: nothing to order, so no reorder list.
    await page.getByTestId(`delivery-risk-open-${small}`).click();
    await expect(page.getByTestId(`delivery-risk-lines-${small}`).locator('[data-testid^="delivery-risk-cover-"]')).toHaveText("In stock");
    await expect(page.getByTestId(`delivery-risk-reorder-${small}`)).toHaveCount(0);

    // A read that fails says so, and is asked again the next time.
    const coverPath = `**/api/sales-demand/orders/${encodeURIComponent(small)}/cover`;
    await page.route(coverPath, (route) => route.fulfill({ status: 500, json: { code: "X", message: "x" } }));
    await page.reload();
    await page.getByTestId(`delivery-risk-open-${small}`).click();
    await expect(page.getByTestId(`delivery-risk-cover-failed-${small}`)).toBeVisible();
    await expect(page.getByTestId(`delivery-risk-reserve-${small}`)).toHaveCount(0);
    await page.unroute(coverPath);
    await page.getByTestId(`delivery-risk-open-${small}`).click();
    await page.getByTestId(`delivery-risk-open-${small}`).click();
    await expect(page.getByTestId(`delivery-risk-cover-failed-${small}`)).toHaveCount(0);

    // Straight to Reserve, on the line that can have stock; the address is the order's own.
    await page.getByTestId(`delivery-risk-reserve-${small}`).click();
    const reserve = page.getByRole("dialog", { name: "Reserve inventory" });
    await expect(reserve.getByLabel(/Sales order line/).locator("option:checked")).toHaveText(/^OUT-BROWSER-SKU · To reserve 1 ea/);
    await expect(page).toHaveURL(new RegExp(`/app/sales/orders/${encodeURIComponent(small)}$`));
    // Closed, it stays closed after a reload.
    await reserve.getByTestId("outbound-dialog-cancel").click();
    await page.reload();
    await expect(page.getByTestId("open-reserve")).toBeVisible();
    await expect(reserve).toHaveCount(0);

    language = "zh-CN";
    await page.goto("/app/sales/risks");
    await page.getByTestId(`delivery-risk-open-${small}`).click();
    await expect(page.getByTestId(`delivery-risk-lines-${small}`)).toContainText("有现货");
    await expect(page.getByTestId(`delivery-risk-reserve-${small}`)).toHaveText("预留库存");
  } finally {
    for (const id of [small, large]) {
      const { order } = await (await request.get(`/api/sales/orders/${encodeURIComponent(id)}/workbench`, { headers })).json();
      await send(`/api/sales/orders/${encodeURIComponent(id)}/cancel`, { expectedOrderVersion: order.version, reason: "Browser test done", idempotencyKey: `pw-cover-cancel-${id}` });
    }
  }
});
