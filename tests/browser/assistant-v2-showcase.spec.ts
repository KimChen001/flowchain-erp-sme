import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

// Assistant v2 end to end (docs/ai-assistant-v2-design.md §9, §11 S2 and S4):
// the panel reads readiness, streams the answer and renders its parts, and the
// in-chat form creates, submits and cancels a purchase request with the
// user's own clicks. The model is the recorded turns in
// tests/browser/fixtures/assistant-v2/showcase-turns.json, replayed by the
// API (FLOWCHAIN_AI_ASSISTANT_MODE=assistant_v2,
// FLOWCHAIN_AI_ASSISTANT_SCRIPTED, PLAYWRIGHT_ASSISTANT_V2=true; see the
// "assistant v2 showcase" phase of scripts/run-product-recovery-playwright.mjs).
// Every value in a table or form comes from the walkthrough data through the
// read tools.
const CJK = /[㐀-鿿]/;
const S2 = "Which purchase orders are overdue, by supplier?";
const S4 = "What should I reorder this week? Fill in a request.";
const FOLLOW_UP = "Which purchase requests are waiting for approval?";
const SLOW = "Give me a summary of this week's purchasing.";

type Session = { token: string; user: unknown };

async function signIn(page: Page): Promise<Session> {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "admin@flowchain.local", name: "Assistant showcase", company: "FlowChain" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route("**/api/me/localization", (route) => route.fulfill({
    json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" },
  }));
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  return session;
}

const auth = (session: Session) => ({ Authorization: `Bearer ${session.token}` });

async function apiJson<T>(request: APIRequestContext, session: Session, path: string): Promise<T> {
  const response = await request.get(path, { headers: auth(session) });
  expect(response.ok(), path).toBeTruthy();
  return await response.json() as T;
}

type AuditRow = { entityType: string; entityId: string; metadata?: Record<string, unknown> | null };
type AssistantAudit = { status?: string; formNotes?: number; stopReason?: string };
const latestAssistantAudit = async (request: APIRequestContext, session: Session) => {
  const [row] = await apiJson<AuditRow[]>(request, session, "/api/audit-log?entityType=ai_skill&limit=1");
  return (row?.metadata?.assistantV2 || null) as AssistantAudit | null;
};

async function openAssistant(page: Page, session: Session, path = "/app/overview/risks") {
  // The server says v2 answers this user; without the v2 settings the panel
  // would ask the rules assistant and nothing below would hold.
  const readiness = await apiJson<{ assistantV2?: boolean }>(page.request, session, "/api/ai-runtime/readiness");
  expect(readiness.assistantV2, "start the API with FLOWCHAIN_AI_ASSISTANT_MODE=assistant_v2 and FLOWCHAIN_AI_ASSISTANT_SCRIPTED").toBe(true);
  await page.goto(path);
  await page.getByTestId("ai-assistant-toggle").click();
  const panel = page.getByTestId("ai-assistant-panel");
  await expect(panel).toBeVisible();
  return panel;
}

