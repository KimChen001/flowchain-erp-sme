import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const RFQ_ID = "LOCAL-DEMO-RFQ-001";
const exactComparisonPath = (id: string) => `/api/procurement/rfqs/${encodeURIComponent(id)}/comparison`;

async function login(page: Page, request: APIRequestContext, email = "kim@example.com") {
  const response = await request.post("/api/auth/login", {
    data: { email, name: "Canonical RFQ Comparison", company: "Product Recovery" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  return session;
}

function collectRuntimeIssues(page: Page) {
  const issues: string[] = [];
  page.on("console", (message) => { if (["warning", "error"].includes(message.type())) issues.push(message.text()); });
  page.on("pageerror", (error) => issues.push(error.message));
  return issues;
}

test("RFQ detail opens authoritative comparison and preserves history without writes", async ({ page, request }) => {
  await login(page, request);
  const issues = collectRuntimeIssues(page);
  const comparisonRequests: string[] = [];
  const allRequests: string[] = [];
  const writes: string[] = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    const path = `${url.pathname}${url.search}`;
    allRequests.push(path);
    if (url.pathname.startsWith("/api/procurement/rfqs/") && url.pathname.endsWith("/comparison")) comparisonRequests.push(path);
    if (outgoing.method() !== "GET" && url.pathname.startsWith("/api/")) writes.push(`${outgoing.method()} ${path}`);
  });

  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}`);
  await expect(page.getByTestId("rfq-comparison-link")).toBeVisible();
  await page.getByTestId("rfq-comparison-link").click();
  await expect(page).toHaveURL(new RegExp(`/app/procurement/rfq/${RFQ_ID}/comparison$`));
  await expect(page.getByTestId("canonical-rfq-comparison")).toBeVisible();
  // Nothing stands in the way of comparing, so no banner says so.
  await expect(page.getByTestId("rfq-comparison-availability")).toHaveCount(0);
  await expect(page.getByTestId("rfq-comparison-response-LOCAL-DEMO-SUP-001")).toContainText("Acme Components");
  await expect(page.getByTestId("rfq-comparison-response-LOCAL-DEMO-SUP-002")).toContainText("Summit Packaging");
  // Suppliers go by name, and what each price is set against wraps in its column.
  await expect(page.getByTestId("canonical-rfq-comparison")).not.toContainText("LOCAL-DEMO-SUP-00");
  await expect(page.getByTestId("rfq-comparison-revision-LOCAL-DEMO-SUP-001")).toHaveText(/^\d+ · /);
  await expect(page.getByTestId("rfq-comparison-line-matrix")).not.toContainText("LOCAL-DEMO-QUOTE");
  await expect(page.getByTestId("rfq-comparison-line-LOCAL-DEMO-RFQL-001")).toContainText("CN¥98.00");
  await expect(page.getByTestId("rfq-comparison-line-LOCAL-DEMO-RFQL-001")).toContainText("CN¥97.50");
  await expect(page.getByTestId("rfq-comparison-line-LOCAL-DEMO-RFQL-001")).toContainText("Feb 18, 2030");
  // One table: a column for each quote. Both are complete, so no row repeats that.
  const table = page.getByTestId("rfq-comparison-line-matrix");
  await expect(table.getByRole("table")).toHaveCount(1);
  await expect(table.locator("tbody tr:not([data-testid^='rfq-comparison-line-']) th")).toHaveText(["报价总额", "交付日期", "付款条款", "有效期", "报价修订"]);
  await expect(page.getByTestId("rfq-comparison-terms")).toContainText("NET45");
  await expect(page.getByTestId("rfq-comparison-valid")).toContainText("Mar 31, 2030");
  // The second quote's own date is not its line's, so both are shown.
  await expect(page.getByTestId("rfq-comparison-delivery")).toContainText("Feb 20, 2030");
  await expect(page.getByTestId("canonical-rfq-comparison")).not.toContainText("Mar 30, 2030");
  await expect(page.getByTestId("canonical-rfq-comparison")).not.toContainText("Feb 17, 2030");
  await expect(page.getByTestId("rfq-comparison-non-response-LOCAL-DEMO-SUP-003")).toContainText("不报价");
  await expect(page.getByTestId("rfq-comparison-non-response-LOCAL-DEMO-SUP-004")).toContainText("已撤回");
  // Name comes from LOCAL_DEMO_SUPPLIERS in tests/fixtures/workspace/master-data.mjs, the
  // single authority for shared LOCAL-DEMO supplier master data.
  await expect(page.getByTestId("rfq-comparison-non-response-LOCAL-DEMO-SUP-005")).toContainText("Northstar Electronics");
  await expect(table.locator("thead th[data-testid]")).toContainText(["Acme Components", "Summit Packaging"]);
  // Nothing is chosen for the buyer, so there is no award to record yet.
  await expect(table.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(page.getByTestId("rfq-award-decision")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /PO Conversion|转为 PO/i })).toHaveCount(0);
  expect(comparisonRequests).toEqual([exactComparisonPath(RFQ_ID)]);
  expect(allRequests.some((path) => path === "/api/procurement/documents?type=rfq")).toBeFalsy();
  expect(writes).toEqual([]);

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/app/procurement/rfq/${RFQ_ID}$`));
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/app/procurement/rfq/${RFQ_ID}/comparison$`));
  await page.reload();
  await expect(page.getByTestId("rfq-comparison-line-LOCAL-DEMO-RFQL-001")).toBeVisible();
  expect(comparisonRequests).toEqual([exactComparisonPath(RFQ_ID), exactComparisonPath(RFQ_ID), exactComparisonPath(RFQ_ID)]);
  expect(issues).toEqual([]);
});

test("each quoted price is set against the item's own PO history as plain text, and a note is only copied", async ({ page, request }) => {
  await login(page, request);
  const historyRequests: string[][] = [];
  const writes: string[] = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    if (outgoing.method() !== "GET" && url.pathname.startsWith("/api/")) writes.push(`${outgoing.method()} ${url.pathname}`);
  });
  // Every key gets a last PO price of 90 and an average of 2 in its own currency.
  await page.route("**/api/procurement/price-history**", (route) => {
    const keys = new URL(route.request().url()).searchParams.getAll("key");
    historyRequests.push(keys);
    const fact = (currency: string, overrides: Record<string, unknown>) => ({ purchaseOrderId: "PO-0031", orderNumber: "PO-0031", lineId: "PO-0031-L1", supplierId: "s", supplierName: "Acme", unit: "pcs", currency, unitPrice: "90.0000", orderedQuantity: "10.0000", date: "2026-09-14", dateSource: "issue_date", instant: "2026-09-14T15:00:00.000Z", ...overrides });
    return route.fulfill({ json: { timeZone: "America/New_York", priceLabel: "purchase_order_price", histories: keys.map((key) => {
      const [itemId, unit, currency] = key.split("|");
      return { key, itemId, unit: unit || "pcs", unitSource: unit ? "entered" : "item", currency, status: "found", latest: fact(currency, {}), earlier: [fact(currency, { purchaseOrderId: "PO-0020", orderNumber: "PO-0020", lineId: "PO-0020-L1", supplierId: "LOCAL-DEMO-SUP-001", unitPrice: "92.0000" })], average: { unitPrice: "91.0000", n: 2 }, otherCurrencies: [], otherUnits: [], unitNotRecordedCount: 0 };
    }) } });
  });
  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}/comparison`);
  const row = page.getByTestId("rfq-comparison-line-LOCAL-DEMO-RFQL-001");
  // 98 against 90 is +8.9%; 97.5 against 90 is +8.3%. Text only, in the
  // server's supplier order. The session reads Chinese.
  await expect(row).toContainText("对比上次采购订单 CN¥90.00（PO-0031，Sep 14, 2026）：+8.9%；2 笔平均：CN¥91.00");
  await expect(row).toContainText("对比上次采购订单 CN¥90.00（PO-0031，Sep 14, 2026）：+8.3%；2 笔平均：CN¥91.00");
  await expect(row.locator("[data-quote-comparison]")).toHaveCount(2);
  await expect(page.getByTestId("rfq-comparison-line-matrix").locator("thead th[data-testid]")).toContainText(["Acme Components", "Summit Packaging"]);
  expect(historyRequests).toEqual([["LOCAL-DEMO-ITEM-001|pcs|CNY"]]);
  // A request for a better price is drafted for a person to send; FlowChain
  // sends nothing. It says what this supplier quoted and was last ordered from
  // at, never the later order placed with somebody else, nor another quote.
  const note = page.getByTestId("rfq-ask-better-price-LOCAL-DEMO-SUP-001");
  const drafted = String(await note.getAttribute("data-note"));
  expect(drafted).toContain(RFQ_ID);
  expect(drafted).toContain("报价 CN¥98.00；上次向您采购的价格是 CN¥92.00");
  expect(drafted).not.toMatch(/90\.00|91\.00|97\.50|PO-00|Summit/);
  const other = String(await page.getByTestId("rfq-ask-better-price-LOCAL-DEMO-SUP-002").getAttribute("data-note"));
  expect(other).toContain("报价 CN¥97.50");
  expect(other).not.toMatch(/上次|98\.00|Acme/);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
  await note.click();
  await expect(page.getByRole("status").filter({ hasText: /已复制|无法复制/ })).toBeVisible();
  expect(writes).toEqual([]);
});

