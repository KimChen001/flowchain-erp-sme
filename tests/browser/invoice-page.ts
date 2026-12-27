import type { Page } from "@playwright/test";

// An action in the "More" menu of a supplier or customer invoice: credit
// note, cancel, reverse approval.
export async function invoiceMenuAction(page: Page, testId: string) {
  const menu = page.locator('[data-testid="supplier-invoice-more"], [data-testid="customer-invoice-more"]');
  await menu.locator("summary").click();
  await menu.getByTestId(testId).click();
}

// The header's Record payment button of either invoice.
export const payButton = (page: Page) => page.locator('[data-testid="supplier-invoice-pay"], [data-testid="customer-invoice-pay"]');
