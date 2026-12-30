import { expect, test, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { readFile } from 'node:fs/promises';
import { buildRuntimeGovernedReport } from '../../server/domain/runtime-report-read-model.mjs';
import { openReportFilters, reportMenu } from './report-page';

async function login(page: Page, language = 'en-US') {
  const response = await page.request.post('/api/auth/login', { data: { email: 'manager@example.com', name: 'Ignored', company: 'Ignored' } });
  const session = await response.json();
  await page.route('**/api/me/localization', route => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York' } }));
  await page.addInitScript(({ token, user }) => { localStorage.setItem('flowchain:auth-token', token); localStorage.setItem('flowchain:current-user', JSON.stringify(user)); }, session);
}

test('every analytics page, definitions, customization and workbook uses English', async ({ page }) => {
  await login(page);
  for (const view of ['overview', 'procurement?view=analytics', 'sales', 'inventory', 'finance', 'suppliers']) {
    await page.goto(`/app/reports/${view}`);
    const dashboard = page.getByTestId('bi-dashboard');
    await expect(dashboard.getByText('Loading report', { exact: true })).toHaveCount(0);
    // A page with records shows its data scope notes; a page with none shows
    // one empty state in place of its charts, notes and table.
    await expect(dashboard.getByTestId('reports-data-scope-limitations').or(dashboard.getByTestId('report-empty-state')).first()).toBeVisible();
    await reportMenu(page, 'Metric definitions');
    await expect(dashboard.getByTestId('metric-definitions')).toBeVisible();
    await expect(dashboard).not.toContainText(/[\u3400-\u9fff]/);
    await reportMenu(page, 'Customize view');
    await expect(page.getByRole('dialog')).not.toContainText(/[\u3400-\u9fff]/);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    // Stock is what is there now: dates, suppliers and customers narrow nothing.
    if (view === 'inventory') {
      await expect(dashboard.getByTestId('bi-global-filters')).toContainText('Stock as it is now');
      await expect(dashboard.getByTestId('report-filters-toggle')).toHaveCount(0);
    } else {
      await openReportFilters(page);
      await expect(dashboard.getByRole('textbox', { name: 'Start date' })).toHaveAttribute('placeholder', 'YYYY-MM-DD');
    }
    await expect(dashboard).not.toContainText(/[\u3400-\u9fff]/);
    const pending = page.waitForEvent('download');
    await reportMenu(page, 'Export');
    const download = await pending;
    expect(download.suggestedFilename()).not.toMatch(/[\u3400-\u9fff]/);
    const workbook = XLSX.read(await readFile((await download.path())!), { type: 'buffer' });
    expect(workbook.SheetNames).toEqual(['Metric summary', 'Chart data', 'Detail data', 'Filters', 'Metric definitions']);
    expect(Object.values(workbook.Sheets).flatMap(sheet => Object.values(sheet).map(cell => cell?.v).filter(value => typeof value === 'string' && /[\u3400-\u9fff]/.test(value)))).toEqual([]);
  }
});

test('a report page fits a laptop half screen, and says its scope only when asked', async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 728, height: 900 });
  let mixed = false;
  await page.route('**/api/reports/query', async route => {
    const order = (id: string, lines: Array<{ sku: string; quantity: number; unit: string }>) => ({ id, supplierName: 'Supplier of long-named components (assumed)', status: 'issued', currency: 'USD', totalAmount: 1234.5, orderDate: '2026-09-10', createdAt: '2026-09-10T12:00:00Z', lines });
    const context = { purchaseOrders: [order('PO-202609-0001', [{ sku: 'A-1', quantity: 20, unit: 'pcs' }]), order('PO-202609-0002', [{ sku: 'A-1', quantity: 2, unit: 'pcs' }, ...(mixed ? [{ sku: 'B-2', quantity: 3, unit: 'pcs' }] : [])])], salesOrders: [], suppliers: [], items: [], inventoryItems: [], supplierInvoices: [], receipts: [], purchaseRequests: [], currencyContext: 'USD' };
    await route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON()) });
  });
  await page.goto('/app/reports/procurement?view=analytics');
  const dashboard = page.getByTestId('bi-dashboard');
  const table = dashboard.locator('table').last();
  // The unit stands beside its quantity; the amount carries the currency.
  await expect(table.getByRole('row', { name: /PO-202609-0001/ })).toContainText('20 pcs');
  for (const name of ['Currency', 'Unit', 'Open']) await expect(table.getByRole('columnheader', { name, exact: true })).toHaveCount(0);
  expect(await table.evaluate(element => element.scrollWidth - element.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
  await expect(dashboard.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
  // The periods, Filters and the menu stand on one row.
  const bar = page.getByTestId('bi-global-filters');
  expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(64);
  // Range, currency, source and counts are in the panel the menu opens.
  await expect(page.getByTestId('report-record-counts')).toHaveCount(0);
  await reportMenu(page, 'Metric definitions');
  await expect(page.getByTestId('report-record-counts')).toContainText('2 purchase orders');
  await expect(page.getByTestId('metric-definitions')).toContainText('All dates');
  // An order of two SKUs has no one quantity: the column goes rather than hold a dash.
  await expect(table.getByRole('columnheader', { name: 'Quantity', exact: true })).toHaveCount(1);
  mixed = true;
  await page.reload();
  await expect(table.getByRole('row', { name: /PO-202609-0002/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Quantity', exact: true })).toHaveCount(0);
});

test('overview covers each area, and its figures and charts open their tabs with the date scope', async ({ page }) => {
  await login(page);
  const overview = '/app/reports/overview?from=2026-01-01&to=2026-12-31';
  await page.goto(overview);
  // One chart per area (round 8): purchases and sales, stock, promises kept, suppliers.
  for (const heading of ['Purchases and sales by month', 'SKUs by stock status', 'On time and in full by month', 'Committed purchase orders by supplier']) await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  await expect(page.locator('[data-chart-id]')).toHaveCount(4);
  // One figure per area: purchasing, sales, inventory and supplier invoices.
  for (const [id, label] of [['purchase_order_amount', 'Committed PO amount'], ['sales_order_amount', 'Sales order amount'], ['low_stock_sku', 'Below safety stock (on hand)'], ['invoice_amount', 'Supplier invoice amount']]) await expect(page.getByTestId(`report-kpi-${id}`)).toContainText(label);
  await expect(page.getByTestId('report-kpi-inventory_risk_sku')).toHaveCount(0);
  // With nothing to draw an amount is a plain figure; the chart's title opens
  // its area's analytics tab, keeping the dates.
  const lead = page.locator('[data-chart-id="overview_purchases_and_sales"]');
  await expect(lead.getByTestId('report-kpi-sales_order_amount')).toBeDisabled();
  await lead.getByRole('button', { name: 'Purchases and sales by month: View business details' }).click();
  await expect(page).toHaveURL(/\/app\/reports\/sales\?/);
  expect([new URL(page.url()).searchParams.get('from'), new URL(page.url()).searchParams.get('to')]).toEqual(['2026-01-01', '2026-12-31']);
  await page.goto(overview);
  await page.locator('[data-chart-id="overview_stock_status"]').getByRole('button', { name: 'View business details' }).click();
  await expect(page).toHaveURL(/\/app\/reports\/inventory\?/);
  await page.goto(overview);
  // The procurement tab opens on its dashboard even though the dates would otherwise open the open orders report.
  await page.locator('[data-chart-id="overview_suppliers"]').getByRole('button', { name: 'View business details' }).click();
  await expect(page).toHaveURL(/\/app\/reports\/procurement\?view=analytics/);
  await expect(page.getByTestId('bi-dashboard')).toHaveAttribute('data-view', 'procurement');
  await page.goto(overview);
  await page.getByTestId('overview-attention').getByRole('button', { name: /Open purchase orders/ }).click();
  await expect(page).toHaveURL(/reports\/procurement\?status=open/);
  const url = new URL(page.url());
  expect(url.searchParams.get('from')).toBe('2026-01-01');
  expect(url.searchParams.get('to')).toBe('2026-12-31');
});

test('overview stays available in Chinese', async ({ page }) => {
  await login(page, 'zh-CN');
  await page.goto('/app/reports/overview');
  await expect(page.getByRole('heading', { name: '每月按时足量率' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '每月采购与销售金额' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '按库存状态统计 SKU' })).toBeVisible();
  await expect(page.getByTestId('report-kpi-low_stock_sku')).toContainText('低于安全库存（现有）');
  await expect(page.getByRole('heading', { name: '需要关注' })).toBeVisible();
});

// A populated overview: purchases and sales in one currency, four SKUs in
// four stock statuses and a supplier invoice.
const stockItem = (sku: string, safetyStock: number, reorderPoint: number) => ({ id: `ITEM-${sku}`, itemId: `ITEM-${sku}`, sku, itemName: sku, safetyStock, reorderPoint });
const stockRow = (sku: string, onHandQuantity: number) => ({ sku, itemId: `ITEM-${sku}`, onHandQuantity, reservedQuantity: 0, unit: 'pcs' });
const populatedOverview = {
  purchaseOrders: [
    { id: 'PO-1', status: 'issued', orderDate: '2026-08-10', currency: 'USD', totalAmount: 500, supplierName: 'Acme Components', lines: [] },
    { id: 'PO-2', status: 'fully_received', orderDate: '2026-09-10', currency: 'USD', totalAmount: 300, supplierName: 'Acme Components', lines: [] },
    { id: 'PO-3', status: 'issued', orderDate: '2026-09-12', currency: 'USD', totalAmount: 200, supplierName: 'Bolt Supply', lines: [] },
  ],
  salesOrders: [
    { id: 'SO-1', status: 'confirmed', orderDate: '2026-08-11', currency: 'USD', totalAmount: 700, customerName: 'Northwind', lines: [{ sku: 'D', unit: 'pcs', orderedQuantity: 1, fulfilledQuantity: 1 }] },
    { id: 'SO-2', status: 'confirmed', orderDate: '2026-09-11', currency: 'USD', totalAmount: 400, customerName: 'Contoso', lines: [{ sku: 'D', unit: 'pcs', orderedQuantity: 1, fulfilledQuantity: 1 }] },
  ],
  items: [stockItem('A', 10, 20), stockItem('B', 10, 20), stockItem('C', 5, 10), stockItem('D', 5, 10)],
  inventoryItems: [stockRow('A', 0), stockRow('B', 8), stockRow('C', 10), stockRow('D', 50)],
  supplierInvoices: [{ id: 'INV-1', invoiceNumber: 'INV-1', status: 'approved', currency: 'USD', totalAmount: 120, invoiceDate: '2026-09-15', supplierName: 'Acme Components' }],
  suppliers: [], customers: [], receipts: [], dataLimitations: [],
};

test('an amount over the leading chart shows alone at a click, and both again at the next', async ({ page }) => {
  await login(page);
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(populatedOverview, route.request().postDataJSON()) }));
  const overview = '/app/reports/overview?from=2026-01-01&to=2026-12-31';
  await page.goto(overview);
  const lead = page.locator('[data-chart-id="overview_purchases_and_sales"]');
  const sales = lead.getByTestId('report-kpi-sales_order_amount');
  await expect(sales).toHaveAttribute('aria-pressed', 'false');
  await sales.click();
  // Only the chart changes: the page, its dates and the other cards stay.
  await expect(sales).toHaveAttribute('aria-pressed', 'true');
  await expect(lead).toHaveAttribute('data-chart-title', 'Sales order amount');
  await expect(page).toHaveURL(overview);
  await expect(page.locator('[data-chart-id]')).toHaveCount(4);
  await sales.click();
  await expect(lead).toHaveAttribute('data-chart-title', 'Purchases and sales by month');
  // Below safety stock stands with what needs attention, not among the amounts.
  await expect(page.getByTestId('overview-attention').getByTestId('report-kpi-low_stock_sku')).toContainText('Below safety stock (on hand)');
  // The shown amount's title opens its area's analytics tab, keeping the dates.
  await sales.click();
  await lead.getByRole('button', { name: 'Sales order amount: View business details' }).click();
  await expect(page).toHaveURL(/\/app\/reports\/sales\?/);
  expect(new URL(page.url()).searchParams.get('from')).toBe('2026-01-01');
});

test('a populated overview reads in words across areas, and a view saved with the old charts still loads', async ({ page }) => {
  await login(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(populatedOverview, route.request().postDataJSON()) }));
  // Hidden charts and an order saved before round 8 name charts the overview no longer has.
  await page.goto('/app/reports/overview?hiddenCharts=overview_status,overview_spend_trend,overview_lifecycle&chartOrder=overview_service,overview_status,overview_suppliers,overview_spend_trend,overview_lifecycle');
  const dashboard = page.getByTestId('bi-dashboard');
  await expect(page.locator('[data-chart-id]')).toHaveCount(4);
  // The saved order still leads; the charts it does not name follow.
  expect(await page.locator('[data-chart-id]').evaluateAll(cards => cards.map(card => card.getAttribute('data-chart-id')))).toEqual(['overview_service', 'overview_suppliers', 'overview_purchases_and_sales', 'overview_stock_status']);
  // Below safety stock on hand, as the inventory warnings count it: A and B (design audit L3-07).
  await expect(page.getByTestId('report-kpi-low_stock_sku').getByTestId('report-kpi-value')).toHaveText('2');
  await expect(page.getByTestId('report-kpi-sales_order_amount').getByTestId('report-kpi-value')).toHaveText('$1,100.00');
  await expect(page.getByTestId('report-kpi-invoice_amount').getByTestId('report-kpi-value')).toHaveText('$120.00');
  await expect(page.locator('[data-chart-id="overview_stock_status"]')).toContainText('Below safety stock');
  await expect(dashboard).not.toContainText(/below_safety_stock|out_of_stock|below_reorder_point/);
  // What stands out is said by the assistant, not on the page (owner, 2026-12-22).
  await expect(dashboard).not.toContainText('the last whole month');
  // The old ids hide nothing and do not count against keeping one chart visible.
  await reportMenu(page, 'Customize view');
  const drawer = page.getByTestId('chart-configuration');
  // The boxes follow the page link, which updates after the click, so each is clicked and then read.
  for (const title of ['On time and in full by month', 'Committed purchase orders by supplier', 'Purchases and sales by month']) {
    const box = drawer.getByRole('checkbox', { name: new RegExp(title) });
    await box.click();
    await expect(box).not.toBeChecked();
  }
  await expect(page).toHaveURL(/hiddenCharts=overview_service%2Coverview_suppliers%2Coverview_purchases_and_sales(&|$)/);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('[data-chart-id]')).toHaveCount(1);
  // The default layout brings them back; a row's arrow, or dragging it, moves its chart.
  await reportMenu(page, 'Customize view');
  await page.getByRole('button', { name: 'Restore default layout' }).click();
  await expect(page).not.toHaveURL(/hiddenCharts/);
  await expect(drawer.getByRole('checkbox', { checked: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restore default layout' })).toBeDisabled();
  const first = (await drawer.getByRole('listitem').first().innerText()).trim();
  await drawer.getByRole('button', { name: `Move down ${first}`, exact: true }).click();
  await expect(page).toHaveURL(/chartOrder=/);
  await expect(drawer.getByRole('listitem').nth(1)).toContainText(first);
  expect(errors).toEqual([]);
});

test('populated procurement dashboard uses readable status labels and filters by the original status value', async ({ page }) => {
  await login(page);
  await page.route('**/api/reports/query', async route => {
    const context = { purchaseOrders: [{ id: 'PO-DEMO', supplierName: 'Acme Components', status: 'partially_received', currency: 'USD', totalAmount: 900, createdAt: '2026-09-10', lines: [] }], salesOrders: [], suppliers: [], items: [], inventoryItems: [], supplierInvoices: [], receipts: [], dataLimitations: [] };
    await route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON()) });
  });
  // The overview no longer repeats the status donut (round 8); Procurement analytics has it.
  await page.goto('/app/reports/procurement?view=analytics');
  // The stages chart counts the same orders, so the status chart is off until it is turned on.
  const chart = page.locator('[data-chart-title="Purchase order status"]');
  await expect(page.locator('[data-chart-id="procurement_lifecycle"]')).toBeVisible();
  await expect(chart).toHaveCount(0);
  await reportMenu(page, 'Customize view');
  const box = page.getByTestId('chart-configuration').getByRole('checkbox', { name: /Purchase order status/ });
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
  await expect(page).toHaveURL(/hiddenCharts=none/);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(chart).toContainText('Partially received');
  await expect(page.getByTestId('bi-dashboard')).not.toContainText('partially_received');
  // The chart's data table lists each slice as a filter, as selecting the slice does.
  // It is in the chart's one menu, with the downloads and the enlarged chart.
  await expect(chart.getByRole('button', { name: 'Show data: Purchase order status' })).toBeHidden();
  await chart.locator('summary').click();
  await chart.getByRole('button', { name: 'Enlarge: Purchase order status' }).click();
  // The enlarged chart says in words what can be done with it.
  const large = page.getByRole('dialog', { name: 'Purchase order status' });
  for (const name of ['Show data', 'Download image', 'Download CSV']) await expect(large.getByRole('button', { name, exact: true })).toBeVisible();
  await large.getByRole('button', { name: 'Close' }).click();
  await expect(large).toHaveCount(0);
  await chart.locator('summary').click();
  await chart.getByRole('button', { name: 'Show data: Purchase order status' }).click();
  await chart.getByTestId('visual-data-table').getByRole('button', { name: 'Partially received', exact: true }).click();
  await expect(page).toHaveURL(/status=partially_received/);
  await expect(page.getByTestId('bi-global-filters')).toContainText('Status: Partially received');
  // A filter is taken off with its chip.
  await page.getByRole('button', { name: 'Remove filter: Status: Partially received' }).click();
  await expect(page).not.toHaveURL(/status=/);
  await openReportFilters(page);
  const start = page.getByRole('textbox', { name: 'Start date' });
  await start.fill('2026-02-30');
  await expect(start).toHaveJSProperty('validationMessage', 'Dates must use YYYY-MM-DD.');
  expect(new URL(page.url()).searchParams.has('from')).toBeFalsy();
});

