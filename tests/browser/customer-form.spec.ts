import { expect, test, type Page } from '@playwright/test';

// The customer form follows the form standard, opens in place of the list and
// from the customer's own page, and says a refusal under its field.
async function login(page: Page, language = 'en-US') {
  const response = await page.request.post('/api/auth/login', { data: { email: 'manager@example.com', name: 'Ignored', company: 'Ignored' } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York', baseCurrency: 'USD' } }));
  await page.addInitScript(({ token, user }) => { localStorage.setItem('flowchain:auth-token', token); localStorage.setItem('flowchain:current-user', JSON.stringify(user)); }, session);
  return { Authorization: `Bearer ${session.token}` };
}

test('a customer is refused field by field, saved, and edited from its own page', async ({ page }) => {
  const headers = await login(page);
  const code = `CF-${Date.now()}`;
  await page.goto('/app/master-data/customers');
  await page.getByTestId('customer-new').click();
  const form = page.getByTestId('customer-form');
  await expect(form.getByRole('heading', { name: 'New customer' })).toBeVisible();
  await expect(form).not.toContainText(/[㐀-鿿]/);
  await expect(page.getByTestId('customer-new')).toHaveCount(0);
  await form.getByTestId('customer-field-email').fill('not an email');
  await form.getByTestId('customer-save').click();
  await expect(form.getByText('Enter a customer code.', { exact: true })).toBeVisible();
  await expect(form.getByText('Enter a customer name.', { exact: true })).toBeVisible();
  await expect(form.getByText('Enter a valid email address.', { exact: true })).toBeVisible();
  await expect(form.getByTestId('customer-field-code')).toBeFocused();
  await form.getByTestId('customer-field-code').fill(code);
  await form.getByTestId('customer-field-name').fill(`Harbor Retail ${code}`);
  await form.getByTestId('customer-field-email').fill('orders@example.com');
  await form.getByTestId('customer-save').click();
  await expect(form).toHaveCount(0);
  await expect(page).toHaveURL(/\/app\/master-data\/customers$/);

  // Its own page offers Edit, and the form comes back to it.
  await page.goto(`/app/master-data/customers/${code}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Harbor Retail ${code}`);
  const edit = page.getByTestId('customer-edit');
  if (await page.getByTestId('customer-more').count()) await page.getByTestId('customer-more').locator('summary').click();
  await edit.click();
  await expect(form.getByRole('heading', { name: `Edit customer ${code}` })).toBeVisible();
  await expect(form.getByTestId('customer-field-code')).toBeDisabled();
  await form.getByTestId('customer-field-country').fill('United Kingdom');
  await form.getByTestId('customer-field-creditStatus').selectOption('restricted');
  await form.getByTestId('customer-save').click();
  await expect(page).toHaveURL(new RegExp(`/app/master-data/customers/${code}$`));
  await expect(page.getByTestId('business-entity-detail')).toContainText('United Kingdom');
  const stored = (await (await page.request.get(`/api/master-data/customers/${code}`, { headers })).json()).customer;
  expect(stored).toMatchObject({ code, country: 'United Kingdom', creditStatus: 'restricted', email: 'orders@example.com' });

  // From the list's row menu; the browser's Back closes the form.
  await page.goto('/app/master-data/customers');
  await page.getByTestId(`customer-row-more-${code}`).locator('summary').click();
  await page.getByTestId(`customer-edit-${code}`).click();
  await expect(form.getByTestId('customer-field-country')).toHaveValue('United Kingdom');
  await page.goBack();
  await expect(form).toHaveCount(0);
  await expect(page.getByTestId('customer-new')).toBeVisible();
});

test('Back asks before it drops what was typed, and lets go of a form that is saved', async ({ page }) => {
  await login(page);
  await page.goto('/app/master-data/customers');
  await page.getByTestId('customer-new').click();
  const form = page.getByTestId('customer-form');
  const name = form.getByTestId('customer-field-name');
  await name.fill('Harbor Cafe');
  await page.goBack();
  const leaving = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  await expect(leaving.getByRole('button', { name: 'Keep editing' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(leaving).toHaveCount(0);
  await expect(name).toHaveValue('Harbor Cafe');
  await expect(page).toHaveURL(/\?new=1$/);
  await page.goBack();
  await leaving.getByRole('button', { name: 'Discard changes' }).click();
  await expect(form).toHaveCount(0);
  await expect(page).toHaveURL(/\/app\/master-data\/customers$/);
  // Saved: nothing is asked on the way to the customer.
  await page.getByTestId('customer-new').click();
  await form.getByTestId('customer-field-code').fill(`HC-${Date.now()}`);
  await name.fill('Harbor Cafe');
  await form.getByTestId('customer-save').click();
  await expect(form).toHaveCount(0);
  await expect(leaving).toHaveCount(0);
});

test('a customer code in use is refused in Chinese under the code', async ({ page }) => {
  const headers = await login(page, 'zh-CN');
  const code = `CD-${Date.now()}`;
  expect((await page.request.post('/api/master-data/customers', { headers, data: { code, name: 'First' } })).status()).toBe(201);
  await page.goto('/app/master-data/customers?new=1');
  const form = page.getByTestId('customer-form');
  await form.getByTestId('customer-field-code').fill(code);
  await form.getByTestId('customer-field-name').fill('第二家');
  await form.getByTestId('customer-save').click();
  await expect(form.getByText('这个客户编号已被使用。', { exact: true })).toBeVisible();
  await expect(form).not.toContainText('already in use');
  await form.getByRole('button', { name: '取消', exact: true }).click();
  const leaving = page.getByRole('alertdialog', { name: '不保存就离开？' });
  await expect(leaving).toContainText('这里填写的内容将会丢失。');
  await leaving.getByRole('button', { name: '放弃修改' }).click();
  await expect(form).toHaveCount(0);
});
