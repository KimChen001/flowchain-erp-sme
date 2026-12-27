import { expect, test, type Page } from "@playwright/test";

// The manager seeded by scripts/browser-product-recovery-api.mjs.
async function authenticate(page: Page) {
  const response = await page.request.post("/api/auth/login", {
    data: { email: "kim@example.com", name: "Kim", company: "FlowChain" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
}

test("primary module and page typography uses one computed semantic scale", async ({ page }) => {
  await authenticate(page);
  // A module shows either its own title or, when the module header is hidden,
  // the page title as its visible heading. (The reports center has no h1.)
  // Today's tab row is its header; its title is read out, not drawn (owner 11/13).
  await page.goto("/app/overview");
  await expect(page.getByTestId("page-title")).toHaveClass(/sr-only/);
  await expect(page.getByTestId("module-subnav")).toBeVisible();
  // So is every page its tab names (owner 12/26).
  for (const path of ["master-data", "procurement", "sales", "inventory", "settings"]) {
    await page.goto(`/app/${path}`);
    await expect(page.getByTestId("module-subnav").locator("[aria-current='page']")).toBeVisible();
    await expect(page.locator("h1.fc-module-title:visible, h1.fc-page-title:visible")).toHaveCount(0);
  }
  // A page no tab names draws its title.
  for (const path of ["inventory/transfers", "inventory/counts"]) {
    await page.goto(`/app/${path}`);
    const heading = page.locator("h1.fc-page-title").first();
    await expect(heading).toBeVisible();
    await expect(heading).toHaveCSS("font-size", "20px");
    await expect(heading).toHaveCSS("line-height", "28px");
  }
  // A seeded list page: header, sub-navigation and table body.
  await page.goto("/app/procurement/orders");
  await expect(page.getByTestId("module-subnav").getByRole("link").first()).toHaveCSS("font-size", "13px");
  await expect(page.getByText("LOCAL-DEMO-PO-001", { exact: true }).first()).toBeVisible();
  await expect(page.locator("main tbody td").first()).toHaveCSS("font-size", "13px");
});