// The dashboard and the open orders report share an address and some filters: a
// filter picked on one used to open the other.
test('a filter picked on the purchasing dashboard stays there, and clearing the open orders report stays on it', async ({ page }) => {
  await login(page);
  const context = { purchaseOrders: [{ id: 'PO-DEMO', supplierName: 'Acme Components', status: 'partially_received', currency: 'USD', totalAmount: 900, createdAt: '2026-09-10', orderDate: '2026-09-10', lines: [] }], salesOrders: [], suppliers: [], items: [], inventoryItems: [], supplierInvoices: [], receipts: [], dataLimitations: [] };
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON()) }));
  const dashboard = page.getByTestId('bi-dashboard');
  const orders = page.getByTestId('open-purchase-orders-report');
  await page.goto('/app/reports/procurement');
  await expect(dashboard).toBeVisible();
  await page.getByRole('button', { name: 'Year to date', exact: true }).click();
  await expect(page).toHaveURL(/from=/);
  await expect(dashboard).toBeVisible();
  // The address opens the same page again.
  for (const search of ['supplier=Acme+Components', 'status=partially_received', 'currency=USD&from=2026-01-01']) {
    await page.goto(`/app/reports/procurement?${search}`);
    await expect(dashboard).toBeVisible();
    await expect(orders).toHaveCount(0);
  }
  for (const search of ['status=open', 'scope=overdue', 'view=orders&supplier=Acme+Components']) {
    await page.goto(`/app/reports/procurement?${search}`);
    await expect(orders).toBeVisible();
  }
  await orders.getByRole('button', { name: 'Clear filters' }).click();
  await expect(orders.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
  await expect(orders).toBeVisible();
});

