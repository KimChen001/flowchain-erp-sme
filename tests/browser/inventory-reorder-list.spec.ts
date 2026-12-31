import { expect, test, type Page } from "@playwright/test";
import { buildReorderList } from "../../server/domain/reorder-list.mjs";
import { attachReorderPointSuggestions } from "../../server/domain/reorder-point-suggestion.mjs";

// The reorder list page over a list the real rules build: rows ranked by
// order-by date with their inputs and flags, the items without a reorder
// point, the supplier filter, the purchase request it opens prefilled, and a
// reader of only some warehouses, for whom nothing is checked. Each row has
// the suggested reorder point the read service adds.
// Runs in the product recovery suite (scripts/run-product-recovery-playwright.mjs,
// phase "reorder list"), whose walkthrough data seeds admin@flowchain.local;
// the reorder list itself is stubbed.

const TODAY = "2026-10-05";
const shipments = (itemId: string, days: number, quantity: number) =>
  Array.from({ length: days }, (_, index) => ({ itemId, unit: "pcs", quantity, postedAt: new Date(Date.parse(`${TODAY}T15:00:00Z`) - (index + 1) * 86400000).toISOString() }));

const shipmentLines = [...shipments("ITEM-A", 8, 9), ...shipments("ITEM-D", 8, 9), { itemId: "ITEM-A", unit: "CASE", quantity: 1, postedAt: "2026-10-01T15:00:00Z" }];
const listInput = {
  today: TODAY,
  timeZone: "America/New_York",
  items: [
    { id: "ITEM-A", sku: "RL-A", name: "Valve", unit: "pcs", reorderPoint: 100, metadata: {}, preferredSupplierId: "SUP-1", status: "active" },
    { id: "ITEM-B", sku: "RL-B", name: "Gasket", unit: "pcs", reorderPoint: null, metadata: {}, preferredSupplierId: null, status: "active" },
    { id: "ITEM-C", sku: "RL-C", name: "Seal", unit: "pcs", reorderPoint: 20, metadata: {}, preferredSupplierId: null, status: "active" },
    // Kept in pcs, bought in CASE, 2 at least: above its point, so no shortfall.
    { id: "ITEM-D", sku: "RL-D", name: "Cap", unit: "pcs", reorderPoint: 10, metadata: { purchaseUnit: "CASE" }, preferredSupplierId: "SUP-1", status: "active" },
    { id: "ITEM-E", sku: "RL-E", name: "Ring", unit: "", reorderPoint: 10, metadata: {}, preferredSupplierId: null, status: "active" },
  ],
  allocationRows: [
    { sku: "RL-A", onHand: 110, reserved: 10, incomingLines: [{ purchaseOrderId: "PO-0039", orderNumber: "PO-0039", lineId: "L1", remaining: 30, dueDay: "2026-10-08" }], incomingExcluded: [{ purchaseOrderId: "PO-0040", orderNumber: "PO-0040", lineId: "L2", unit: "CASE", remaining: 5 }], dataLimitations: [] },
    { sku: "RL-B", onHand: 1, reserved: 0, incomingLines: [], incomingExcluded: [], dataLimitations: [] },
    { sku: "RL-C", onHand: 5, reserved: 0, incomingLines: [], incomingExcluded: [], dataLimitations: [] },
    // PO-0038 was due before today: still counted, and flagged late.
    { sku: "RL-D", onHand: 400, reserved: 0, incomingLines: [{ purchaseOrderId: "PO-0038", orderNumber: "PO-0038", lineId: "L3", remaining: 5, dueDay: "2026-10-01" }], incomingExcluded: [], dataLimitations: [] },
    { sku: "RL-E", onHand: 0, reserved: 0, incomingLines: [], incomingExcluded: [], dataLimitations: [] },
  ],
  shipmentLines,
  supplierLinks: [
    { id: "r1", payload: { itemId: "ITEM-A", supplierId: "SUP-1", preferred: true, leadTimeDays: 10 } },
    { id: "r2", payload: { itemId: "ITEM-D", supplierId: "SUP-1", preferred: true, leadTimeDays: 1, minimumOrderQuantity: 2 } },
  ],
  suppliers: [{ id: "SUP-1", code: "S1", name: "Reorder Supply", status: "active" }],
};
const list = attachReorderPointSuggestions(buildReorderList(listInput), shipmentLines);

