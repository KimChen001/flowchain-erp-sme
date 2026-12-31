import { expect, test, type Page } from '@playwright/test';
import { reportMenu } from './report-page';

async function login(page: Page, language = 'en-US') {
  const response = await page.request.post('/api/auth/login', { data: { email: 'manager@example.com', name: 'Ignored', company: 'Ignored' } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route('**/api/me/localization', route => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York', workspaceName: 'FlowChain Operations' } }));
  await page.addInitScript(({ token, user }) => { localStorage.setItem('flowchain:auth-token', token); localStorage.setItem('flowchain:current-user', JSON.stringify(user)); }, session);
}

test('report library and every available builder subject are English', async ({ page }) => {
  await login(page);
  await page.goto('/app/reports/library');
  const library = page.getByTestId('report-library-v2');
  await expect(library.getByRole('heading', { name: 'Report library', exact: true })).toBeVisible();
  // One line per standard report, each a link as a whole. The supplier replies
  // come with the reader's permissions, a moment after the five boards.
  await expect(library.getByTestId('report-library-standard').getByRole('link', { name: /^Supplier replies/ })).toBeVisible();
  await expect(library.getByTestId('report-library-standard').getByRole('link')).toHaveCount(6);
  await expect(library).not.toContainText(/[\u3400-\u9fff]/);
  for (const label of ['My reports', 'Team reports']) {
    await library.getByText(label, { exact: true }).click();
    await expect(library).not.toContainText(/[\u3400-\u9fff]/);
  }
  await library.getByRole('button', { name: 'New report', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New report' });
  for (const subject of ['purchase_orders', 'sales_orders', 'inventory_balances', 'supplier_invoices', 'suppliers']) {
    await dialog.getByLabel('Subject', { exact: true }).selectOption(subject);
    await expect(dialog).not.toContainText(/[\u3400-\u9fff]/);
  }
  await dialog.getByRole('button', { name: 'Create report', exact: true }).click();
  // The field says what is missing, next to it.
  await expect(dialog.getByText('Enter a report name', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Report name', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  // A subject was picked, so leaving asks first, in the same dialog.
  await page.keyboard.press('Escape');
  const question = dialog.getByTestId('dialog-leave-question');
  await expect(question).toContainText('What you entered here will be lost.');
  await expect(question).not.toContainText(/[\u3400-\u9fff]/);
  await question.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test('English create, clone, share and delete preserve report identity', async ({ page }) => {
  await login(page);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/app/reports/library');
  const library = page.getByTestId('report-library-v2');
  await library.getByRole('button', { name: 'New report', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New report' });
  const name = `Purchasing review ${Date.now()}`;
  // A purchase order has a supplier and no customer.
  await expect(dialog.getByRole('checkbox', { name: 'Supplier', exact: true })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Customer', exact: true })).toHaveCount(0);
  await dialog.getByLabel('Report name', { exact: true }).fill(name);
  await dialog.getByRole('checkbox', { name: 'Committed PO amount', exact: true }).check();
  await dialog.getByRole('button', { name: 'Create report', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Report created', { exact: true })).toBeVisible();
  // It opens on My reports, where the new one is.
  const row = (title: string) => library.getByTestId('saved-report-row').filter({ has: page.getByRole('link', { name: title, exact: true }) });
  // What can be done with a report is in its row's menu.
  const choose = async (title: string, action: string) => {
    await row(title).locator('summary').click();
    await page.getByRole('button', { name: action, exact: true }).click();
  };
  await expect(row(name)).toBeVisible();
  await expect(row(name).getByRole('link')).toHaveAttribute('href', /^\/app\/reports\/procurement\?.*savedView=/);
  await choose(name, 'Copy');
  await expect(row(`${name} (Copy)`)).toBeVisible();
  await choose(name, 'Share with the team');
  // Shared, it stays among one's own and says so.
  await expect(row(name)).toContainText('Shared with the team');
  await library.getByText('Team reports', { exact: true }).click();
  await expect(row(name)).toBeVisible();
  await expect(row(`${name} (Copy)`)).toHaveCount(0);
  await expect(library).not.toContainText(/[\u3400-\u9fff]/);
  await choose(name, 'Delete');
  await expect(page.getByTestId('confirm-dialog')).toContainText(`Delete ${name}?`);
  await expect(page.getByTestId('confirm-dialog')).not.toContainText(/[\u3400-\u9fff]/);
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(row(name)).toHaveCount(0);
  await library.getByText('My reports', { exact: true }).click();
  await choose(`${name} (Copy)`, 'Delete');
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(row(`${name} (Copy)`)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('library keeps Chinese available through language settings', async ({ page }) => {
  await login(page, 'zh-CN');
  await page.goto('/app/reports/library');
  await expect(page.getByTestId('report-library-v2').getByRole('heading', { name: '报表库', exact: true })).toBeVisible();
  await page.getByTestId('report-library-v2').getByRole('button', { name: '新建报表' }).click();
  await expect(page.getByRole('dialog', { name: '新建报表' })).toBeVisible();
});

test('failed report-library loads show a localized retry state', async ({ page }) => {
  await login(page);
  await page.route('**/api/report-views', route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }));
  await page.goto('/app/reports/library');
  await expect(page.getByRole('alert')).toContainText('Could not load the report library');
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
});

test('the overdue purchase orders line opens the overdue scope of the open purchase orders report', async ({ page }) => {
  await login(page);
  await page.goto('/app/reports/library');
  const library = page.getByTestId('report-library-v2');
  await expect(library.getByRole('link', { name: 'Supplier overview' })).toBeVisible();
  await expect(library).not.toContainText(/Supplier performance|Open invoices/);
  await library.getByRole('link', { name: 'Overdue purchase orders' }).click();
  await expect(page).toHaveURL(/\/app\/reports\/procurement\?scope=overdue/);
  const report = page.getByTestId('open-purchase-orders-report');
  await expect(report.getByRole('button', { name: /^Overdue \d+$/ })).toHaveAttribute('aria-pressed', 'true');
  await reportMenu(page, 'Metric definitions');
  await expect(report).toContainText('Drafts, orders pending approval, and rejected, cancelled or fully received orders are excluded.');
  await expect(report).not.toContainText('Drafts awaiting completion are included');
});

// The supplier replies leave as a workbook, from the library and not from the
// settings; the dialog has its own address and asks only for the days.
test('supplier replies are exported from the library by those who may', async ({ page }) => {
  await login(page);
  let allowed = true;
  await page.route('**/api/authorization/context', async route => {
    const response = await route.fetch(); const context = await response.json();
    const own = (context.effectivePermissions || []).filter((code: string) => code !== 'settings.export.read' && code !== 'procurement.purchase_order.read');
    await route.fulfill({ json: { ...context, effectivePermissions: allowed ? [...own, 'settings.export.read', 'procurement.purchase_order.read'] : own } });
  });
  let asked = '';
  await page.route('**/api/admin/supplier-reply-export**', route => { asked = new URL(route.request().url()).search; return route.fulfill({ status: 400, json: { code: 'SUPPLIER_REPLY_EXPORT_WINDOW_TOO_LONG', message: 'x' } }); });
  await page.goto('/app/reports/library');
  await page.getByTestId('report-library-standard').getByRole('link', { name: /^Supplier replies/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Export supplier replies' });
  await expect(dialog).not.toContainText(/[\u3400-\u9fff]/);
  await dialog.getByLabel('From', { exact: true }).fill('2025-01-01');
  await dialog.getByLabel('To', { exact: true }).fill('2026-06-30');
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('Choose a window of at most a year.');
  expect(asked).toContain('from=2025-01-01'); expect(asked).toContain('to=2026-06-30');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/app\/reports\/library$/);

  // Without the permissions there is no line, and the address opens nothing.
  allowed = false;
  await page.goto('/app/reports/library?export=supplier-replies');
  await expect(page.getByTestId('report-library-standard').getByRole('link')).toHaveCount(5);
  await expect(dialog).toHaveCount(0);
});