test('a date range sets the flow figures against the previous period, in neutral words', async ({ page }) => {
  await login(page);
  await page.route('**/api/reports/query', async route => {
    const po = (id: string, date: string, amount: number) => ({ id, supplierName: 'Acme Components', status: 'issued', currency: 'USD', totalAmount: amount, orderDate: date, createdAt: `${date}T12:00:00Z`, lines: [] });
    const context = { purchaseOrders: [po('PO-JUL', '2026-07-10', 100), po('PO-AUG-1', '2026-08-10', 150), po('PO-AUG-2', '2026-08-20', 50)], salesOrders: [], suppliers: [], items: [], inventoryItems: [], supplierInvoices: [], receipts: [], dataLimitations: [] };
    await route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON()) });
  });
  await page.goto('/app/reports/procurement?view=analytics&from=2026-08-01&to=2026-08-31');
  const spend = page.getByTestId('report-kpi-purchase_order_amount');
  await expect(spend.getByTestId('report-kpi-change')).toHaveText('+100.0%');
  await expect(spend).toContainText('$100.00 in the previous period');
  // Open orders are a state as of today, so they are not compared.
  await expect(page.getByTestId('report-kpi-open_po_count')).toContainText('As of today');
  await expect(page.getByTestId('report-kpi-open_po_count').getByTestId('report-kpi-change')).toHaveCount(0);
  // Dates that are none of the periods are named under the row.
  const filterBar = page.getByTestId('bi-global-filters');
  await expect(filterBar.getByTestId('report-filter-chips')).toContainText(/2026.*2026/);
  await openReportFilters(page);
  await filterBar.getByLabel('Compare with', { exact: true }).selectOption('none');
  await expect(page).toHaveURL(/comparison=none/);
  await expect(spend.getByTestId('report-kpi-change')).toHaveCount(0);
  await filterBar.getByRole('button', { name: 'Remove filter: No comparison' }).click();
  await expect(spend.getByTestId('report-kpi-change')).toHaveText('+100.0%');
});