test("a quoted price in another currency than the item's PO history says it is not comparable", async ({ page, request }) => {
  await login(page, request);
  await page.route("**/api/procurement/price-history**", (route) => route.fulfill({ json: { timeZone: "America/New_York", priceLabel: "purchase_order_price", histories: new URL(route.request().url()).searchParams.getAll("key").map((key) => ({ key, itemId: key.split("|")[0], unit: "pcs", unitSource: "entered", currency: key.split("|")[2], status: "none", latest: null, earlier: [], average: null, otherCurrencies: ["EUR"], otherUnits: [], unitNotRecordedCount: 0 })) } }));
  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}/comparison`);
  await expect(page.getByTestId("rfq-comparison-history-LOCAL-DEMO-RFQL-001-LOCAL-DEMO-SUP-001")).toHaveText("无法比较：以往采购订单以 EUR 计");
  // Still a request for a better price, without an order it cannot be compared with.
  expect(await page.getByTestId("rfq-ask-better-price-LOCAL-DEMO-SUP-001").getAttribute("data-note")).not.toContain("上次");
});

test("multi-currency comparison keeps every response visible without FX or ranking", async ({ page, request }) => {
  await login(page, request);
  const businessRequests: Array<{ method: string; path: string }> = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    if (url.pathname.startsWith("/api/")) businessRequests.push({ method: outgoing.method(), path: url.pathname });
  });

  await page.goto("/app/procurement/rfq/LOCAL-DEMO-RFQ-COMPARISON-MIXED/comparison");
  await expect(page.getByTestId("rfq-comparison-availability")).toContainText("多币种，未折算");
  await expect(page.getByTestId("canonical-rfq-comparison")).toContainText("6 家中 3 家已报价");
  await expect(page.getByTestId("canonical-rfq-comparison")).toContainText("报价币种不同且未换算，总额不能直接比较。");
  // Some quotes cannot be compared, so the table says which and why.
  await expect(page.getByRole("rowheader", { name: "行项目覆盖" })).toBeVisible();
  await expect(page.getByTestId("rfq-comparison-eligibility").getByRole("cell")).toContainText(["可比较", "可比较", "尚未形成有效提交", "历史报价", "已撤回"]);
  // Only a quote that can be awarded can be chosen.
  await expect(page.getByTestId("rfq-comparison-line-matrix").getByRole("button", { name: "选择", exact: true })).toHaveCount(2);
  await expect(page.getByTestId("rfq-comparison-non-response-LOCAL-DEMO-SUP-006")).toContainText("计划参与");
  await expect(page.getByTestId("rfq-comparison-cell-LOCAL-DEMO-RFQL-COMPARISON-MIXED-LOCAL-DEMO-SUP-005")).toContainText("未覆盖");
  await expect(page.getByTestId("rfq-comparison-line-matrix")).toContainText("未能对应到询价单行");
  await expect(page.getByRole("button", { name: /推荐|创建采购订单|转为 PO/i })).toHaveCount(0);
  expect(businessRequests.filter((request) => request.path.endsWith("/comparison"))).toEqual([{ method: "GET", path: exactComparisonPath("LOCAL-DEMO-RFQ-COMPARISON-MIXED") }]);
  expect(businessRequests.some((request) => /fx|exchange|currency-conversion/i.test(request.path))).toBeFalsy();
  expect(businessRequests.some((request) => ["POST", "PUT", "PATCH", "DELETE"].includes(request.method))).toBeFalsy();
});

test("comparison renders empty, draft-only, single, and historical-only states", async ({ page, request }) => {
  await login(page, request);
  for (const [id, availability, context] of [
    ["LOCAL-DEMO-RFQ EMPTY", "暂无可比较的有效报价", "尚无供应商参与记录"],
    ["LOCAL-DEMO-RFQ-COMPARISON-NO-QUOTE", "暂无可比较的有效报价", "尚无报价"],
    ["LOCAL-DEMO-RFQ-COMPARISON-DRAFT", "暂无可比较的有效报价", "还没有哪份已提交的报价覆盖了全部行"],
    ["LOCAL-DEMO-RFQ-COMPARISON-SINGLE", "当前只有 1 个有效报价", "Acme Components"],
    ["LOCAL-DEMO-RFQ-COMPARISON-HISTORICAL", "暂无可比较的有效报价", "历史报价"],
  ] as const) {
    await page.goto(`/app/procurement/rfq/${encodeURIComponent(id)}/comparison`);
    await expect(page.getByTestId("rfq-comparison-availability")).toContainText(availability);
    await expect(page.getByTestId("canonical-rfq-comparison")).toContainText(context);
  }
  await expect(page.getByTestId("rfq-comparison-line-matrix")).toContainText("已撤回");
});

test("comparison page keeps explicit 401, 403, 404, 500 and network states", async ({ page, request }) => {
  await login(page, request);
  for (const [id, status, message] of [
    ["RFQ-ERROR-401", 401, "登录状态已失效"],
    ["RFQ-ERROR-403", 403, "没有查看供应商价格比较的权限"],
    ["RFQ-ERROR-422", 422, "询价单编号格式无效"],
    ["RFQ-ERROR-500", 500, "供应商报价比较加载失败"],
  ] as const) {
    const pattern = `**${exactComparisonPath(id)}`;
    await page.route(pattern, (route) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ code: `RFQ_COMPARISON_TEST_${status}` }) }));
    await page.goto(`/app/procurement/rfq/${id}/comparison`);
    const state = page.getByTestId("canonical-rfq-comparison-state");
    await expect(state).toContainText(message);
    await expect(state.getByRole("button", { name: "重试" })).toBeVisible();
    await page.unroute(pattern);
  }
  await page.goto(`/app/procurement/rfq/${encodeURIComponent("RFQ-MISSING-404")}/comparison`);
  await expect(page.getByTestId("canonical-rfq-comparison-state")).toContainText("找不到该询价单");
  const networkPattern = `**${exactComparisonPath("RFQ-ERROR-NETWORK")}`;
  await page.route(networkPattern, (route) => route.abort("failed"));
  await page.goto(`/app/procurement/rfq/RFQ-ERROR-NETWORK/comparison`);
  await expect(page.getByTestId("canonical-rfq-comparison-state")).toContainText("无法连接到供应商报价比较服务");
  await page.unroute(networkPattern);
});

test("RFQ detail hides comparison navigation without price permission", async ({ page, request }) => {
  await login(page, request, "comparison-viewer@example.com");
  await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
  await expect(page.getByTestId("canonical-rfq-detail")).toBeVisible();
  await expect(page.getByTestId("rfq-comparison-link")).toHaveCount(0);
});

test("authorized user records an explicit reviewed award from the exact quotation revision", async ({ page, request }) => {
  await login(page, request);
  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}/comparison`);
  const panel = page.getByTestId("rfq-award-decision");
  const sections = () => page.getByTestId("canonical-rfq-comparison").locator('[data-testid="rfq-comparison-line-matrix"], [data-testid="rfq-award-decision"]').evaluateAll((all) => all.map((section) => section.getAttribute("data-testid")));
  // The quote is chosen in its own column; the award opens under the table,
  // follows a change of mind, and closes when the choice is taken back.
  await expect(panel).toHaveCount(0);
  const choose = (supplierId: string) => page.getByTestId(`rfq-comparison-choose-${supplierId}`);
  await choose("LOCAL-DEMO-SUP-002").click();
  await expect(panel).toContainText("Summit Packaging");
  await expect(panel).toBeInViewport();
  expect(await sections()).toEqual(["rfq-comparison-line-matrix", "rfq-award-decision"]);
  await choose("LOCAL-DEMO-SUP-002").click();
  await expect(panel).toHaveCount(0);
  await choose("LOCAL-DEMO-SUP-001").click();
  await expect(choose("LOCAL-DEMO-SUP-001")).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toContainText("Acme Components");
  // Without a reason nothing is asked or sent: the field says what is missing.
  await panel.getByTestId("record-rfq-award").click();
  await expect(panel).toContainText(/Say why you chose this quote|请说明选择这份报价的理由/);
  await expect(panel.getByLabel(/Decision reason|决定理由/)).toBeFocused();
  await panel.getByLabel(/Decision reason|决定理由/).fill("Best reviewed balance of price, lead time, and delivery risk.");
  await panel.getByTestId("record-rfq-award").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(panel).toContainText(/Award recorded|已记录授标/);
  // Once recorded, the award is the first thing on the page, and in view.
  expect(await sections()).toEqual(["rfq-award-decision", "rfq-comparison-line-matrix"]);
  await expect(panel).toBeInViewport();
  // Its heading is not under the section tabs, which stay at the top.
  await expect.poll(() => panel.getByRole("heading").first().evaluate((heading) => {
    const box = heading.getBoundingClientRect();
    return heading.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2));
  })).toBe(true);
  await expect(page.getByTestId(/^rfq-comparison-choose-/)).toHaveCount(0);
  await expect(page.getByTestId("rfq-comparison-response-LOCAL-DEMO-SUP-001")).toContainText(/Awarded|已授标/);
  await expect(panel).toContainText("Acme Components");
  await expect(panel).toContainText("CN¥4,900.00");
});

