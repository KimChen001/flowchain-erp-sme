import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const RFQ_ID = "LOCAL-DEMO-RFQ-001";
const EMPTY_RFQ_ID = "LOCAL-DEMO-RFQ EMPTY";
const exactRfqPath = (id: string) => `/api/procurement/documents/rfq/${encodeURIComponent(id)}`;

async function login(page: Page, request: APIRequestContext) {
  const response = await request.post("/api/auth/login", {
    data: { email: "kim@example.com", name: "Canonical RFQ", company: "Product Recovery" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  return session.token as string;
}

function collectRuntimeIssues(page: Page) {
  const issues: string[] = [];
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) issues.push(message.text());
  });
  page.on("pageerror", (error) => issues.push(error.message));
  return issues;
}

async function expectNoWriteActions(page: Page) {
  const detail = page.getByTestId("canonical-rfq-detail");
  const writeAction = /compare|award|approve|convert|invitation|portal|execute|编辑询价|关闭询价|比较报价|授标|批准供应商|转为 PO|发送邀请/i;
  await expect(
    detail.getByRole("button", { name: writeAction }),
  ).toHaveCount(0);
  await expect(
    detail.getByRole("link", { name: writeAction }),
  ).toHaveCount(0);
}

test("PostgreSQL RFQ list opens the exact canonical detail and preserves browser history", async ({ page, request }) => {
  const token = await login(page, request);
  const runtimeIssues = collectRuntimeIssues(page);
  const documentRequests: string[] = [];
  const allRequests: string[] = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    allRequests.push(`${url.pathname}${url.search}`);
    if (url.pathname.startsWith("/api/procurement/documents")) {
      documentRequests.push(`${url.pathname}${url.search}`);
    }
  });

  await page.goto("/app/procurement/rfq");
  await expect(page.getByTestId(`rfq-id-link-${RFQ_ID}`)).toBeVisible();
  expect(documentRequests).toEqual(["/api/procurement/documents?type=rfq"]);

  await page.getByTestId(`rfq-id-link-${RFQ_ID}`).click();
  await expect(page).toHaveURL(new RegExp(`/app/procurement/rfq/${RFQ_ID}$`));
  const detail = page.getByTestId("canonical-rfq-detail");
  await expect(detail).toBeVisible();
  await expect(detail).toContainText("Flow Controller RFQ");
  await expect(detail.getByText("收集报价", { exact: true })).toBeVisible();
  await expect(detail).toContainText("Jan 10, 2030");
  // Its target price shows the currency, so no field repeats it.
  await expect(page.getByTestId("rfq-lines")).toContainText("CN¥100.00");
  await expect(detail).not.toContainText("币种");
  await expect(detail).toContainText("LOCAL-DEMO-PR-001");

  const line = page.getByTestId("rfq-line-LOCAL-DEMO-RFQL-001");
  await expect(line).toContainText("TST-001");
  await expect(line).toContainText("50");
  await expect(line).toContainText("件");
  await expect(line).toContainText("Jan 15, 2030");
  // The delivery location shows the warehouse name, not its stored id.
  const { options } = await (await request.get("/api/master-data/warehouses/select", { headers: { authorization: `Bearer ${token}` } })).json();
  await expect(line).toContainText(options.find((option: { id: string }) => option.id === "LOCAL-DEMO-WH-001").label);
  await expect(line).not.toContainText("LOCAL-DEMO-WH-001");

  // One line per supplier, with its quote on it, named by the supplier; the
  // quotation's internal id is not shown.
  const quotation = page.getByTestId("rfq-participant-LOCAL-DEMO-SUP-001");
  await expect(quotation).toContainText("Acme Components");
  await expect(quotation).not.toContainText("LOCAL-DEMO-QUOTE-001");
  await expect(quotation).toContainText("已报价");
  await expect(quotation).toContainText("4,900");
  await expect(quotation).toContainText(/Jan 5, 2030, \d{1,2}:30\s?[AP]M/);
  // The line opens in place to the quoted lines and every revision.
  await expect(page.getByTestId("rfq-quotation-line-LOCAL-DEMO-REVLINE-002")).toHaveCount(0);
  await quotation.click();
  await expect(page.getByTestId("rfq-quote-open-LOCAL-DEMO-SUP-001")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("rfq-quotation-line-LOCAL-DEMO-REVLINE-002")).toContainText("TST-001 · 50 件");
  await expect(page.getByTestId("rfq-revision-LOCAL-DEMO-REV-002")).toContainText("报价修订 2 · 当前版本");
  await expect(page.getByTestId("rfq-revision-LOCAL-DEMO-REV-001")).toContainText("报价修订 1 · 历史版本");
  await expect(page.getByTestId("rfq-revision-line-LOCAL-DEMO-REVLINE-001")).toContainText("100");
  // Every quote is typed in by a buyer, so no revision says so.
  await expect(page.getByTestId("canonical-rfq-detail")).not.toContainText(/内部录入|未提供来源/);

  await expect(page.getByTestId("rfq-participant-LOCAL-DEMO-SUP-002")).toContainText("暂无响应");
  await expect(page.getByTestId("rfq-participant-LOCAL-DEMO-SUP-003")).toContainText("不报价");
  await expect(page.getByTestId("rfq-participant-LOCAL-DEMO-SUP-004")).toContainText("已撤回");

  // The request and the order open from the header; no list below repeats them
  // or the quotations.
  await expect(detail.getByRole("link", { name: "LOCAL-DEMO-PR-001" })).toHaveCount(1);
  await expect(detail.getByRole("link", { name: "LOCAL-DEMO-PO-001" })).toHaveCount(1);
  await expect(detail).not.toContainText("LOCAL-DEMO-QUOTE-001");
  await expect(detail).not.toContainText("历史报价修订只读");

  // Nothing is wrong with this RFQ's records, so the page has no notes on them.
  await expect(page.getByTestId("rfq-data-limitations")).toHaveCount(0);
  await expect(page.getByTestId("canonical-rfq-detail")).not.toContainText(/revisionNumber|isLatest|HTTP|invited_internal|内部采购记录/);
  await expectNoWriteActions(page);

  expect(documentRequests.filter((path) => path === "/api/procurement/documents?type=rfq")).toHaveLength(1);
  expect(documentRequests.filter((path) => path === exactRfqPath(RFQ_ID))).toHaveLength(1);
  expect(allRequests.some((path) => /snapshot|fixture/i.test(path))).toBeFalsy();

  await page.goBack();
  await expect(page).toHaveURL(/\/app\/procurement\/rfq$/);
  await expect(page.getByTestId(`rfq-id-link-${RFQ_ID}`)).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/app/procurement/rfq/${RFQ_ID}$`));
  await expect(page.getByTestId("canonical-rfq-detail")).toContainText("Flow Controller RFQ");
  expect(runtimeIssues).toEqual([]);
});

test("direct RFQ refresh uses only the encoded exact endpoint", async ({ page, request }) => {
  await login(page, request);
  const runtimeIssues = collectRuntimeIssues(page);
  const documentRequests: string[] = [];
  const allRequests: string[] = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    allRequests.push(`${url.pathname}${url.search}`);
    if (url.pathname.startsWith("/api/procurement/documents")) {
      documentRequests.push(`${url.pathname}${url.search}`);
    }
  });

  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}`);
  await expect(page.getByTestId("rfq-line-LOCAL-DEMO-RFQL-001")).toContainText("50 件");
  await expect(page.getByTestId("rfq-participant-LOCAL-DEMO-SUP-001")).toContainText("Acme Components");
  await page.reload();
  await page.getByTestId("rfq-quote-open-LOCAL-DEMO-SUP-001").click();
  await expect(page.getByTestId("rfq-quotation-line-LOCAL-DEMO-REVLINE-002")).toBeVisible();

  expect(documentRequests).toEqual([exactRfqPath(RFQ_ID), exactRfqPath(RFQ_ID)]);
  expect(allRequests.some((path) => /snapshot|fixture/i.test(path))).toBeFalsy();
  expect(runtimeIssues).toEqual([]);
});

