import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { moreAction, openRecord } from "./outbound-page";
// The item field searches on the server as it is typed (design audit A4,
// L4-01); the first suggestion is chosen.
async function pickFirstItem(page: Page, label: string | RegExp) {
  await page.getByLabel(label).click();
  await page.getByRole("listbox", { name: /^(Matching items|匹配的物料)$/ }).getByRole("option").first().click();
}


// A confirmed, reserved sales order is cancelled from its workbench: the
// server previews what it releases, the reason is required, and afterwards the
// order is cancelled with its reservation released.
test("a reserved sales order is cancelled from its workbench", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { company: "Browser Company", email: "kim@example.com", name: "Kim" } });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const api = async (path: string) => (await request.get(path, { headers: { Authorization: `Bearer ${session.token}` } })).json();

  await page.goto("/app/sales/orders");
  await page.getByRole("link", { name: /New sales order|新建销售订单/ }).click();
  const customer = page.getByRole("combobox", { name: /^(Customer|客户)$/ });
  await customer.click();
  await customer.fill("CUST-CANCEL");
  await page.getByRole("option", { name: "Cancelling Customer · CUST-CANCEL" }).click();
  await pickFirstItem(page, /^(Item, line 1|物料（第 1 行）)$/);
  await page.getByLabel(/^(Quantity, line 1|数量（第 1 行）)$/).fill("2.0000");
  await page.getByLabel(/^(Unit price, line 1|单价（第 1 行）)$/).fill("8.0000");
  await page.getByTestId("create-sales-order").click();
  await expect(page.getByTestId("outbound-order-workbench")).toBeVisible();
  const orderId = decodeURIComponent(page.url().split("/").pop() || "");
  await page.getByTestId("confirm-sales-order").click();
  await expect(page.getByTestId("open-reserve")).toBeVisible();
  await page.getByTestId("open-reserve").click();
  await page.getByLabel(/Sales order line|销售订单行/).selectOption({ index: 1 });
  await page.getByLabel(/Inventory balance|库存余额/).selectOption({ index: 1 });
  await page.getByLabel(/Transaction quantity|交易数量/).fill("2.0000");
  await page.getByTestId("confirm-outbound-action").click();
  await expect.poll(async () => (await api(`/api/sales/orders/${encodeURIComponent(orderId)}/workbench`)).order.reservationStatus).toBe("fully_reserved");

  await moreAction(page, "open-cancel-order");
  const panel = page.getByTestId("cancel-order-panel");
  await expect(panel).toBeVisible();
  // What cancelling undoes is said as the dialog opens.
  await expect(page.getByTestId("cancel-order-preview")).toContainText(/\(2\)|（2）/);
  // Without a reason the order is not cancelled: the field says so.
  await page.getByTestId("confirm-cancel-order").click();
  await expect(page.getByTestId("cancel-order-reason")).toHaveAttribute("aria-invalid", "true");
  await expect(panel).toBeVisible();
  await page.getByTestId("cancel-order-reason").fill("Customer cancelled the order");
  await page.getByTestId("confirm-cancel-order").click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("open-cancel-order")).toHaveCount(0);
  await expect(page.getByTestId("open-reserve")).toHaveCount(0);

  const workbench = await api(`/api/sales/orders/${encodeURIComponent(orderId)}/workbench`);
  expect(workbench.order.workflowStatus).toBe("cancelled");
  expect(workbench.order.reservationStatus).toBe("not_reserved");
  expect(workbench.reservations.every((reservation: { status: string }) => reservation.status === "released")).toBe(true);
});

