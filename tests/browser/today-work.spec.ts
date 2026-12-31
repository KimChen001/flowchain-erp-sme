import { expect, test, type Page } from "@playwright/test";

// Today on the US walkthrough (PLAYWRIGHT_PRODUCT_RECOVERY_DB): the work that
// needs doing, from the same rules as the open purchase orders report and the
// reorder list, earliest date first, each row linking to its record; status
// tiles that count real rows; and recent documents of every type with one
// date format. The empty-workspace checklist is in today-first-run.spec.ts.

const CJK = /[㐀-鿿]/;

async function signIn(page: Page, language: "en-US" | "zh-CN" = "en-US") {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "Today walkthrough", company: "FlowChain" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route("**/api/me/localization", (route) => route.fulfill({
    json: { languagePreference: language, defaultLanguage: "en-US", effectiveLanguage: language, locale: "en-US", timezone: "America/New_York" },
  }));
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  return { authorization: `Bearer ${session.token}` };
}

type WorkItem = { kind: string; recordId: string; label: string; date: string | null; overdueDays: number; href: string };
type Decisions = { available: boolean; waiting?: Array<{ key: string; row: WorkItem; draft: any }>; setAside?: Array<{ key: string; row: WorkItem }> };
type Overview = { today: string; workItems: WorkItem[]; workTotal: number; workByKind: Record<string, number>; overdue: number; todayChanges: number; firstRun: unknown; decisions: Decisions; recentDocuments: Array<{ type: string; number: string; updatedAt: string }> };

// Today's work: every row, earliest date first, those with a prepared next
// step among them (owner 12/30: one list), less those set aside. The server
// sends the earliest rows of a kind and every prepared step.
function split(overview: Overview) {
  const waiting = overview.decisions?.available ? overview.decisions.waiting || [] : [];
  const aside = overview.decisions?.available ? overview.decisions.setAside || [] : [];
  const keyOf = (row: WorkItem) => `${row.kind}:${row.recordId}`;
  const asideKeys = new Set(aside.map((entry) => entry.key));
  const sent = overview.workItems.filter((item) => !asideKeys.has(keyOf(item)));
  const extra = waiting.map((entry) => entry.row).filter((row) => !sent.some((item) => keyOf(item) === keyOf(row)));
  return {
    waiting,
    work: [...sent, ...extra].sort((a, b) => (a.date || "9999-12-31").localeCompare(b.date || "9999-12-31")),
    prepared: new Set(waiting.map((entry) => entry.key)),
    keyOf,
    // All of a kind, also the rows past those sent.
    ofKind: (kind: string) => overview.workByKind[kind] - [...asideKeys].filter((key) => key.startsWith(`${kind}:`)).length,
    // Needs action and Overdue count the same rows (design audit L6-03).
    workTotal: overview.workTotal - asideKeys.size,
    overdue: overview.overdue - aside.filter((entry) => entry.row.overdueDays > 0).length,
  };
}