test("RFQ list and comparison use English when the user selects English", async ({ page, request }) => {
  const session = await login(page, request);
  const headers = { Authorization: `Bearer ${session.token}` };
  const profileResponse = await request.get("/api/me/profile", { headers });
  const profile = await profileResponse.json();
  const update = await request.patch("/api/me/profile", { headers, data: { ...profile, languagePreference: "en-US" } });
  expect(update.ok(), await update.text()).toBeTruthy();

  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}`);
  const detail = page.getByTestId("canonical-rfq-detail");
  await expect(detail).toContainText("Compare supplier quotations");
  await expect(detail.getByTestId("rfq-lines")).toContainText("Target price");
  await expect(detail.getByTestId("rfq-suppliers")).toContainText(/Suppliers and quotes\d+ invited · \d+ quoted · \d+ awaiting response/);
  await expect(detail).not.toContainText("About these records");
  await expect(detail).not.toContainText(/比较供应商报价|供应商报价|家已邀请|自行发送/);
  await detail.getByRole("button", { name: /^Open .+'s quote$/ }).first().click();
  await detail.getByRole("button", { name: "Add quote revision" }).first().click();
  const editor = page.getByTestId("rfq-supplier-response-editor");
  await expect(editor).toContainText(/This becomes quote revision \d+; quote revision \d+ stays as it is\./);
  await expect(editor).toContainText("Quoted quantity");
  await expect(page.getByRole("button", { name: "Submit quote" })).toBeVisible();
  await expect(editor).not.toContainText(/新增报价|报价数量|提交报价/);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await page.goto("/app/procurement/rfq");
  await expect(page.getByTestId("procurement-rfq-list")).toContainText("RFQ list");
  await expect(page.getByTestId("procurement-rfq-list")).toContainText("Collecting quotes");
  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}/comparison`);
  const comparison = page.getByTestId("canonical-rfq-comparison");
  await expect(comparison).toContainText("Compare quotes");
  // The page has the facts and the award, no notes about itself.
  await expect(comparison).not.toContainText(/About this comparison|does not rank|not a recommendation|Read-only/);
  await expect(comparison).not.toContainText(/供应商报价|比较报价|付款条款|选择|授标/);
});