test('analytics pages offer only filters the report applies and promise no missing metrics', async ({ page }) => {
  await login(page);
  await page.goto('/app/reports/overview?company=Acme&warehouse=Main&category=Bolts&comparison=year_over_year&supplier=Acme&customer=Fabrikam&currency=USD');
  const filters = page.getByTestId('bi-global-filters');
  await expect(filters.getByRole('textbox')).toHaveCount(0);
  await openReportFilters(page);
  await expect(filters.getByRole('textbox', { name: 'Start date' })).toBeVisible();
  await expect(filters.getByLabel('Company', { exact: true })).toHaveCount(0);
  await expect(filters.getByLabel('Comparison', { exact: true })).toHaveCount(0);
  await expect(filters).not.toContainText(/Company:|Warehouse:|Category:/);
  for (const label of ['Supplier', 'Customer', 'Currency']) await expect(filters.getByLabel(label, { exact: true })).toBeVisible();
  for (const label of ['Warehouse', 'Category']) await expect(filters.getByLabel(label, { exact: true })).toHaveCount(0);
  // Sales orders have no supplier, so that page neither offers it nor names it.
  await page.goto('/app/reports/sales?supplier=Acme&customer=Fabrikam');
  await expect(filters.getByTestId('report-filter-chips')).toContainText('Fabrikam');
  await openReportFilters(page);
  await expect(filters.getByLabel('Customer', { exact: true })).toBeVisible();
  await expect(filters.getByLabel('Supplier', { exact: true })).toHaveCount(0);
  await expect(filters).not.toContainText('Acme');
  for (const [view, subtitle] of [['procurement?view=analytics', 'Track committed purchasing spend and open purchase orders'], ['finance', 'Review submitted supplier invoice amounts'], ['suppliers', 'Review supplier records and committed purchasing spend']]) {
    await page.goto(`/app/reports/${view}`);
    await expect(page.getByTestId('bi-dashboard').getByText(subtitle, { exact: true })).toBeVisible();
    // Quality, aging and period comparisons are not measured, so no page names them.
    await expect(page.getByTestId('bi-dashboard')).not.toContainText(/OTIF|quality|aging|year over year/i);
  }
  // With no supplier invoices the finance page says so once, not in six empty charts.
  await page.goto('/app/reports/finance');
  await expect(page.getByTestId('report-empty-state')).toContainText('No supplier invoices in this range.');
  await expect(page.locator('[data-chart-id]')).toHaveCount(0);
  await expect(page.getByTestId('bi-dashboard')).not.toContainText('Select a currency to compare amounts.');
  // Three-way match results are recorded on invoices, so the finance page reports them.
  await page.route('**/api/reports/query', async route => {
    const context = { purchaseOrders: [], salesOrders: [], suppliers: [], items: [], inventoryItems: [], receipts: [], dataLimitations: [], supplierInvoices: [{ id: 'INV-DEMO', invoiceNumber: 'INV-DEMO', supplierName: 'Acme Components', status: 'matched', matchStatus: 'matched', totalAmount: 90, currency: 'USD', invoiceDate: '2026-09-15' }] };
    await route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON()) });
  });
  await page.reload();
  await expect(page.locator('[data-chart-id="finance_match_rate"]')).toBeVisible();
  // The outcome and status charts say the same of the same invoices: off until turned on.
  await expect(page.locator('[data-chart-id="finance_match_outcome"]')).toHaveCount(0);
  await expect(page.locator('[data-chart-id="finance_invoice_status"]')).toHaveCount(0);
});