test("encoded empty RFQ remains a valid authoritative record with subsection empty states", async ({ page, request }) => {
  await login(page, request);
  const runtimeIssues = collectRuntimeIssues(page);
  const documentRequests: string[] = [];
  const allRequests: string[] = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    allRequests.push(`${url.pathname}${url.search}`);
    if (url.pathname.startsWith("/api/procurement/documents")) {
      documentRequests.push(`${url.pathname}${url.search}`);
    }
  });

  await page.goto(`/app/procurement/rfq/${encodeURIComponent(EMPTY_RFQ_ID)}`);
  const detail = page.getByTestId("canonical-rfq-detail");
  await expect(detail).toContainText("Valid RFQ without lines or quotations");
  await expect(page.getByTestId("rfq-lines")).toContainText("当前询价单没有行项目");
  await expect(page.getByTestId("rfq-suppliers")).toContainText("当前询价单没有供应商参与记录");
  await expect(detail).not.toContainText("LOCAL-DEMO-QUOTE-001");
  await expect(detail).not.toContainText("Acme Components");
  await expectNoWriteActions(page);

  expect(documentRequests).toEqual([exactRfqPath(EMPTY_RFQ_ID)]);
  expect(allRequests.some((path) => /snapshot|fixture/i.test(path))).toBeFalsy();
  expect(runtimeIssues).toEqual([]);
});

