import { expect, test, type Page } from '@playwright/test';

async function login(page: Page, language = 'en-US', role = 'manager') {
  const response = await page.request.post('/api/auth/login', { data: { email: `${role}@example.com`, name: 'Ignored', company: 'Ignored' } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route('**/api/me/localization', route => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York' } }));
  await page.addInitScript(({ token, user }) => { localStorage.setItem('flowchain:auth-token', token); localStorage.setItem('flowchain:current-user', JSON.stringify(user)); }, session);
  return { Authorization: `Bearer ${session.token}` };
}

test('supplier create and edit persist, preserve currency, and reject duplicates and stale changes', async ({ page }) => {
  const headers = await login(page);
  await page.goto('/app/master-data/suppliers');
  await page.getByRole('button', { name: 'New supplier', exact: true }).click();
  const form = page.getByTestId('supplier-form');
  await expect(form).not.toContainText(/[\u3400-\u9fff]/);
  // Workspace currency is CNY even though the interface is English.
  await expect(form.getByLabel('Default currency', { exact: true })).toHaveValue('CNY');
  // No payment term is assumed: the empty choice reads "Not recorded".
  const terms = form.getByLabel('Payment terms', { exact: true });
  await expect(terms).toHaveValue('');
  await expect(terms.locator('option:checked')).toHaveText('Not recorded');
  await form.getByRole('button', { name: 'Save supplier' }).click();
  await expect(form.getByText('Enter a supplier code.', { exact: true })).toBeVisible();
  const code = `UAT-${Date.now()}`;
  await form.getByLabel('Supplier code', { exact: true }).fill(code);
  await form.getByLabel('Supplier name', { exact: true }).fill('Boston Components');
  await form.getByLabel('Email', { exact: true }).fill('invalid');
  await form.getByRole('button', { name: 'Save supplier' }).click();
  await expect(form.getByText('Enter a valid email address.', { exact: true })).toBeVisible();
  await form.getByLabel('Email', { exact: true }).fill('contact@example.com');
  await form.getByLabel('Default currency', { exact: true }).selectOption('USD');
  await form.getByLabel('Categories', { exact: true }).fill('Electronics, Components');
  await form.locator('summary').filter({ hasText: 'Tax and bank details' }).click();
  await expect(form).not.toContainText(/[\u3400-\u9fff]/);
  await form.getByLabel('Business registration ID', { exact: true }).fill('DEMO-REG-1');
  const created = page.waitForResponse(response => response.url().endsWith('/api/master-data/suppliers') && response.request().method() === 'POST');
  await form.getByRole('button', { name: 'Save supplier' }).click();
  const result = await created; expect(result.status()).toBe(201);
  const { supplier } = await result.json();
  await expect(form).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(form.getByLabel('Supplier name', { exact: true })).toHaveValue('Boston Components');
  await expect(form.getByLabel('Default currency', { exact: true })).toHaveValue('USD');
  await form.getByLabel('Short name', { exact: true }).fill('Boston');
  await form.getByLabel('Categories', { exact: true }).fill('');
  await form.getByRole('button', { name: 'Save supplier' }).click();
  await expect(form).toHaveCount(0);
  const persisted = await page.request.get(`/api/master-data/suppliers/${supplier.id}`, { headers });
  expect((await persisted.json()).supplier).toMatchObject({ shortName: 'Boston', defaultCurrency: 'USD', paymentTermsId: null, creditCode: 'DEMO-REG-1', categories: [], version: 2 });
  const duplicate = await page.request.post('/api/master-data/suppliers', { headers, data: { supplierCode: code, supplierName: 'Duplicate', defaultCurrency: 'USD' } });
  expect(duplicate.status()).toBe(409);
  const stale = await page.request.patch(`/api/master-data/suppliers/${supplier.id}`, { headers, data: { supplierName: 'Stale', expectedVersion: 1 } });
  expect(stale.status()).toBe(409);
});

test('Chinese supplier form and cancel stay available', async ({ page }) => {
  await login(page, 'zh-CN');
  await page.goto('/app/master-data/suppliers');
  await page.getByRole('button', { name: '新增供应商', exact: true }).click();
  await expect(page.getByTestId('supplier-form').getByRole('heading', { name: '基本信息' })).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByTestId('supplier-form')).toHaveCount(0);
});

test('managers are offered item and customer create controls', async ({ page }) => {
  await login(page);
  await page.goto('/app/master-data/items');
  await expect(page.getByRole('button', { name: 'New item', exact: true })).toBeVisible();
  await page.goto('/app/master-data/customers');
  await expect(page.getByTestId('customer-new')).toBeVisible();
});

test('read-only users cannot create suppliers', async ({ page }) => {
  const headers = await login(page, 'en-US', 'viewer');
  const response = await page.request.post('/api/master-data/suppliers', { headers, data: { supplierCode: 'DENIED', supplierName: 'Denied' } });
  expect(response.status()).toBe(403);
  const denied = await response.json();
  expect(denied).toMatchObject({ code: 'PERMISSION_DENIED', permission: 'master_data.supplier.manage' });
  expect(denied.message).not.toMatch(/[㐀-鿿]/);
  // The page reads the viewer's effective permissions and offers no create or
  // edit control.
  await page.goto('/app/master-data/suppliers');
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'New supplier', exact: true })).toHaveCount(0);
  await expect(page.getByTestId(/^supplier-row-more-/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await page.goto('/app/master-data/items');
  await expect(page.getByPlaceholder('Search by SKU or item name')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'New item', exact: true })).toHaveCount(0);
  await page.goto('/app/master-data/customers');
  await expect(page.getByPlaceholder('Code, name, contact or phone')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('customer-new')).toHaveCount(0);
});

