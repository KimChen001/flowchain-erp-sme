import { expect, test, type Page } from "@playwright/test";

// Credit notes started from a posted return (order changes and reverse flows
// design 4.3): finance starts a supplier credit note from the invoice that
// billed the returned goods, and a customer credit note is started from the
// return itself. The amounts come from the invoice; approving takes them off
// what is owed. Needs the finance and the returns capabilities on one server.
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

test("a supplier invoice that billed returned goods is credited, matched again and paid for what was kept", async ({ page }) => {
  const api = await signIn(page, "manager@example.com");
  await inEnglish(page);
  // The supplier bills all ten; two went back on RR-FIN-BROWSER-SUP.
  const bills = "/api/finance/supplier-invoices";
  const { entityId: id } = await api("post", bills, {
    invoiceNumber: "UI-BILL-CREDIT", supplierId: "finance-browser-supplier", currency: "CNY", invoiceDate: "2026-10-01", dueDate: "2026-11-01", totalAmount: "105", idempotencyKey: "credit-ui-bill",
    lines: [{ purchaseOrderLineId: "finance-browser-po-line", receivingLineId: "finance-browser-grn-line", quantity: "10", unitPrice: "10", lineAmount: "100", enteredTaxAmount: "5" }],
  });
  await api("post", `${bills}/${id}/submit`, { expectedVersion: 0, idempotencyKey: "credit-ui-submit" });
  await api("post", `${bills}/${id}/match`, { expectedVersion: 1, idempotencyKey: "credit-ui-match" });

  await page.goto(`/app/procurement/bills/${id}`);
  const credits = page.getByTestId("invoice-credits");
  await expect(credits.getByTestId("return-to-credit")).toContainText(`Returned on RR-FIN-BROWSER-SUP, not credited: ${SKU} 2`);
  await shot(page, "en-invoice-offer");
  await credits.getByTestId("create-credit").click();

  const form = page.getByTestId("new-credit");
  await expect(form.getByTestId("credit-invoice")).toHaveText("UI-BILL-CREDIT");
  const quantity = page.getByLabel(`Credit quantity ${SKU}`);
  await expect(quantity).toHaveValue("2");
  await expect(page.getByTestId("credit-total")).toContainText("21");
  await page.getByTestId("credit-save").click();
  await expect(page.getByTestId("credit-number-error")).toHaveText("Enter the number on the supplier's credit note.");
  await quantity.fill("3");
  await expect(form).toContainText("At most 2");
  await shot(page, "en-new-checked");
  await quantity.fill("2");
  await page.getByTestId("credit-number").fill("SUP-CN-77");
  await expect(page.getByTestId("credit-total")).toContainText("21");
  await shot(page, "en-new");
  await page.getByTestId("credit-save").click();

  await expect(page).toHaveURL(/\/app\/finance\/credit-memos\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("SUP-CN-77");
  await expect(page.getByTestId("credit-status")).toHaveText("Draft");
  await shot(page, "en-draft");
  await page.getByTestId("credit-approve").click();
  await page.getByTestId("credit-approve-dialog").waitFor();
  await shot(page, "en-approve");
  await page.getByTestId("credit-approve-dialog-confirm").click();
  await expect(page.getByTestId("credit-status")).toHaveText("Approved");
  // Nothing is left to do: no button and no menu.
  await expect(page.getByTestId("credit-actions")).toHaveCount(0);
  await expect(page.getByTestId("credit-more")).toHaveCount(0);

  // The credit settles the difference: matched again, the bill to pay is what
  // was kept.
  await page.getByTestId("credit-invoice-link").click();
  await expect(credits).toContainText("SUP-CN-77");
  await expect(credits.getByTestId("return-to-credit")).toHaveCount(0);
  const version = async () => (await api("get", `${bills}/${id}`)).version;
  await api("post", `${bills}/${id}/match`, { expectedVersion: await version(), idempotencyKey: "credit-ui-match-again" });
  await api("post", `${bills}/${id}/approve`, { expectedVersion: await version(), idempotencyKey: "credit-ui-approve" });
  await page.reload();
  await expect(page.getByTestId("supplier-invoice-payable")).toContainText("84");
  await shot(page, "en-invoice-credited");

  // The list opens the credit note; the overview counts it.
  await page.goto("/app/finance/overview");
  await page.getByTestId("finance-overview-secondary").getByRole("link", { name: /^Supplier credit notes: 1/ }).click();
  await expect(page).toHaveURL(/\/app\/finance\/credits$/);
  await shot(page, "en-list");
  await page.getByRole("link", { name: "SUP-CN-77" }).click();
  await expect(page.getByTestId("credit-detail")).toBeVisible();
});

test("a customer credit note starts from the return, is numbered by FlowChain, and a cancelled draft can be made again", async ({ page, browser }) => {
  const api = await signIn(page, "manager@example.com");
  // Ten shipped and invoiced, then two come back.
  const sales = "/api/finance/customer-invoices";
  const { invoice } = await api("post", sales, {
    shipmentId: "finance-browser-shipment-USD", currency: "USD", invoiceDate: "2026-10-01T00:00:00.000Z", dueDate: "2026-11-01T00:00:00.000Z", totalAmount: "130", idempotencyKey: "credit-ui-sale",
    lines: [{ shipmentLineId: "finance-browser-shipment-line-USD", quantity: "10", enteredTaxAmount: "5" }],
  });
  await api("post", `${sales}/${invoice.id}/submit`, { expectedVersion: 0, idempotencyKey: "credit-ui-sale-submit" });
  await api("post", `${sales}/${invoice.id}/approve`, { expectedVersion: 1, idempotencyKey: "credit-ui-sale-approve" });
  await api("post", `${sales}/${invoice.id}/issue`, { expectedVersion: 2, idempotencyKey: "credit-ui-sale-issue" });

  const raised = await browser.newContext({ baseURL: new URL(page.url() === "about:blank" ? test.info().project.use.baseURL! : page.url()).origin });
  const specialist = await raised.newPage();
  await signIn(specialist, "specialist@example.com");
  await specialist.goto("/app/inventory/returns/requests/new?shipment=finance-browser-shipment-USD");
  await specialist.getByLabel(`退货数量 ${SKU}`).fill("2");
  await specialist.getByLabel("原因").selectOption("damaged");
  await specialist.getByTestId("submit-return").click();
  await expect(specialist.getByTestId("return-status")).toHaveText("待审批");
  const returnPath = new URL(specialist.url()).pathname;
  await raised.close();

  // Until the goods are back, the invoice and the form for another credit both
  // say that these goods are credited from the return.
  await page.goto(`/app/sales/invoices/${invoice.id}`);
  await expect(page.getByTestId("return-not-moved")).toContainText(`${SKU} 2`);
  await page.goto(`/app/finance/customer-credit-notes/new?invoice=${invoice.id}`);
  await expect(page.getByTestId("credit-on-return")).toContainText("退货的货物从退货单贷记，不在这里");
  await page.getByTestId("credit-on-return").getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`${returnPath}$`));
  await expect(page.getByTestId("return-credits")).toHaveCount(0);
  await expect(page.getByTestId("return-credit-later")).toContainText("货收回后，在这里就已开票的部分给客户开贷项通知单。");
  await page.getByTestId("approve-return").click();
  await page.getByTestId("carry-out-return").click();
  await page.getByTestId("return-execution-confirm").click();
  await expect(page.getByTestId("return-status")).toHaveText("已完成");
  await expect(page.getByTestId("return-credit-later")).toHaveCount(0);
  await shot(page, "zh-return-offer");
  await page.getByTestId("return-credits").getByTestId("create-credit").click();

  // No number is asked: FlowChain gives it.
  await expect(page.getByTestId("new-credit")).toBeVisible();
  await expect(page.getByTestId("credit-number")).toHaveCount(0);
  await expect(page.getByTestId("credit-total")).toContainText("26");
  await shot(page, "zh-new");
  await page.getByTestId("credit-save").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^CM-\d{6}-0001$/);
  await page.getByTestId("credit-more").locator("summary").click();
  await page.getByTestId("credit-cancel").click();
  await page.getByTestId("credit-cancel-dialog-field").fill("数量有误");
  await shot(page, "zh-cancel");
  await page.getByTestId("credit-cancel-dialog-confirm").click();
  await expect(page.getByTestId("credit-status")).toHaveText("已取消");
  await expect(page.getByTestId("credit-detail")).toContainText("数量有误");

  // The goods can be credited again, for less this time.
  await page.goto(returnPath);
  await expect(page.getByTestId("return-credits")).toContainText(/CM-\d{6}-0001/);
  await page.getByTestId("return-credits").getByTestId("create-credit").click();
  await page.getByLabel(`贷记数量 ${SKU}`).fill("1");
  await expect(page.getByTestId("credit-total")).toContainText("13");
  await page.getByTestId("credit-save").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^CM-\d{6}-0002$/);
  await page.getByTestId("credit-approve").click();
  await page.getByTestId("credit-approve-dialog-confirm").click();
  await expect(page.getByTestId("credit-status")).toHaveText("已批准");
  await expect(page.getByTestId("credit-invoice-owed")).toContainText("117");
  await shot(page, "zh-approved");
  await page.getByTestId("credit-invoice-link").click();
  await expect(page.getByTestId("invoice-credits")).toContainText(/CM-\d{6}-0002/);
  await shot(page, "zh-invoice");
});

test("someone without credit notes sees no offer", async ({ page }) => {
  await signIn(page, "viewer@example.com");
  await page.goto("/app/finance/credits/new?return=finance-browser-return-posting-SUP");
  await expect(page.getByTestId("new-credit")).toHaveCount(0);
  await expect(page.getByTestId("credit-not-possible")).toBeVisible();
});