test('analytics subtitles stay accurate in Chinese', async ({ page }) => {
  await login(page, 'zh-CN');
  await page.goto('/app/reports/suppliers');
  await expect(page.getByTestId('bi-dashboard').getByText('查看供应商记录与已承诺采购支出', { exact: true })).toBeVisible();
  await expect(page.getByTestId('bi-dashboard')).not.toContainText(/OTIF|质量|三单匹配|账龄/);
});

// Walkthrough-shaped inventory: TST-001 has 8 on hand against an item master
// safety stock of 10, a 35 unit sales order and a partially received PO with
// 30 still in transit (ATP +3). TST-003 is in the item master with no stock.
const walkthroughInventory = {
  items: [
    { id: 'ITEM-1', itemId: 'ITEM-1', sku: 'TST-001', itemName: 'Flow Controller', safetyStock: 10, reorderPoint: 20 },
    { id: 'ITEM-3', itemId: 'ITEM-3', sku: 'TST-003', itemName: 'Shipping Carton', safetyStock: 10, reorderPoint: 20 },
  ],
  inventoryItems: [
    { sku: 'TST-001', itemId: 'ITEM-1', onHandQuantity: 8, reservedQuantity: 0, unit: 'pcs' },
    { sku: 'TST-003', itemId: 'ITEM-3', onHandQuantity: 0, reservedQuantity: 0, unit: 'pcs' },
  ],
  salesOrders: [{ id: 'SO-1', salesOrderId: 'SO-1', workflowStatus: 'confirmed', sku: 'TST-001', orderedQty: 35, fulfilledQty: 0, reservedQty: 0, lines: [{ sku: 'TST-001', orderedQuantity: 35, reservedQuantity: 0, fulfilledQuantity: 0 }] }],
  purchaseOrders: [{ id: 'PO-1', status: 'partially_received', lines: [{ sku: 'TST-001', orderedQuantity: 50, receivedQuantity: 20 }] }],
  suppliers: [], supplierInvoices: [], receipts: [], dataLimitations: [],
};

