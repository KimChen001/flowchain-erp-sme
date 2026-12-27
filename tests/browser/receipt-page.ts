import type { Page } from "@playwright/test";

// An action in the "More" menu of a receipt's header: print, return, cancel, reverse.
export async function receiptMenuAction(page: Page, testId: string) {
  await page.getByTestId("receiving-more").locator("summary").click();
  await page.getByTestId("receiving-more").getByTestId(testId).click();
}

// The stock check or the timeline, opened in place.
export async function openReceiptRecord(page: Page, id: "reconciliation" | "evidence") {
  const toggle = page.getByTestId(`receiving-${id}-toggle`);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}
