import { expect, type Page } from "@playwright/test";

// An action in the "More" menu of a sales order's header.
export async function moreAction(page: Page, testId: string) {
  await page.getByTestId("sales-order-more").locator("summary").click();
  await page.getByTestId(testId).click();
}

// A record line of the order or shipment page (reservations, movements,
// timeline), opened in place.
export async function openRecord(page: Page, id: "reservations" | "movements" | "timeline") {
  const row = page.getByTestId(`record-${id}`);
  await row.locator("button[aria-expanded]").first().click();
  await expect(row.locator("button[aria-expanded]").first()).toHaveAttribute("aria-expanded", "true");
  return row;
}