test("Today lists the walkthrough's work from the report and reorder rules, earliest date first", async ({ page }) => {
  const headers = await signIn(page);
  const overview: Overview = await (await page.request.get("/api/home/overview", { headers })).json();
  const report = await (await page.request.get("/api/reports/open-purchase-orders?export=true", { headers })).json();
  const reorder = await (await page.request.get("/api/inventory/reorder-list", { headers })).json();

  // The same day as the report, and the same overdue and due-soon orders.
  expect(overview.today).toBe(report.asOf);
  const ids = (kind: string) => overview.workItems.filter((item) => item.kind === kind).map((item) => item.recordId).sort();
  const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  const reportOverdue = report.exportRows.filter((row: any) => row.isOpen && row.overdueDays > 0).map((row: any) => row.id).sort();
  const reportDue = report.exportRows.filter((row: any) => row.isOpen && !(row.overdueDays > 0) && row.dueDate && days(report.asOf, row.dueDate) >= 0 && days(report.asOf, row.dueDate) <= 7).map((row: any) => row.id).sort();
  expect(reportOverdue.length).toBeGreaterThan(0);
  expect(ids("purchase_order_overdue")).toEqual(reportOverdue);
  expect(ids("purchase_order_due")).toEqual(reportDue);
  // The reorder list's "order now" items, no more and no fewer.
  expect(overview.workItems.filter((item) => item.kind === "reorder_now").map((item) => item.label).sort()).toEqual(reorder.rows.filter((row: any) => row.orderNow).map((row: any) => row.sku).sort());
  // Bills waiting for their match, and the confirmed sales order still to reserve.
  expect(ids("bill_to_match").length).toBeGreaterThan(0);
  expect(overview.workItems.some((item) => item.kind === "sales_order_to_reserve" && item.label === "LOCAL-DEMO-SO-001")).toBe(true);
  // An RFQ every supplier has quoted on waits for its award.
  expect(ids("rfq_to_award")).toContain("LOCAL-DEMO-RFQ-AWARD-001");
  // Earliest date first; rows without a date last.
  const dates = overview.workItems.map((item) => item.date || "9999-12-31");
  expect(dates).toEqual([...dates].sort());
  // On the walkthrough every step of the first-day checklist is done.
  expect(overview.firstRun).toBeNull();

  // The drafted kinds, each row with its draft.
  const parts = split(overview);
  expect(overview.decisions.available).toBe(true);
  // A supplier invoice the three-way match held is a drafted kind too (2026-11-13).
  expect(parts.waiting.every((entry) => ["reorder_now", "purchase_order_overdue", "purchase_request_to_convert", "bill_exception"].includes(entry.row.kind))).toBe(true);
  expect(parts.waiting.some((entry) => entry.row.kind === "purchase_order_overdue" && entry.draft?.type === "supplier_follow_up")).toBe(true);
  // Every held invoice's card says what differs and why.
  for (const entry of parts.waiting.filter((row) => row.row.kind === "bill_exception" && row.draft)) {
    expect(entry.draft?.type).toBe("invoice_exception");
    expect(["ask_supplier", "review_price", "wait_receipt"]).toContain(entry.draft?.step);
  }

  await page.goto("/app/overview/risks");
  const root = page.getByTestId("runtime-homepage");
  const list = root.getByTestId("today-work-list");
  await expect(list).toBeVisible();
  await expect(root.getByTestId("first-run-checklist")).toHaveCount(0);
  // One list, named once; its two tiles count the rows, and the documents
  // changed today sit beside Recent documents (owner 11/13).
  await expect(root).not.toContainText("Waiting for your decision");
  await expect(root.getByTestId("today-tiles").locator("button")).toHaveCount(2);
  await expect(root.getByTestId("today-tile-all")).toContainText(`${parts.workTotal}Needs action`);
  await expect(root.getByTestId("today-tile-overdue")).toContainText(`${parts.overdue}Overdue`);
  await expect(root.getByTestId("today-changes")).toContainText(overview.todayChanges ? `${overview.todayChanges} updated today` : /Last change|Nothing changed today/);
  await expect(root).not.toContainText(/Assigned to me|Risk exceptions|Changes today|No work items/);
  // The page is named as the sidebar names it; the tab row is its header.
  await expect(page.getByTestId("page-title")).toHaveText("Today");

  // One line per kind of work, in the order of each kind's earliest row,
  // with how many; together they are the tile's count.
  const kinds = [...new Set(parts.work.map((item) => item.kind))];
  const groups = list.getByTestId("today-work-group");
  const group = (kind: string) => list.locator(`[data-testid="today-work-group"][data-kind="${kind}"]`);
  const open = (kind: string) => group(kind).getByTestId("today-work-group-toggle").click();
  expect(await groups.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-kind")))).toEqual(kinds);
  for (const kind of kinds) await expect(group(kind)).toHaveAttribute("data-count", String(parts.ofKind(kind)));
  expect(kinds.reduce((sum, kind) => sum + parts.ofKind(kind), 0)).toBe(parts.workTotal);

  // The first kind's rows stand beside the list from the start, ten at first,
  // the earliest first with its reason; a row opens its record.
  const rowsOf = (kind: string) => group(kind).locator("[data-row]");
  const firstItem = parts.work[0];
  await expect(group(firstItem.kind).getByTestId("today-work-group-toggle")).toHaveAttribute("aria-expanded", "true");
  const first = rowsOf(firstItem.kind).first();
  await expect(first).toBeVisible();
  await expect(first).toContainText(firstItem.label);
  if (firstItem.kind === "purchase_order_overdue") {
    await expect(first).toContainText(new RegExp(`${firstItem.overdueDays} days? overdue`));
    await expect(first).toContainText(/still to receive|lines? still to receive/);
  }
  const firstCount = parts.work.filter((item) => item.kind === firstItem.kind).length;
  await expect(rowsOf(firstItem.kind)).toHaveCount(Math.min(firstCount, 10));
  if (firstCount > 10) {
    await group(firstItem.kind).getByTestId("today-work-group-all").click();
    await expect(rowsOf(firstItem.kind)).toHaveCount(firstCount);
  }

  // Choosing another kind changes only the rows beside the list: the kinds
  // stay where they are. The sales order row says what is left to reserve.
  const firstToggle = group(firstItem.kind).getByTestId("today-work-group-toggle");
  const place = await firstToggle.boundingBox();
  await expect(group("sales_order_to_reserve")).toContainText("Sales order to reserve");
  await open("sales_order_to_reserve");
  await expect(firstToggle).toHaveAttribute("aria-expanded", String(firstItem.kind === "sales_order_to_reserve"));
  const after = await firstToggle.boundingBox();
  expect([after!.x, after!.y, after!.width]).toEqual([place!.x, place!.y, place!.width]);
  const salesOrder = rowsOf("sales_order_to_reserve").filter({ hasText: "LOCAL-DEMO-SO-001" });
  await expect(salesOrder).toContainText("35 pcs still to reserve");
  await expect(salesOrder).toContainText("Customer Redwood Retail");
  if (firstItem.kind !== "sales_order_to_reserve") await expect(first).toBeHidden();
  // An RFQ's row says how many quotes there are and opens the comparison.
  await open("rfq_to_award");
  const quotes = rowsOf("rfq_to_award").filter({ hasText: "LOCAL-DEMO-RFQ-AWARD-001" });
  await expect(quotes).toContainText("2 quotes received");
  await expect(quotes.getByRole("link", { name: "LOCAL-DEMO-RFQ-AWARD-001" }).first()).toHaveAttribute("href", "/app/procurement/rfq/LOCAL-DEMO-RFQ-AWARD-001/comparison");

  // An item to reorder: its line holds the request, filled in from the reorder
  // list, and opens to why; the reorder list is one click away.
  if (await group("reorder_now").count()) {
    await open("reorder_now");
    await expect(group("reorder_now").getByTestId("today-work-group-list")).toHaveAttribute("href", "/app/inventory/reorder");
    const reorderRow = rowsOf("reorder_now").first();
    const sku = (await reorderRow.getByRole("link").first().innerText()).trim();
    const listRow = reorder.rows.find((row: any) => row.sku === sku);
    const prepared = (await reorderRow.getAttribute("data-testid")) === "today-decision";
    const href = await reorderRow.getByTestId(prepared ? "decision-primary" : "today-reorder-request").getAttribute("href");
    const url = new URL(href || "", "http://local");
    expect(url.pathname).toBe("/app/procurement/requests");
    expect(url.searchParams.get("itemId")).toBe(listRow.purchaseRequest.itemId);
    expect(url.searchParams.get("origin")).toBe("reorder_list");
    if (listRow.purchaseRequest.quantity !== null) expect(url.searchParams.get("quantity")).toBe(String(listRow.purchaseRequest.quantity));
    if (prepared) {
      await expect(reorderRow).not.toContainText(/Stock position/);
      await reorderRow.getByTestId("decision-details").click();
      await expect(reorderRow).toContainText(/Stock position .+ against reorder point /);
    }
  }
  // An overdue order never sent to the supplier is not chased: its line opens
  // the order to send it (design audit L11-01).
  await open("purchase_order_overdue");
  const overdueRows = rowsOf("purchase_order_overdue");
  const sendOrder = overdueRows.and(page.locator('[data-draft="send_purchase_order"]')).first();
  if (await sendOrder.count()) {
    await expect(sendOrder.getByTestId("decision-primary")).toHaveAttribute("href", /^\/app\/procurement\/orders\/.+/);
    await expect(sendOrder).not.toContainText(/still to receive/);
  }
  // Another overdue order's holds the follow-up to copy; FlowChain sends nothing.
  const followUp = overdueRows.and(page.locator('[data-draft="supplier_follow_up"]')).first();
  await expect(followUp).toContainText(/still to receive/);
  await followUp.getByTestId("decision-details").click();
  await expect(followUp).toContainText(/still to receive, due /);
  await followUp.getByTestId("decision-follow-up-toggle").click();
  const message = followUp.getByTestId("decision-follow-up-text");
  await expect(message).toHaveValue(/^Purchase order .+: delivery overdue/);
  await expect(followUp).toContainText("FlowChain does not send it");
  // What is typed there stays while another kind is read, and when the page
  // is too narrow for the two side by side.
  await message.fill("Please confirm the new delivery date.");
  await open("sales_order_to_reserve");
  await expect(message).toBeHidden();
  await open("purchase_order_overdue");
  await expect(message).toHaveValue("Please confirm the new delivery date.");
  await page.setViewportSize({ width: 750, height: 900 });
  await expect(message).toBeVisible();
  await expect(message).toHaveValue("Please confirm the new delivery date.");
  await page.setViewportSize({ width: 1280, height: 720 });

  // The overdue tile keeps the kinds with overdue rows, each listing only those.
  await root.getByTestId("today-tile-overdue").click();
  const overdueWork = parts.work.filter((item) => item.overdueDays > 0);
  await expect(groups).toHaveCount(new Set(overdueWork.map((item) => item.kind)).size);
  expect(await groups.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-kind")))).toEqual([...new Set(overdueWork.map((item) => item.kind))]);
  await expect(overdueRows).toHaveCount(Math.min(10, overdueWork.filter((item) => item.kind === "purchase_order_overdue").length));
  await expect(group("purchase_order_due")).toHaveCount(0);
  await root.getByTestId("today-tile-all").click();
  await expect(groups).toHaveCount(kinds.length);

  // Recent documents: every document type the reader can open, newest change
  // first, so on the seeded walkthrough the bills written last lead; one
  // date and time format.
  const table = root.getByTestId("recent-documents");
  const types = await table.getByTestId("recent-document-type").allInnerTexts();
  const labels: Record<string, string> = { purchase_request: "Purchase request", rfq: "RFQ", purchase_order: "Purchase order", receipt: "Receipt", supplier_invoice: "Supplier invoice", sales_order: "Sales order", customer_invoice: "Customer invoice" };
  expect(types).toEqual(overview.recentDocuments.map((row) => labels[row.type]));
  expect(overview.recentDocuments.some((row) => ["receipt", "supplier_invoice", "sales_order", "customer_invoice"].includes(row.type))).toBe(true);
  const changes = overview.recentDocuments.map((row) => Date.parse(row.updatedAt));
  expect(changes).toEqual([...changes].sort((a, b) => b - a));
  for (const updated of await table.locator("tbody tr td:last-child").allInnerTexts()) {
    expect(updated).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s?[AP]M$/);
  }
  expect(overview.recentDocuments.every((row) => /T\d{2}:\d{2}/.test(row.updatedAt))).toBe(true);

  // A row opens its record.
  await firstToggle.click();
  await first.getByRole("link", { name: firstItem.label, exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`${firstItem.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
});

test("AI priorities lists the earliest row of every kind of Today's work, with their dates", async ({ page }) => {
  // The rows Today lists: the earliest of every kind (the first row of each
  // of its lines), then the next earliest, five at least (firstRowsByKind).
  const headers = await signIn(page);
  const overview: Overview = await (await page.request.get("/api/home/overview", { headers })).json();
  const work = split(overview).work;
  const picked = new Set<number>();
  const seen = new Set<string>();
  work.forEach((item, index) => { if (!seen.has(item.kind)) { seen.add(item.kind); picked.add(index); } });
  for (let index = 0; index < work.length && picked.size < 5; index += 1) picked.add(index);
  const expected = work.filter((_, index) => picked.has(index)).map((item) => item.kind);
  await page.goto("/app/overview/ai");
  const priorities = page.getByTestId("ai-priorities-list").locator("li");
  await expect(priorities.first()).toBeVisible();
  expect(await priorities.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-kind")))).toEqual(expected);
  // More than overdue orders: the walkthrough has other kinds of work.
  expect(new Set(expected).size).toBeGreaterThan(1);
  await expect(priorities.first().getByTestId("ai-priorities-date")).not.toBeEmpty();
});

test("Today stays in Chinese for a Chinese reader, with the same rows", async ({ page }) => {
  const headers = await signIn(page, "zh-CN");
  const overview: Overview = await (await page.request.get("/api/home/overview", { headers })).json();
  await page.goto("/app/overview/risks");
  const root = page.getByTestId("runtime-homepage");
  await expect(root.getByText("今日需处理", { exact: true })).toBeVisible();
  await expect(root.getByTestId("today-tile-all")).toContainText(`${split(overview).workTotal}待处理`);
  await expect(root.getByTestId("today-changes")).toContainText(overview.todayChanges ? `今日更新 ${overview.todayChanges} 张` : /最后更改于|今天没有更改/);
  await expect(page.getByTestId("page-title")).toHaveText("今日");
  await expect(root.getByText("销售订单待预留", { exact: true })).toBeVisible();
  const salesGroup = root.locator('[data-testid="today-work-group"][data-kind="sales_order_to_reserve"]');
  await salesGroup.getByTestId("today-work-group-toggle").click();
  const salesOrder = salesGroup.getByTestId("today-work-item").filter({ hasText: "LOCAL-DEMO-SO-001" });
  await expect(salesOrder).toContainText("仍待预留 35 件");
  // On half a screen the rows open under their kind's line instead of beside the list, and close there.
  await page.setViewportSize({ width: 750, height: 900 });
  await expect(salesOrder).toBeVisible();
  const line = await salesGroup.getByTestId("today-work-group-toggle").boundingBox();
  expect((await salesOrder.boundingBox())!.y).toBeGreaterThanOrEqual(line!.y + line!.height - 1);
  await salesGroup.getByTestId("today-work-group-toggle").click();
  await expect(salesOrder).toBeHidden();
});

test("a link to Today may name one row, which opens there", async ({ page }) => {
  const headers = await signIn(page);
  const overview: Overview = await (await page.request.get("/api/home/overview", { headers })).json();
  const late = split(overview).waiting.filter((entry) => entry.row.kind === "purchase_order_overdue" && entry.draft?.type === "supplier_follow_up").at(-1)!;
  await page.goto(`/app/overview/risks#${late.key}`);
  const row = page.locator(`[data-testid="today-decision"][data-key="${late.key}"]`);
  await expect(row).toBeInViewport();
  await expect(row.getByTestId("decision-details")).toHaveAttribute("aria-expanded", "true");
  await expect(row).toContainText(/still to receive, due /);
});

test("Not now sets a card aside until its day, and Reopen brings it back", async ({ page }) => {
  const headers = await signIn(page);
  const overview: Overview = await (await page.request.get("/api/home/overview", { headers })).json();
  const target = split(overview).waiting.find((entry) => entry.row.kind === "purchase_order_overdue");
  expect(target).toBeTruthy();
  await page.goto("/app/overview/risks");
  const work = page.getByTestId("today-work");
  await work.locator('[data-kind="purchase_order_overdue"]').getByTestId("today-work-group-toggle").click();
  const card = work.locator(`[data-testid="today-decision"][data-key="${target!.key}"]`);
  // "Not now" and "Not needed" are under the card's Details.
  await card.getByTestId("decision-details").click();
  await card.getByTestId("decision-not-now").click();
  await card.getByRole("button", { name: "Tomorrow" }).click();
  await expect(card).toHaveCount(0);
  await work.getByRole("button", { name: /Set aside \(\d+\)/ }).click();
  const aside = work.getByTestId("today-set-aside-item").filter({ hasText: target!.row.label });
  await expect(aside).toHaveAttribute("data-decision", "not_now");
  await expect(aside).toContainText(/Not now, until /);
  await aside.getByRole("button", { name: "Reopen" }).click();
  await expect(card).toContainText("Back again");
});

// A late order's follow-up opens on the order's own page: the same prepared
// message as on Today, already open; done here, it is set aside on Today too.
test("a late order's page opens its follow-up in place, copies it, and takes it again", async ({ page }) => {
  const headers = await signIn(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { (window as any).__copied = text; } } });
  });
  const read = async (): Promise<Overview> => (await page.request.get("/api/home/overview", { headers })).json();
  const late = (await read()).decisions.waiting?.find((entry) => entry.key.startsWith("purchase_order_overdue:") && entry.draft?.type === "supplier_follow_up");
  expect(late, "the walkthrough has a late order to chase").toBeTruthy();
  const order = late!.row;

  await page.goto(order.href);
  await expect(page.getByTestId("record-decision")).toHaveCount(0);
  await page.getByTestId("po-late-follow-up").click();
  const panel = page.getByTestId("record-decision");
  // The message is there at once, and nothing left the page.
  await expect(panel.getByTestId("decision-follow-up-text")).toHaveValue(new RegExp(order.label));
  expect(new URL(page.url()).pathname).toBe(order.href);
  await expect(panel.getByRole("link", { name: order.label })).toHaveCount(0);
  // English apart from the choice of the message's language.
  expect((await panel.innerText()).replace("中文", "")).not.toMatch(CJK);

  // A new promised date is given in the page's own form.
  await panel.getByTestId("decision-record-date").click();
  await expect(page.getByTestId("po-promise-form").getByLabel("New promised date")).toBeFocused();

  await panel.getByTestId("decision-primary").click();
  await expect(page.getByTestId("record-decision-settled")).toContainText("Followed up on");
  expect(await page.evaluate(() => (window as any).__copied)).toContain(order.label);
  expect((await read()).decisions.setAside?.some((entry) => entry.key === late!.key)).toBe(true);

  // Again: the message is back, and the order waits on Today as before.
  await page.getByTestId("record-decision-again").click();
  await expect(panel.getByTestId("decision-follow-up-text")).toBeVisible();
  expect((await read()).decisions.waiting?.some((entry) => entry.key === late!.key)).toBe(true);
  await page.getByTestId("record-decision-close").click();
  await expect(panel).toHaveCount(0);

  // On a phone and in Chinese, nothing runs over the edge.
  await signIn(page, "zh-CN");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(order.href);
  await page.getByTestId("po-late-follow-up").click();
  await expect(panel.getByRole("heading", { name: "催供应商" })).toBeVisible();
  await expect(panel.getByTestId("decision-primary")).toHaveText("复制催货信息");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.FOLLOW_UP_SHOT) await page.screenshot({ path: process.env.FOLLOW_UP_SHOT, fullPage: true });
});

