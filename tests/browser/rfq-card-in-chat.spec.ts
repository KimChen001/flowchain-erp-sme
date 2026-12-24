import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// The assistant's RFQ card (offer_record_actions on an RFQ whose quotes are
// in): the answer is stubbed, the card reads the real quotes and records the
// award and the purchase order with the user's own clicks.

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

// A request the administrator raised and this user approved, its open RFQ to
// three suppliers, and two quotes.
async function quotedRfq(request: APIRequestContext, headers: Record<string, string>) {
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
  const suppliers = ["LOCAL-DEMO-SUP-001", "LOCAL-DEMO-SUP-002", "LOCAL-DEMO-SUP-005"];
  const { rfq } = await post(`/api/procurement/requests/${created.id}/rfqs`, { expectedVersion: 3, invitedSupplierIds: suppliers, title: "Load cells for spring" });
  const { document } = await (await request.get(`/api/procurement/documents/rfq/${rfq.id}`, { headers })).json();
  await post(`/api/procurement/rfqs/${rfq.id}/open`, { expectedVersion: document.version });
  const rfqLineId = document.lines[0].rfqLineId || document.lines[0].id;
  for (const [supplierId, unitPrice, deliveryDate] of [[suppliers[0], "12.0000", "2030-02-20"], [suppliers[1], "14.0000", "2030-02-06"]]) {
    await post(`/api/procurement/rfqs/${rfq.id}/supplier-responses`, { supplierId, expectedVersion: 0, submissionMode: "submitted", currency: "USD", lines: [{ rfqLineId, quantity: "100.0000", unitPrice, deliveryDate }] });
  }
  return { id: rfq.id as string, number: rfq.number as string, rfqLineId: rfqLineId as string };
}

async function openCard(page: Page, rfq: { id: string; number: string }, path: string) {
  const ref = { type: "rfq", id: rfq.id, label: rfq.number };
  const invitation = { title: "Load cells for spring", dueDate: null, lines: [{ label: "Load cell", quantity: 100, unit: "pcs", needBy: "2030-02-15" }], suppliers: [{ id: "LOCAL-DEMO-SUP-005", name: "Third Supplier" }] };
  const ui = { component: "rfq_actions", schemaVersion: 1, props: { ref, steps: ["award", "order"], invitation }, refs: [ref] };
  const text = `The quotes of ${rfq.number} are in. Choose one in the card below.`;
  const events = [
    { type: "start", threadId: "thr_rfq", messageId: "msg_rfq", model: "stub", language: "en-US" },
    { type: "text_delta", partId: "p1", text },
    { type: "ui", partId: "p2", ...ui },
    { type: "answer", status: 200, body: { answerSource: "assistant_v2", language: "en-US", conclusion: { title: "", summary: "" }, parts: [{ id: "p1", type: "text", text }, { id: "p2", type: "ui", ...ui }] } },
  ];
  await page.route("**/api/ai-runtime/readiness", (route) => route.fulfill({ json: { assistantV2: true, setup: null } }));
  await page.route("**/api/ai-runtime/respond", (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: `${events.map((event, seq) => JSON.stringify({ v: 2, seq, ...event })).join("\n")}\n` }));
  await page.goto(path);
  await page.getByTestId("ai-assistant-toggle").click();
  await page.getByTestId("ai-assistant-input").fill(`Which quote on ${rfq.number}?`);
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
  await expect(page.getByTestId("rfq-comparison-response-LOCAL-DEMO-SUP-001")).toContainText("Feb 20, 2030");
  // Nothing is chosen for the user.
  await expect(card.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(card.getByTestId("ai-v2-rfq-award")).toHaveCount(0);
  await expect(card.getByTestId("ai-v2-rfq-waiting")).toContainText("No quote yet: Third Supplier");
  await card.getByTestId("ai-v2-rfq-invite").click();
  await expect(card.getByTestId("ai-v2-invite-text")).toHaveValue(new RegExp(rfq.number));
  await card.getByTestId("ai-v2-rfq-invite").click();
  await shot(page, "rfq-quotes");

  // The dearer quote needs its reason, and the award asks once more.
  await quotes.nth(1).click();
  await expect(card.getByTestId("ai-v2-rfq-not-lowest")).toContainText("quoted $1,200.00, the lowest total");
  await expect(card.getByTestId("ai-v2-rfq-award")).toBeDisabled();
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
  await page.getByTestId("rfq-po-confirm").click();
  await expect(card.getByTestId("ai-v2-rfq-orders")).toContainText(/PO-\d{6}-\d{4}/);
  await expect(card.getByTestId("rfq-create-po-button")).toHaveCount(0);
  await shot(page, "rfq-ordered");
  await expect(page).toHaveURL(/\/comparison$/);
  await card.getByTestId("ai-v2-rfq-orders").getByTestId("ai-record-chip").click();
  await expect(page).toHaveURL(/\/app\/procurement\/orders\//);
});

test("the RFQ card fits a phone, and a quote changed meanwhile is shown again, not awarded", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const headers = await login(page, request, "zh-CN");
  const rfq = await quotedRfq(request, headers);
  const card = await openCard(page, rfq, "/app/procurement/rfq");
  await expect(card.getByTestId("ai-v2-rfq-quote")).toHaveCount(2);
  await expect(card.getByTestId("ai-v2-rfq-waiting")).toContainText("尚未报价");
  await card.getByTestId("ai-v2-rfq-quote").first().click();
  await card.getByTestId("ai-v2-rfq-reason").fill("Lowest total.");
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot(page, "rfq-phone");

  const revised = await request.post(`/api/procurement/rfqs/${rfq.id}/supplier-responses/LOCAL-DEMO-SUP-001/revisions`, {
    headers: { ...headers, "Idempotency-Key": globalThis.crypto.randomUUID() },
    data: { supplierId: "LOCAL-DEMO-SUP-001", expectedVersion: 1, submissionMode: "submitted", currency: "USD", lines: [{ rfqLineId: rfq.rfqLineId, quantity: "100.0000", unitPrice: "13.0000" }] },
  });
  expect(revised.ok(), await revised.text()).toBeTruthy();
  await card.getByTestId("ai-v2-rfq-award").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(card.getByTestId("ai-v2-rfq-quote").first()).toContainText("$1,300.00");
  await expect(card).toContainText("报价刚有变动");
  await expect(card.getByTestId("ai-v2-rfq-awarded")).toHaveCount(0);
  await expect(card.getByTestId("ai-v2-rfq-award")).toBeEnabled();
  await shot(page, "rfq-phone-changed");
});