async function open(page: Page, language = "en-US", payload: unknown = { ...list, dataLimitations: ["transfers_not_considered"] }) {
  // A user the walkthrough data seeds (PLAYWRIGHT_PRODUCT_RECOVERY_DB=true).
  const response = await page.request.post("/api/auth/login", { data: { email: "admin@flowchain.local", name: "Ignored", company: "Ignored" } });
  const session = await response.json();
  await page.route("**/api/me/localization", (route) => route.fulfill({ json: { languagePreference: language, defaultLanguage: "en-US", effectiveLanguage: language, locale: language, timezone: "America/New_York" } }));
  await page.route("**/api/inventory/reorder-list", (route) => route.fulfill({ json: payload }));
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  await page.goto("/app/inventory/reorder");
}

// A row is one line; its figures open under it, one row at a time.
async function openRow(page: Page, sku: string) {
  await page.getByTestId(`reorder-open-${sku}`).click();
  await expect(page.getByTestId(`reorder-row-${sku}`).getByTestId("reorder-stock")).toBeVisible();
}
const ROWS = "[data-testid^='reorder-row-']";

test("the reorder list ranks by order-by date and prints every input, in English", async ({ page }) => {
  await open(page);
  const pageRoot = page.getByTestId("reorder-list-page");
  // The page's one title is the shell's h1; the list itself repeats no heading.
  await expect(page.getByRole("heading", { level: 1, name: "Reorder list" })).toBeVisible();
  // One plain line; the assistant explains the rest (owner, 2026-12-22). It
  // is not set up here, so the method text stays folded behind its button.
  await expect(pageRoot).toContainText("Items to order, the soonest first. Nothing is ordered until you submit a request.");
  await expect(page.getByTestId("page-help-ask")).toHaveCount(0);
  await expect(page.getByTestId("reorder-list-method")).toHaveCount(0);
  await page.getByTestId("reorder-list-method-toggle").click();
  await expect(page.getByTestId("reorder-list-method")).toContainText("All warehouses are taken together; transfers between them are not considered.");
  await expect(page.getByTestId("reorder-list-horizon")).toContainText("Every open purchase order line counts as incoming, whatever its due date");
  await expect(page.getByTestId("reorder-list-scope")).toHaveCount(0);
  await expect(page.getByTestId("reorder-list-no-reorder-point")).toContainText("1 item has no reorder point and is not checked");
  // Each item without a reorder point links to its own record.
  await expect(page.getByTestId("reorder-list-no-reorder-point").getByRole("link", { name: "RL-B" })).toHaveAttribute("href", "/app/master-data/items/ITEM-B");
  await expect(page.getByTestId("reorder-list-truncated")).toHaveCount(0);
  // No stock unit recorded: not checked, and said so in plain words.
  await expect(page.getByTestId("reorder-list-not-checked-stock_unit_not_recorded")).toContainText("Couldn't check: no stock unit recorded");
  await expect(page.getByTestId("reorder-list-not-checked-stock_unit_not_recorded")).toContainText("RL-E");

  const rows = pageRoot.locator(ROWS);
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-testid", "reorder-row-RL-C");
  await expect(rows.nth(1)).toHaveAttribute("data-testid", "reorder-row-RL-A");
  await expect(rows.nth(2)).toHaveAttribute("data-testid", "reorder-row-RL-D");
  const c = page.getByTestId("reorder-row-RL-C");
  // Due now is the heading over its rows, said once; the others give a day.
  await expect(page.getByTestId("reorder-group-now")).toHaveText("Order now1");
  await expect(page.getByTestId("reorder-group-later")).toHaveText("Order later2");
  await expect(c.getByTestId("reorder-order-by")).toHaveCount(0);
  // How long the stock lasts, and what is on hand; the bar's title reads the
  // position against the reorder point.
  await expect(c.getByTestId("reorder-days-of-stock")).toHaveText("Too few sales to say");
  await expect(c.getByTestId("reorder-position")).toContainText("5 pcs on hand");
  await expect(c.getByTestId("reorder-position")).toHaveAttribute("title", "Stock position 5 pcs, reorder point 20 pcs");
  await expect(page.getByTestId("reorder-list-count")).toHaveText("3 items");
  // One line each: a row without notes stays under 64 px. Its figures are not drawn until it is opened.
  expect((await c.boundingBox())!.height).toBeLessThan(64);
  await expect(page.getByTestId("reorder-stock")).toHaveCount(0);
  await openRow(page, "RL-C");
  await expect(page.getByTestId("reorder-open-RL-C")).toHaveAttribute("aria-expanded", "true");
  await expect(c.getByTestId("reorder-suggestion")).toContainText("No suggestion: fewer than 8 shipment days");
  await expect(c.getByTestId("reorder-demand")).toContainText("Not enough shipment history (0 days)");
  await expect(c.getByTestId("reorder-supplier")).toContainText("Not recorded");
  const a = page.getByTestId("reorder-row-RL-A");
  await expect(a.getByTestId("reorder-order-by")).toContainText("Nov 11, 2026");
  await expect(a.getByTestId("reorder-order-by")).toContainText("in 37 days");
  // 100 free at 0.8 a day; the 30 on their way are not in the days.
  await expect(a.getByTestId("reorder-days-of-stock")).toHaveText("125 days of stock");
  // The line itself opens the row, and the one opened before closes.
  await a.getByText("Valve", { exact: true }).click();
  await expect(a.getByTestId("reorder-stock")).toBeVisible();
  await expect(c.getByTestId("reorder-stock")).toHaveCount(0);
  await expect(a).toContainText("110 pcs");
  await expect(a).toContainText("130 pcs");
  // Daily demand per day, with the shipment days small beneath (in full in the tooltip).
  await expect(a.getByTestId("reorder-demand")).toContainText("0.8 pcs/day");
  await expect(a.getByTestId("reorder-demand")).toContainText("8 of 90 days");
  await expect(a.getByTestId("reorder-demand").locator("[title]")).toHaveAttribute("title", "8 shipment days in 90");
  await expect(a.getByTestId("reorder-flags")).toContainText("PO-0040 in CASE, not counted");
  // One line: the singular form.
  await expect(a.getByTestId("reorder-flags")).toContainText("1 shipment line in CASE, not counted");
  // The supplier's name, then lead time and MOQ on one short line (in full in the tooltip).
  await expect(a.getByTestId("reorder-supplier")).toContainText("Reorder Supply");
  await expect(a.getByTestId("reorder-supplier")).toContainText("10 d lead · MOQ not recorded");
  await expect(a.getByTestId("reorder-supplier").locator("[title^='Lead time']")).toHaveAttribute("title", "Lead time 10 days · MOQ not recorded");
  // The MOQ is printed in the unit the item is bought in, by its label in the
  // interface language (CASE: "cases", 箱); one day is singular.
  const d = page.getByTestId("reorder-row-RL-D");
  // The notes need no opening.
  await expect(d.getByTestId("reorder-flags")).toBeVisible();
  await expect(d.getByTestId("reorder-flags")).toContainText("Purchase unit differs (CASE); enter the quantity in the stock unit");
  // A late line in the list's own year reads without the year.
  await expect(d.getByTestId("reorder-flags")).toContainText("Counts PO-0038, was due Oct 1");
  await expect(d).toContainText("400 pcs on hand · 5 on order");
  // The suggested reorder point beside the recorded one: 9 on 8 days in a
  // row, 10 days' lead time + 7 = 17-day stretches, the 75th of 90 holds 45.
  // The row follows the rule above the table, so why it is 45 is in the
  // tooltip only.
  await expect(page.getByTestId("reorder-list-suggestion-rule")).toContainText("enough for the lead time plus 7 days of demand in 5 of 6 past stretches");
  await expect(a.getByTestId("reorder-point")).toContainText("100 pcs");
  await expect(a.getByTestId("reorder-suggestion")).toContainText("Suggested 45 pcs");
  await expect(a.getByTestId("reorder-suggestion")).toHaveAttribute("title", /^Covers 17 days of demand in 5 of 6 past stretches\. Lead time 10 days \+ 7 review days = 17 days\./);
  await expect(a.getByTestId("reorder-point")).not.toContainText("Covers 17 days");
  await expect(a.getByTestId("reorder-below-suggestion")).toHaveCount(0);
  await openRow(page, "RL-D");
  await expect(d.getByTestId("reorder-supplier")).toContainText("1 d lead · MOQ 2 cases");
  await expect(pageRoot).not.toContainText(/[㐀-鿿]/);

  // The supplier filter keeps only that supplier's items.
  await page.getByTestId("reorder-list-supplier-filter").selectOption("SUP-1");
  await expect(rows).toHaveCount(2);
  await expect(page).toHaveURL(/supplier=SUP-1/);
});

