import { test, expect, type Page } from '@playwright/test';

async function signIn(page: Page, language = 'en-US') {
  const response = await page.request.post('/api/auth/login', { data: {
    email: process.env.OPERATIONS_TEST_EMAIL || 'manager@example.com', name: 'Manager', company: 'Demo',
  } });
  expect(response.ok()).toBeTruthy();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token);
    localStorage.setItem('flowchain:current-user', JSON.stringify(user));
  }, await response.json());
  await page.route('**/api/me/localization', route => route.fulfill({ json: {
    effectiveLanguage: language, languagePreference: language, defaultLanguage: 'en-US', locale: 'en-US', timezone: 'America/New_York',
  } }));
}

async function expectEnglish(page: Page) {
  await expect(page.locator('[data-testid="module-export-scope"], #module-export-scope').first().or(page.locator('main')).first()).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText(/[\u3400-\u9fff]/);
  const attributes = await page.locator('input,select,textarea,button').evaluateAll(nodes => nodes
    .filter(node => node.getClientRects().length)
    .flatMap(node => ['aria-label', 'placeholder', 'title'].map(key => node.getAttribute(key) || '')));
  expect(attributes.join('\n')).not.toMatch(/[\u3400-\u9fff]/);
}

const order = (id: string, status: string, currency = 'USD') => ({
  po: id, status, currency, supplier: 'Acme Components', buyer: 'Alex Morgan', created: '2026-09-09', eta: '2026-09-23',
  amount: 2400, totalAmount: 2400, ordered: 200, received: 0, warehouseId: 'WH-1', sourceRequest: '', sourceRfq: '',
  lines: [{ poLineId: `${id}-L1`, sku: 'SKU-1', itemName: 'Control module', quantityOrdered: 200, quantityReceived: 0, unit: 'pcs', unitPrice: 12, currency, status: 'pending_receipt' }],
});

// The workbench mock: the list and Order lines read every order; the PO
// detail reads one order from /api/purchase-orders-workbench/:id.
async function routeWorkbench(page: Page, purchaseOrders: ReturnType<typeof order>[]) {
  await page.route('**/api/purchase-orders-workbench**', route => {
    const id = new URL(route.request().url()).pathname.match(/\/api\/purchase-orders-workbench\/([^/]+)$/)?.[1];
    if (!id) return route.fulfill({ json: { purchaseOrders, receivingDocs: [], supplierInvoices: [] } });
    const found = purchaseOrders.find((row) => row.po === decodeURIComponent(id));
    return found
      ? route.fulfill({ json: { purchaseOrder: found, receivingDocs: [], supplierInvoices: [], documentLinks: [], procurementFollowups: [] } })
      : route.fulfill({ status: 404, json: { code: 'PURCHASE_ORDER_NOT_FOUND', message: 'Purchase order not found.' } });
  });
}