test("the RFQ list says how many days are left before a due date this week, and how late a passed one is", async ({ page, request }) => {
  await login(page, request);
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  let due = day(4);
  await page.route("**/api/procurement/documents?type=rfq", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const rows = Array.isArray(body) ? body : body.documents ?? body.records ?? body.items;
    for (const row of rows) if (row.id === RFQ_ID) row.dueDate = due;
    await route.fulfill({ response, json: body });
  });
  await page.goto("/app/procurement/rfq");
  const row = page.getByRole("row").filter({ has: page.getByTestId(`rfq-id-link-${RFQ_ID}`) });
  // The workspace's day can be one off the test machine's.
  await expect(row.getByTestId("rfq-days-left")).toHaveText(/^还剩 [345] 天$/);
  due = day(-3);
  await page.reload();
  await expect(row.getByTestId("rfq-days-left")).toHaveText(/^逾期 [234] 天$/);
  // Further off than a week, the date alone says enough.
  due = day(20);
  await page.reload();
  await expect(row).toBeVisible();
  await expect(row.getByTestId("rfq-days-left")).toHaveCount(0);
});

test("a supplier asked before a reply date that has passed is reminded, not invited again", async ({ page, request }) => {
  await login(page, request);
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
  let due = day(-3).slice(0, 10);
  await page.route(`**${exactRfqPath(RFQ_ID)}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const record = body.document ?? body.record ?? body;
    record.dueDate = due;
    for (const supplier of record.suppliers.knownParticipants) supplier.invitedAt = day(-10);
    await route.fulfill({ response, json: body });
  });
  await page.goto(`/app/procurement/rfq/${encodeURIComponent(RFQ_ID)}`);
  const remind = page.getByTestId("rfq-copy-reminder-LOCAL-DEMO-SUP-002");
  await expect(remind).toHaveText("复制催报价邮件");
  await expect(remind).toHaveAttribute("data-note", /我们曾请您在 .+ 前就询价单 .+报价，目前还没有收到：\n- TST-001 [\s\S]*如果不报价，也请告诉我们。/);
  await expect(page.locator('[data-testid^="rfq-copy-invitation-"]')).toHaveCount(0);
  if (process.env.RFQ_SHOTS) for (const width of [728, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByTestId("rfq-suppliers").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.RFQ_SHOTS}/remind-${width}.png` });
  }
  // On a phone a supplier that will not quote has no empty "Delivery" under it.
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.getByTestId("rfq-participant-LOCAL-DEMO-SUP-003").locator("[data-label]")).toHaveCount(0);
  // With a week still to go it is the invitation, by its date.
  due = day(7).slice(0, 10);
  await page.reload();
  await expect(page.getByTestId("rfq-copy-invitation-LOCAL-DEMO-SUP-002")).toHaveText("复制邀请邮件");
  await expect(remind).toHaveCount(0);
});

test("RFQ detail distinguishes 404 401 403 500 and network failures without fallback data", async ({ page, request }) => {
  await login(page, request);
  const documentRequests: string[] = [];
  const allRequests: string[] = [];
  page.on("request", (outgoing) => {
    const url = new URL(outgoing.url());
    allRequests.push(`${url.pathname}${url.search}`);
    if (url.pathname.startsWith("/api/procurement/documents")) {
      documentRequests.push(`${url.pathname}${url.search}`);
    }
  });

  await page.goto("/app/procurement/rfq/RFQ-MISSING-404");
  await expect(page.getByTestId("canonical-rfq-detail-state")).toContainText("找不到该询价单，或该记录不可见");
  await expect(page.getByText("Flow Controller RFQ", { exact: true })).toHaveCount(0);

  for (const [id, status, expected] of [
    ["RFQ-ERROR-401", 401, "登录状态已失效"],
    ["RFQ-ERROR-403", 403, "没有查看该询价单的权限"],
    ["RFQ-ERROR-500", 500, "询价单加载失败，请稍后重试"],
  ] as const) {
    const routePattern = `**${exactRfqPath(id)}`;
    await page.route(routePattern, (route) => route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify({ code: `RFQ_TEST_${status}` }),
    }));
    await page.goto(`/app/procurement/rfq/${id}`);
    const state = page.getByTestId("canonical-rfq-detail-state");
    await expect(state).toContainText(expected);
    await expect(state.getByRole("button", { name: "重试" })).toBeVisible();
    await expect(page.getByText("Flow Controller RFQ", { exact: true })).toHaveCount(0);
    await page.unroute(routePattern);
  }

  const networkPattern = `**${exactRfqPath("RFQ-ERROR-NETWORK")}`;
  await page.route(networkPattern, (route) => route.abort("failed"));
  await page.goto("/app/procurement/rfq/RFQ-ERROR-NETWORK");
  const networkState = page.getByTestId("canonical-rfq-detail-state");
  await expect(networkState).toContainText("无法连接到询价单服务");
  await expect(networkState.getByRole("button", { name: "重试" })).toBeVisible();
  await expect(page.getByText("Flow Controller RFQ", { exact: true })).toHaveCount(0);

  expect(documentRequests.some((path) => path === "/api/procurement/documents?type=rfq")).toBeFalsy();
  expect(allRequests.some((path) => /snapshot|fixture/i.test(path))).toBeFalsy();
});