// 120 rows in rank order: RL-C, RL-A and RL-D copies; RL-A and RL-D name SUP-1.
const longList = {
  ...list,
  dataLimitations: ["transfers_not_considered"],
  rows: Array.from({ length: 120 }, (_, index) => ({ ...list.rows[index % 3], itemId: `ITEM-${index}`, sku: `RL-${String(index + 1).padStart(3, "0")}` })),
};

test("a long list is drawn 50 rows at a time in rank order, with the true total, and a new filter starts at page 1", async ({ page }) => {
  await open(page, "en-US", longList);
  const rows = page.getByTestId("reorder-list-page").locator(ROWS);
  const pager = page.getByTestId("reorder-list-pager");
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toHaveAttribute("data-testid", "reorder-row-RL-001");
  await expect(pager).toContainText("Page 1 of 3 · 120 results");
  await pager.getByRole("button", { name: "Next" }).click();
  await expect(pager).toContainText("Page 2 of 3 · 120 results");
  await expect(rows.first()).toHaveAttribute("data-testid", "reorder-row-RL-051");
  await pager.getByRole("button", { name: "Next" }).click();
  await expect(rows).toHaveCount(20);
  await expect(rows.last()).toHaveAttribute("data-testid", "reorder-row-RL-120");
  await expect(pager.getByRole("button", { name: "Next" })).toBeDisabled();
  // Scrolled down, the tabs sit against the header: no row shows above them.
  await pager.scrollIntoViewIfNeeded();
  const [tabs, main] = [(await page.getByTestId("module-subnav").boundingBox())!, (await page.getByTestId("app-main").boundingBox())!];
  expect(tabs.y).toBeLessThanOrEqual(main.y);
  expect(tabs.y + tabs.height).toBeGreaterThan(main.y + 30);

  // SUP-1 has 80 of the rows: back to page 1, its first row first.
  await page.getByTestId("reorder-list-supplier-filter").selectOption("SUP-1");
  await expect(pager).toContainText("Page 1 of 2 · 80 results");
  await expect(rows).toHaveCount(50);
  await expect(rows.first()).toHaveAttribute("data-testid", "reorder-row-RL-002");

  // The header's own menu opens over the tabs held against it.
  await pager.scrollIntoViewIfNeeded();
  await page.locator("header button").last().click();
  await page.getByRole("button", { name: "My profile" }).click();
  await expect(page).toHaveURL(/\/app\/settings\/profile/);
});