const shot = async (page: Page, name: string) => { if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/${name}.png` }); };

async function ask(panel: Locator, question: string) {
  const answers = panel.getByTestId("ai-v2-message");
  const before = await answers.count();
  await panel.getByTestId("ai-assistant-input").fill(question);
  await panel.getByTestId("ai-assistant-send").click();
  await expect(answers).toHaveCount(before + 1);
  return answers.last();
}

type RequestRow = { id: string; status: string; version?: number };

// A run that fails after Create would leave the request open, and a retry on
// the same database would then see TST-002 as already requested. Cancel what
// this run created so the retry starts from the same state. A click still in
// flight can move the version under us, so a conflict reads the request again.
async function cancelCreatedRequests(request: APIRequestContext, session: Session, before: Array<{ id: string }>) {
  const rows = await apiJson<RequestRow[]>(request, session, "/api/procurement/requests");
  for (const { id } of rows.filter((row) => !before.some((old) => old.id === row.id))) {
    const path = `/api/procurement/requests/${encodeURIComponent(id)}`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await apiJson<RequestRow>(request, session, path);
      if (!["draft", "submitted"].includes(current.status)) break;
      const cancelled = await request.post(`${path}/cancel`, { headers: auth(session), data: { expectedVersion: current.version, reason: "Test clean-up" } });
      if (cancelled.ok()) break;
      await new Promise((settle) => setTimeout(settle, 200));
    }
  }
}

const chineseLines = async (locator: Locator) => (await locator.innerText()).split(/\n+/).map((line) => line.trim()).filter((line) => CJK.test(line));

test("S2: the overdue orders stream in as a table with a record chip per order", async ({ page }) => {
  const session = await signIn(page);
  const panel = await openAssistant(page, session);
  const answer = await ask(panel, S2);
  await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });

  await expect(answer.getByTestId("ai-v2-text")).toContainText("Precision Fastener Works is the furthest behind");
  const table = answer.getByTestId("ai-v2-table");
  await expect(table).toContainText("Overdue purchase orders");
  // The answer's sentence comes before the table.
  const textTop = (await answer.getByTestId("ai-v2-text").boundingBox())?.y ?? Infinity;
  expect(textTop).toBeLessThan((await table.boundingBox())?.y ?? -Infinity);
  // One chip per order, in the result's order: the most days overdue first.
  // In the narrow panel the first five show until "Show 3 more".
  const chips = table.locator('[data-testid="ai-record-chip"]:visible');
  const expand = table.getByTestId("ai-v2-table-expand");
  if (await expand.isVisible()) {
    await expect(chips).toHaveCount(5);
    await expect(expand).toHaveText("Show 3 more");
    await expand.click();
  }
  await expect(chips).toHaveCount(8);
  await expect(chips.first()).toHaveText("LOCAL-DEMO-PO-020");
  await expect(chips.first()).toHaveAttribute("data-business-id", "LOCAL-DEMO-PO-020");
  await expect(table.locator(":visible", { hasText: "Precision Fastener Works" }).first()).toBeVisible();
  // The order the text names, from this answer's results, is a record chip too.
  const textChips = answer.getByTestId("ai-v2-text").locator('[data-testid="ai-record-chip"]');
  await expect(textChips).toHaveCount(1);
  await expect(textChips.first()).toHaveAttribute("data-business-id", "LOCAL-DEMO-PO-020");
  await expect(answer.getByTestId("ai-follow-up-chip")).toHaveCount(2);
  // The follow-up chips come after the text and the table.
  await expect(answer.locator("[data-component]").last()).toHaveAttribute("data-component", "followups");
  expect(await chineseLines(panel)).toEqual([]);

  // A chip opens the order; docked beside the page, the assistant stays open.
  const before = page.url();
  await chips.first().click();
  await expect(page).not.toHaveURL(before);
  await expect(page.getByTestId("ai-assistant-panel")).toBeVisible();
});

test("S4: the form ticks nothing, creates one draft request, submits and cancels it, and the next question reports it", async ({ page }) => {
  const session = await signIn(page);
  const panel = await openAssistant(page, session);
  const requestsBefore = await apiJson<Array<{ id: string }>>(page.request, session, "/api/procurement/requests");
  try {
    await runS4(page, session, panel, requestsBefore);
  } finally {
    await cancelCreatedRequests(page.request, session, requestsBefore);
  }
});

async function runS4(page: Page, session: Session, panel: Locator, requestsBefore: Array<{ id: string }>) {

  const answer = await ask(panel, S4);
  await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  const form = answer.getByTestId("ai-v2-pr-form");
  await expect(form).toBeVisible();
  const rows = form.getByTestId("ai-v2-pr-row");
  await expect(rows).toHaveCount(3);
  // Suggested items are never ticked for the user (decision V2-4).
  await expect(form.locator('[data-testid="ai-v2-pr-row"][data-checked="true"]')).toHaveCount(0);
  await expect(form.getByTestId("ai-v2-pr-create")).toBeDisabled();
  const covered = rows.filter({ hasText: "TST-001" });
  await expect(covered).toHaveAttribute("data-covered", "true");
  await expect(covered.getByTestId("ai-v2-pr-covered")).toContainText("Already requested:");
  await expect(covered.getByTestId("ai-v2-pr-covered")).toContainText("LOCAL-DEMO-PR-001");

  const sensor = rows.filter({ hasText: "TST-002" });
  await sensor.getByTestId("ai-v2-pr-tick").check();
  await expect(sensor).toHaveAttribute("data-checked", "true");
  // "This week" says when, not a period to cover, so the reorder point rule
  // sizes the line. Design audit C2 counts the draft PO-028 (4) in the
  // position (1735 - 4 = 1731 to the reorder point); C3 orders up to the
  // assumed level, the reorder point plus 7 days of TST-002's demand (70.x),
  // so the gap rounds up to 1731 + 71 = 1802, above Acme's minimum of 50.
  await expect(sensor.locator('[data-field="quantity"] input')).toHaveValue("1802");
  await expect(sensor.locator('[data-field="needBy"]')).toContainText("Lead time 14 days");
  const create = form.getByTestId("ai-v2-pr-create");
  await expect(create).toHaveText("Create draft request (1 line)");
  const formId = await form.getAttribute("data-form-id") || "";
  expect(formId).toMatch(/^thr_\w+:msg_[\w-]+:p\d+$/);

  // A double click creates one request: the form's idempotency key holds even
  // if both clicks reach the server.
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/procurement/requests") posts.push(request.postData() || "");
  });
  await create.dblclick();
  const receipt = answer.getByTestId("ai-v2-pr-receipt");
  await expect(receipt).toHaveAttribute("data-status", "draft");
  const requestsAfter = await apiJson<Array<{ id: string; number?: string }>>(page.request, session, "/api/procurement/requests");
  const created = requestsAfter.filter((row) => !requestsBefore.some((old) => old.id === row.id));
  expect(created).toHaveLength(1);
  const requestId = created[0].id;
  await expect(receipt).toContainText(created[0].number || requestId);
  expect(created[0].number).toMatch(/^PR-\d{6}-\d{4,}$/);
  expect(posts.length).toBeGreaterThanOrEqual(1);
  for (const body of posts) {
    const sent = JSON.parse(body);
    expect(sent.idempotencyKey).toBe(`ai-form:${formId}`);
    expect(sent.suggestionTrail?.origin).toBe("ai_assistant");
  }

  // Submit is its own click. Approval emails are off in this run, so the
  // receipt only says when approvers get an email; the email itself is not
  // checked here.
  await receipt.getByTestId("ai-v2-pr-submit").click();
  await expect(receipt).toHaveAttribute("data-status", "submitted");
  await expect(receipt.getByTestId("ai-v2-pr-emailed")).toHaveText("Approvers get an email when approval emails are turned on for this workspace.");
  // Cancelling a submitted request says why (design audit L1-16).
  await receipt.getByTestId("ai-v2-pr-cancel").click();
  await receipt.getByTestId("ai-v2-pr-cancel-reason").fill("Ordered elsewhere");
  await receipt.getByTestId("ai-v2-pr-cancel-confirm").click();
  await expect(receipt).toHaveAttribute("data-status", "cancelled");
  const cancelled = (await apiJson<Array<{ id: string; status: string }>>(page.request, session, "/api/procurement/requests")).find((row) => row.id === requestId);
  expect(cancelled?.status).toBe("cancelled");

  // The next question reports what the form created; the server checks it
  // and adds the note to the thread.
  const reported = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/ai-runtime/respond" && request.method() === "POST");
  await answer.getByTestId("ai-follow-up-chip").filter({ hasText: FOLLOW_UP }).click();
  const next = (await reported).postDataJSON();
  expect(next.message).toBe(FOLLOW_UP);
  expect(next.formResults).toEqual([{ formId, purchaseRequestId: requestId }]);
  const followUp = panel.getByTestId("ai-v2-message").last();
  await expect(followUp).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  await expect(followUp.getByTestId("ai-v2-table")).toBeVisible();
  await expect.poll(async () => (await latestAssistantAudit(page.request, session))?.formNotes).toBe(1);
  expect(await chineseLines(panel)).toEqual([]);
}

// Saved conversations (decision V2-12): an answer is kept as it was sent, so
// after a new page load it opens from the welcome screen with its text and
// table, a follow-up continues it, and deleting it asks once more.
test("a conversation is saved: after a reload it opens from the list, continues, and can be deleted", async ({ page }) => {
  const session = await signIn(page);
  let panel = await openAssistant(page, session);
  const first = await ask(panel, S2);
  await expect(first).toHaveAttribute("data-done", "true", { timeout: 15_000 });

  // A new page load: the conversation is offered on the welcome screen.
  panel = await openAssistant(page, session);
  await expect(panel.getByTestId("ai-v2-message")).toHaveCount(0);
  const recent = panel.getByTestId("ai-history-welcome");
  await expect(recent.getByTestId("ai-history-item").first()).toContainText(S2);
  await expect(recent.getByTestId("ai-history-item").first()).toContainText("1 question");
  await recent.getByTestId("ai-history-open").first().click();

  // The answer as it was sent: its text and table, finished.
  const saved = panel.getByTestId("ai-v2-message");
  await expect(saved).toHaveCount(1);
  await expect(saved.first()).toHaveAttribute("data-done", "true");
  await expect(saved.first().getByTestId("ai-v2-text")).toContainText("Precision Fastener Works is the furthest behind");
  await expect(saved.first().getByTestId("ai-v2-table")).toContainText("Overdue purchase orders");
  await expect(panel.getByTestId("ai-assistant-title")).toHaveText(S2);

  // A follow-up continues the same saved conversation.
  const next = await ask(panel, FOLLOW_UP);
  await expect(next).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  await panel.getByTestId("ai-history-toggle").click();
  const list = panel.getByTestId("ai-history-list");
  const item = list.getByTestId("ai-history-item").first();
  await expect(item).toContainText(S2);
  await expect(item).toContainText("2 questions");
  await expect(item).toContainText("Open now");

  // Delete asks once more; Keep leaves it, Delete removes it and the panel starts over.
  const count = await list.getByTestId("ai-history-item").count();
  await item.getByTestId("ai-history-delete").click();
  await expect(item).toContainText("This cannot be undone");
  await item.getByTestId("ai-history-delete-no").click();
  await expect(list.getByTestId("ai-history-item")).toHaveCount(count);
  await list.getByTestId("ai-history-item").first().getByTestId("ai-history-delete").click();
  await list.getByTestId("ai-history-item").first().getByTestId("ai-history-delete-yes").click();
  await expect(list.getByTestId("ai-history-item")).toHaveCount(count - 1);
  await panel.getByTestId("ai-history-back").click();
  await expect(panel.getByTestId("ai-v2-message")).toHaveCount(0);
  expect(await chineseLines(panel)).toEqual([]);
});

test("Stop ends a streaming answer and nothing more is spent on it", async ({ page }) => {
  const session = await signIn(page);
  const panel = await openAssistant(page, session);
  const answer = await ask(panel, SLOW);
  await expect(answer.getByTestId("ai-v2-text")).toContainText("Here is this week's purchasing so far.");
  await expect(answer).toHaveAttribute("data-done", "false");
  await panel.getByTestId("ai-assistant-stop").click();
  await expect(answer.getByTestId("ai-v2-notice")).toHaveAttribute("data-code", "cancelled");
  await expect(answer.getByTestId("ai-v2-notice")).toHaveText("Stopped. Nothing was changed.");
  await expect(answer).not.toContainText("The rest of this answer");
  await expect(panel.getByTestId("ai-assistant-stop")).toHaveCount(0);
  await expect(panel.getByTestId("ai-assistant-send")).toBeVisible();
  // The server saw the client go away and ended the answer there.
  await expect.poll(async () => (await latestAssistantAudit(page.request, session))?.status, { timeout: 10_000 }).toBe("cancelled");
  expect(await chineseLines(panel)).toEqual([]);
});

test("a reorder point is set from the chat only by the user's own click, and the next question reports it", async ({ page }) => {
  const session = await signIn(page);
  type Item = { id: string; sku: string; version?: number; reorderPoint?: number | string | null };
  const item = async () => (await apiJson<{ items: Item[] }>(page.request, session, "/api/master-data/items")).items.find((row) => row.sku === "TST-001") as Item;
  const before = await item();
  const recorded = Number(before.reorderPoint);
  expect(recorded).not.toBe(77);
  const panel = await openAssistant(page, session);
  const answer = await ask(panel, "Set the reorder point of TST-001 to 77.");
  await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  const card = answer.getByTestId("ai-v2-reorder-points");
  const field = card.getByLabel(/^New reorder point of TST-001/);
  // The number the user typed, beside the recorded one; nothing is saved yet.
  await expect(field).toHaveValue("77");
  expect(Number((await item()).reorderPoint)).toBe(recorded);
  await field.fill("0");
  await card.getByTestId("ai-v2-reorder-points-save").click();
  await expect(card.getByRole("alert")).toHaveText("Enter a number above 0.");
  await field.fill("78");
  try {
    await card.getByTestId("ai-v2-reorder-points-save").click();
    await expect(card.getByTestId("ai-v2-reorder-point-saved")).toContainText("78");
    await expect(card.getByTestId("ai-v2-reorder-points-save")).toHaveCount(0);
    expect(Number((await item()).reorderPoint)).toBe(78);
    // The next question carries the save, and the server confirms it.
    await expect(await ask(panel, FOLLOW_UP)).toHaveAttribute("data-done", "true", { timeout: 15_000 });
    await expect.poll(async () => (await latestAssistantAudit(page.request, session))?.formNotes).toBe(1);
  } finally {
    const current = await item();
    await page.request.patch(`/api/master-data/items/${encodeURIComponent(before.id)}`, { headers: auth(session), data: { reorderPoint: recorded || null, expectedVersion: current.version ?? 1 } });
  }
});

test("beside the Reorder list, the page's question keeps a half-typed one, waits its turn, and a save keeps the ticked rows", async ({ page }) => {
  const session = await signIn(page);
  type Item = { id: string; sku: string; version?: number; reorderPoint?: number | string | null };
  const item = async () => (await apiJson<{ items: Item[] }>(page.request, session, "/api/master-data/items")).items.find((row) => row.sku === "TST-001") as Item;
  const before = await item();
  const recorded = Number(before.reorderPoint);
  const panel = await openAssistant(page, session);
  await page.goto("/app/inventory/reorder");
  const input = panel.getByTestId("ai-assistant-input");
  if (!(await panel.isVisible())) await page.getByTestId("ai-assistant-toggle").click();
  const tick = page.getByTestId("reorder-select-TST-002");
  await tick.check();

  // The button asks at once; what was being typed is still in the box.
  await input.fill("Which of these");
  await page.getByTestId("page-help-ask").click();
  await expect(panel.getByTestId("ai-v2-message").last()).toContainText("Start with the first item.");
  await expect(input).toHaveValue("Which of these");

  // Pressed while an answer is being written, it is asked when that one ends.
  await ask(panel, SLOW);
  await page.getByTestId("page-help-ask").click();
  await expect(panel.getByTestId("ai-assistant-next")).toHaveText("Next: What does this reorder list tell me, and what should I do first?");
  await panel.getByTestId("ai-assistant-stop").click();
  await expect(panel.getByTestId("ai-v2-message")).toHaveCount(3);
  await expect(panel.getByTestId("ai-v2-message").last()).toContainText("Start with the first item.");
  await expect(panel.getByTestId("ai-assistant-next")).toHaveCount(0);

  try {
    const answer = await ask(panel, "Set the reorder point of TST-001 to 77.");
    await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });
    const reread = page.waitForResponse((response) => response.url().endsWith("/api/inventory/reorder-list") && response.ok());
    // One item: Enter saves it.
    await answer.getByLabel(/^New reorder point of TST-001/).press("Enter");
    await expect(answer.getByTestId("ai-v2-reorder-point-saved")).toContainText("77");
    await reread;
    await expect(tick).toBeChecked();
  } finally {
    const current = await item();
    await page.request.patch(`/api/master-data/items/${encodeURIComponent(before.id)}`, { headers: auth(session), data: { reorderPoint: recorded || null, expectedVersion: current.version ?? 1 } });
  }
});

test("a change to a purchase order asked for in the chat is checked and saved in the order's own window, and the page beside it shows it", async ({ page }) => {
  const session = await signIn(page);
  const PO = "/api/procurement/orders/LOCAL-DEMO-PO-019";
  type Order = { version: number; totalAmount: number | string; revisions?: Array<{ id: string; status: string }> };
  const order = () => apiJson<Order>(page.request, session, PO);
  const before = await order();
  const panel = await openAssistant(page, session, "/app/procurement/orders/LOCAL-DEMO-PO-019");
  const answer = await ask(panel, "Raise TST-003 on LOCAL-DEMO-PO-019 to 350 at 12.25: a customer brought their order forward.");
  await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  const card = answer.getByTestId("ai-v2-order-change");
  await expect(card.getByTestId("ai-v2-order-change-line")).toHaveText([/TST-003.*300 → 350 .*\$12\.40 → \$12\.25/]);
  await expect(card.getByTestId("ai-v2-order-change-approval")).toHaveText("Needs approval once saved");
  await shot(page, "chat-change-card");
  // The order's own window, filled in with what was asked; nothing is saved yet.
  await card.getByTestId("ai-v2-order-change-open").click();
  const dialog = page.getByRole("dialog", { name: "Change LOCAL-DEMO-PO-019" });
  await expect(dialog.getByTestId("po-change-quantity-LOCAL-DEMO-PO-019-LINE-001")).toHaveValue("350");
  await expect(dialog.getByTestId("po-change-price-LOCAL-DEMO-PO-019-LINE-001")).toHaveValue("12.25");
  await expect(dialog.getByTestId("po-change-reason")).toHaveValue("a customer brought their order forward");
  await shot(page, "chat-change-window");
  // Closed without saving, the card still offers it.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await order()).version).toBe(before.version);
  await card.getByTestId("ai-v2-order-change-open").click();
  try {
    await dialog.getByRole("button", { name: "Send for approval" }).click();
    await expect(card.getByTestId("ai-v2-order-change-saved")).toHaveText("Sent for approval; the order stays as it is until then");
    await expect(card.getByTestId("ai-v2-order-change-open")).toHaveCount(0);
    await expect(page.getByTestId("po-waiting-change")).toContainText("TST-003: quantity 300 → 350");
    await shot(page, "chat-change-saved");
    expect(Number((await order()).totalAmount)).toBe(Number(before.totalAmount));
    // The next question carries the save, and the server confirms it.
    await expect(await ask(panel, FOLLOW_UP)).toHaveAttribute("data-done", "true", { timeout: 15_000 });
    await expect.poll(async () => (await latestAssistantAudit(page.request, session))?.formNotes).toBe(1);
  } finally {
    const current = await order();
    const waiting = current.revisions?.find((revision) => revision.status === "pending");
    if (waiting) await page.request.post(`${PO}/revisions/${encodeURIComponent(waiting.id)}/withdraw`, { headers: auth(session), data: { expectedVersion: current.version, idempotencyKey: `showcase-withdraw:${waiting.id}` } });
  }
});

test("a change to a sales order asked for in the chat prices its new line from the last sale, then applies", async ({ page }) => {
  const session = await signIn(page);
  type Line = { sku: string; orderedQuantity: number | string };
  const lines = async () => Object.fromEntries((await apiJson<{ lines: Line[] }>(page.request, session, "/api/sales/orders/LOCAL-DEMO-SO-001/workbench")).lines.map((line) => [line.sku, Number(line.orderedQuantity)]));
  // A retry reuses the first attempt's database, where the order has changed.
  test.skip((await lines())["TST-003"] !== undefined, "The order was already changed");
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await openAssistant(page, session);
  const answer = await ask(panel, "On LOCAL-DEMO-SO-001, change TST-001 to 40 and add 20 TST-003.");
  await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  const card = answer.getByTestId("ai-v2-order-change");
  await expect(card.getByTestId("ai-v2-order-change-line")).toHaveText([/TST-001.*35 → 40 /, /TST-003.*Add 20 /]);
  await expect(card.getByTestId("ai-v2-order-change-approval")).toHaveCount(0);
  await card.getByTestId("ai-v2-order-change-open").click();
  const dialog = page.getByRole("dialog", { name: "Change LOCAL-DEMO-SO-001" });
  await expect(dialog.getByTestId("so-change-quantity-TST-001")).toHaveValue("40");
  await expect(dialog.getByTestId("so-change-new-quantity")).toHaveValue("20");
  // The chat named no price: the new line takes the item's last one, and says
  // which order it comes from.
  await expect(dialog.getByTestId("so-change-new-price")).toHaveValue("21");
  await expect(dialog.getByTestId("so-change-last-price")).toContainText("$21.00 for ");
  await expect(dialog.getByTestId("so-change-total")).toHaveText("Order total$6,300.00 →$7,620.00");
  await shot(page, "chat-change-window-phone");
  // On a phone the window covers the chat, and nothing is cut off.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // Cleared, it is asked for; what the person types stands.
  await dialog.getByTestId("so-change-new-price").fill("");
  await expect(dialog.getByTestId("so-change-total")).toHaveText("Order total$6,300.00 →—");
  await dialog.getByTestId("so-change-save").click();
  await expect(dialog.getByTestId("so-change-new-price")).toBeFocused();
  await dialog.getByTestId("so-change-new-price").fill("30");
  await expect(dialog.getByTestId("so-change-total")).toHaveText("Order total$6,300.00 →$7,800.00");
  await dialog.getByTestId("so-change-reason").fill("The customer ordered more");
  await dialog.getByTestId("so-change-save").click();
  await expect(card.getByTestId("ai-v2-order-change-saved")).toHaveText("Changed");
  expect(await lines()).toEqual({ "TST-001": 40, "TST-003": 20 });
  await expect(await ask(panel, FOLLOW_UP)).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  await expect.poll(async () => (await latestAssistantAudit(page.request, session))?.formNotes).toBe(1);
});

test("an RFQ's invitation is copied from the chat, in the words of the RFQ's page", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as { __copied: string[] };
    state.__copied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { state.__copied.push(text); } } });
  });
  const session = await signIn(page);
  const panel = await openAssistant(page, session);
  const answer = await ask(panel, "Write the invitation for the spring sensor RFQ.");
  await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  const card = answer.getByTestId("ai-v2-rfq-invitations");
  const note = card.getByTestId("ai-v2-invite-text");
  const picker = card.getByTestId("ai-v2-invite-supplier");
  await expect(note).toHaveValue(/quote for RFQ-203001-0001 \(Spring sensor order\):/);
  // Each supplier's note, by id, and the one the user changed.
  const suppliers = await picker.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  expect(suppliers.length).toBeGreaterThan(1);
  const notes: Record<string, string> = {};
  for (const id of suppliers) {
    await picker.selectOption(id);
    notes[id] = await note.inputValue();
  }
  const last = suppliers[suppliers.length - 1];
  await note.fill(`${notes[last]}\nBest regards`);
  await picker.selectOption(suppliers[0]);
  await expect(note).toHaveValue(notes[suppliers[0]]);
  await picker.selectOption(last);
  await card.getByTestId("ai-v2-invite-copy").click();
  await expect(card.getByTestId("ai-v2-invite-status")).toHaveText("Copied. Send it to the supplier yourself.");
  expect(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([`${notes[last]}\nBest regards`]);
  // The RFQ's own page offers the same notes to the same suppliers.
  await page.goto("/app/procurement/rfq/SHOWCASE-RFQ-001");
  const buttons = page.locator('[data-testid^="rfq-copy-invitation-"]');
  await expect(buttons.first()).toBeVisible();
  const onPage = Object.fromEntries(await buttons.evaluateAll((all) => all.map((button) => [(button.getAttribute("data-testid") || "").replace("rfq-copy-invitation-", ""), button.getAttribute("data-note") || ""])));
  expect(onPage).toEqual(notes);
});

// "Ask about this" (docs/report-collaboration-design.md §5.2): a KPI or a chart
// opens the assistant with the figure, its dates and filters; nothing is asked
// until the user picks a question or types one.
test("a report figure opens the assistant with its dates, and the question goes with it", async ({ page }) => {
  await signIn(page);
  const asked: Array<{ message: string; activeContext: { moduleId: string; report?: Record<string, string> } }> = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const body = request.postDataJSON?.() as (typeof asked)[number] | null;
    if (body?.activeContext && body.message) asked.push(body);
  });
  // Wide enough to hold the walkthrough's orders whatever day the test runs.
  await page.goto("/app/reports/overview?from=2026-01-01&to=2027-12-31");
  const kpi = page.getByTestId("report-kpi-purchase_order_amount");
  await expect(kpi).toBeVisible();
  // The leading chart shows the figure picked over it, and is asked about it.
  await kpi.click();
  await page.getByTestId("report-ask-overview_purchases_and_sales").click();
  await expect(page).toHaveURL(/\/app\/reports\/overview\?/);

  const panel = page.getByTestId("ai-assistant-panel");
  const about = panel.getByTestId("ai-about-report");
  await expect(about).toContainText("About Committed PO amount · Jan 1, 2026 — Dec 31, 2027");
  await expect(panel.getByTestId("ai-assistant-input")).toHaveAttribute("placeholder", "Ask about this figure, or anything else…");
  const starters = panel.getByTestId("ai-empty-prompt-chip");
  await expect(starters).toHaveText(["Why did this change from the period before?", "Which suppliers are behind it?", "Which items did we spend the most on?"]);
  expect(asked).toEqual([]);

  await starters.nth(1).click();
  const answer = panel.getByTestId("ai-v2-message").last();
  await expect(answer).toHaveAttribute("data-done", "true", { timeout: 15_000 });
  await expect(answer.getByTestId("ai-v2-table")).toContainText("Committed spend by supplier");
  expect(asked).toHaveLength(1);
  expect(asked[0].activeContext.moduleId).toBe("reports");
  // The figure and its scope, never its value.
  expect(asked[0].activeContext.report).toEqual({ dashboard: "overview", figure: "purchase_order_amount", title: "Committed PO amount", from: "2026-01-01", to: "2027-12-31" });

  // In the conversation another figure brings its own questions; a stock chart
  // is as of today, whatever the report's dates.
  await expect(panel.getByTestId("ai-about-starter")).toHaveCount(0);
  // Asked with the saved conversations open, it goes back to the conversation.
  await panel.getByTestId("ai-history-toggle").click();
  await expect(panel.getByTestId("ai-history-back")).toBeVisible();
  await page.getByTestId("report-ask-overview_stock_status").click();
  await expect(panel.getByTestId("ai-history-back")).toHaveCount(0);
  await expect(about).toContainText("About SKUs by stock status · As of today");
  await expect(panel.getByTestId("ai-about-starter")).toHaveText(["Which items are running short?", "What should I order now?"]);
  expect(await chineseLines(panel)).toEqual([]);

  // Taken off, the next question is about the whole workspace again.
  await panel.getByTestId("ai-about-clear").click();
  await expect(about).toHaveCount(0);
  await ask(panel, SLOW);
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1].activeContext.report).toBeUndefined();
});