// Signs the page in and makes an order of three at $8, reserved in full, one of
// them shipped.
async function partlyShippedOrder(page: Page, request: APIRequestContext, key: string) {
  const login = await request.post("/api/auth/login", { data: { company: "Browser Company", email: "kim@example.com", name: "Kim" } });
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  const headers = { Authorization: `Bearer ${session.token}` };
  const post = async (path: string, data: Record<string, unknown>) => {
    const response = await request.post(path, { headers, data: { ...data, idempotencyKey: `${key}:${path}` } });
    expect(response.ok(), `${path}: ${await response.text()}`).toBeTruthy();
    return response.json();
  };
  const created = await post("/api/sales/orders", { customerId: "CUST-CANCEL-ID", currency: "USD", lines: [{ itemId: "outbound-browser-item", quantity: "3", unitPrice: "8" }] });
  const orderId: string = created.order.id, base = `/api/sales/orders/${encodeURIComponent(orderId)}`;
  const workbench = async () => (await request.get(`${base}/workbench`, { headers })).json();
  const confirmed = await post(`${base}/confirm`, { expectedOrderVersion: created.order.version });
  const line = (await workbench()).lines[0];
  const reserved = await post(`${base}/reservations/reserve`, { expectedOrderVersion: confirmed.order.version, allocations: [{ salesOrderLineId: line.id, warehouseId: "outbound-browser-warehouse", location: "A-01", quantity: "3" }] });
  const drafted = await post(`${base}/shipments`, { expectedOrderVersion: reserved.salesOrder.version, lines: [{ salesOrderLineId: line.id, allocations: [{ reservationId: reserved.reservations[0].id, quantity: "1" }] }] });
  await post(`/api/sales/shipments/${encodeURIComponent(drafted.shipment.id)}/post`, { expectedShipmentVersion: drafted.shipment.version });
  const before = await workbench();
  expect([before.order.workflowStatus, before.order.fulfillmentStatus]).toEqual(["confirmed", "partially_fulfilled"]);
  return { orderId, workbench };
}

// An order that shipped in part: what is left is closed with a listed reason,
// its stock is free again, and the order can be reopened.
test("what is left of a partly shipped order is closed, then reopened", async ({ page, request }) => {
  const { orderId, workbench } = await partlyShippedOrder(page, request, "close-spec");

  // The list has one status filter: the status its rows show.
  const { order } = await workbench();
  const row = page.getByTestId("outbound-order-list").locator("tbody tr", { hasText: order.orderNumber });
  const status = page.getByRole("combobox", { name: /^(Status|状态)$/ });
  await page.goto("/app/sales/orders");
  await expect(row).toBeVisible();
  await expect(page.getByRole("combobox", { name: /Workflow status|Reservation status|Fulfillment status|流程状态|预留状态|履约状态/ })).toHaveCount(0);
  await status.selectOption("partially_fulfilled");
  await expect(page).toHaveURL(/status=partially_fulfilled/);
  await expect(row).toBeVisible();
  await status.selectOption("ready_to_ship");
  await expect(row).toHaveCount(0);
  // Today opens the orders with something still to ship.
  await page.goto("/app/sales/orders?status=unshipped");
  await expect(row).toBeVisible();
  await expect(status).toHaveValue("unshipped");
  // A link saved with one of the stored statuses still narrows the list, and says so.
  await page.goto("/app/sales/orders?workflowStatus=cancelled");
  await expect(page.getByTestId("sales-order-demand-filters")).toContainText(/Cancelled|已取消/);
  await expect(row).toHaveCount(0);
  await page.getByTestId("sales-order-demand-filters").getByRole("button").click();
  await expect(row).toBeVisible();

  await page.goto(`/app/sales/orders/${encodeURIComponent(orderId)}`);
  await moreAction(page, "open-close-order");
  const panel = page.getByTestId("close-order-panel");
  await expect(panel.getByTestId("close-order-lines")).toContainText(/OUT-BROWSER-SKU\s*2/);
  await expect(panel.getByTestId("confirm-close-order")).toBeDisabled();
  // A reason outside the list needs a note.
  await panel.getByTestId("close-order-reason").selectOption("other");
  await expect(panel.getByTestId("confirm-close-order")).toBeDisabled();
  await panel.getByTestId("close-order-reason").selectOption("cannot_supply");
  await panel.getByTestId("close-order-note").fill("Supplier stopped making it");
  await panel.getByTestId("confirm-close-order").click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("sales-order-statuses")).toContainText(/Closed|已关闭/);
  await expect(page.getByTestId("sales-order-close-reason")).toContainText("Supplier stopped making it");
  await expect(page.getByTestId("sales-order-line-closed")).toContainText("2");
  await expect(page.getByTestId("open-reserve")).toHaveCount(0);
  const closed = await workbench();
  expect([closed.order.workflowStatus, closed.order.reservationStatus, closed.lines[0].remainingToFulfill]).toEqual(["closed", "not_reserved", "0.0000"]);

  await page.getByTestId("reopen-sales-order").click();
  await page.getByTestId("reopen-order-dialog").getByRole("button", { name: /^(Reopen order|重新打开)$/ }).click();
  await expect(page.getByTestId("open-close-order")).toHaveCount(1);
  await expect(page.getByTestId("sales-order-line-closed")).toHaveCount(0);
  expect((await workbench()).order.workflowStatus).toBe("confirmed");
});