test("on a phone each row is a short card, its figures open in two columns", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const a = page.getByTestId("reorder-row-RL-A");
  // Closed: the name, the bar, then the date and the button side by side, with two notes.
  expect((await a.boundingBox())!.height).toBeLessThan(200);
  const day = a.getByTestId("reorder-order-by");
  const act = a.getByTestId("reorder-create-request-RL-A");
  await expect(act).toBeVisible();
  const [dayBox, actBox] = [(await day.boundingBox())!, (await act.boundingBox())!];
  expect(Math.abs(dayBox.y + dayBox.height / 2 - actBox.y - actBox.height / 2)).toBeLessThan(6);
  await openRow(page, "RL-A");
  const stock = a.locator("dl");
  await expect(stock).toHaveCount(1);
  for (const text of ["On hand", "110 pcs", "Reserved", "10 pcs", "Incoming", "30 pcs", "Position", "130 pcs"]) await expect(stock).toContainText(text);
  await expect(a.getByTestId("reorder-point")).toContainText("Suggested 45 pcs");
  await page.getByTestId("reorder-open-RL-A").click();
  await expect(a.getByTestId("reorder-stock")).toHaveCount(0);
  // The first item shows on the first screen (UI review 7); the method text
  // opens from its button.
  await expect(page.getByTestId("reorder-list-method")).toHaveCount(0);
  const toggle = page.getByTestId("reorder-list-method-toggle");
  await expect(toggle).toHaveText("How this is worked out");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.evaluate(() => window.scrollTo(0, 0));
  expect((await page.locator(ROWS).first().boundingBox())!.y).toBeLessThan(844);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("reorder-list-horizon")).toContainText("Every open purchase order line counts as incoming");
});

