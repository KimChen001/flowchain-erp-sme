import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The assistant's RFQ card (offer_record_actions on an RFQ): the answer is
// stubbed, the card reads the real RFQ and opens it, records quotes, the award
// and the purchase order with the user's own clicks.

async function sessionFor(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/login", { data: { email, name: "RFQ card", company: "Product Recovery" } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function login(page: Page, request: APIRequestContext, languagePreference: "en-US" | "zh-CN") {
  const session = await sessionFor(request, "kim@example.com");
  const headers = { Authorization: `Bearer ${session.token}` };
  const profile = await (await request.get("/api/me/profile", { headers })).json();
  expect((await request.patch("/api/me/profile", { headers, data: { ...profile, languagePreference } })).ok()).toBeTruthy();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  return headers;
}

const SUPPLIERS = ["LOCAL-DEMO-SUP-001", "LOCAL-DEMO-SUP-002", "LOCAL-DEMO-SUP-005"];

// A request the administrator raised and this user approved, and its draft RFQ
// to three suppliers.
async function draftRfq(request: APIRequestContext, headers: Record<string, string>) {
  const raiser = { Authorization: `Bearer ${(await sessionFor(request, "admin@flowchain.local")).token}` };
  const post = async (path: string, data: unknown, as = headers) => {
    const response = await request.post(path, { headers: { ...as, "Idempotency-Key": globalThis.crypto.randomUUID() }, data });
    expect(response.ok(), `${path}: ${await response.text()}`).toBeTruthy();
    return response.json();
  };
  const created = await post("/api/procurement/requests", {
    lines: [{
      lineId: `card-line-${Date.now()}`, sourceType: "catalog_item", lineBasis: "quantity", itemId: "LOCAL-DEMO-ITEM-001",
      supplierId: "LOCAL-DEMO-SUP-001", quantity: 100, estimatedUnitPrice: 12, currency: "USD", targetWarehouseId: "LOCAL-DEMO-WH-001", needByDate: "2030-02-15",
    }],
  }, raiser);
  await post(`/api/procurement/requests/${created.id}/submit`, { expectedVersion: 1 }, raiser);
  await post(`/api/procurement/requests/${created.id}/approve`, { expectedVersion: 2 });
  const { rfq } = await post(`/api/procurement/requests/${created.id}/rfqs`, { expectedVersion: 3, invitedSupplierIds: SUPPLIERS, title: "Load cells for spring" });
  return { id: rfq.id as string, number: rfq.number as string, post };
}

const documentOf = async (request: APIRequestContext, headers: Record<string, string>, id: string) => (await (await request.get(`/api/procurement/documents/rfq/${id}`, { headers })).json()).document;

// The same RFQ opened, with two quotes.
async function quotedRfq(request: APIRequestContext, headers: Record<string, string>) {
  const { id, number, post } = await draftRfq(request, headers);
  const document = await documentOf(request, headers, id);
  await post(`/api/procurement/rfqs/${id}/open`, { expectedVersion: document.version });
  const rfqLineId: string = document.lines[0].rfqLineId || document.lines[0].id;
  for (const [supplierId, unitPrice, deliveryDate] of [[SUPPLIERS[0], "12.0000", "2030-02-20"], [SUPPLIERS[1], "14.0000", "2030-02-06"]]) {
    await post(`/api/procurement/rfqs/${id}/supplier-responses`, { supplierId, expectedVersion: 0, submissionMode: "submitted", currency: "USD", lines: [{ rfqLineId, quantity: "100.0000", unitPrice, deliveryDate }] });
  }
  return { id, number, rfqLineId };
}

type Steps = { steps: string[]; later: string[]; suppliers: { id: string; name: string }[] };
const QUOTED: Steps = { steps: ["award", "quote"], later: ["order"], suppliers: [{ id: SUPPLIERS[2], name: "Third Supplier" }] };

async function openCard(page: Page, rfq: { id: string; number: string }, path: string, { steps, later, suppliers } = QUOTED, language: "en-US" | "zh-CN" = "en-US") {
  // The card reads in the answer's language, whatever the interface's.
  const ref = { type: "rfq", id: rfq.id, label: rfq.number };
  const invitation = { title: "Load cells for spring", dueDate: null, lines: [{ label: "Load cell", quantity: 100, unit: "pcs", needBy: "2030-02-15" }], suppliers };
  const ui = { component: "rfq_actions", schemaVersion: 1, props: { ref, steps, later, invitation }, refs: [ref] };
  const text = `The next step on ${rfq.number} is in the card below.`;
  const events = [
    { type: "start", threadId: "thr_rfq", messageId: "msg_rfq", model: "stub", language },
    { type: "text_delta", partId: "p1", text },
    { type: "ui", partId: "p2", ...ui },
    { type: "answer", status: 200, body: { answerSource: "assistant_v2", language, conclusion: { title: "", summary: "" }, parts: [{ id: "p1", type: "text", text }, { id: "p2", type: "ui", ...ui }] } },
  ];
  await page.route("**/api/ai-runtime/readiness", (route) => route.fulfill({ json: { assistantV2: true, setup: null } }));
  await page.route("**/api/ai-runtime/respond", (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: `${events.map((event, seq) => JSON.stringify({ v: 2, seq, ...event })).join("\n")}\n` }));
  await page.goto(path);
  await page.getByTestId("ai-assistant-toggle").click();
  await page.getByTestId("ai-assistant-input").fill(`What is next on ${rfq.number}?`);
  await page.getByTestId("ai-assistant-send").click();
  return page.getByTestId("ai-v2-rfq-actions");
}
const shot = async (page: Page, name: string) => { if (process.env.CARD_SHOTS) await page.screenshot({ path: `${process.env.CARD_SHOTS}/${name}.png` }); };