// A confirmed order is changed in one dialog: it says what the change releases,
// asks why, keeps what shipped, and the page then shows what changed.
test("a partly shipped order is changed: a lower quantity, a new line, and closed when nothing is left", async ({ page, request }) => {
  const { orderId, workbench } = await partlyShippedOrder(page, request, "change-spec");
  await page.goto(`/app/sales/orders/${encodeURIComponent(orderId)}`);
  await moreAction(page, "open-change-order");
  const form = page.getByTestId("so-change-form"), save = page.getByTestId("so-change-save");
  const lines = form.getByTestId("so-change-line-OUT-BROWSER-SKU");
  const quantity = (index: number) => lines.nth(index).getByTestId("so-change-quantity-OUT-BROWSER-SKU");
  // Nothing typed yet: nothing is saved.
  await save.click();
  await expect(page.getByTestId("so-change-message")).toContainText(/Nothing has changed yet|尚未修改/);
  // The only line, and part of it shipped: it cannot be removed.
  await expect(lines.getByRole("button", { name: /Remove|移除/ })).toHaveCount(0);
  await quantity(0).fill("0.5");
  await save.click();
  await expect(lines).toContainText(/At least 1: that much has shipped|不能少于已发货的 1/);
  await quantity(0).fill("2");
  await expect(form.getByTestId("so-change-released")).toContainText("1");
  await form.getByTestId("so-change-add").click();
  await form.getByTestId("so-change-new-line").getByRole("combobox").click();
  await page.getByRole("listbox", { name: /^(Matching items|匹配的物料)$/ }).getByRole("option").first().click();
  await form.getByTestId("so-change-new-quantity").fill("4");
  await form.getByTestId("so-change-new-price").fill("5.5");
  await form.getByTestId("so-change-date").fill("2027-02-01");
  await expect(form.getByTestId("so-change-total")).toContainText(/24\.00.*38\.00/);
  // Why it is changed is asked for.
  await save.click();
  await expect(form).toContainText(/Say why the order changes|请填写修改原因/);
  await form.getByTestId("so-change-reason").fill("Customer asked for less");
  await save.click();
  await expect(form).toHaveCount(0);
  await openRecord(page, "timeline");
  await expect(page.getByTestId("order-change-lines")).toContainText(/quantity 3 → 2|数量 3 → 2/);
  await expect(page.getByTestId("outbound-timeline")).toContainText("Customer asked for less");
  const changed = await workbench();
  expect(changed.lines.map((line: { orderedQuantity: string; reservedQuantity: string }) => [line.orderedQuantity, line.reservedQuantity])).toEqual([["2.0000", "1.0000"], ["4.0000", "0.0000"]]);
  expect([changed.order.workflowStatus, changed.order.promisedDate.slice(0, 10)]).toEqual(["confirmed", "2027-02-01"]);

  // The new line is taken off again and the first lowered to what shipped.
  await moreAction(page, "open-change-order");
  await lines.nth(1).getByRole("button", { name: /Remove|移除/ }).click();
  await quantity(0).fill("1");
  await expect(page.getByTestId("so-change-message")).toContainText(/Nothing is left to ship|没有剩余待发货/);
  await form.getByTestId("so-change-reason").fill("The rest is not needed");
  await save.click();
  await expect(form).toHaveCount(0);
  await expect(page.getByTestId("sales-order-statuses")).toContainText(/Fulfilled|已履约/);
  await expect(page.getByTestId("open-change-order")).toHaveCount(0);
  const closed = await workbench();
  expect([closed.order.workflowStatus, closed.order.reservationStatus, closed.lines.length]).toEqual(["closed", "not_reserved", 1]);
});