// With supplier email on, one click on the order's page sends the message in
// view to the address on record; another address is a step of its own. The
// test server keeps mail in its local outbox, and the page says so.
test("a late order's follow-up is emailed with one click to the supplier's address on record", async ({ page }) => {
  const headers = await signIn(page);
  const review = (await (await page.request.get("/api/settings-runtime", { headers })).json()).review;
  const setEmail = async (on: boolean) => expect((await page.request.patch("/api/settings-runtime/review", { headers, data: { settings: { ...review, supplierFollowUpEmail: on } } })).status()).toBe(200);
  await setEmail(true);
  try {
    const overview: Overview = await (await page.request.get("/api/home/overview", { headers })).json();
    const late = overview.decisions.waiting?.find((entry) => entry.key.startsWith("purchase_order_overdue:") && entry.draft?.supplier?.email);
    expect(late, "a late order whose supplier has an email").toBeTruthy();
    const address = late!.draft.supplier.email.toLowerCase();
    const sent: any[] = [];
    page.on("request", (request) => { if (request.url().endsWith("/api/decision-items/send-follow-up")) sent.push(request.postDataJSON()); });
    await page.goto(late!.row.href);
    await page.getByTestId("po-late-follow-up").click();
    const panel = page.getByTestId("record-decision");
    const send = panel.getByTestId("decision-send");
    await expect(send).toHaveText(new RegExp(`Send to ${address.replace(/[.]/g, "\\.")}`, "i"));

    // Another address: the one click is put away, and Cancel brings it back.
    await panel.getByTestId("decision-send-other").click();
    await expect(send).toHaveCount(0);
    await panel.getByTestId("decision-send-to").fill("someone@else.example");
    await expect(panel.getByTestId("decision-send-not-on-record")).toBeVisible();
    await panel.getByTestId("decision-send-address").getByRole("button", { name: "Cancel" }).click();

    await send.click();
    await expect(page.getByTestId("record-decision-settled")).toContainText("Saved to the local outbox on");
    expect(sent).toHaveLength(1);
    expect(sent[0].to.toLowerCase()).toBe(address);
    expect(sent[0].recipientNotOnRecord).toBe(false);
    expect(sent[0].body).toContain(late!.row.label);

    // The same message again on the same day is not sent twice, and says so.
    await page.getByTestId("record-decision-again").click();
    await panel.getByTestId("decision-send").click();
    await expect(panel).toContainText("already in the local outbox. Nothing was sent.");
    await expect(page.getByTestId("record-decision-settled")).toContainText("Saved to the local outbox on");

    // Once a day: another message is refused, in words, and nothing is lost.
    await page.getByTestId("record-decision-again").click();
    await panel.getByTestId("decision-follow-up-text").press("Control+End");
    await panel.getByTestId("decision-follow-up-text").pressSequentially(" Kim");
    await panel.getByTestId("decision-send").click();
    await expect(panel).toContainText("already followed up by email today");
    await expect(panel.getByTestId("decision-follow-up-text")).toBeVisible();
  } finally {
    await setEmail(false);
  }
});