test("a shortfall raised to the supplier's minimum hands over the minimum and the shortfall, so the form labels it as the minimum", async ({ page }) => {
  // RL-C is 15 short; its supplier sells at least 20.
  const raised = attachReorderPointSuggestions(buildReorderList({
    ...listInput,
    items: listInput.items.map((item) => (item.sku === "RL-C" ? { ...item, preferredSupplierId: "SUP-1" } : item)),
    supplierLinks: [...listInput.supplierLinks, { id: "r3", payload: { itemId: "ITEM-C", supplierId: "SUP-1", preferred: true, leadTimeDays: 3, minimumOrderQuantity: 20 } }],
  }), shipmentLines);
  await open(page, "en-US", raised);
  const href = new URL((await page.getByTestId("reorder-create-request-RL-C").getAttribute("href"))!, "http://local");
  expect(href.searchParams.get("quantity")).toBe("20");
  expect(href.searchParams.get("quantityFrom")).toBe("supplier_minimum");
  expect(href.searchParams.get("shortfall")).toBe("15");
  // The reason words units in the interface language.
  expect(href.searchParams.get("reason")).toBe("Reorder list: stock position 5 pcs against reorder point 20 pcs; order by 2026-10-05.");
  // A plain shortfall hands over no such note.
  await page.unrouteAll();
  await open(page);
  const plain = new URL((await page.getByTestId("reorder-create-request-RL-C").getAttribute("href"))!, "http://local");
  expect(plain.searchParams.get("quantityFrom")).toBeNull();
  expect(plain.searchParams.get("shortfall")).toBeNull();
});

test("the request orders up to a level, an assumed level says so, and a search narrows the rows by SKU or name", async ({ page }) => {
  // RL-C ships 9 on 8 days (0.8 a day): it orders up to its reorder point plus
  // 7 days of demand, 20 + 5.6, from 5: 21 (design audit C3). RL-A is not due.
  const lines = [...shipmentLines, ...shipments("ITEM-C", 8, 9)];
  await open(page, "en-US", attachReorderPointSuggestions(buildReorderList({ ...listInput, shipmentLines: lines }), lines));
  const c = page.getByTestId("reorder-row-RL-C");
  await openRow(page, "RL-C");
  await expect(c.getByTestId("reorder-quantity")).toContainText("21 pcs");
  await expect(c.getByTestId("reorder-order-up-to-RL-C")).toHaveText("Orders up to 25.6 pcs (assumed)");
  await expect(c.getByTestId("reorder-order-up-to-RL-C")).toHaveAttribute("title", "Orders up to 25.6 pcs (assumed: reorder point + 7 days of demand)");
  const href = new URL((await page.getByTestId("reorder-create-request-RL-C").getAttribute("href"))!, "http://local");
  expect(href.searchParams.get("quantity")).toBe("21");
  await openRow(page, "RL-A");
  await expect(page.getByTestId("reorder-order-up-to-RL-A")).toHaveCount(0);
  // Search by name, then by SKU (design audit L3-24).
  const rows = page.getByTestId("reorder-list-page").locator(ROWS);
  await page.getByTestId("reorder-list-search").fill("seal");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-testid", "reorder-row-RL-C");
  await page.getByTestId("reorder-list-search").fill("rl-d");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-testid", "reorder-row-RL-D");
  await page.getByTestId("reorder-list-search").fill("nothing like this");
  await expect(page.getByText("No items match this filter.")).toBeVisible();
  await page.getByTestId("reorder-list-search").fill("");
  await expect(rows).toHaveCount(3);
});

test("Create purchase request opens the prefilled form; nothing is submitted", async ({ page }) => {
  await open(page);
  const link = page.getByTestId("reorder-create-request-RL-C");
  const href = new URL((await link.getAttribute("href"))!, "http://local");
  expect(href.pathname).toBe("/app/procurement/requests");
  expect(href.searchParams.get("itemId")).toBe("ITEM-C");
  expect(href.searchParams.get("quantity")).toBe("15");
  expect(href.searchParams.get("origin")).toBe("reorder_list");
  expect(href.searchParams.get("reason")).toContain("order by 2026-10-05");
  const posts: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/api/procurement")) posts.push(request.url()); });
  await link.click();
  await expect(page).toHaveURL(/\/app\/procurement\/requests\?/);
  expect(posts).toEqual([]);
});