test('inventory report shows translated stock status codes in English and Chinese', async ({ page }) => {
  for (const [language, labels] of [
    ['en-US', { header: 'Stock status', belowSafety: 'Below safety stock', outOfStock: 'Out of stock', high: 'High', medium: 'Medium' }],
    ['zh-CN', { header: '库存状态', belowSafety: '低于安全库存', outOfStock: '缺货', high: '高', medium: '中' }],
  ] as const) {
    await page.unrouteAll();
    await login(page, language);
    await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(walkthroughInventory, route.request().postDataJSON()) }));
    await page.goto('/app/reports/inventory');
    const dashboard = page.getByTestId('bi-dashboard');
    await expect(dashboard.getByRole('columnheader', { name: labels.header, exact: true })).toBeVisible();
    const ldm1 = dashboard.locator('tr', { hasText: 'TST-001' });
    await expect(ldm1.locator('td').nth(6)).toHaveText('3');
    await expect(ldm1.locator('td').nth(7)).toHaveText(labels.belowSafety);
    await expect(ldm1.locator('td').nth(8)).toHaveText(labels.high);
    const ldm3 = dashboard.locator('tr', { hasText: 'TST-003' });
    await expect(ldm3.locator('td').nth(7)).toHaveText(labels.outOfStock);
    await expect(ldm3.locator('td').nth(8)).toHaveText(labels.medium);
    await expect(dashboard).not.toContainText(/below_safety_stock|out_of_stock|below_reorder_point/);
    if (language === 'en-US') {
      const pending = page.waitForEvent('download');
      await reportMenu(page, 'Export');
      const workbook = XLSX.read(await readFile((await (await pending).path())!), { type: 'buffer' });
      const details = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets['Detail data']);
      expect(details.map(row => [row.SKU, row['Item name'], row.Unit, row['Stock status'], row.Risk])).toEqual([['TST-001', 'Flow Controller', 'pcs', 'Below safety stock', 'High'], ['TST-003', 'Shipping Carton', 'pcs', 'Out of stock', 'Medium']]);
    }
  }
});