test("an expired quote says so, can still be chosen, and comes with a note asking whether it stands", async ({ page, request }) => {
  await login(page, request);
  const issues = collectRuntimeIssues(page);
  const quoteOf = "LOCAL-DEMO-SUP-001";
  const rfqId = "LOCAL-DEMO-RFQ-COMPARISON-MIXED";
  await page.route(`**${exactComparisonPath(rfqId)}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const quote of body.responses) if (quote.supplierId === quoteOf) quote.latestRevision.validUntil = "2026-01-15T00:00:00.000Z";
    await route.fulfill({ response, json: body });
  });
  await page.goto(`/app/procurement/rfq/${rfqId}/comparison`);
  const row = page.getByTestId("rfq-comparison-valid");
  await expect(row.getByTestId(`rfq-comparison-expired-${quoteOf}`)).toHaveText(/^(Expired Jan 15, 2026|Jan 15, 2026 已过期)$/);
  await expect(row.getByTestId(/^rfq-comparison-expired-/)).toHaveCount(1);
  await expect(row.getByTestId(`rfq-ask-still-valid-${quoteOf}`)).toHaveAttribute("data-note", /Jan 15, 2026[\s\S]*(quoted at|报价) /);
  await page.getByTestId(`rfq-comparison-choose-${quoteOf}`).click();
  const panel = page.getByTestId("rfq-award-decision");
  await expect(panel.getByTestId("rfq-award-expired")).toContainText("Jan 15, 2026");
  await panel.getByLabel(/Decision reason|决定理由/).fill("The supplier confirmed the price by phone.");
  await expect(panel.getByTestId("record-rfq-award")).toBeEnabled();
  expect(issues).toEqual([]);
});

test("the price list's MOQ shows under a quoted line and marks a quote for less", async ({ page, request }) => {
  await login(page, request);
  const issues = collectRuntimeIssues(page);
  // Acme's price list asks for at least 60 of the item, Summit's for 40;
  // both quote 50 pcs on the first line. This session reads English.
  await page.route("**/api/master-data/item-suppliers**", (route) => route.fulfill({ json: { rows: [
    { itemId: "LOCAL-DEMO-ITEM-001", supplierId: "LOCAL-DEMO-SUP-001", minimumOrderQuantity: 60 },
    { itemId: "LOCAL-DEMO-ITEM-001", supplierId: "LOCAL-DEMO-SUP-002", minimumOrderQuantity: 40 },
  ], total: 2, limit: 200, offset: 0, truncated: false } }));
  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}/comparison`);
  await expect(page.getByTestId("rfq-comparison-moq-LOCAL-DEMO-RFQL-001-LOCAL-DEMO-SUP-001")).toContainText("MOQ in price list: 60");
  await expect(page.getByTestId("rfq-comparison-moq-LOCAL-DEMO-RFQL-001-LOCAL-DEMO-SUP-001-below")).toContainText("Below MOQ");
  await expect(page.getByTestId("rfq-comparison-moq-LOCAL-DEMO-RFQL-001-LOCAL-DEMO-SUP-002")).toContainText("40");
  await expect(page.getByTestId("rfq-comparison-moq-LOCAL-DEMO-RFQL-001-LOCAL-DEMO-SUP-002-below")).toHaveCount(0);
  expect(issues).toEqual([]);
});