test('supplier search and category filters narrow the list as they change', async ({ page }) => {
  const headers = await login(page);
  const stamp = Date.now();
  const valves = `Harbor Valves ${stamp}`;
  const cartons = `Summit Cartons ${stamp}`;
  for (const [code, name, categories] of [[`FLT-A-${stamp}`, valves, ['Valves']], [`FLT-B-${stamp}`, cartons, ['Packaging', 'Labels']]] as const) {
    const created = await page.request.post('/api/master-data/suppliers', { headers, data: { supplierCode: code, supplierName: name, defaultCurrency: 'USD', categories } });
    expect(created.status()).toBe(201);
  }
  await page.goto('/app/master-data/suppliers');
  const row = (name: string) => page.getByRole('row').filter({ hasText: name });
  await expect(row(valves)).toHaveCount(1);
  // Changing a supplier sits in its row's menu.
  await page.getByTestId(`supplier-row-more-FLT-A-${stamp}`).locator('summary').click();
  await expect(page.getByRole('button', { name: 'Set inactive', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByTestId('supplier-form').getByLabel('Supplier name', { exact: true })).toHaveValue(valves);
  await page.goto('/app/master-data/suppliers');
  const search = page.getByLabel('Search suppliers', { exact: true });
  await expect(search).toHaveAttribute('placeholder', 'Code or name');
  // Name, ignoring case, then code, without pressing Refresh.
  await search.fill(`harbor valves ${stamp}`);
  await expect(row(cartons)).toHaveCount(0);
  await expect(row(valves)).toHaveCount(1);
  await search.fill(`flt-b-${stamp}`);
  await expect(row(valves)).toHaveCount(0);
  await expect(row(cartons)).toHaveCount(1);
  // A supplier's second category matches too, and the other categories stay on offer.
  await search.fill(String(stamp));
  const category = page.getByLabel('Filter by category', { exact: true });
  await category.selectOption('Labels');
  await expect(row(valves)).toHaveCount(0);
  await expect(row(cartons)).toHaveCount(1);
  await expect(category.locator('option', { hasText: 'Valves' })).toHaveCount(1);
  await category.selectOption('Valves');
  await expect(row(cartons)).toHaveCount(0);
  await expect(row(valves)).toHaveCount(1);
  await search.fill(`no-such-supplier-${stamp}`);
  await expect(page.getByText('No suppliers match these filters', { exact: true })).toBeVisible();
});

// Owner, 2026-12-26: no button that has nothing to do, no list cut off at the side.
test('Reset shows only while a filter narrows the list, and the item and supplier lists fit a narrow window', async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 750, height: 900 });
  for (const [path, label] of [['items', 'Search items'], ['suppliers', 'Search suppliers']] as const) {
    await page.goto(`/app/master-data/${path}`);
    const search = page.getByLabel(label, { exact: true });
    await expect(search).toBeVisible();
    await expect(page.locator('main tbody tr').first()).toBeVisible();
    const reset = page.getByRole('button', { name: 'Reset', exact: true });
    await expect(reset).toHaveCount(0);
    const row = page.locator('.fc-list-search');
    const before = await row.boundingBox();
    await search.fill('no such record');
    await expect(reset).toBeVisible();
    // Its place was kept, so the list did not move under the reader.
    expect((await row.boundingBox())!.height).toBeCloseTo(before!.height, 1);
    // From the keyboard the reader lands back in the search.
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(reset).toHaveCount(0);
    expect(await page.locator('main table').first().evaluate((table) => table.scrollWidth - (table.parentElement as HTMLElement).clientWidth)).toBeLessThanOrEqual(1);
  }
  // A filter that came with the link can be reset too.
  await page.goto('/app/master-data/items?status=inactive');
  await expect(page.getByRole('button', { name: 'Reset', exact: true })).toBeVisible();
});
