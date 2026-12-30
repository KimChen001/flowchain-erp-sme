import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const RFQ_ID = "LOCAL-DEMO-RFQ-001";
const SUPPLIER_A = "LOCAL-DEMO-SUP-001";
const SUPPLIER_B = "LOCAL-DEMO-SUP-002";
const LINE_1 = "LOCAL-DEMO-RFQL-001";
const LINE_2 = "LOCAL-DEMO-RFQL-002";
// The editor names a line by its position on the RFQ, not by its id.
const lineName = (lineId: string) => `第 ${lineId === LINE_1 ? 1 : 2} 行`;
const UNSAFE_SCALED_DECIMAL = "90071992547409.1234";
const UNSAFE_SCALED_DECIMAL_WITH_SECOND_LINE = "90071992548434.1234";
const detailPath = (id = RFQ_ID) => `/api/procurement/documents/rfq/${encodeURIComponent(id)}`;
const initialPath = `/api/procurement/rfqs/${encodeURIComponent(RFQ_ID)}/supplier-responses`;
const appendPath = (supplierId: string) => `/api/procurement/rfqs/${encodeURIComponent(RFQ_ID)}/supplier-responses/${encodeURIComponent(supplierId)}/revisions`;

async function login(page: Page, request: APIRequestContext) {
  const response = await request.post("/api/auth/login", {
    data: { email: "kim@example.com", name: "RFQ Response UI", company: "Product Recovery" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  return session;
}

function runtimeIssues(page: Page) {
  const issues: string[] = [];
  page.on("console", (message) => { if (["warning", "error"].includes(message.type())) issues.push(message.text()); });
  page.on("pageerror", (error) => issues.push(error.message));
  return issues;
}

async function selectLine(page: Page, lineId: string, quantity: string, unitPrice: string) {
  const row = page.getByTestId(`rfq-response-editor-line-${lineId}`);
  await row.getByLabel(`报价数量 ${lineName(lineId)}`).fill(quantity);
  await row.getByLabel(`单价 ${lineName(lineId)}`).fill(unitPrice);
}

// A supplier's quote opens under its line: its lines and revisions.
async function openQuote(page: Page, supplierId: string) {
  // Once a quote is saved the page is read again, with every line closed.
  await expect(page.getByTestId("rfq-supplier-response-editor")).toHaveCount(0);
  const toggle = page.getByTestId(`rfq-quote-open-${supplierId}`);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return page.getByTestId("rfq-suppliers").locator("tr").filter({ has: page.getByTestId(/^rfq-quotation-line-/) });
}

async function revise(page: Page, supplierId: string) {
  await openQuote(page, supplierId);
  await page.getByTestId(`rfq-response-action-${supplierId}`).click();
}

test("the response editor shows the item's earlier PO prices beside the unit price and never fills it", async ({ page, request }) => {
  await login(page, request);
  const historyKeys: string[][] = [];
  await page.route("**/api/procurement/price-history**", (route) => {
    const keys = new URL(route.request().url()).searchParams.getAll("key");
    historyKeys.push(keys);
    return route.fulfill({ json: { timeZone: "America/New_York", priceLabel: "purchase_order_price", histories: keys.map((key) => ({
      key, itemId: key.split("|")[0], unit: "pcs", unitSource: "entered", currency: key.split("|")[2], status: "found",
      latest: { purchaseOrderId: "PO-0031", orderNumber: "PO-0031", lineId: "PO-0031-L1", supplierId: "s", supplierName: "Acme", unit: "pcs", currency: key.split("|")[2], unitPrice: "90.0000", orderedQuantity: "10.0000", date: "2026-09-14", dateSource: "issue_date", instant: "2026-09-14T15:00:00.000Z" },
      earlier: [], average: null, otherCurrencies: [], otherUnits: [], unitNotRecordedCount: 0,
    })) } });
  });
  await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
  await page.getByTestId(`rfq-response-action-${SUPPLIER_B}`).click();
  const firstRow = page.getByTestId(`rfq-response-editor-line-${LINE_1}`);
  await expect(page.getByTestId(`rfq-response-price-history-${LINE_1}`)).toContainText("上次采购 CN¥90.00 / 件 · PO-0031 · Sep 14, 2026 · Acme");
  await expect(firstRow.getByLabel(`单价 ${lineName(LINE_1)}`)).toHaveValue("");
  expect(historyKeys[0]).toContain(`LOCAL-DEMO-ITEM-001|pcs|CNY`);
});

test("a half-typed quote is not lost to Escape or a click outside", async ({ page, request }) => {
  await login(page, request);
  await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
  const opener = page.getByTestId(`rfq-response-action-${SUPPLIER_B}`);
  const dialog = page.getByRole("dialog", { name: "录入报价" });
  const question = page.getByTestId("dialog-leave-question");
  // Nothing typed: it closes at once.
  await opener.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await opener.click();
  const price = page.getByTestId(`rfq-response-editor-line-${LINE_1}`).getByLabel(`单价 ${lineName(LINE_1)}`);
  await price.fill("12.5");
  // The question takes the place of the dialog's own buttons.
  await page.keyboard.press("Escape");
  await expect(question).toContainText("这里填写的内容将会丢失。");
  await expect(page.getByTestId("rfq-response-submit")).toBeHidden();
  await expect(question.getByRole("button", { name: "继续编辑" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(price).toHaveValue("12.5");
  await expect(price).toBeFocused();
  await expect(page.getByTestId("rfq-response-submit")).toBeVisible();
  await page.mouse.click(4, 300);
  await question.getByRole("button", { name: "放弃修改" }).click();
  await expect(dialog).toHaveCount(0);
  await opener.click();
  await expect(price).toHaveValue("");
});

test("Back asks in the dialog before a half-typed quote is lost", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await login(page, request);
  await page.goto("/app/procurement/rfq");
  await page.getByTestId("procurement-rfq-list").locator(`a[href$="/procurement/rfq/${RFQ_ID}"]`).first().click();
  const here = new RegExp(`/procurement/rfq/${RFQ_ID}$`);
  await expect(page).toHaveURL(here);
  const opener = page.getByTestId(`rfq-response-action-${SUPPLIER_B}`);
  const dialog = page.getByRole("dialog", { name: "录入报价" });
  const question = page.getByTestId("dialog-leave-question");
  await opener.click();
  const price = page.getByTestId(`rfq-response-editor-line-${LINE_1}`).getByLabel(`单价 ${lineName(LINE_1)}`);
  await price.fill("12.5");
  await page.goBack();
  // One question, in the dialog's own footer.
  await expect(question).toContainText("这里填写的内容将会丢失。");
  await expect(page.getByTestId("unsaved-changes-dialog")).toHaveCount(0);
  await question.getByRole("button", { name: "继续编辑" }).click();
  await expect(page).toHaveURL(here);
  await expect(price).toHaveValue("12.5");
  // Typing on answers it too.
  await page.goBack();
  await expect(question).toBeVisible();
  await price.fill("13");
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(here);
  await page.goBack();
  await question.getByRole("button", { name: "放弃修改" }).click();
  await expect(page).toHaveURL(/\/procurement\/rfq$/);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("procurement-rfq-list")).toBeVisible();
  // Nothing typed: Back goes back.
  await page.goForward();
  await opener.click();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/procurement\/rfq$/);
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("planned Supplier progresses draft to submitted revisions with one idempotent retry", async ({ page, request }) => {
  await login(page, request);
  const issues = runtimeIssues(page);
  const documentReads: string[] = [];
  const commands: Array<{ method: string; path: string; key: string }> = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    const path = `${url.pathname}${url.search}`;
    if (url.pathname.startsWith("/api/procurement/documents")) documentReads.push(path);
    if (url.pathname.includes("/supplier-responses")) commands.push({ method: outgoing.method(), path, key: outgoing.headers()["idempotency-key"] || "" });
  });

  await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
  await expect(page.getByTestId(`rfq-response-action-${SUPPLIER_B}`)).toHaveText(/录入报价/);
  await expect(page.getByTestId("rfq-response-action-LOCAL-DEMO-SUP-003")).toHaveCount(0);
  await expect(page.getByTestId("rfq-response-action-LOCAL-DEMO-SUP-004")).toHaveCount(0);
  await page.getByTestId(`rfq-response-action-${SUPPLIER_B}`).click();
  await expect(page.getByLabel("提交模式", { exact: true })).toHaveCount(0);
  // The dialog names the supplier and the RFQ, never the supplier's id.
  const dialog = page.getByRole("dialog", { name: "录入报价" });
  await expect(dialog).not.toContainText(SUPPLIER_B);
  // A first response starts from the RFQ's requested quantities; prices are
  // never prefilled.
  const firstRow = page.getByTestId(`rfq-response-editor-line-${LINE_1}`);
  await expect(firstRow.getByLabel(`报价数量 ${lineName(LINE_1)}`)).not.toHaveValue("");
  await expect(firstRow.getByLabel(`单价 ${lineName(LINE_1)}`)).toHaveValue("");
  await expect(page.getByTestId("rfq-response-total")).toContainText("—");
  await selectLine(page, LINE_1, "10.0000", "12.3456");
  await expect(page.getByTestId("rfq-response-total")).toContainText("CN¥123.456");
  // A quote is submitted whole; each line still without a price says so, and the first gets the cursor.
  await page.getByTestId("rfq-response-submit").click();
  const missing = page.getByLabel(`单价 ${lineName(LINE_2)}`);
  await expect(page.getByTestId(`rfq-response-editor-line-${LINE_2}`)).toContainText("请填写单价，或先保存草稿。");
  await expect(missing).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator('[data-testid="rfq-supplier-response-editor"] [aria-invalid="true"]').first()).toBeFocused();
  await expect(firstRow).not.toContainText("请填写单价");
  await expect(page.getByTestId("rfq-response-error")).toHaveCount(0);
  expect(commands).toEqual([]);
  if (process.env.CARD_SHOTS) await page.screenshot({ path: `${process.env.CARD_SHOTS}/quote-form-desk.png` });

  let firstAttempt = true;
  await page.route(`**${initialPath}`, async (route) => {
    if (firstAttempt) {
      firstAttempt = false;
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  await page.getByTestId("rfq-response-save-draft").click();
  await expect(page.getByTestId("rfq-response-error")).toContainText("无法连接");
  issues.splice(0);
  await page.getByTestId("rfq-response-save-draft").click();
  await expect(page.getByTestId("rfq-response-notice")).toContainText("报价已保存");
  await page.unroute(`**${initialPath}`);

  const supplierBRevision1 = await openQuote(page, SUPPLIER_B);
  await expect(supplierBRevision1).toHaveCount(1);
  await expect(page.getByTestId(`rfq-participant-${SUPPLIER_B}`)).toContainText("不完整");
  const initialCommands = commands.filter((command) => command.path === initialPath);
  expect(initialCommands).toHaveLength(2);
  expect(initialCommands.every((command) => command.method === "POST")).toBeTruthy();
  expect(initialCommands[0].key).toBeTruthy();
  expect(initialCommands[1].key).toBe(initialCommands[0].key);

  await revise(page, SUPPLIER_B);
  await expect(page.getByTestId("rfq-supplier-response-editor")).toContainText("报价修订 1");
  await selectLine(page, LINE_2, "25.0000", "39.5000");
  await page.getByTestId("rfq-response-submit").click();
  await expect(page.getByTestId("rfq-response-notice")).toBeVisible();
  const supplierBRevision2 = await openQuote(page, SUPPLIER_B);
  await expect(supplierBRevision2).toContainText("报价修订 2 · 当前版本");
  await expect(supplierBRevision2).toContainText("报价修订 1 · 历史版本");
  await expect(page.getByTestId(`rfq-participant-${SUPPLIER_B}`)).toContainText("已报价");

  expect(commands.some((command) => command.path === appendPath(SUPPLIER_B) && command.method === "POST")).toBeTruthy();
  expect(documentReads.filter((path) => path === detailPath()).length).toBeGreaterThanOrEqual(3);
  expect(documentReads.some((path) => path === "/api/procurement/documents?type=rfq")).toBeFalsy();
  expect(issues).toEqual([]);
});

test("submitted quotation preserves date-only values and surfaces a real stale-version conflict", async ({ page, request }) => {
  const session = await login(page, request);
  await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
  await revise(page, SUPPLIER_A);
  await expect(page.getByLabel(`报价数量 ${lineName(LINE_1)}`)).toHaveValue(UNSAFE_SCALED_DECIMAL);
  await expect(page.getByLabel(`单价 ${lineName(LINE_1)}`)).toHaveValue("1.0000");
  await page.getByLabel("报价有效期").fill("2030-03-31");
  await page.getByLabel("整体交付日期").fill("2030-02-20");
  await selectLine(page, LINE_2, "25.0000", "41.0000");
  await page.getByLabel(`行交期 ${lineName(LINE_2)}`).fill("2030-02-18");
  await page.getByTestId("rfq-response-submit").click();
  const supplierARevision3 = await openQuote(page, SUPPLIER_A);
  await expect(supplierARevision3).toContainText("报价修订 3 · 当前版本");
  await expect(supplierARevision3).toContainText("报价修订 2 · 历史版本");
  const detailAfterAppend = await request.get(detailPath(), { headers: { Authorization: `Bearer ${session.token}` } });
  expect(detailAfterAppend.ok()).toBeTruthy();
  const quotationAfterAppend = (await detailAfterAppend.json()).document.quotations.find((item: { supplierId: string }) => item.supplierId === SUPPLIER_A);
  expect(quotationAfterAppend.latestRevision.quotedAmount).toBe(UNSAFE_SCALED_DECIMAL_WITH_SECOND_LINE);
  expect(quotationAfterAppend.latestRevision.lines.find((line: { rfqLineId: string }) => line.rfqLineId === LINE_1).quantity).toBe(UNSAFE_SCALED_DECIMAL);
  expect(quotationAfterAppend.latestRevision.lines.find((line: { rfqLineId: string }) => line.rfqLineId === LINE_1).unitPrice).toBe("1.0000");
  expect(quotationAfterAppend.latestRevision.validity).toBe("2030-03-31");
  expect(quotationAfterAppend.latestRevision.deliveryDate).toBe("2030-02-20");
  expect(quotationAfterAppend.latestRevision.lines.find((line: { rfqLineId: string }) => line.rfqLineId === LINE_2).deliveryDate).toBe("2030-02-18");
  const previousRevision = quotationAfterAppend.revisions.find((revision: { revisionNumber: number }) => revision.revisionNumber === 2);
  expect(previousRevision.lines[0].quantity).toBe(UNSAFE_SCALED_DECIMAL);
  expect(previousRevision.validity).toBe("2030-01-20");
  expect(previousRevision.deliveryDate).toBe("2030-01-14");
  expect(previousRevision.lines[0].deliveryDate).toBe("");

  await page.reload();
  await revise(page, SUPPLIER_A);
  await expect(page.getByLabel("报价有效期")).toHaveValue("2030-03-31");
  await expect(page.getByLabel("整体交付日期")).toHaveValue("2030-02-20");
  await expect(page.getByLabel(`行交期 ${lineName(LINE_2)}`)).toHaveValue("2030-02-18");
  const concurrent = await request.post(appendPath(SUPPLIER_A), {
    headers: { Authorization: `Bearer ${session.token}`, "Idempotency-Key": globalThis.crypto.randomUUID() },
    data: {
      supplierId: SUPPLIER_A,
      expectedVersion: 3,
      submissionMode: "submitted",
      currency: "CNY",
      lines: [
        { rfqLineId: LINE_1, quantity: "50.0000", unitPrice: "97.0000" },
        { rfqLineId: LINE_2, quantity: "25.0000", unitPrice: "40.0000" },
      ],
    },
  });
  expect(concurrent.status()).toBe(201);
  await page.getByLabel(`单价 ${lineName(LINE_1)}`).fill("96.0000");
  await page.getByTestId("rfq-response-submit").click();
  await expect(page.getByTestId("rfq-response-error")).toContainText("这份报价已在别处更改，请重新加载后再继续。");
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect(await openQuote(page, SUPPLIER_A)).toContainText("报价修订 4 · 当前版本");

  await page.goto("/app/procurement/rfq/LOCAL-DEMO-RFQ-CLOSED");
  await expect(page.getByTestId("canonical-rfq-detail")).toContainText("已关闭");
  // No target price on this one, so the currency is named.
  await expect(page.getByTestId("canonical-rfq-detail")).toContainText("币种CNY");
  await expect(page.getByTestId(`rfq-response-action-${SUPPLIER_B}`)).toHaveCount(0);
});

test("the quote form fits a phone: lines as cards, buttons on one line each", async ({ page, request }) => {
  await login(page, request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
  await revise(page, SUPPLIER_A);
  const editor = page.getByTestId("rfq-response-line-editor");
  await expect(editor.getByLabel(`单价 ${lineName(LINE_2)}`)).toBeVisible();
  expect(await editor.evaluate((element) => [element, ...element.querySelectorAll("div")].every((node) => node.scrollWidth <= node.clientWidth + 1))).toBe(true);
  for (const id of ["rfq-response-save-draft", "rfq-response-submit"]) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box && box.height <= 40 && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  }
  if (process.env.CARD_SHOTS) await page.screenshot({ path: `${process.env.CARD_SHOTS}/quote-form-phone.png` });
});

test("an RFQ that still takes quotes: a supplier added, a new due date, and a supplier that will not quote", async ({ page, request }) => {
  await login(page, request);
  const issues = runtimeIssues(page);
  await page.goto(`/app/procurement/rfq/${encodeURIComponent("LOCAL-DEMO-RFQ EMPTY")}`);
  // One more supplier, from the end of the list, in place.
  await page.getByTestId("rfq-invite-supplier-open").click();
  const suppliers = page.getByTestId("rfq-invite-supplier-select");
  await expect(suppliers.locator(`option[value="${SUPPLIER_B}"]`)).toHaveCount(1);
  await suppliers.selectOption(SUPPLIER_B);
  await page.getByTestId("rfq-invite-supplier-save").click();
  const line = page.getByTestId(`rfq-participant-${SUPPLIER_B}`);
  await expect(line).toContainText("计划参与");
  await expect(page.getByTestId("rfq-invite-supplier-open")).toBeVisible();
  // A supplier on the RFQ is not offered again.
  await page.getByTestId("rfq-invite-supplier-open").click();
  await expect(suppliers.locator("option").nth(1)).toHaveCount(1);
  await expect(suppliers.locator(`option[value="${SUPPLIER_B}"]`)).toHaveCount(0);
  await page.getByTestId("rfq-invite-supplier").getByRole("button", { name: "取消" }).click();

  await page.getByTestId("rfq-due-date-change").click();
  const day = page.getByTestId("rfq-due-date-input");
  await day.fill("2020-01-01");
  await expect(page.getByTestId("rfq-due-date-save")).toBeDisabled();
  await day.fill("2031-03-04");
  await page.getByTestId("rfq-due-date-save").click();
  await expect(page.getByTestId("rfq-due-date")).toHaveText("Mar 4, 2031");
  await expect(page.getByTestId("rfq-response-notice")).toContainText("Mar 4, 2031");

  await page.getByTestId("rfq-open-button").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(line).toContainText("暂无响应");
  await page.getByTestId(`rfq-supplier-more-${SUPPLIER_B}`).locator("summary").click();
  await page.getByTestId(`rfq-supplier-decline-${SUPPLIER_B}`).click();
  await page.getByTestId("confirm-dialog-field").fill("二月前没有产能");
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(line).toContainText("不报价");
  await expect(page.getByTestId(`rfq-decline-reason-${SUPPLIER_B}`)).toHaveText("二月前没有产能");
  await expect(page.getByTestId(`rfq-response-action-${SUPPLIER_B}`)).toHaveCount(0);
  // It is stored, and can be taken back.
  await page.reload();
  await expect(page.getByTestId(`rfq-decline-reason-${SUPPLIER_B}`)).toHaveText("二月前没有产能");
  await page.getByTestId(`rfq-supplier-more-${SUPPLIER_B}`).locator("summary").click();
  await page.getByTestId(`rfq-supplier-reopen-${SUPPLIER_B}`).click();
  await expect(line).toContainText("暂无响应");
  await expect(page.getByTestId(`rfq-response-action-${SUPPLIER_B}`)).toBeVisible();
  expect(issues).toEqual([]);

  // Changed elsewhere meanwhile: said beside the date, and nothing is lost.
  await page.getByTestId("rfq-due-date-change").click();
  await page.route("**/api/procurement/rfqs/*/change", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "VERSION_CONFLICT" }) }));
  await day.fill("2031-05-06");
  await page.getByTestId("rfq-due-date-save").click();
  await expect(page.getByTestId("rfq-due-date-error")).toBeVisible();
  await expect(day).toHaveValue("2031-05-06");
});

test("response editor renders explicit command failures safely", async ({ page, request }) => {
  await login(page, request);
  const cases = [
    { status: 401, code: "AUTHENTICATION_REQUIRED", expected: "登录已失效" },
    { status: 403, code: "AUTHORIZATION_DENIED", expected: "你的角色无权查看或修改此内容" },
    { status: 404, code: "SUPPLIER_NOT_FOUND", expected: "此工作区中已找不到该询价单或供应商" },
    { status: 409, code: "RFQ_RESPONSE_CONCURRENCY_CONFLICT", expected: "这份报价已在别处更改" },
    { status: 409, code: "RFQ_RESPONSE_AWARD_EXISTS", expected: "该询价单已授标，报价不能再更改" },
    { status: 422, code: "RFQ_RESPONSE_DECIMAL_INVALID", expected: "有数量或单价无效" },
    { status: 500, code: "RFQ_SUPPLIER_RESPONSE_COMMAND_FAILED", expected: "服务暂时不可用" },
  ];
  for (const item of cases) {
    await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
    await revise(page, SUPPLIER_A);
    await selectLine(page, LINE_2, "25.0000", "40.0000");
    const pattern = `**${appendPath(SUPPLIER_A)}`;
    await page.route(pattern, (route) => route.fulfill({ status: item.status, contentType: "application/json", body: JSON.stringify({ code: item.code }) }));
    await page.getByTestId("rfq-response-save-draft").click();
    await expect(page.getByTestId("rfq-response-error")).toContainText(item.expected);
    await page.unroute(pattern);
  }
  await page.goto(`/app/procurement/rfq/${RFQ_ID}`);
  await revise(page, SUPPLIER_A);
  await selectLine(page, LINE_2, "25.0000", "40.0000");
  const networkPattern = `**${appendPath(SUPPLIER_A)}`;
  await page.route(networkPattern, (route) => route.abort("failed"));
  await page.getByTestId("rfq-response-save-draft").click();
  await expect(page.getByTestId("rfq-response-error")).toContainText("无法连接");
  await page.unroute(networkPattern);
});