test('a stock status picked on a chart shows its items, and a bar of one item opens it', async ({ page }) => {
  await login(page);
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(walkthroughInventory, route.request().postDataJSON()) }));
  await page.goto('/app/reports/inventory');
  const dashboard = page.getByTestId('bi-dashboard');
  await expect(dashboard.locator('tr', { hasText: 'TST-003' })).toBeVisible();
  const status = page.locator('[data-chart-id="inventory_stock_status"]');
  await status.locator('summary').click();
  await status.getByRole('button', { name: 'Show data: Stock status' }).click();
  await status.getByTestId('visual-data-table').getByRole('button', { name: 'Below safety stock', exact: true }).click();
  await expect(page).toHaveURL(/stock=below_safety_stock/);
  await expect(page.getByTestId('bi-global-filters')).toContainText('Stock: Below safety stock');
  await expect(dashboard.locator('tr', { hasText: 'TST-001' }).last()).toBeVisible();
  await expect(dashboard.locator('tr', { hasText: 'TST-003' })).toHaveCount(0);
  const position = page.locator('[data-chart-id="inventory_stock_position"]');
  await position.locator('summary').click();
  await position.getByRole('button', { name: 'Show data: Stock position by SKU' }).click();
  await expect(position.getByText('Select an item to open it.', { exact: true })).toBeVisible();
  await position.getByRole('button', { name: 'TST-001', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/master-data\/items\/TST-001/);
  // The overview has no list of stock: the status opens the dashboard that has.
  await page.goto('/app/reports/overview');
  const overview = page.locator('[data-chart-id="overview_stock_status"]');
  await overview.locator('summary').click();
  await overview.getByRole('button', { name: 'Show data: SKUs by stock status' }).click();
  await overview.getByRole('button', { name: 'Out of stock', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/reports\/inventory\?.*stock=out_of_stock/);
  await expect(dashboard.locator('tr', { hasText: 'TST-003' }).last()).toBeVisible();
});

