import { expect, test } from "@playwright/test";

test.setTimeout(150_000);

async function login(request: any, email: string) {
  const response = await request.post("/api/auth/login", {
    data: { email, name: "Ignored", company: "Ignored" },
  });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function session(page: any, value: any) {
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, value);
}

async function api(
  request: any,
  token: string,
  method: "get" | "post",
  path: string,
  data?: any,
) {
  const response = await request[method](path, {
    headers: { Authorization: `Bearer ${token}` },
    ...(data === undefined ? {} : { data }),
  });
  const body = await response.json();
  expect(
    response.ok(),
    `${method.toUpperCase()} ${path}: ${response.status()} ${JSON.stringify(body)}`,
  ).toBeTruthy();
  return body;
}

const supplierInvoice = (
  number: string,
  quantity: string,
  unitPrice: string,
  lineAmount: string,
) => ({
  invoiceNumber: number,
  supplierId: "finance-browser-supplier",
  currency: "CNY",
  invoiceDate: "2026-07-01T00:00:00.000Z",
  dueDate: "2026-07-10T00:00:00.000Z",
  totalAmount: lineAmount,
  lines: [
    {
      purchaseOrderLineId: "finance-browser-po-line",
      receivingLineId: "finance-browser-grn-line",
      quantity,
      unitPrice,
      lineAmount,
      enteredTaxAmount: "0.0000",
    },
  ],
});

async function createAndMatchSupplierInvoice(
  request: any,
  specialistToken: string,
  payload: any,
  suffix: string,
) {
  const preview = await api(
    request,
    specialistToken,
    "post",
    "/api/finance/supplier-invoices/preview",
    payload,
  );
  expect(preview.allowed).toBe(true);
  const created = await api(
    request,
    specialistToken,
    "post",
    "/api/finance/supplier-invoices",
    { ...payload, idempotencyKey: `browser-create-supplier-${suffix}` },
  );
  await api(
    request,
    specialistToken,
    "post",
    `/api/finance/supplier-invoices/${created.entityId}/submit`,
    {
      expectedVersion: 0,
      idempotencyKey: `browser-submit-supplier-${suffix}`,
    },
  );
  const matched = await api(
    request,
    specialistToken,
    "post",
    `/api/finance/supplier-invoices/${created.entityId}/match`,
    {
      expectedVersion: 1,
      matchNumber: `MATCH-BROWSER-${suffix}`,
      idempotencyKey: `browser-match-supplier-${suffix}`,
    },
  );
  return { created, matched };
}

async function issueCustomerInvoice(
  request: any,
  specialistToken: string,
  managerToken: string,
  {
    suffix,
    shipmentId,
    shipmentLineId,
    currency,
    quantity,
    totalAmount,
    tax = "0.0000",
  }: any,
) {
  // No invoice number: the server assigns CI-YYYYMM-NNNN when the draft is created.
  const payload = {
    shipmentId,
    currency,
    invoiceDate: "2026-07-01T00:00:00.000Z",
    dueDate: "2026-07-10T00:00:00.000Z",
    totalAmount,
    lines: [
      {
        shipmentLineId,
        quantity,
        enteredTaxAmount: tax,
      },
    ],
  };
  const preview = await api(
    request,
    specialistToken,
    "post",
    "/api/finance/customer-invoices/preview",
    payload,
  );
  expect(preview.allowed).toBe(true);
  const created = await api(
    request,
    specialistToken,
    "post",
    "/api/finance/customer-invoices",
    { ...payload, idempotencyKey: `browser-create-customer-${suffix}` },
  );
  await api(
    request,
    specialistToken,
    "post",
    `/api/finance/customer-invoices/${created.entityId}/submit`,
    {
      expectedVersion: 0,
      idempotencyKey: `browser-submit-customer-${suffix}`,
    },
  );
  await api(
    request,
    managerToken,
    "post",
    `/api/finance/customer-invoices/${created.entityId}/approve`,
    {
      expectedVersion: 1,
      idempotencyKey: `browser-approve-customer-${suffix}`,
    },
  );
  const issued = await api(
    request,
    managerToken,
    "post",
    `/api/finance/customer-invoices/${created.entityId}/issue`,
    {
      expectedVersion: 2,
      obligationNumber: `AR-BROWSER-${suffix}`,
      idempotencyKey: `browser-issue-customer-${suffix}`,
    },
  );
  return { created, issued };
}

