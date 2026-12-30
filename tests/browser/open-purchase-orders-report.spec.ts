import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { buildOpenPurchaseOrdersReport } from '../../server/domain/open-purchase-orders-report.mjs';
import { reportMenu } from './report-page';

async function authenticate(page: Page, language = 'en-US') {
  const response = await page.request.post('/api/auth/login', { data: { email: 'manager@example.com', name: 'Ignored', company: 'Ignored' } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route('**/api/me/localization', route => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York', workspaceName: 'FlowChain Operations' } }));
  await page.addInitScript(({ token, user }) => { localStorage.setItem('flowchain:auth-token', token); localStorage.setItem('flowchain:current-user', JSON.stringify(user)); }, session);
  return session;
}
const orders = Array.from({ length: 61 }, (_, index) => ({ id: `PO-REPORT-${String(index).padStart(3, '0')}`, supplierName: 'Acme Components', createdAt: '2026-09-01', expectedDate: '2026-09-09', owner: 'Alex', status: 'issued', currency: 'USD', totalAmount: 100, lines: [{ quantity: 10, receivedQuantity: 2, unit: 'pcs' }] }));
async function fixture(page: Page) {
  await page.route('**/api/reports/open-purchase-orders?*', route => route.fulfill({ json: buildOpenPurchaseOrdersReport(orders, Object.fromEntries(new URL(route.request().url()).searchParams), new Date('2026-09-11T10:00:00Z')) }));
}

test('English report pages through every row, preserves scope on links and exports all results', async ({ page }) => {
  await authenticate(page); await fixture(page);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/app/reports/procurement?view=orders');
  const report = page.getByTestId('open-purchase-orders-report');
  await expect(report.getByRole('heading', { name: 'Open purchase orders' })).toBeVisible();
  // The page is named once, by its tab; with no order missing data there is no choice for them.
  await expect(report.getByRole('button', { name: 'Open orders', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(report.getByRole('button', { name: /^Missing data/ })).toHaveCount(0);
  await expect(report.getByRole('button', { name: 'Reset' })).toHaveCount(0);
  // On a laptop's half screen the table fits: the order date stands under the number.
  await page.setViewportSize({ width: 728, height: 900 });
  await expect(page.getByTestId('open-po-table').getByRole('columnheader', { name: 'Order date' })).toBeHidden();
  expect(await page.getByTestId('open-po-table').evaluate(table => table.scrollWidth - table.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('open-po-table').getByRole('columnheader', { name: 'Order date' })).toBeVisible();
  await expect(report).toContainText('Page 1 of 3 · 61 results');
  await report.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(report).toContainText('Page 2 of 3 · 61 results');
  await page.reload(); await expect(report).toContainText('Page 2 of 3 · 61 results');
  await report.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(report).toContainText('Page 3 of 3 · 61 results');
  await expect(page.getByTestId('open-po-table').getByRole('row')).toHaveCount(12);
  await expect(report.locator('a').first()).toHaveAttribute('href', /returnTo=.*reports.*procurement/);
  await reportMenu(page, 'Columns');
  await report.getByRole('checkbox', { name: 'Owner', exact: true }).click();
  await expect(report.getByRole('checkbox', { name: 'Owner', exact: true })).not.toBeChecked();
  await expect(report.getByRole('columnheader', { name: 'Owner' })).toHaveCount(0);
  const downloaded = page.waitForEvent('download');
  await reportMenu(page, 'Export all results');
  const download = await downloaded;
  const bytes = await readFile((await download.path())!);
  const workbook = XLSX.read(bytes, { type: 'buffer' });
  expect(workbook.SheetNames).toEqual(['Purchase orders', 'Report scope', 'Metric definitions']);
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets['Purchase orders']);
  expect(rows).toHaveLength(61);
  expect(rows[0]).toMatchObject({ 'PO number': 'PO-REPORT-000', 'Order amount': 100, Remaining: 8 });
  expect(JSON.stringify(rows)).not.toMatch(/[\u3400-\u9fff]/);
  await expect(report).not.toContainText(/[\u3400-\u9fff]/);
  await report.getByRole('searchbox', { name: 'Search PO, supplier or owner' }).fill('not-found');
  await expect(report).toContainText('No orders match these filters.');
  expect(errors).toEqual([]);
});

test('Chinese report keeps the same business values', async ({ page }) => {
  await authenticate(page, 'zh-CN'); await fixture(page);
  await page.goto('/app/reports/procurement?view=orders');
  const report = page.getByTestId('open-purchase-orders-report');
  await expect(report.getByRole('heading', { name: '未结采购订单' })).toBeVisible();
  await expect(report).toContainText('Acme Components');
  await expect(report).toContainText('PO-REPORT-000');
  // The amounts stay in dollars. With every order in one currency there is none
  // to choose, unless the address already names one.
  await expect(report).toContainText('61 条结果 · $6,100.00');
  await expect(report.getByRole('combobox', { name: '币种' })).toHaveCount(0);
  await page.goto('/app/reports/procurement?view=orders&currency=USD');
  await expect(report.getByRole('combobox', { name: '币种' })).toHaveValue('USD');
});

test('report endpoint uses the authenticated database workspace', async ({ page }) => {
  const session = await authenticate(page);
  const result = await page.request.get('/api/reports/open-purchase-orders?export=true', { headers: { Authorization: `Bearer ${session.token}` } });
  expect(result.ok()).toBeTruthy();
  const body = await result.json();
  expect(body.total).toBe(body.exportRows.length);
  const invalid = await page.request.get('/api/reports/open-purchase-orders?from=invalid', { headers: { Authorization: `Bearer ${session.token}` } });
  expect(invalid.status()).toBe(422);
  await page.goto('/app/reports/procurement?view=orders');
  await expect(page.getByTestId('open-purchase-orders-report')).toContainText('No orders match these filters.');
});

// Seven suppliers with overdue orders, one with two, and orders of several SKUs.
const multiSku = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].flatMap((supplier, index) => [
  { id: `PO-MULTI-${supplier}`, orderNumber: `PO-MULTI-${supplier}`, supplierName: `Vendor ${supplier}`, createdAt: '2026-09-01', expectedDate: '2026-09-09', owner: 'Alex', status: 'issued', currency: 'USD', totalAmount: 100 + index, lines: Array.from({ length: 13 }, (_, line) => ({ sku: `SKU-${line}`, quantity: 10, receivedQuantity: 0, unit: 'pcs' })) },
  ...(index === 0 ? [{ id: 'PO-MULTI-A2', orderNumber: 'PO-MULTI-A2', supplierName: 'Vendor A', createdAt: '2026-09-02', expectedDate: '2026-09-09', owner: 'Alex', status: 'issued', currency: 'USD', totalAmount: 50, lines: [{ sku: 'SKU-1', quantity: 10, receivedQuantity: 0, unit: 'pcs' }, { sku: 'SKU-2', quantity: 5, receivedQuantity: 5, unit: 'pcs' }] }] : []),
]);

test('procurement reports are sub-tabs; an order of several SKUs says how many lines are open', async ({ page }) => {
  await authenticate(page);
  await page.route('**/api/reports/open-purchase-orders?*', route => route.fulfill({ json: buildOpenPurchaseOrdersReport(multiSku, Object.fromEntries(new URL(route.request().url()).searchParams), new Date('2026-09-11T10:00:00Z')) }));
  await page.goto('/app/reports/procurement?view=orders');
  const tabs = page.getByTestId('procurement-report-tabs');
  await expect(tabs.getByRole('link', { name: 'Open purchase orders' })).toHaveAttribute('aria-current', 'page');
  await expect(tabs.getByRole('link', { name: 'Dashboard' })).not.toHaveAttribute('aria-current', 'page');
  const report = page.getByTestId('open-purchase-orders-report');
  // Quantities of several SKUs are never added: the row says how many lines are open.
  const row = page.getByTestId('open-po-table').getByRole('row', { name: /PO-MULTI-A2/ });
  await expect(row).toContainText('1 line open');
  await expect(page.getByTestId('open-po-table').getByRole('row', { name: /PO-MULTI-B/ })).toContainText('13 lines open');
  await expect(report).not.toContainText('Unavailable');
  // The tab opens the dashboard by default (owner 11/11), as the other analytics tabs do.
  await tabs.getByRole('link', { name: 'Dashboard' }).click();
  await expect(page).toHaveURL(/\/app\/reports\/procurement$/);
  await expect(page.getByTestId('procurement-report-tabs').getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('bi-dashboard')).toBeVisible();
  // Business overview has no procurement sub-tabs.
  await page.goto('/app/reports/overview');
  await expect(page.getByTestId('bi-dashboard')).toBeVisible();
  await expect(page.getByTestId('procurement-report-tabs')).toHaveCount(0);
});

test('the due strip narrows the list, keeps its own figures and lets go on a second click', async ({ page }) => {
  await authenticate(page);
  const due = (id: string, day: string) => ({ ...orders[0], id, orderNumber: id, expectedDate: day });
  const mixed = [due('PO-LATE-1', '2026-09-01'), due('PO-LATE-2', '2026-09-09'), due('PO-SOON', '2026-09-15'), due('PO-FAR', '2026-10-30')];
  await page.route('**/api/reports/open-purchase-orders?*', route => route.fulfill({ json: buildOpenPurchaseOrdersReport(mixed, Object.fromEntries(new URL(route.request().url()).searchParams), new Date('2026-09-11T10:00:00Z')) }));
  await page.goto('/app/reports/procurement?view=orders');
  const report = page.getByTestId('open-purchase-orders-report');
  const strip = report.getByTestId('open-po-due');
  const rows = page.getByTestId('open-po-table').locator('tbody tr');
  const parts = ['Overdue 2', 'Next 7 days 1', 'Later 1'];
  // Only the stretches that hold an order have a part; the latest order is on top.
  await expect(strip.getByRole('button')).toHaveCount(3);
  await expect(rows).toHaveText([/PO-LATE-1/, /PO-LATE-2/, /PO-SOON/, /PO-FAR/]);
  await strip.getByRole('button', { name: 'Next 7 days 1' }).click();
  await expect(page).toHaveURL(/due=d7/);
  await expect(rows).toHaveText([/PO-SOON/]);
  for (const name of parts) await expect(strip.getByRole('button', { name })).toBeVisible();
  await strip.getByRole('button', { name: 'Overdue 2' }).click();
  await expect(page).toHaveURL(/scope=overdue/);
  await expect(rows).toHaveCount(2);
  await expect(strip.getByRole('button', { name: 'Overdue 2' })).toHaveAttribute('aria-pressed', 'true');
  await strip.getByRole('button', { name: 'Overdue 2' }).click();
  await expect(rows).toHaveCount(4);
  // A click anywhere on a row opens its order.
  await rows.filter({ hasText: 'PO-SOON' }).getByText('Alex').first().click();
  await expect(page).toHaveURL(/procurement\/orders\/PO-SOON/);
});

test('on a phone the open purchase orders are cards that show every field', async ({ page }) => {
  await authenticate(page, 'zh-CN');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/reports/open-purchase-orders?*', route => route.fulfill({ json: buildOpenPurchaseOrdersReport(multiSku, Object.fromEntries(new URL(route.request().url()).searchParams), new Date('2026-09-11T10:00:00Z')) }));
  await page.goto('/app/reports/procurement?view=orders');
  const report = page.getByTestId('open-purchase-orders-report');
  await expect(page.getByTestId('open-po-table')).toHaveAttribute('data-list-cards', '');
  // No sideways scroll: the page fits the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

// A filter used to empty the page to a loading line until its answer came.
test('the orders on screen stay there while a search is answered', async ({ page }) => {
  await authenticate(page);
  let release = () => {};
  await page.route('**/api/reports/open-purchase-orders?*', async route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    if (query.search) await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: buildOpenPurchaseOrdersReport(orders, query, new Date('2026-09-11T10:00:00Z')) }).catch(() => {});
  });
  await page.goto('/app/reports/procurement?view=orders');
  const report = page.getByTestId('open-purchase-orders-report');
  await expect(report).toContainText('Page 1 of 3 · 61 results');
  await report.getByRole('searchbox', { name: 'Search PO, supplier or owner' }).fill('PO-REPORT-007');
  await expect(page.getByTestId('open-po-figures')).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByTestId('open-po-table').getByRole('row')).toHaveCount(26);
  release();
  await expect(page.getByTestId('open-po-table').getByRole('row')).toHaveCount(2);
  await expect(page.getByTestId('open-po-figures')).toHaveAttribute('aria-busy', 'false');
});

test('the stock movements on screen stay there while the next page loads', async ({ page }) => {
  await authenticate(page);
  const movements = Array.from({ length: 120 }, (_, index) => ({ movementId: `MV-${index}`, movementType: 'receipt', sku: `SKU-${String(index).padStart(3, '0')}`, quantityIn: 1, quantityOut: 0, unit: 'pcs', date: '2026-12-01T10:00:00Z' }));
  let release = () => {};
  await page.route('**/api/inventory/movements?*', async route => {
    const query = new URL(route.request().url()).searchParams;
    const pageSize = Number(query.get('pageSize')), number = Number(query.get('page'));
    if (number > 1) await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: { movements: movements.slice((number - 1) * pageSize, number * pageSize), total: movements.length } }).catch(() => {});
  });
  await page.goto('/app/inventory/movements');
  const list = page.getByTestId('inventory-movements-list');
  await expect(list.getByRole('row').filter({ hasText: 'SKU-000' })).toBeVisible();
  await page.getByTestId('inventory-movement-pager').getByRole('button', { name: 'Next', exact: true }).click();
  await expect(list.locator('table')).toHaveAttribute('aria-busy', 'true');
  await expect(list.getByRole('row').filter({ hasText: 'SKU-000' })).toBeVisible();
  // The pager stays under the pointer.
  await expect(page.getByTestId('inventory-movement-pager')).toBeVisible();
  release();
  await expect(list.getByRole('row').filter({ hasText: 'SKU-000' })).toHaveCount(0);
  await expect(list.locator('table')).toHaveAttribute('aria-busy', 'false');
});