test('PO currency follows the document; cancelled orders are excluded from open fulfillment', async ({ page }) => {
  await signIn(page);
  await routeWorkbench(page, [order('PO-CANCELLED', 'cancelled'), order('PO-OPEN', 'issued'), order('PO-EUR', 'issued', 'EUR')]);
  await page.goto('/app/procurement/orders/PO-CANCELLED');
  await expect(page.getByTestId('po-line-cards')).toContainText('$2,400.00');
  await expect(page.getByTestId('po-line-cards')).toContainText('$12.00');
  // Its status says it; no line under it repeats that nothing is left to do.
  await expect(page.getByTestId('document-header')).toContainText('Cancelled');
  await expect(page.getByTestId('po-next-action')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('¥');
  await expectEnglish(page);
  await page.goto('/app/procurement/orders/PO-EUR');
  await expect(page.getByTestId('po-line-cards')).toContainText('€2,400.00');
  await page.goto('/app/procurement/order-lines');
  const list = page.getByTestId('order-fulfillment-line-list');
  await expect(list).toContainText('PO-OPEN');
  await expect(list).not.toContainText('PO-CANCELLED');
  await expectEnglish(page);
  await page.getByRole('combobox', { name: 'Fulfillment view' }).selectOption('all');
  await expect(list).toContainText('PO-CANCELLED');
});

for (const language of ['en-US', 'zh-CN']) {
  // Bills moved to the operational finance list under Purchasing; the
  // read-only three-way match list keeps these procurement document labels.
  test(`matching states and empty results use ${language}`, async ({ page }) => {
    await signIn(page, language);
    let records = true;
    // As the read model returns a match: ids for links, the supplier's invoice
    // number and the GRN number to show and search (UI review 7).
    const invoiceUuid = '3576e9ac-9f58-43f0-83f3-abddab051515';
    const grnUuid = 'd2f6aeb0-bb04-4135-b428-5842c3faf474';
    await page.route('**/api/procurement/documents?*', route => route.fulfill({ json: { documents: records ? [{
      id: `MATCH-${invoiceUuid}`, invoiceId: invoiceUuid, invoiceNumber: 'INV-TEST', grnId: grnUuid, grnNumber: 'GRN-202611-0009',
      supplierName: 'Acme Components', relatedPo: 'PO-TEST', poNumber: 'PO-TEST', currency: 'USD',
      amount: 2400, poAmount: 2000, invoiceAmount: 2400, varianceAmount: 400,
      matchStatus: '差异待处理', blockingReason: 'PO 金额与发票金额存在差异，需复核后处理。',
    }, {
      id: 'MATCH-INV-OTHER', invoiceId: 'INV-OTHER', supplierName: 'Acme Components', relatedPo: 'PO-TEST', poNumber: 'PO-TEST', currency: 'USD',
      invoiceAmount: 100, varianceAmount: 0, matchStatus: 'matched',
    }] : [] } }));
    await page.goto('/app/procurement/three-way-match');
    const list = page.getByTestId('three-way-match-record-list');
    await expect(list).toContainText('INV-TEST');
    await expect(list).toContainText('GRN-202611-0009');
    await expect(list).not.toContainText(invoiceUuid);
    await expect(list).not.toContainText(grnUuid);
    // The search finds a match by the numbers it shows.
    const search = page.getByPlaceholder(language === 'en-US' ? 'Invoice, PO or receipt number' : '发票、采购订单或收货单号');
    for (const needle of ['GRN-202611-0009', 'inv-test']) {
      await search.fill(needle);
      await expect(page.getByTestId('three-way-match-row')).toHaveCount(1);
      await expect(page.getByTestId('three-way-match-row')).toContainText('INV-TEST');
    }
    await search.fill('');
    await expect(page.getByTestId('three-way-match-row')).toHaveCount(2);
    // The table fits the card: Status is not cut off.
    const table = page.getByTestId('three-way-match-table');
    expect(await table.evaluate((node) => node.scrollWidth <= node.parentElement!.clientWidth + 1)).toBe(true);
    if (language === 'en-US') await expectEnglish(page);
    else await expect(page.getByTestId('three-way-match-record-list')).toContainText('需复核后处理');
    records = false;
    await page.getByRole('button', { name: language === 'en-US' ? 'Refresh' : '刷新', exact: true }).click();
    // The empty list in the reader's language, and no rows left behind (#435
    // review: "No three-way matches yet" / 暂无三单匹配记录).
    await expect(page.getByTestId('three-way-match-none')).toContainText(language === 'en-US' ? 'No three-way matches yet' : '暂无三单匹配记录');
    await expect(page.getByTestId('three-way-match-none')).toContainText(language === 'en-US' ? 'matched here with its purchase order' : '采购发票登记后');
    await expect(page.getByTestId('three-way-match-row')).toHaveCount(0);
    if (language === 'en-US') await expectEnglish(page);
  });
}

test('purchase request labels and defaults are English without changing selected currency on refresh', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/settings-runtime', async route => {
    const response = await route.fetch(); const data = await response.json();
    await route.fulfill({ json: { ...data, company: { ...data.company, currency: 'USD' } } });
  });
  await page.route('**/api/procurement/requests', route => route.fulfill({ json: [] }));
  await page.goto('/app/procurement/requests?mode=create');
  const currency = page.getByRole('combobox', { name: 'Default currency', exact: true });
  await expect(currency).toHaveValue('USD');
  await expectEnglish(page);
  await currency.selectOption('EUR');
  // Coming back to the tab reads the choices again and keeps what was chosen.
  const suppliers = page.waitForResponse('**/api/master-data/suppliers/select');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await suppliers;
  await expect(currency).toHaveValue('EUR');
  await page.getByRole('button', { name: 'Add purchase line' }).click();
  await expect(page.getByRole('button', { name: 'Delete purchase line 2' })).toBeVisible();
});