test("operational finance closes P2P, O2C, credit, aging, role, evidence, and currency product gates", async ({
  page,
  request,
  browser,
}) => {
  const manager = await login(request, "manager@example.com");
  const specialist = await login(request, "specialist@example.com");
  const viewer = await login(request, "viewer@example.com");
  await session(page, manager);

  const exact = await createAndMatchSupplierInvoice(
    request,
    specialist.token,
    supplierInvoice("SUP-INV-BROWSER-EXACT", "4.0000", "10.0000", "40.0000"),
    "EXACT",
  );
  const exactApproval = await api(
    request,
    manager.token,
    "post",
    `/api/finance/supplier-invoices/${exact.created.entityId}/approve`,
    {
      expectedVersion: 2,
      obligationNumber: "AP-BROWSER-EXACT",
      idempotencyKey: "browser-approve-supplier-exact",
    },
  );
  expect(exactApproval.payable.status).toBe("approved");

  const variance = await createAndMatchSupplierInvoice(
    request,
    specialist.token,
    supplierInvoice("SUP-INV-BROWSER-VARIANCE", "4.0000", "11.0000", "44.0000"),
    "VARIANCE",
  );
  expect(variance.matched.invoice.status).toBe("exception");
  const exceptions = await api(
    request,
    manager.token,
    "get",
    `/api/finance/match-exceptions?invoiceId=${variance.created.entityId}`,
  );
  expect(exceptions.items.length).toBeGreaterThan(0);
  for (const entry of exceptions.items)
    await api(
      request,
      manager.token,
      "post",
      `/api/finance/match-exceptions/${entry.id}/review`,
      {
        expectedVersion: entry.version,
        decision: "approved",
        resolution: "Browser acceptance reviewed variance.",
        idempotencyKey: `browser-review-${entry.id}`,
      },
    );
  await api(
    request,
    manager.token,
    "post",
    `/api/finance/supplier-invoices/${variance.created.entityId}/approve`,
    {
      expectedVersion: 2,
      obligationNumber: "AP-BROWSER-VARIANCE",
      idempotencyKey: "browser-approve-supplier-variance",
    },
  );

  const exactDetail = await api(
    request,
    viewer.token,
    "get",
    `/api/finance/supplier-invoices/${exact.created.entityId}`,
  );
  expect(exactDetail.evidence.length).toBeGreaterThan(1);
  expect(exactDetail.reconciliation[0].matched).toBe(true);
  const supplierCreditPayload = {
    creditMemoNumber: "SUP-CREDIT-BROWSER-001",
    supplierInvoiceId: exact.created.entityId,
    returnPostingId: "finance-browser-return-posting-SUP",
    currency: "CNY",
    lines: [
      {
        supplierInvoiceLineId: exactDetail.lines[0].id,
        returnPostingLineId: "finance-browser-return-posting-line-SUP",
        quantity: "2.0000",
        pricingSource: "original_invoice",
        enteredTaxAmount: "0.0000",
      },
    ],
  };
  const supplierCredit = await api(
    request,
    specialist.token,
    "post",
    "/api/finance/supplier-credit-memos",
    {
      ...supplierCreditPayload,
      idempotencyKey: "browser-create-supplier-credit",
    },
  );
  const supplierCreditApproved = await api(
    request,
    manager.token,
    "post",
    `/api/finance/supplier-credit-memos/${supplierCredit.entityId}/approve`,
    {
      expectedVersion: 0,
      idempotencyKey: "browser-approve-supplier-credit",
    },
  );
  expect(supplierCreditApproved.creditMemo.status).toBe("approved");

  const cny = await issueCustomerInvoice(
    request,
    specialist.token,
    manager.token,
    {
      suffix: "CNY",
      shipmentId: "finance-browser-shipment-CNY",
      shipmentLineId: "finance-browser-shipment-line-CNY",
      currency: "CNY",
      quantity: "4.0000",
      totalAmount: "52.0000",
      tax: "2.0000",
    },
  );
  expect(cny.issued.receivable.status).toBe("open");
  expect(cny.issued.receivable.settlementVerified).toBe(false);
  const cnyNumber: string = cny.created.invoice.invoiceNumber;
  expect(cnyNumber).toMatch(/^CI-\d{6}-\d{4,}$/);
  const usd = await issueCustomerInvoice(request, specialist.token, manager.token, {
    suffix: "USD",
    shipmentId: "finance-browser-shipment-USD",
    shipmentLineId: "finance-browser-shipment-line-USD",
    currency: "USD",
    quantity: "2.0000",
    totalAmount: "25.0000",
  });
  const usdNumber: string = usd.created.invoice.invoiceNumber;

  const customerDetail = await api(
    request,
    viewer.token,
    "get",
    `/api/finance/customer-invoices/${cny.created.entityId}`,
  );
  expect(customerDetail.evidence[1].postingStatus).toBe("posted");
  const customerCreditPayload = {
    creditNoteNumber: "CUS-CREDIT-BROWSER-001",
    customerInvoiceId: cny.created.entityId,
    returnPostingId: "finance-browser-return-posting-CUST",
    currency: "CNY",
    lines: [
      {
        customerInvoiceLineId: customerDetail.lines[0].id,
        returnPostingLineId: "finance-browser-return-posting-line-CUST",
        quantity: "2.0000",
        pricingSource: "original_invoice",
        enteredTaxAmount: "0.0000",
      },
    ],
  };
  const customerCredit = await api(
    request,
    specialist.token,
    "post",
    "/api/finance/customer-credit-notes",
    {
      ...customerCreditPayload,
      idempotencyKey: "browser-create-customer-credit",
    },
  );
  const customerCreditApproved = await api(
    request,
    manager.token,
    "post",
    `/api/finance/customer-credit-notes/${customerCredit.entityId}/approve`,
    {
      expectedVersion: 0,
      idempotencyKey: "browser-approve-customer-credit",
    },
  );
  expect(customerCreditApproved.creditNote.status).toBe("approved");

  // A draft entered for the rest of the CNY shipment is submitted, approved
  // and issued from its detail page, each step previewed before confirming.
  const uiDraft = await api(
    request,
    specialist.token,
    "post",
    "/api/finance/customer-invoices",
    {
      shipmentId: "finance-browser-shipment-CNY",
      currency: "CNY",
      invoiceDate: "2026-07-01T00:00:00.000Z",
      dueDate: "2026-07-10T00:00:00.000Z",
      totalAmount: "12.5000",
      lines: [
        {
          shipmentLineId: "finance-browser-shipment-line-CNY",
          quantity: "1.0000",
          enteredTaxAmount: "0.0000",
        },
      ],
      idempotencyKey: "browser-create-customer-ui",
    },
  );
  const uiNumber: string = uiDraft.invoice.invoiceNumber;
  await page.goto(`/app/finance/customer-invoices/${uiDraft.entityId}`);
  await expect(page.getByTestId("customer-invoice-detail")).toContainText(uiNumber);
  // Submit, approve and issue only change the invoice's status: one click
  // each (owner decision D4), and the step is done when its button goes.
  // A run that fails after an allowed preview (here a forced 409, as when
  // someone else acted first) opens the panel with the error to retry.
  await page.route("**/api/finance/customer-invoices/*/submit", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 409, json: { code: "BROWSER_TEST_RUN_FAILED", message: "Someone else changed this invoice first." } })
      : route.fallback(),
  );
  await page.getByTestId("customer-invoice-submit").click();
  // In the interface language: the server's own sentence in English, the
  // conflict said in Chinese (design audit L16).
  await expect(page.getByTestId("customer-invoice-submit-panel")).toContainText(/Someone else changed this invoice first\.|已有其他人先做了更改/);
  // The earlier preview no longer holds: Confirm stays available and previews
  // again before it runs (the form standard never disables it to wait).
  await expect(page.getByTestId("customer-invoice-submit-confirm")).toBeEnabled();
  await expect(page.getByTestId("customer-invoice-submit-panel")).not.toContainText(/Preview passed|预览通过/);
  await page.unroute("**/api/finance/customer-invoices/*/submit");
  await page.getByTestId("customer-invoice-submit-panel").getByRole("button", { name: /^(Close|关闭)$/ }).click();
  for (const action of ["submit", "approve", "issue"]) {
    await expect(page.getByTestId(`customer-invoice-${action}`)).toHaveAttribute("data-one-step", "true");
    await page.getByTestId(`customer-invoice-${action}`).click();
    await expect(page.getByTestId(`customer-invoice-${action}`)).toHaveCount(0);
    await expect(page.getByTestId(`customer-invoice-${action}-panel`)).toHaveCount(0);
  }
  // With no step of its own left, the invoice points to recording the
  // payment, and never says "No action is available" next to an action.
  await expect(page.getByTestId("customer-invoice-pay")).toHaveText(/^(Record payment received|登记收款)$/);
  await expect(page.getByTestId("customer-invoice-actions")).not.toContainText(/当前状态下没有可执行的操作|No action is available/);
  // Issued and nothing received, past its due date: one status, Overdue.
  await expect(page.getByTestId("customer-invoice-status")).toHaveText(/^(Overdue|已逾期)$/);
  const uiIssued = await api(
    request,
    manager.token,
    "get",
    `/api/finance/customer-invoices/${uiDraft.entityId}`,
  );
  expect(uiIssued.status).toBe("issued");
  expect(uiIssued.receivable.obligationNumber).toBe(`AR-${uiNumber}`);
  // Due 2026-07-10 and still owed: the header says overdue, so the payment
  // line under it does not say it again, and the invoice's due date is red.
  await expect(page.getByTestId("customer-invoice-receivable")).toBeVisible();
  await expect(page.getByTestId("customer-invoice-receivable-status")).toHaveCount(0);
  await expect(page.getByTestId("customer-invoice-due-date")).toHaveCSS("color", "rgb(185, 28, 28)");
  await expect(page.getByTestId("customer-invoice-days-late")).toHaveText(/^([\d,]+ days late|逾期 [\d,]+ 天)$/);

  await page.goto("/app/finance/overview");
  await expect(page.getByTestId("operational-finance-landing")).toBeVisible();
  // The overview shows the money first, one amount per currency and never
  // added together: CNY 52 less the 25 credit plus the 12.50 invoice, and
  // USD 25, all owed and all overdue.
  const agingStrip = page.getByTestId("finance-aging-receivables");
  await expect(agingStrip.getByTestId("finance-aging-receivables-CNY")).toContainText(/39\.50\s*(2 张发票|2 invoices)/);
  await expect(agingStrip.getByTestId("finance-aging-receivables-USD")).toContainText(/25\.00\s*(1 张发票|1 invoice)/);
  // Due 2026-07-10, so every receivable is over 90 days past due, and each
  // bucket opens the aging page for its currency.
  await expect(agingStrip.getByTestId("finance-aging-receivables-CNY-90_plus")).toContainText("39.50");
  await expect(agingStrip.getByTestId("finance-aging-receivables-USD-90_plus")).toContainText("25.00");
  await expect(agingStrip.getByTestId("finance-aging-receivables-USD-90_plus")).toHaveAttribute("href", "/app/finance/aging?bucket=90_plus&currency=USD");
  await expect(page.getByTestId("finance-aging-payables-CNY")).toBeVisible();
  // A bucket with nothing in it is left out.
  await expect(agingStrip.getByTestId("finance-aging-receivables-CNY-current")).toHaveCount(0);
  // Nothing here falls due any more, so no weeks are drawn. With some that
  // do, the week pointed at, or reached with the keyboard, gives its amounts;
  // the next currency has its own.
  await expect(page.getByTestId("finance-due-weeks")).toHaveCount(0);
  const starts = ["2026-12-30", "2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01"];
  const side = (groups: Record<string, number[]>) => ({ readable: true, amountsVisible: true, groups: Object.entries(groups).map(([currency, amounts]) => ({ currency, weeks: amounts.map((amount) => ({ count: amount ? 1 : 0, amount: amount.toFixed(4) })) })) });
  await page.route("**/api/finance/landing", async (route) => {
    const response = await route.fetch();
    const dueWeeks = {
      weeks: starts.map((from, index) => ({ from, to: ["2027-01-03", "2027-01-10", "2027-01-17", "2027-01-24", "2027-01-31", null][index] })),
      receivables: side({ CNY: [1200, 0, 300.5, 0, 0, 40], USD: [0, 75, 0, 0, 0, 0] }), payables: side({ CNY: [0, 610, 20, 0, 0, 0] }),
    };
    await route.fulfill({ response, json: { ...(await response.json()), dueWeeks } });
  });
  await page.reload();
  const weeks = page.getByTestId("finance-due-weeks");
  const week = weeks.getByTestId("finance-due-week");
  const shown = page.getByTestId("finance-due-weeks-amounts");
  await expect(week).toHaveCount(6);
  await expect(shown).toContainText("1,200.00");
  await week.nth(2).hover();
  await expect(shown).toContainText("300.50");
  await expect(shown).toContainText("20.00");
  await week.nth(1).focus();
  await expect(shown).toContainText("610.00");
  await weeks.getByRole("button", { name: "USD", exact: true }).click();
  // Weeks at the end with nothing in them are left out.
  await expect(week).toHaveCount(4);
  await week.nth(1).click();
  await expect(shown).toContainText("75.00");
  await expect(shown).not.toContainText("610.00");
  await page.unroute("**/api/finance/landing");
  await page.reload();
  await expect(weeks).toHaveCount(0);
  // The total opens the list it counts.
  await agingStrip.getByRole("link", { name: /^(客户欠我们|Owed to us)$/ }).click();
  await expect(page).toHaveURL(/\/app\/finance\/receivables\?status=outstanding$/);
  await expect(page.getByTestId("receivables-workbench").getByTestId("receivable-row")).toHaveCount(3);
  // Every receivable here is past its 2026-07-10 due date, so the overdue
  // filter must list them although none has the stored status overdue.
  await page.getByTestId("receivable-metrics").getByRole("link", { name: /已逾期|Overdue/ }).click();
  await expect(page).toHaveURL(/\/app\/finance\/receivables\?status=overdue$/);
  const receivables = page.getByTestId("receivables-workbench");
  for (const number of [cnyNumber, usdNumber, uiNumber])
    await expect(receivables).toContainText(number);
  await expect(receivables.getByTestId("receivable-row")).toHaveCount(3);
  // The search box filters on the server by invoice number; the list says
  // how many match and the cards still count every receivable.
  const search = receivables.getByRole("searchbox", { name: /^(Search|搜索)$/ });
  await search.fill(usdNumber);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`search=${usdNumber}`));
  await expect(receivables.getByTestId("receivable-row")).toHaveCount(1);
  await expect(receivables.getByTestId("receivable-row")).toContainText(usdNumber);
  await expect(receivables.getByTestId("receivable-list")).toContainText(/共 1 条|1 total/);
  await expect(receivables.getByTestId("receivable-metrics").getByRole("link", { name: /已逾期|Overdue/ })).toContainText("3");
  await expect(receivables.getByTestId("receivable-metrics").getByRole("link", { name: /未结应收|Open receivables/ })).toContainText("3");
  // ...and by customer.
  await search.fill("Finance Browser Customer USD");
  await search.press("Enter");
  await expect(receivables.getByTestId("receivable-row")).toHaveCount(1);
  await expect(receivables.getByTestId("receivable-row")).toContainText(usdNumber);
  // An overdue receivable's chip reads overdue.
  await expect(receivables.getByTestId("receivable-row")).toContainText(/已逾期|Overdue/);
  // What a receivable is stands in the search card's one line, not in a warning box.
  await expect(receivables.getByText(/^(What customers owe on issued invoices|按发票编号、客户、币种和状态查询客户在已开具发票上的欠款)/)).toBeVisible();
  await page.goto("/app/finance/overview");
  await expect(page.getByTestId("operational-finance-landing")).toBeVisible();
  // One notice, and the cards are router links to the lists they count.
  await expect(page.getByTestId("finance-overview-notice")).toContainText(/不会付款或收款|does not pay or collect money/);
  // Each amount stands once; the other counts are rows, left out at 0.
  await expect(page.getByTestId("operational-finance-landing").getByTestId("metric-card")).toHaveCount(0);
  await expect(page.getByTestId("operational-finance-landing").getByRole("link", { name: /^(有争议的应收款|Disputed receivables): / })).toHaveCount(0);
  await page.getByTestId("finance-aging-payables").getByRole("link", { name: /^(我们欠供应商|We owe)$/ }).click();
  await expect(page).toHaveURL(/\/app\/finance\/payables\?status=outstanding$/);
  await expect(page.getByTestId("operational-finance-payable-list")).toContainText("SUP-INV-BROWSER-EXACT");
  await page.goto("/app/finance/overview");
  // The currency card is one line now.
  await expect(page.getByTestId("finance-currency-limitation")).toContainText(
    /金额按币种分别列示|Amounts per currency/,
  );
  await expect(page.getByTestId("finance-currency-limitation")).toContainText(
    "CNY",
  );
  await expect(page.getByTestId("finance-currency-limitation")).toContainText(
    "USD",
  );

  // Bills live under Purchasing; the old Finance address still lands there.
  await page.goto("/app/finance/invoices?status=approved");
  await expect(page).toHaveURL(/\/app\/procurement\/bills\?status=approved$/);
  await expect(page.getByTestId("operational-finance-invoice-list")).toContainText(
    "SUP-INV-BROWSER-EXACT",
  );
  // Match exceptions are reviewed on the bill they belong to.
  await page.goto("/app/procurement/bills");
  // The list is searched by the numbers it shows: the receipt's as well.
  const billSearch = page.getByTestId("operational-finance-invoice-list").getByRole("searchbox", { name: /^(Search|搜索)$/ });
  await billSearch.fill("fin-browser-nothing");
  await expect(page.getByRole("link", { name: "SUP-INV-BROWSER-VARIANCE", exact: true })).toHaveCount(0);
  await billSearch.fill("grn-fin-browser");
  await page.getByRole("link", { name: "SUP-INV-BROWSER-VARIANCE", exact: true }).click();
  // The difference reads by its kind, never as the stored code; every one
  // reviewed (above, through the API), the match no longer reads as an exception.
  await expect(page.getByTestId("supplier-invoice-match")).toContainText(/Price difference|价格差异/);
  await expect(page.getByTestId("supplier-invoice-match")).toContainText(/Variance approved|差异已批准/);
  await expect(page.getByTestId("supplier-invoice-match")).not.toContainText(/line-level match exception/);
  await page.goto("/app/finance/payables");
  const payables = page.getByTestId("operational-finance-payable-list");
  await expect(payables).toContainText("SUP-INV-BROWSER-EXACT");
  await expect(payables.getByText(/^(Approved supplier invoices to pay|按单号、供应商和状态查询待付款的已批准采购发票)/)).toBeVisible();
  // The receivables page's cards, and rows named by the invoice they are paid on.
  await expect(payables.getByTestId("payable-metrics").getByRole("link")).toHaveCount(4);
  await expect(payables.getByRole("columnheader")).toHaveCount(4);
  await expect(payables.getByTestId("payable-row").filter({ hasText: "SUP-INV-BROWSER-EXACT" }).getByRole("link", { name: "SUP-INV-BROWSER-EXACT" })).toBeVisible();
  // A row nobody has paid on, past its 2026-07-10 due date, reads "Overdue" and nothing beside it.
  await expect(payables.getByTestId("payable-row").filter({ hasText: "SUP-INV-BROWSER-VARIANCE" }).getByRole("cell").last()).toHaveText(/^(Overdue|已逾期)$/);
  // Its own AP- number still finds it.
  const payableSearch = payables.getByRole("searchbox", { name: /^(Search|搜索)$/ });
  // The list follows the box as one types.
  await payableSearch.fill("AP-BROWSER-VARIANCE");
  await expect(payables.getByTestId("payable-row")).toHaveCount(1);
  await expect(payables.getByTestId("payable-row")).toContainText("SUP-INV-BROWSER-VARIANCE");
  await page.goto("/app/finance/credits");
  await expect(page.getByTestId("operational-finance-credit-list")).toContainText(
    "SUP-CREDIT-BROWSER-001",
  );
  await page.goto("/app/sales/invoices");
  await expect(page.getByTestId("customer-invoice-workbench")).toContainText(
    cnyNumber,
  );
  await page.goto("/app/finance/aging");
  await expect(page.getByTestId("receivables-aging")).toContainText(
    "多币种，未折算",
  );
  await expect(page.getByTestId("aging-split")).toHaveAttribute("title", /America\/New_York/);
  // Who owes it: one row per customer and currency. An age picked in one
  // currency leaves only its customers, and picked again leaves them all.
  const agingCustomers = page.getByTestId("aging-customer");
  const allAgingCustomers = await agingCustomers.count();
  await page.getByTestId("aging-USD-90_plus").click();
  await expect(page).toHaveURL(/bucket=90_plus&currency=USD/);
  await expect(agingCustomers).toHaveCount(1);
  await expect(agingCustomers).toContainText("25.00");
  // A row opens to its invoices, each a link to its page.
  await agingCustomers.getByRole("button").click();
  await expect(page.getByTestId("aging-invoice").getByRole("link")).toHaveAttribute("href", /\/app\/sales\/invoices\//);
  await page.getByTestId("aging-USD-90_plus").click();
  await expect(agingCustomers).toHaveCount(allAgingCustomers);
  await page.goto("/app/finance/customer-credit-notes");
  await expect(page.getByTestId("customer-credit-notes")).toContainText(
    "CUS-CREDIT-BROWSER-001",
  );
  await expect(page.getByText(/A credit note is not a refund|贷项通知单不等于退款/)).toBeVisible();

  const viewerContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  const viewerPage = await viewerContext.newPage();
  await session(viewerPage, viewer);
  // Customer invoices live under Sales; the old Finance address lands there.
  await viewerPage.goto("/app/finance/customer-invoices");
  await expect(viewerPage).toHaveURL(/\/app\/sales\/invoices$/);
  await expect(viewerPage.getByTestId("customer-invoice-workbench")).toBeVisible();
  const salesTabs = viewerPage.getByTestId("module-subnav");
  await expect(
    salesTabs.getByRole("link", { name: "Customer invoices", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    viewerPage.getByRole("link", { name: "New customer invoice" }),
  ).toHaveAttribute("aria-disabled", "true");
  await viewerPage.goto("/app/finance/overview");
  // The viewer reads receivables and payables but not their amounts: the
  // counts stand in their place, the bar counts invoices, and the weeks are
  // not drawn. No amount reaches the page.
  const viewerLanding = viewerPage.getByTestId("operational-finance-landing");
  await expect(viewerLanding.getByTestId("finance-aging-receivables-CNY")).toContainText(/2 张发票|2 invoices/);
  await expect(viewerLanding.getByTestId("finance-aging-receivables-USD")).toContainText(/1 张发票|1 invoice/);
  await expect(viewerLanding.getByTestId("finance-due-weeks")).toHaveCount(0);
  await expect(viewerLanding.getByTestId("finance-aging-receivables")).toContainText(/当前角色无权查看金额|Amounts hidden for your role/);
  await expect(viewerLanding.getByTestId("finance-aging-receivables-CNY-90_plus")).toContainText("2");
  await expect(viewerLanding).not.toContainText("39.50");
  await expect(viewerLanding).not.toContainText("25.00");
  const financeTabs = viewerPage.getByTestId("module-subnav");
  await expect(
    financeTabs.getByRole("link", { name: "Overview", exact: true }),
  ).toBeVisible();
  await expect(
    financeTabs.getByRole("link", { name: "Supplier invoices to pay", exact: true }),
  ).toBeVisible();
  // Supplier and customer invoices are not repeated under Payables & receivables.
  await expect(financeTabs.getByRole("link", { name: "Supplier invoices", exact: true })).toHaveCount(0);
  await expect(financeTabs.getByRole("link", { name: "Customer invoices", exact: true })).toHaveCount(0);
  await expect(viewerPage.getByRole("link", { name: "采购发票" })).toHaveCount(0);
  const viewerWrite = await request.post("/api/finance/customer-invoices", {
    headers: { Authorization: `Bearer ${viewer.token}` },
    data: {
      shipmentId: "finance-browser-shipment-CNY",
      currency: "CNY",
      invoiceDate: "2026-07-01T00:00:00.000Z",
      dueDate: "2026-07-10T00:00:00.000Z",
      lines: [
        {
          shipmentLineId: "finance-browser-shipment-line-CNY",
          quantity: "1.0000",
        },
      ],
      idempotencyKey: "viewer-denied-customer-invoice",
    },
  });
  expect(viewerWrite.status()).toBe(403);
  await viewerContext.close();
});

// A list longer than one page: the list card shows the server's total, the
// cards show the server's counts over every record, and the pager asks the
// server for the next page. Served by a stub, so 120 receivables need no seed.
test("the receivables list shows the true total and pages 50 at a time", async ({ page, request }) => {
  const manager = await login(request, "manager@example.com");
  await session(page, manager);
  const receivable = (index: number) => ({
    id: `AR-STUB-${index}`,
    obligationNumber: `AR-CI-STUB-${String(index).padStart(3, "0")}`,
    customerInvoiceId: `CI-ID-STUB-${index}`,
    customerInvoiceNumber: `CI-STUB-${String(index).padStart(3, "0")}`,
    customerName: `Stub Customer ${index}`,
    outstandingAmount: index < 10 ? "10.0000" : "0.0000",
    currency: "GBP",
    dueDate: index < 10 ? "2026-01-10T00:00:00.000Z" : "2025-12-01T00:00:00.000Z",
    status: index < 10 ? "open" : "settled",
    disputeStatus: "none",
    settlementVerified: false,
    availableActions: [],
  });
  const requested: URL[] = [];
  await page.route((url) => url.pathname === "/api/finance/receivables", (route) => {
    const url = new URL(route.request().url());
    requested.push(url);
    const pageNumber = Number(url.searchParams.get("page") || 1);
    const items = Array.from({ length: pageNumber < 3 ? 50 : 20 }, (_, index) => receivable((pageNumber - 1) * 50 + index));
    return route.fulfill({ json: { dataSource: "stub", page: pageNumber, pageSize: 50, total: 120, counts: { outstanding: 87, overdue: 52, disputed: 4, settled: 33 }, currencies: ["GBP"], items, capabilities: {} } });
  });
  await page.goto("/app/finance/receivables");
  const receivables = page.getByTestId("receivables-workbench");
  await expect(receivables.getByTestId("receivable-row")).toHaveCount(50);
  await expect(receivables.getByTestId("receivable-list")).toContainText(/共 120 条，当前显示 50 条|120 total, 50 shown/);
  const metrics = receivables.getByTestId("receivable-metrics");
  await expect(metrics.getByRole("link", { name: /未结应收|Open receivables/ })).toContainText("87");
  await expect(metrics.getByRole("link", { name: /已逾期|Overdue/ })).toContainText("52");
  await expect(metrics.getByRole("link", { name: /已结清|Paid/ })).toContainText("33");
  // The list asks for 50, overdue and open first.
  expect(requested[0].searchParams.get("pageSize")).toBe("50");
  expect(requested[0].searchParams.get("sort")).toBe("attention");
  const pager = receivables.getByTestId("receivable-pager");
  await expect(pager).toContainText(/第 1 \/ 3 页 · 共 120 条|Page 1 of 3 · 120 results/);
  await pager.getByRole("button", { name: /^(下一页|Next)$/ }).click();
  await expect(page).toHaveURL(/\/app\/finance\/receivables\?page=2$/);
  await expect(receivables.getByTestId("receivable-row").first()).toContainText("CI-STUB-050");
  await expect(pager).toContainText(/第 2 \/ 3 页|Page 2 of 3/);
  expect(requested.at(-1)?.searchParams.get("page")).toBe("2");
  // A filter starts again at page 1.
  await receivables.getByRole("combobox", { name: /^(状态|Status)$/ }).selectOption("settled");
  await expect(page).toHaveURL(/\/app\/finance\/receivables\?status=settled$/);
  await expect.poll(() => requested.at(-1)?.searchParams.get("status")).toBe("settled");
  expect(requested.at(-1)?.searchParams.get("page")).toBeNull();
});