test("a row without a shortfall hands over no quantity, so the form never starts at an unlabelled 1", async ({ page }) => {
  await open(page);
  const link = page.getByTestId("reorder-create-request-RL-A");
  const href = new URL((await link.getAttribute("href"))!, "http://local");
  // No shortfall: no quantity is handed over, so the form leaves it empty with
  // "Enter the quantity" (server/domain/purchase-request-prefill.test.mjs).
  expect(href.searchParams.get("quantity")).toBeNull();
  expect(href.searchParams.get("suppliers")).toBe("SUP-1");
});

test("a reorder point below the suggestion is highlighted, and only a confirmed item update changes it", async ({ page }) => {
  // RL-A recorded at 30, below the suggested 45. The reader may manage items.
  const low = attachReorderPointSuggestions(buildReorderList({ ...listInput, items: listInput.items.map((item) => (item.sku === "RL-A" ? { ...item, reorderPoint: 30 } : item)) }), shipmentLines);
  await page.route("**/api/authorization/context", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, effectivePermissions: [...(json.effectivePermissions || []), "master_data.item.manage"] } });
  });
  const writes: { method: string; body: unknown }[] = [];
  await page.route("**/api/master-data/items/ITEM-A", async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { item: { itemId: "ITEM-A", sku: "RL-A", reorderPoint: 30, version: 3 } } });
    writes.push({ method: request.method(), body: request.postDataJSON() });
    return route.fulfill({ json: { item: { itemId: "ITEM-A", sku: "RL-A", reorderPoint: 45, version: 4 } } });
  });
  let reads = 0;
  await open(page, "en-US", { ...low, dataLimitations: ["transfers_not_considered"] });
  page.on("request", (request) => { if (request.url().includes("/api/inventory/reorder-list")) reads += 1; });
  const a = page.getByTestId("reorder-row-RL-A");
  // A suggestion of 0 (RL-D shipped on 8 days in 90; 75 of its 8-day stretches had none) cannot be set.
  await openRow(page, "RL-D");
  await expect(page.getByTestId("reorder-row-RL-D").getByTestId("reorder-suggestion")).toContainText("Suggested 0 pcs");
  await expect(page.getByTestId("reorder-set-point-RL-D")).toHaveCount(0);
  await openRow(page, "RL-A");
  await expect(a.getByTestId("reorder-below-suggestion")).toContainText("Below suggestion");

  // Cancel: nothing is written.
  await a.getByTestId("reorder-set-point-RL-A").click();
  const dialog = page.getByTestId("reorder-set-point-dialog");
  await expect(dialog).toContainText(/Now\s*30 pcs/);
  // The suggestion is picked; another number can be typed, and it picked again.
  // How it is worked out is on hover. The recorded value cannot be saved again.
  const suggested = page.getByTestId("reorder-set-point-use-suggested");
  const field = page.getByTestId("reorder-set-point-value");
  await expect(suggested).toContainText("Covers 17 days, from the last 90 days of shipments");
  await expect(suggested).toHaveAttribute("title", /^Lead time 10 days \+ 7 review days = 17 days\./);
  await expect(suggested).toHaveAttribute("aria-pressed", "true");
  await expect(field).toHaveValue("45");
  await field.fill("30");
  await expect(suggested).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("reorder-set-point-confirm")).toBeDisabled();
  await suggested.click();
  await expect(field).toHaveValue("45");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);

  // Confirm: one versioned item update with the reorder point, then the list is read again.
  await a.getByTestId("reorder-set-point-RL-A").click();
  await page.getByTestId("reorder-set-point-confirm").click();
  await expect(page.getByTestId("reorder-list-saved")).toContainText("The reorder point of RL-A is now 45 pcs.");
  expect(writes).toEqual([{ method: "PATCH", body: { reorderPoint: 45, baseUnit: "pcs", expectedVersion: 3 } }]);
  expect(reads).toBeGreaterThan(0);
});

