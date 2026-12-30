import { test, expect } from "@playwright/test";

// Several draft sales orders confirmed in one go from the list, against the
// PostgreSQL API started by scripts/browser-outbound-api.mjs.
test("ticked draft orders are confirmed together", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { company: "Browser Company", email: "kim@example.com", name: "Kim" } });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  await page.route("**/api/me/localization", (route) => route.fulfill({ json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" } }));
  const headers = { Authorization: `Bearer ${session.token}` };
  const make = async (quantity: string) => {
    const response = await request.post("/api/sales/orders", { headers, data: { customerId: "CUST-PW-ID", currency: "USD", idempotencyKey: `bulk-confirm-${quantity}-${Date.now()}`, lines: [{ itemId: "outbound-browser-item", quantity, unitPrice: "5" }] } });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).order as { id: string; orderNumber: string };
  };
  const first = await make("1");
  const second = await make("3");
  const status = async (id: string) => (await (await request.get(`/api/sales/orders/${encodeURIComponent(id)}/workbench`, { headers })).json()).order.workflowStatus;

  await page.goto("/app/sales/orders?workflowStatus=draft");
  await page.getByTestId(`so-bulk-select-${first.id}`).check();
  await page.getByTestId(`so-bulk-select-${second.id}`).check();
  await page.getByTestId("so-bulk-confirm").click();
  const dialog = page.getByTestId("so-bulk-dialog");
  await expect(dialog).toContainText("Confirm 2 orders?");
  await expect(page.getByTestId("so-bulk-lines").locator("li")).toHaveText([new RegExp(`${second.orderNumber}.*\\$15\\.00`), new RegExp(`${first.orderNumber}.*\\$5\\.00`)]);
  await expect(page.getByTestId("so-bulk-total")).toHaveText("Total$20.00");
  expect(await status(first.id)).toBe("draft");
  await page.getByTestId("so-bulk-dialog-confirm").click();
  await expect(page.getByText("Confirmed 2 orders")).toBeVisible();
  // They leave the list of drafts, and the bar goes with them.
  await expect(page.getByTestId(`so-bulk-select-${first.id}`)).toHaveCount(0);
  await expect(page.getByTestId("so-bulk-bar")).toHaveCount(0);
  expect(await status(first.id)).toBe("confirmed");
  expect(await status(second.id)).toBe("confirmed");
});
