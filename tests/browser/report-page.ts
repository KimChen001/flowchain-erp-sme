import type { Page } from "@playwright/test";

// An action in the "More" menu of a report page's filter row: Export, Save
// view, Customize view, Metric definitions.
export async function reportMenu(page: Page, name: string | RegExp) {
  const menu = page.getByTestId("report-more");
  await menu.locator("summary").click();
  await menu.getByRole("button", { name, exact: typeof name === "string" }).click();
}

// The dates, the comparison and the other filters open under the row.
export async function openReportFilters(page: Page) {
  await page.getByTestId("report-filters-toggle").click();
}