// Design audit L3-24: ticked rows open one purchase request with a line each,
// and their suggested reorder points are adopted after one confirmation.
test("ticked rows open one purchase request with a line each, and their suggestions are adopted together after one confirmation", async ({ page }) => {
  // RL-A recorded at 30, below the suggested 45; RL-C has no suggestion.
  const low = attachReorderPointSuggestions(buildReorderList({ ...listInput, items: listInput.items.map((item) => (item.sku === "RL-A" ? { ...item, reorderPoint: 30 } : item)) }), shipmentLines);
  // First as a reader who may not change items.
  await page.route("**/api/authorization/context", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, effectivePermissions: (json.effectivePermissions || []).filter((code: string) => code !== "master_data.item.manage") } });
  });
  await open(page, "en-US", low);
  await page.getByTestId("reorder-select-RL-A").check();
  await page.getByTestId("reorder-select-RL-C").check();
  await expect(page.getByTestId("reorder-selection-count")).toHaveText("2 rows selected");
  // In rank order, each with its own supplier and quantity: RL-C 15 with no
  // preferred supplier; RL-A not due, so no quantity, from Reorder Supply.
  const href = new URL((await page.getByTestId("reorder-batch-request").getAttribute("href"))!, "http://local");
  expect(href.pathname).toBe("/app/procurement/requests");
  expect(href.searchParams.get("origin")).toBe("reorder_list");
  expect(href.searchParams.getAll("line")).toEqual(["ITEM-C~15~~", "ITEM-A~~SUP-1~"]);
  expect(href.searchParams.get("reason")).toBe("Reorder list: 2 items, the first to order by 2026-10-05.");
  await expect(page.getByTestId("reorder-batch-request")).toHaveText("Create one purchase request (2 lines)");
  // Without the right to change items there is nothing to adopt.
  await expect(page.getByTestId("reorder-batch-adopt")).toHaveCount(0);
  // The page box ticks every row on the page; Clear empties the selection.
  await page.getByTestId("reorder-select-page").check();
  await expect(page.getByTestId("reorder-selection-count")).toHaveText("3 rows selected");
  await page.getByTestId("reorder-selection-clear").click();
  await expect(page.getByTestId("reorder-selection")).toHaveCount(0);

  // With item management: one confirmation sets every ticked suggestion.
  await page.unrouteAll();
  await page.route("**/api/authorization/context", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, effectivePermissions: [...(json.effectivePermissions || []), "master_data.item.manage"] } });
  });
  const writes: { method: string; body: unknown }[] = [];
  let refused = false;
  await page.route("**/api/master-data/items/ITEM-A", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH" && !refused) {
      refused = true;
      return route.fulfill({ status: 409, json: { error: { code: "VERSION_CONFLICT", message: "stale" } } });
    }
    if (request.method() === "GET") return route.fulfill({ json: { item: { itemId: "ITEM-A", sku: "RL-A", reorderPoint: 30, version: 3 } } });
    writes.push({ method: request.method(), body: request.postDataJSON() });
    return route.fulfill({ json: { item: { itemId: "ITEM-A", sku: "RL-A", reorderPoint: 45, version: 4 } } });
  });
  await open(page, "en-US", low);
  await page.getByTestId("reorder-select-RL-A").check();
  await page.getByTestId("reorder-select-RL-C").check();
  await expect(page.getByTestId("reorder-batch-adopt")).toHaveText("Adopt suggested reorder points (1)");
  await page.getByTestId("reorder-batch-adopt").click();
  const adoptRow = page.getByTestId("reorder-adopt-row-RL-A");
  await expect(adoptRow).toContainText("30 → 45 pcs");
  await expect(adoptRow).toContainText("+50%");
  await expect(page.getByTestId("reorder-adopt-row-RL-C")).toHaveCount(0);
  expect(writes).toEqual([]);
  // A row can be left out; with none left there is nothing to set.
  const adopt = page.getByTestId("reorder-adopt-confirm");
  await adoptRow.getByRole("checkbox").uncheck();
  await expect(adopt).toBeDisabled();
  await adoptRow.getByRole("checkbox").check();
  await expect(adopt).toHaveText("Set 1 reorder point");
  // One that could not be set stays, says why, and can be tried again.
  await adopt.click();
  await expect(page.getByTestId("reorder-adopt-failure-RL-A")).toBeVisible();
  await expect(page.getByTestId("reorder-list-saved")).toHaveCount(0);
  expect(writes).toEqual([]);
  await adopt.click();
  await expect(page.getByTestId("reorder-adopt-dialog")).toHaveCount(0);
  await expect(page.getByTestId("reorder-list-saved")).toContainText("Set 1 reorder point to the suggestion.");
  expect(writes).toEqual([{ method: "PATCH", body: { reorderPoint: 45, baseUnit: "pcs", expectedVersion: 3 } }]);
});