test('sales risk and evidence views translate system reasons and preserve customer names', async ({ page }) => {
  await signIn(page);
  let customerName = 'Acme Retail';
  // The risk and evidence lists read a page at a time (?risk=…&offset=…&limit=…).
  await page.route('**/api/sales-demand/orders*', route => route.fulfill({ json: { orders: [{
    salesOrderId: 'SO-TEST', customerName, customerTier: 'Standard', itemId: 'ITEM-1', sku: 'SKU-1', itemName: 'Control module',
    orderedQty: 10, reservedQty: 0, fulfilledQty: 0, shortageQty: 10, promisedDate: '2026-09-23',
    statusLabel: '缺货风险', priority: '高', deliveryRiskLevel: 'high', deliveryRiskLabel: '高风险',
    deliveryRiskReason: '订单数量尚未被库存预留或履约记录覆盖，存在交付缺口。',
    dataLimitations: ['inventory_availability_not_joined', 'purchase_supply_not_joined'],
    linkedPurchaseOrders: [], linkedSuppliers: [], linkedReceivingDocs: [], linkedExceptionCases: [],
  }, {
    // A shipped order: the read API labels it 已完成; the page shows its code's
    // label, "Fulfilled", the word the sales order list and detail use.
    salesOrderId: 'SO-SHIPPED', customerName, customerTier: 'Standard', itemId: 'ITEM-1', sku: 'SKU-1', itemName: 'Control module',
    orderedQty: 4, reservedQty: 0, fulfilledQty: 4, shortageQty: 0, promisedDate: '2026-09-20',
    status: 'fulfilled', statusLabel: '已完成', priority: '低', deliveryRiskLevel: 'low', deliveryRiskLabel: '正常',
    deliveryRiskReason: '当前库存与采购证据未显示明显交付风险。', dataLimitations: [],
    linkedPurchaseOrders: [], linkedSuppliers: [], linkedReceivingDocs: [], linkedExceptionCases: [],
  }] } }));
  // What can fill the shortage, read when the order is opened.
  await page.route('**/api/sales-demand/orders/SO-TEST/cover', route => route.fulfill({ json: { orderId: 'SO-TEST', stockScope: 'all', canReserve: false, lines: [
    { lineId: 'order', itemId: 'ITEM-1', sku: 'SKU-1', short: 10, unit: null, stock: 2, uncovered: 1, orders: [
      { id: 'PO-A', number: 'PO-202609-0001', quantity: 3, dueDay: '2026-09-01', late: true, approved: true },
      { id: 'PO-B', number: 'PO-202609-0002', quantity: 4, dueDay: null, late: false, approved: false },
    ] },
  ] } }));
  await page.goto('/app/sales/risks');
  await expect(page.getByTestId('delivery-risk-rows')).toContainText('SO-TEST');
  // The reason in plain words (round 8b), translated from the server's Chinese.
  await page.getByTestId('delivery-risk-open-SO-TEST').click();
  await expect(page.getByTestId('delivery-risk-rows')).toContainText('Part of the order is not yet reserved or shipped.');
  await expect(page.getByTestId('delivery-risk-cover-order')).toHaveText(/^2 in stock · 3 on PO-202609-0001 was due .*1.* · 4 on PO-202609-0002, not approved yet · 1 not on order$/);
  await expect(page.getByTestId('delivery-risk-cover-order').getByRole('link', { name: 'PO-202609-0001' })).toHaveAttribute('href', /^\/app\/procurement\/orders\/PO-A(\?|$)/);
  await expect(page.getByTestId('delivery-risk-reorder-SO-TEST')).toBeVisible();
  await expect(page.getByTestId('delivery-risk-reserve-SO-TEST')).toHaveCount(0);
  await expectEnglish(page);
  await page.goto('/app/sales/evidence');
  await expect(page.locator('tbody')).toContainText('Shortage risk');
  await expect(page.getByRole('row', { name: /SO-SHIPPED/ })).toContainText('Fulfilled');
  await expect(page.locator('tbody')).not.toContainText('Completed');
  // The evidence opens under its row, and closes the same way.
  await page.route('**/api/evidence-graph/sales-order/SO-TEST', route => route.fulfill({ json: {
    anchor: { id: 'SO-TEST', type: 'sales_order', label: 'SO-TEST', summary: '' },
    nodes: [
      { id: 'SO-TEST', type: 'sales_order', label: 'SO-TEST' },
      { id: 'ship-1', type: 'shipment', label: 'DN-202612-0007', status: 'ready', route: '/app/sales/shipments/ship-1' },
      { id: 'ar-1', type: 'customer_invoice', label: 'INV-202612-0003', status: 'to_be_paid', route: '/app/sales/invoices/ar-1' },
      { id: 'ITEM-1', type: 'item', label: 'Control module', status: 'active' },
      { id: 'ITEM-1', type: 'inventory_item', label: 'Control module', status: '低库存', route: '/app/inventory/items/ITEM-1' },
      // An order of many lines: one line an item, the first eight at once.
      ...Array.from({ length: 11 }, (_, index) => [{ id: `PART-${index}`, type: 'item', label: `Part ${index}`, status: 'active' }, { id: `PART-${index}`, type: 'inventory_item', label: `Part ${index}`, status: 'active', route: `/app/inventory/items/PART-${index}` }]).flat(),
    ],
    riskSignals: [
      { label: '阻塞', severity: 'high', summary: 'SO-TEST 需要复核。', affectedNodes: ['SO-TEST'] },
      { label: '低库存', severity: 'medium', summary: 'Control module 需要复核。', affectedNodes: ['ITEM-1'] },
    ],
    dataLimitations: ['inventory_scoped_to_reader_warehouses'],
  } }));
  await page.getByTestId('evidence-row-SO-TEST').getByText('Shortage risk').click();
  await expect(page).toHaveURL(/orderId=SO-TEST/);
  const evidence = page.getByTestId('evidence-detail-SO-TEST');
  // The item's warning is on its line, so it is not said again above the list.
  await expect(evidence.getByTestId('evidence-risk-signal')).toHaveText('Blocked · SO-TEST needs review.');
  const lines = evidence.getByTestId('evidence-records').getByRole('listitem');
  await expect(lines).toHaveCount(8);
  // What it was shipped and invoiced with, then the item at risk, then the rest.
  await expect(lines.nth(0)).toHaveText('ShipmentDN-202612-0007Ready to post');
  await expect(lines.nth(1)).toHaveText('Customer invoiceINV-202612-0003To be paid');
  await expect(lines.nth(2)).toHaveText('ItemControl moduleLow stock');
  await expect(lines.nth(3)).toHaveText('ItemPart 0');
  await expect(evidence.getByRole('link', { name: 'DN-202612-0007', exact: true })).toHaveAttribute('href', /^\/app\/sales\/shipments\/ship-1\?returnTo=/);
  await evidence.getByRole('button', { name: 'Show all 14', exact: true }).click();
  await expect(lines).toHaveCount(14);
  await expect(evidence.getByTestId('evidence-show-all')).toHaveCount(0);
  await expect(evidence.getByRole('link', { name: 'Control module', exact: true })).toHaveAttribute('href', /^\/app\/inventory\/items\/ITEM-1\?returnTo=/);
  await expect(evidence).toContainText('Inventory covers only the warehouses you can see.');
  await expectEnglish(page);
  await page.getByTestId('evidence-open-SO-TEST').click();
  await expect(page.getByTestId('evidence-graph-panel')).toHaveCount(0);
  await expect(page).not.toHaveURL(/orderId=/);
  customerName = '示例客户';
  await page.reload();
  await expect(page.locator('tbody')).toContainText('示例客户');
  await expect(page.locator('tbody')).toContainText('Shortage risk');
});