test("a quote is chosen, awarded and ordered from the RFQ's card in the chat", async ({ page, request }) => {
  const headers = await login(page, request, "en-US");
  const rfq = await quotedRfq(request, headers);
  const awardOf = async () => (await (await request.get(`/api/procurement/rfqs/${rfq.id}/award-decision`, { headers })).json()).awardDecision;
  const card = await openCard(page, rfq, `/app/procurement/rfq/${rfq.id}/comparison`);

  const quotes = card.getByTestId("ai-v2-rfq-quote");
  await expect(quotes).toHaveCount(2);
  await expect(quotes.first()).toContainText("$1,200.00");
  await expect(quotes.first()).toContainText("100 pcs at $12.00");
  await expect(quotes.first().getByTestId("ai-v2-rfq-lowest")).toBeVisible();
  // The page beside it names the same delivery day, though only the lines have one.
  await expect(page.getByTestId("rfq-comparison-line-matrix").getByTestId(/^rfq-comparison-cell-.*LOCAL-DEMO-SUP-001$/)).toContainText("Feb 20, 2030");
  // Needed on Feb 15: the cheaper quote comes late, the dearer one early.
  const cells = page.getByTestId("rfq-comparison-line-matrix");
  await expect(cells.getByTestId(/^rfq-comparison-line-/)).toContainText("Need by Feb 15, 2030");
  await expect(cells.getByTestId(/^rfq-comparison-need-.*SUP-001$/)).toHaveText("5 days after needed");
  await expect(cells.getByTestId(/^rfq-comparison-need-.*SUP-002$/)).toHaveText("9 days before needed");
  await expect(cells.getByTestId(/^rfq-comparison-over-/)).toHaveText("+$2.00 (16.7%)");
  // Nothing is chosen for the user.
  await expect(card.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(card.getByTestId("ai-v2-rfq-award")).toHaveCount(0);
  await expect(card.getByTestId("ai-v2-rfq-waiting")).toContainText(/No quote yet.*Record quote/);
  await card.getByTestId("ai-v2-rfq-invite").click();
  await expect(card.getByTestId("ai-v2-invite-text")).toHaveValue(new RegExp(rfq.number));
  await card.getByTestId("ai-v2-rfq-invite").click();
  await shot(page, "rfq-quotes");

  // The dearer quote needs its reason, and the award asks once more.
  await quotes.nth(1).click();
  await expect(card.getByTestId("ai-v2-rfq-not-lowest")).toContainText("quoted $1,200.00, the lowest total");
  await expect(card.getByTestId("ai-v2-rfq-award")).toBeDisabled();
  // Or ask that supplier for less first: a note to copy, about its own quote only.
  const ask = String(await card.getByTestId("ai-v2-rfq-better-price").getAttribute("data-note"));
  expect(ask).toContain("100 pcs, quoted at $14.00");
  expect(ask).not.toContain("12.00");
  await card.getByTestId("ai-v2-rfq-reason").fill("Delivers two weeks earlier.");
  await shot(page, "rfq-reason");
  await card.getByTestId("ai-v2-rfq-award").click();
  await expect(page.getByTestId("confirm-dialog")).toContainText("$1,400.00");
  expect(await awardOf()).toBeNull();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(card.getByTestId("ai-v2-rfq-awarded")).toContainText("Delivers two weeks earlier.");
  expect(await awardOf()).toMatchObject({ supplierId: "LOCAL-DEMO-SUP-002", quotedAmount: "1400.0000", decisionReason: "Delivers two weeks earlier." });
  // The RFQ's page beside the chat reads itself again.
  await expect(page.getByTestId("rfq-award-decision")).toContainText("Award recorded");
  await shot(page, "rfq-awarded");

  // The order: its preview first, then the card names it.
  await card.getByTestId("rfq-create-po-button").click();
  await expect(page.getByTestId("rfq-po-preview-total")).toContainText("$1,400.00");
  // The agreed price is saved to the supplier's price list only when ticked.
  const savePrices = page.getByTestId("rfq-po-save-prices");
  await expect(savePrices).toContainText("$14.00");
  await expect(savePrices.getByRole("checkbox")).not.toBeChecked();
  await savePrices.getByRole("checkbox").check();
  await shot(page, "rfq-order-preview");
  await page.getByTestId("rfq-po-confirm").click();
  await expect(card.getByTestId("ai-v2-rfq-orders")).toContainText(/PO-\d{6}-\d{4}/);
  await expect(card.getByTestId("rfq-create-po-button")).toHaveCount(0);
  const { relationships } = await (await request.get("/api/master-data/items/LOCAL-DEMO-ITEM-001/suppliers", { headers })).json();
  expect(relationships.find((row: { supplierId: string }) => row.supplierId === "LOCAL-DEMO-SUP-002")).toMatchObject({ referencePrice: 14, currency: "USD" });
  await shot(page, "rfq-ordered");
  await expect(page).toHaveURL(/\/comparison$/);
  await card.getByTestId("ai-v2-rfq-orders").getByTestId("ai-record-chip").click();
  await expect(page).toHaveURL(/\/app\/procurement\/orders\//);
  // The order closed the RFQ: its page puts the chosen supplier first and says so.
  // While its number is looked up, the order never goes by its internal id.
  await page.route("**/api/procurement/document-numbers?**", async (route) => { await new Promise((resolve) => setTimeout(resolve, 1500)); await route.continue(); });
  await page.goto(`/app/procurement/rfq/${rfq.id}`);
  await expect(page.getByTestId("rfq-purchase-order-link")).toHaveText("Purchase order PO-…");
  const states = page.getByTestId(/^rfq-participant-states-/);
  await expect(states.first()).toHaveAttribute("data-testid", "rfq-participant-states-LOCAL-DEMO-SUP-002");
  await expect(states.first()).toHaveText("Awarded");
  await expect(states.filter({ hasText: "Awarded" })).toHaveCount(1);
  await shot(page, "rfq-page-closed");
  // Its request names the RFQ and the order, and its history has the step.
  await expect(page.getByTestId("rfq-purchase-order-link")).toHaveText(/PO-\d{6}-\d{4}$/);
  await page.unroute("**/api/procurement/document-numbers?**");
  const order = await page.getByTestId("rfq-purchase-order-link").innerText();
  await page.getByTestId("canonical-rfq-detail").getByRole("link", { name: /PR-\d{6}-\d{4}/ }).click();
  const facts = page.getByTestId("pr-overview");
  await expect(facts.getByRole("link", { name: rfq.number })).toHaveAttribute("href", new RegExp(`/rfq/${rfq.id}`));
  await expect(facts.getByRole("link", { name: order.replace("Purchase order ", "") })).toBeVisible();
  await expect(facts).not.toContainText("Currency");
  await expect(page.getByTestId("document-history")).toContainText("Purchase orders created");
  await shot(page, "rfq-request-ordered");
  // Back goes to the record each one was opened from, step by step, then to the list.
  const request1 = await page.getByRole("heading", { level: 1 }).innerText();
  await facts.getByRole("link", { name: order.replace("Purchase order ", "") }).click();
  await expect(page.getByTestId("back-to-orders")).toHaveText(`Back to ${request1}`);
  await shot(page, "rfq-order-back");
  await page.getByTestId("back-to-orders").click();
  await expect(page.getByTestId("back-to-requests")).toHaveText(`Back to ${rfq.number}`);
  await page.getByTestId("back-to-requests").click();
  await expect(page.getByTestId("back-to-rfq")).toHaveText("Back to RFQs");
  await page.getByTestId("rfq-purchase-order-link").click();
  await expect(page.getByTestId("back-to-orders")).toHaveText(`Back to ${rfq.number}`);
});

test("the RFQ card fits a phone, and a quote changed meanwhile is shown again, not awarded", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const headers = await login(page, request, "zh-CN");
  const rfq = await quotedRfq(request, headers);
  const card = await openCard(page, rfq, "/app/procurement/rfq", QUOTED, "zh-CN");
  await expect(card.getByTestId("ai-v2-rfq-quote")).toHaveCount(2);
  await expect(card.getByTestId("ai-v2-rfq-waiting")).toContainText("尚未报价");
  await card.getByTestId("ai-v2-rfq-quote").first().click();
  await card.getByTestId("ai-v2-rfq-reason").fill("Lowest total.");
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot(page, "rfq-phone");

  const revised = await request.post(`/api/procurement/rfqs/${rfq.id}/supplier-responses/LOCAL-DEMO-SUP-001/revisions`, {
    headers: { ...headers, "Idempotency-Key": globalThis.crypto.randomUUID() },
    data: { supplierId: "LOCAL-DEMO-SUP-001", expectedVersion: 1, submissionMode: "submitted", currency: "USD", validUntil: "2026-01-15", lines: [{ rfqLineId: rfq.rfqLineId, quantity: "100.0000", unitPrice: "13.0000" }] },
  });
  expect(revised.ok(), await revised.text()).toBeTruthy();
  await card.getByTestId("ai-v2-rfq-award").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(card.getByTestId("ai-v2-rfq-quote").first()).toContainText("$1,300.00");
  await expect(card).toContainText("报价刚有变动");
  await expect(card.getByTestId("ai-v2-rfq-awarded")).toHaveCount(0);
  await expect(card.getByTestId("ai-v2-rfq-award")).toBeEnabled();
  // The new quote is past its own last day: said on it, and asked about in a note.
  await expect(card.getByTestId("ai-v2-rfq-expired")).toHaveCount(1);
  await expect(card.getByTestId("ai-v2-rfq-quote").first().getByTestId("ai-v2-rfq-expired")).toContainText("已过期");
  await expect(card.getByTestId("ai-v2-rfq-expired-chosen")).toContainText("请先向供应商确认价格");
  await expect(card.getByTestId("ai-v2-rfq-still-valid")).toHaveAttribute("data-note", /请问下面的价格现在还有效吗？/);
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot(page, "rfq-phone-changed");
});

for (const [language, size] of [["en-US", { width: 1366, height: 768 }], ["zh-CN", { width: 390, height: 844 }]] as const) {
  test(`a draft RFQ is opened and a quote recorded from the card (${language}, ${size.width} px)`, async ({ page, request }) => {
    await page.setViewportSize(size);
    const headers = await login(page, request, language);
    const rfq = await draftRfq(request, headers);
    const names = new Map<string, string>((await documentOf(request, headers, rfq.id)).suppliers.knownParticipants.map((row: { supplierId: string; supplierName: string }) => [row.supplierId, row.supplierName]));
    const suppliers = SUPPLIERS.map((id) => ({ id, name: names.get(id) || id }));
    const card = await openCard(page, rfq, `/app/procurement/rfq/${rfq.id}`, { steps: ["open"], later: ["quote", "award", "order"], suppliers }, language);

    await expect(card.getByTestId("ai-v2-rfq-open-step")).toContainText("100");
    await expect(card.getByTestId("ai-v2-rfq-quote-record")).toHaveCount(0);
    await shot(page, `rfq-draft-${size.width}`);
    await card.getByTestId("ai-v2-rfq-open").click();
    await expect(page.getByTestId("confirm-dialog")).toContainText(rfq.number);
    expect((await documentOf(request, headers, rfq.id)).status).toBe("draft");
    await page.getByTestId("confirm-dialog-confirm").click();

    // Open: the invitation is written out, and each supplier's quote can be recorded.
    await expect(card.getByTestId("ai-v2-rfq-quote-record")).toHaveCount(3);
    await expect(card.getByTestId("ai-v2-rfq-open-step")).toHaveCount(0);
    await expect(card.getByTestId("ai-v2-invite-text")).toHaveValue(new RegExp(rfq.number));
    expect((await documentOf(request, headers, rfq.id)).status).toBe("open");
    expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await shot(page, `rfq-opened-${size.width}`);
    // On the page beside the chat, each supplier's button stays inside its own box.
    for (const id of SUPPLIERS) expect(await page.getByTestId(`rfq-participant-${id}`).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    // The page's own dialog: quantity and date from the RFQ, the price typed.
    await card.locator(`[data-testid="ai-v2-rfq-quote-record"][data-business-id="${SUPPLIERS[1]}"]`).click();
    const editor = page.getByTestId("rfq-supplier-response-editor");
    await expect(page.getByRole("dialog").filter({ has: editor }).last()).toContainText(names.get(SUPPLIERS[1]) || SUPPLIERS[1]);
    await shot(page, `rfq-quote-${size.width}`);
    await editor.getByLabel(/^(Unit price|单价) /).fill("12.5000");
    await page.getByTestId("rfq-response-submit").click();
    await expect(editor).toHaveCount(0);

    await expect(card.getByTestId("ai-v2-rfq-quote")).toHaveCount(1);
    await expect(card.getByTestId("ai-v2-rfq-quote")).toContainText("$1,250.00");
    await expect(card.getByTestId("ai-v2-rfq-quote-record")).toHaveCount(2);
    await expect(card.getByRole("radio", { checked: true })).toHaveCount(0);
    const saved = await documentOf(request, headers, rfq.id);
    expect([saved.status, saved.quotations.length, saved.quotations[0].supplierId]).toEqual(["collecting_quotes", 1, SUPPLIERS[1]]);
    await shot(page, `rfq-first-quote-${size.width}`);
  });
}