test("the reorder list is available in Chinese and says when nothing needs ordering", async ({ page }) => {
  await open(page, "zh-CN");
  await expect(page.getByRole("heading", { level: 1, name: "补货清单" })).toBeVisible();
  await expect(page.getByTestId("reorder-group-now")).toContainText("立即下单");
  await page.getByTestId("reorder-list-method-toggle").click();
  await expect(page.getByTestId("reorder-list-horizon")).toContainText("所有未到货的采购订单行都计入在途");
  // "库存位置（含在途）", never 头寸 (UI review 7).
  await expect(page.getByTestId("reorder-list-page")).toContainText("库存位置（含在途）= 在手 − 预留 + 在途");
  await expect(page.getByTestId("reorder-list-page")).not.toContainText("头寸");
  const reason = new URL((await page.getByTestId("reorder-create-request-RL-A").getAttribute("href"))!, "http://local").searchParams.get("reason");
  expect(reason).toContain("库存位置（含在途）130 件");
  // The workspace locale here is zh-CN, so the day reads in Chinese; units
  // show their Chinese label.
  await expect(page.getByTestId("reorder-row-RL-D").getByTestId("reorder-flags")).toContainText("已计入 PO-0038，应于 10月1日 到货，已逾期");
  await expect(page.getByTestId("reorder-row-RL-C").getByTestId("reorder-days-of-stock")).toHaveText("销量太少，算不出天数");
  await expect(page.getByTestId("reorder-row-RL-C").getByTestId("reorder-position")).toContainText("在手 5 件");
  await openRow(page, "RL-A");
  await expect(page.getByTestId("reorder-row-RL-A").getByTestId("reorder-suggestion")).toContainText("建议 45 件");
  await expect(page.getByTestId("reorder-row-RL-A").getByTestId("reorder-suggestion")).toHaveAttribute("title", /^过去每 6 段中有 5 段够用 17 天的需求。提前期 10 天/);
  await expect(page.getByTestId("reorder-row-RL-A").getByTestId("reorder-demand")).toContainText("0.8 件/天");
  await expect(page.getByTestId("reorder-row-RL-A").getByTestId("reorder-supplier")).toContainText("提前期 10 天 · 最小起订量未记录");
  // Three rows fit on one page, so there is no pager under them.
  await expect(page.getByTestId("reorder-list-pager")).toHaveCount(0);
  await openRow(page, "RL-C");
  await expect(page.getByTestId("reorder-row-RL-C").getByTestId("reorder-suggestion")).toContainText("无建议值：发货日少于 8 天");
  await page.unrouteAll();
  await open(page, "en-US", { ...list, rows: [], suppliers: [], summary: { ...list.summary, listed: 0, orderNow: 0 } });
  await expect(page.getByTestId("reorder-list-empty")).toContainText("No items to reorder yet");
  await expect(page.getByTestId("reorder-list-empty")).toContainText("1 item could not be checked; see below.");
});

test("a reader of one warehouse gets nothing checked against the whole item's reorder point", async ({ page }) => {
  const scoped = buildReorderList({
    today: TODAY,
    timeZone: "America/New_York",
    items: [{ id: "ITEM-A", sku: "RL-A", name: "Valve", unit: "pcs", reorderPoint: 100, metadata: {}, preferredSupplierId: null, status: "active" }],
    scope: { warehouseIds: ["WH-EAST"], totalWarehouses: 2 },
  });
  await open(page, "en-US", { ...scoped, dataLimitations: ["transfers_not_considered"], truncatedSubjects: [{ subject: "purchase_orders", limit: 500 }] });
  await expect(page.getByTestId("reorder-list-scope")).toContainText("You can see 1 of 2 warehouses");
  await expect(page.getByTestId("reorder-list-not-checked-warehouse_scope")).toContainText("Couldn't check: the reorder point covers every warehouse");
  await expect(page.getByTestId("reorder-list-not-checked-warehouse_scope")).toContainText("RL-A");
  await expect(page.getByTestId("reorder-list-truncated")).toContainText("Not every record could be read (purchase orders)");
  await expect(page.getByTestId("reorder-list-page").locator(ROWS)).toHaveCount(0);
});

test("the balances' Items to reorder card opens the reorder list", async ({ page }) => {
  await open(page);
  await page.goto("/app/inventory/stock");
  await page.getByTestId("inventory-stock-cards").getByRole("link").nth(1).click();
  await expect(page).toHaveURL(/\/app\/inventory\/reorder$/);
});