for (const financeEnabled of [false, true]) {
  // Payables & receivables follows the capability; reading a PO's bill and
  // its three-way match does not, so those row links stay either way.
  test(`Payables & receivables is ${financeEnabled ? 'shown' : 'hidden'} and PO row bill links stay when operational finance is ${financeEnabled ? 'on' : 'off'}`, async ({ page }) => {
    await signIn(page);
    // Grant the read permissions so only the capability decides visibility.
    await page.route('**/api/authorization/context', async route => {
      const response = await route.fetch(); const data = await response.json();
      await route.fulfill({ response, json: { ...data, effectivePermissions: [...new Set([...(data.effectivePermissions || []), 'procurement.purchase_order.read', 'finance.overview.read', 'finance.supplier_invoice.read', 'finance.three_way_match.read'])] } });
    });
    await page.route('**/api/capabilities', async route => {
      const response = await route.fetch(); const data = await response.json();
      await route.fulfill({ response, json: { capabilities: (data.capabilities || []).map((capability: { id: string }) =>
        ['finance', 'supplier-invoice', 'three-way-match'].includes(capability.id) ? { ...capability, enabled: financeEnabled } : capability) } });
    });
    await page.route('**/api/purchase-orders-workbench*', route => route.fulfill({ json: {
      purchaseOrders: [order('PO-OPEN', 'issued')], receivingDocs: [],
      supplierInvoices: [{ invoiceNumber: 'INV-OPEN', relatedPo: 'PO-OPEN', supplier: 'Acme Components', currency: 'USD', amount: 2400, status: 'submitted' }],
    } }));
    await page.goto('/app/procurement/orders');
    const row = page.locator('tr').filter({ hasText: 'PO-OPEN' });
    await row.locator('summary', { hasText: 'More' }).click();
    await expect(row.getByRole('button', { name: 'View supplier invoice', exact: true })).toBeVisible();
    await expect(page.locator('aside').getByRole('button', { name: 'Purchasing', exact: true })).toBeVisible();
    await expect(page.locator('aside').getByRole('button', { name: /^Payables & receivables( |$)/ })).toHaveCount(financeEnabled ? 1 : 0);
    await expect(row.getByRole('button', { name: 'View supplier invoice', exact: true })).toHaveCount(1);
    await expect(row.getByRole('button', { name: 'View three-way match', exact: true })).toHaveCount(1);
    await row.getByRole('button', { name: 'View three-way match', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/procurement\/three-way-match/);
    await expect(page.getByTestId('capability-route-blocked')).toHaveCount(0);
  });
}
