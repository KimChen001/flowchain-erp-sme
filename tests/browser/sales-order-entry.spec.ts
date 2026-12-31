import { test, expect, type Page } from "@playwright/test";
// The item field searches on the server as it is typed (design audit A4,
// L4-01); the first suggestion is chosen.
async function pickFirstItem(page: Page, label: string | RegExp) {
  await page.getByLabel(label).click();
  await page.getByRole("listbox", { name: /^(Matching items|匹配的物料)$/ }).getByRole("option").first().click();
}


// A US user places an order for a customer from Customers, not a typed name:
// the customer's payment terms show, the order takes several lines and a
// promised date, and editing the draft keeps every line.
test("a sales order is placed for a customer from Customers, with two lines, and edited as a whole", async ({
  page,
  request,
}) => {
  const login = await request.post("/api/auth/login", {
    data: { company: "Browser Company", email: "kim@example.com", name: "Kim" },
  });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  await page.route("**/api/me/localization", (route) =>
    route.fulfill({
      json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" },
    }),
  );

  // What each item was last sold at (sales-last-price.test.mjs tests the read);
  // which orders exist here depends on the specs that ran before this one.
  await page.route("**/api/sales/last-prices?**", (route) => {
    const itemIds = (new URL(route.request().url()).searchParams.get("itemIds") || "").split(",");
    return route.fulfill({ json: { prices: Object.fromEntries(itemIds.map((id) => [id, { unitPrice: "5.0000", quantity: "4.0000", unit: "EA", orderId: "SO-EARLIER", orderNumber: "SO-202609-0007", day: "2026-09-28", sameCustomer: true }])) } });
  });
  await page.goto("/app/sales/orders/new");
  const create = page.getByTestId("create-sales-order");
  await expect(page.getByTestId("sales-order-entry")).toBeVisible();
  // No free-text customer: the customer is typed and chosen from Customers,
  // searched by number, name or country (a workspace can hold a thousand).
  const customer = page.getByRole("combobox", { name: "Customer", exact: true });
  await customer.click();
  await expect(page.getByRole("listbox", { name: "Matching customers" }).getByRole("option")).toHaveText([
    "Cancelling Customer · CUST-CANCEL",
    "Playwright Customer · CUST-PW",
  ]);
  await customer.fill("cust-pw");
  await expect(page.getByRole("listbox", { name: "Matching customers" }).getByRole("option")).toHaveText(["Playwright Customer · CUST-PW"]);
  await customer.press("Escape");
  await expect(page.getByRole("listbox", { name: "Matching customers" })).toHaveCount(0);
  await expect(customer).toHaveValue("");
  // Save stays clickable: a missing field is named under it, and focus goes there.
  await expect(page.getByTestId("form-required-note")).toHaveText("* Required");
  await expect(customer).toHaveAttribute("aria-required", "true");
  await create.click();
  await expect(customer).toHaveAccessibleDescription("Choose a customer.");
  await expect(customer).toBeFocused();
  await expect(page.getByTestId("sales-order-entry-errors")).toHaveText("Check the highlighted fields.");
  await customer.fill("Playwright");
  await customer.press("Enter");
  await expect(customer).toHaveValue("Playwright Customer");
  await expect(customer).toHaveAccessibleDescription("");
  // Payment terms in words, not the stored code.
  await expect(page.getByTestId("sales-order-customer-terms")).toHaveText("Payment terms: Net 30 days");
  // Currency is chosen from the workspace's currencies.
  await expect(page.getByLabel("Currency")).toHaveValue("USD");
  await expect(page.getByLabel("Currency").locator("option").nth(1)).toHaveText("USD");
  await page.getByLabel("Promised date").fill("2026-10-20");

  await pickFirstItem(page, "Item, line 1");
  await page.getByLabel("Quantity, line 1").fill("3");
  await page.getByLabel("Unit price, line 1").fill("12.50");
  await page.getByTestId("sales-order-add-line").click();
  await pickFirstItem(page, "Item, line 2");
  await page.getByLabel("Quantity, line 2").fill("1");
  // The price is filled in from the last sale of the item, and the line names
  // that order; what was typed on line 1 stays.
  await expect(page.getByLabel("Unit price, line 2")).toHaveValue("5");
  await expect(page.getByTestId("sales-order-line-last-price-2")).toHaveText(/^Last price for this customer: \$5\.00 for 4 .+ · SO-202609-0007 · Sep 28, 2026$/);
  await expect(page.getByLabel("Unit price, line 1")).toHaveValue("12.50");
  // A line without a price could never be invoiced, so the save stops there.
  await page.getByLabel("Unit price, line 2").fill("");
  await create.click();
  await expect(page.getByLabel("Unit price, line 2")).toHaveAccessibleDescription("Enter a unit price. Use 0 for free goods.");
  await expect(page.getByLabel("Unit price, line 2")).toBeFocused();
  await expect(page).toHaveURL(/\/app\/sales\/orders\/new$/);
  await page.getByLabel("Unit price, line 2").fill("0");
  await create.click();

  await expect(page.getByTestId("outbound-order-workbench")).toBeVisible();
  await expect(page.getByTestId("outbound-order-workbench").getByRole("heading", { level: 1 })).toHaveText(/^SO-\d{6}-\d{4,}$/);
  await expect(page.getByText("Playwright Customer").first()).toBeVisible();
  await expect(page.getByTestId("sales-order-line-price")).toHaveCount(2);

  // Editing the draft shows the chosen customer, the promised date and both
  // lines, and saving keeps both.
  await page.getByTestId("open-edit").click();
  const form = page.getByTestId("sales-order-edit-form");
  await expect(form.getByRole("combobox", { name: "Edit customer" })).toHaveValue("Playwright Customer");
  await expect(form.getByLabel("Edit promised date")).toHaveValue("2026-10-20");
  // Quantities as a person types them, without trailing zeros.
  await expect(form.getByLabel("Quantity, line 1")).toHaveValue("3");
  await expect(form.getByLabel("Quantity, line 2")).toHaveValue("1");
  await form.getByLabel("Quantity, line 2").fill("2");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("sales-order-line-price")).toHaveCount(2);
  await page.getByTestId("open-edit").click();
  await expect(page.getByTestId("sales-order-edit-form").getByLabel("Quantity, line 2")).toHaveValue("2");
  await expect(page.getByTestId("sales-order-edit-form").getByLabel("Quantity, line 1")).toHaveValue("3");
});

// "New sales order" on a customer's page opens the form for that customer
// (?customerId=…); an id that names no active customer is ignored.
test("a new order opened from a customer's page starts with that customer", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", {
    data: { company: "Browser Company", email: "kim@example.com", name: "Kim" },
  });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  await page.route("**/api/me/localization", (route) =>
    route.fulfill({
      json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" },
    }),
  );
  const entry = await (await request.get("/api/sales/order-entry-data", { headers: { Authorization: `Bearer ${session.token}` } })).json();
  const playwright = entry.customers.find((row: { code: string }) => row.code === "CUST-PW");
  expect(playwright).toBeTruthy();

  await page.goto(`/app/sales/orders/new?customerId=${encodeURIComponent(playwright.id)}`);
  const customer = page.getByRole("combobox", { name: "Customer", exact: true });
  await expect(customer).toHaveValue("Playwright Customer");
  await expect(page.getByTestId("sales-order-customer-terms")).toHaveText("Payment terms: Net 30 days");

  await page.goto("/app/sales/orders/new?customerId=no-such-customer");
  await expect(page.getByTestId("sales-order-entry")).toBeVisible();
  await expect(customer).toHaveValue("");
});
