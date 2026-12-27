import { expect, test, type Page } from "@playwright/test";
import { invoiceMenuAction } from "./invoice-page";

// Credit notes without a return (order changes and reverse flows design 4.4):
// given from the invoice page for a reason. The reason decides what is asked:
// an amount per line, a quantity, or the whole invoice. Needs the finance
// capability on a fresh seeded database.
test.setTimeout(180_000);

const SKU = "FIN-BROWSER";
const SHOTS = process.env.FLOWCHAIN_SHOTS || "";
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function signIn(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { data: { email, name: "Ignored", company: "Ignored" } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
  return async (method: "get" | "post", path: string, data?: object) => {
    const answer = await page.request[method](path, { headers: { Authorization: `Bearer ${session.token}` }, ...(data ? { data } : {}) });
    expect(answer.ok(), `${path}: ${await answer.text()}`).toBeTruthy();
    return answer.json();
  };
}
const inEnglish = (page: Page) =>
  page.route("**/api/me/localization", (route) => route.fulfill({ json: { languagePreference: "en-US", defaultLanguage: "en-US", effectiveLanguage: "en-US", locale: "en-US", timezone: "America/New_York" } }));

test("a supplier invoice is credited for a price error, then in full as a duplicate", async ({ page, browser }) => {
  const api = await signIn(page, "manager@example.com");
  await inEnglish(page);
  // Eight kept, eight billed: 80 plus 4 tax to pay.
  const bills = "/api/finance/supplier-invoices";
  const { entityId: id } = await api("post", bills, {
    invoiceNumber: "UI-BILL-REASON", supplierId: "finance-browser-supplier", currency: "CNY", invoiceDate: "2026-10-01", dueDate: "2026-11-01", totalAmount: "84", idempotencyKey: "reason-ui-bill",
    lines: [{ purchaseOrderLineId: "finance-browser-po-line", receivingLineId: "finance-browser-grn-line", quantity: "8", unitPrice: "10", lineAmount: "80", enteredTaxAmount: "4" }],
  });
  await page.goto(`/app/procurement/bills/${id}`);
  await expect(page.getByTestId("supplier-invoice-actions")).toBeVisible();
  await expect(page.getByTestId("invoice-create-credit")).toHaveCount(0);
  await api("post", `${bills}/${id}/submit`, { expectedVersion: 0, idempotencyKey: "reason-ui-submit" });
  await api("post", `${bills}/${id}/match`, { expectedVersion: 1, idempotencyKey: "reason-ui-match" });
  await api("post", `${bills}/${id}/approve`, { expectedVersion: 2, idempotencyKey: "reason-ui-approve" });
  await page.reload();
  await expect(page.getByTestId("invoice-create-credit")).toHaveCount(1);
  await shot(page, "en-invoice");
  await invoiceMenuAction(page, "invoice-create-credit");

  const form = page.getByTestId("new-credit");
  await expect(form.getByTestId("credit-invoice")).toHaveText("UI-BILL-REASON");
  await expect(form.getByTestId("credit-line")).toHaveCount(0);
  await page.getByTestId("credit-save").click();
  await expect(page.getByTestId("credit-reason-error")).toHaveText("Choose a reason.");
  await expect(page.getByTestId("credit-number-error")).toHaveText("Enter the number on the supplier's credit note.");
  await shot(page, "en-empty");

  await page.getByTestId("credit-reason").selectOption({ label: "Price error" });
  const amount = page.getByLabel(`Credit before tax ${SKU}`);
  const tax = page.getByLabel(`Tax ${SKU}`, { exact: true });
  await page.getByTestId("credit-number").fill("SUP-CN-90");
  await page.getByTestId("credit-save").click();
  await expect(page.getByTestId("credit-problem")).toHaveText("Credit at least one line.");
  await amount.fill("90");
  await expect(form).toContainText("At most");
  // The tax follows the invoice until it is typed.
  await amount.fill("16");
  await expect(tax).toHaveValue("0.8");
  await expect(page.getByTestId("credit-total")).toContainText("16.8");
  await tax.fill("0");
  await expect(page.getByTestId("credit-total")).toContainText("16.00");
  // Left empty, it follows the invoice again.
  await tax.fill("");
  await tax.blur();
  await expect(tax).toHaveValue("0.8");
  await expect(page.getByTestId("credit-total")).toContainText("16.8");
  await page.getByTestId("credit-note").fill("Agreed 8, invoiced 10");
  await shot(page, "en-price-error");
  await page.getByTestId("credit-save").click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("SUP-CN-90");
  const detail = page.getByTestId("credit-detail");
  await expect(detail.getByTestId("credit-reason")).toHaveText("Price error");
  await expect(detail).toContainText("Agreed 8, invoiced 10");
  await page.getByTestId("credit-approve").click();
  await page.getByTestId("credit-approve-dialog-confirm").click();
  await expect(page.getByTestId("credit-status")).toHaveText("Approved");
  await expect(page.getByTestId("credit-invoice-owed")).toContainText("67.2");
  await shot(page, "en-approved");

  // A role that does not see amounts can still enter one, and is shown none.
  const other = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const specialist = await other.newPage();
  await signIn(specialist, "specialist@example.com");
  await specialist.goto(`/app/finance/credits/new?invoice=${id}`);
  await specialist.getByTestId("credit-reason").selectOption({ label: "价格错误" });
  await specialist.getByLabel(`贷记金额 ${SKU}`).fill("4");
  await expect(specialist.getByTestId("credit-problem")).toHaveCount(0);
  await expect(specialist.getByTestId("credit-totals")).not.toContainText("4");
  await shot(specialist, "zh-specialist");
  await other.close();

  // What is left goes as a duplicate: nothing to enter but the number.
  await page.getByTestId("credit-invoice-link").click();
  await expect(page.getByTestId("invoice-credits")).toContainText("Price error");
  await invoiceMenuAction(page, "invoice-create-credit");
  await page.getByTestId("credit-reason").selectOption({ label: "Duplicate invoice" });
  await expect(form.getByTestId("credit-line")).toHaveCount(1);
  await expect(form.getByTestId("credit-line").locator("input")).toHaveCount(0);
  await expect(page.getByTestId("credit-total")).toContainText("67.2");
  await page.getByTestId("credit-number").fill("SUP-CN-91");
  await shot(page, "en-duplicate");
  await page.getByTestId("credit-save").click();
  await page.getByTestId("credit-approve").click();
  await page.getByTestId("credit-approve-dialog-confirm").click();
  await expect(page.getByTestId("credit-status")).toHaveText("Approved");
  await page.getByTestId("credit-invoice-link").click();
  await expect(page.getByTestId("supplier-invoice-no-actions")).toHaveText("Fully credited. Nothing else to do.");
  await expect(page.getByTestId("supplier-invoice-status")).toHaveText("Credited");
  await expect(page.getByTestId("invoice-create-credit")).toHaveCount(0);
  await shot(page, "en-invoice-credited");
  await page.goto("/app/procurement/bills?status=credited");
  await expect(page.getByRole("row").filter({ hasText: "UI-BILL-REASON" })).toContainText("Credited");
  await shot(page, "en-list-credited");

  // A link kept from before says why there is nothing left to do.
  await page.goto(`/app/finance/credits/new?invoice=${id}`);
  await expect(page.getByTestId("credit-not-possible")).toContainText("This invoice is already fully credited.");
});

test("a customer invoice cancelled by a credit note leaves its shipment to be invoiced again", async ({ page }) => {
  const api = await signIn(page, "manager@example.com");
  const sales = "/api/finance/customer-invoices";
  const { invoice } = await api("post", sales, {
    shipmentId: "finance-browser-shipment-USD", currency: "USD", invoiceDate: "2026-10-01T00:00:00.000Z", dueDate: "2026-11-01T00:00:00.000Z", totalAmount: "130", idempotencyKey: "reason-ui-sale",
    lines: [{ shipmentLineId: "finance-browser-shipment-line-USD", quantity: "10", enteredTaxAmount: "5" }],
  });
  await api("post", `${sales}/${invoice.id}/submit`, { expectedVersion: 0, idempotencyKey: "reason-ui-sale-submit" });
  await api("post", `${sales}/${invoice.id}/approve`, { expectedVersion: 1, idempotencyKey: "reason-ui-sale-approve" });
  await api("post", `${sales}/${invoice.id}/issue`, { expectedVersion: 2, idempotencyKey: "reason-ui-sale-issue" });
  const left = async () => Number((await api("get", "/api/finance/entry-data?shipment=finance-browser-shipment-USD")).postedShipments[0].lines[0].remainingQuantity);
  expect(await left()).toBe(0);

  await page.goto(`/app/sales/invoices/${invoice.id}`);
  await shot(page, "zh-invoice");
  await invoiceMenuAction(page, "invoice-create-credit");
  // FlowChain numbers a customer credit note itself.
  await expect(page.getByTestId("new-credit")).toBeVisible();
  await expect(page.getByTestId("credit-number")).toHaveCount(0);
  await page.getByTestId("credit-reason").selectOption({ label: "其他" });
  await page.getByLabel(`贷记金额 ${SKU}`).fill("5");
  await page.getByTestId("credit-save").click();
  await expect(page.getByTestId("credit-note-error")).toHaveText("请说明贷记原因。");
  await shot(page, "zh-other");
  await page.getByTestId("credit-reason").selectOption({ label: "数量错误" });
  await page.getByLabel(`贷记数量 ${SKU}`).fill("11");
  await expect(page.getByTestId("new-credit")).toContainText("最多 10");
  await page.getByLabel(`贷记数量 ${SKU}`).fill("2");
  await expect(page.getByTestId("credit-total")).toContainText("26");
  await shot(page, "zh-quantity");
  await page.getByTestId("credit-reason").selectOption({ label: "作废发票" });
  await expect(page.getByTestId("new-credit")).toContainText("批准后，该出货单可以重新开票。");
  await expect(page.getByTestId("credit-total")).toContainText("130");
  await shot(page, "zh-cancel-invoice");
  await page.getByTestId("credit-save").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^CM-\d{6}-0001$/);
  await page.getByTestId("credit-approve").click();
  await page.getByTestId("credit-approve-dialog").waitFor();
  await expect(page.getByTestId("credit-approve-dialog")).toContainText("之后该出货单可以重新开票。");
  await shot(page, "zh-approve");
  await page.getByTestId("credit-approve-dialog-confirm").click();
  await expect(page.getByTestId("credit-status")).toHaveText("已批准");
  expect(await left()).toBe(10);

  await page.getByTestId("credit-invoice-link").click();
  await expect(page.getByTestId("customer-invoice-no-actions")).toHaveText("已全额贷记，无需其他操作。");
  await expect(page.getByTestId("customer-invoice-status")).toHaveText("已全额贷记");
  await expect(page.getByTestId("invoice-create-credit")).toHaveCount(0);
  await shot(page, "zh-invoice-credited");
  // The order says the same, and that its shipment is to be invoiced again.
  await page.getByRole("link", { name: "SO-FIN-BROWSER-USD" }).first().click();
  await expect(page).toHaveURL(/\/app\/sales\/orders\//);
  await expect(page.getByRole("heading", { name: "SO-FIN-BROWSER-USD" })).toBeVisible();
  await expect(page.getByText("已全额贷记").first()).toBeVisible();
  await expect(page.getByText("开销售发票", { exact: true }).first()).toBeVisible();
  await shot(page, "zh-order-credited");
});

test("someone without credit notes is offered none", async ({ page }) => {
  const api = await signIn(page, "viewer@example.com");
  const invoice = (await api("get", "/api/finance/supplier-invoices")).items.find((row: { invoiceNumber: string }) => row.invoiceNumber === "UI-BILL-REASON");
  await page.goto(`/app/procurement/bills/${invoice.id}`);
  await expect(page.getByTestId("supplier-invoice-actions")).toBeVisible();
  await expect(page.getByTestId("invoice-create-credit")).toHaveCount(0);
  await page.goto(`/app/finance/credits/new?invoice=${invoice.id}`);
  await expect(page.getByTestId("credit-not-possible")).toBeVisible();
});