test('a match outcome picked on the finance dashboard shows its invoices, and the same row takes it off', async ({ page }) => {
  await login(page);
  const invoice = (id: string, supplierName: string, matchStatus: string) => ({ id, invoiceNumber: id, supplierName, status: 'submitted', matchStatus, invoiceDate: '2026-12-02', totalAmount: 10, currency: 'USD' });
  const context = { purchaseOrders: [], salesOrders: [], suppliers: [], items: [], inventoryItems: [], receipts: [], supplierInvoices: [invoice('BILL-1', 'Harbor Supply', 'matched'), invoice('BILL-2', 'Harbor Supply', 'exception'), invoice('BILL-3', 'Orchard Trading', 'matched')], dataLimitations: [] };
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON()) }));
  await page.goto('/app/reports/finance?hiddenCharts=none');
  const dashboard = page.getByTestId('bi-dashboard');
  const filters = page.getByTestId('bi-global-filters');
  await expect(dashboard.locator('tr', { hasText: 'BILL-1' })).toBeVisible();
  const asTable = async (id: string, title: string) => {
    const chart = page.locator(`[data-chart-id="${id}"]`);
    await chart.locator('summary').click();
    await chart.getByRole('button', { name: `Show data: ${title}` }).click();
    return chart.getByTestId('visual-data-table');
  };
  const outcome = await asTable('finance_match_outcome', 'Match outcome');
  await outcome.getByRole('button', { name: 'Match exception', exact: true }).click();
  await expect(page).toHaveURL(/match=exception/);
  await expect(filters).toContainText('Three-way match: Match exception');
  await expect(dashboard.locator('tr', { hasText: 'BILL-2' })).toBeVisible();
  await expect(dashboard.locator('tr', { hasText: 'BILL-1' })).toHaveCount(0);
  await outcome.getByRole('button', { name: 'Match exception', exact: true }).click();
  await expect(page).not.toHaveURL(/match=/);
  await expect(page.getByText('Filter removed', { exact: true })).toBeVisible();
  await expect(dashboard.locator('tr', { hasText: 'BILL-1' })).toBeVisible();
  // A band of the invoice flow is one supplier's.
  const flow = await asTable('finance_invoice_flow', 'Invoices from supplier to match outcome');
  await flow.getByRole('button', { name: /^Orchard Trading/ }).click();
  await expect(page).toHaveURL(/supplier=Orchard(\+|%20)Trading/);
  await expect(dashboard.locator('tr', { hasText: 'BILL-3' }).last()).toBeVisible();
  await expect(dashboard.locator('tr', { hasText: 'BILL-2' })).toHaveCount(0);
});
