import { expect, test, type Page } from '@playwright/test';

// The item form follows the form standard: what an item needs comes first,
// Save sits at the end, and a refusal is said under the field it is about.
const SHOTS = process.env.FLOWCHAIN_SHOTS || '';
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const [tag, width] of [['c', 1366], ['a', 728], ['b', 390]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${tag}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
}

async function login(page: Page, language = 'en-US') {
  const response = await page.request.post('/api/auth/login', { data: { email: 'manager@example.com', name: 'Ignored', company: 'Ignored' } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York', baseCurrency: 'USD' } }));
  await page.addInitScript(({ token, user }) => { localStorage.setItem('flowchain:auth-token', token); localStorage.setItem('flowchain:current-user', JSON.stringify(user)); }, session);
  return { Authorization: `Bearer ${session.token}` };
}

test('a new item is refused field by field, then saved, opened and edited', async ({ page }) => {
  const headers = await login(page);
  const sku = `FORM-${Date.now()}`;
  await page.goto('/app/master-data/items');
  await page.getByRole('button', { name: 'New item', exact: true }).click();
  const form = page.getByTestId('item-form');
  await expect(form.getByRole('heading', { name: 'New item' })).toBeVisible();
  await expect(form).not.toContainText(/[㐀-鿿]/);
  await expect(form.getByTestId('form-required-note')).toBeVisible();
  // The rest waits folded.
  await expect(form.getByLabel('Barcode', { exact: true })).toHaveCount(0);
  await shot(page, 'en-new');

  // Saved empty: each missing field says so, and focus goes to the first.
  await form.getByTestId('item-save').click();
  await expect(form.getByText('Enter a SKU.', { exact: true })).toBeVisible();
  await expect(form.getByText('Enter an item name.', { exact: true })).toBeVisible();
  await expect(form.getByText('Enter a unit, such as pcs.', { exact: true })).toBeVisible();
  await expect(form.getByTestId('item-form-errors')).toHaveText('Check the highlighted fields.');
  await expect(form.getByTestId('item-field-sku')).toBeFocused();
  await shot(page, 'en-refused');

  // Typing clears that field's message; the level must be above the point.
  await form.getByTestId('item-field-sku').fill(sku);
  await expect(form.getByText('Enter a SKU.', { exact: true })).toHaveCount(0);
  await form.getByTestId('item-field-itemName').fill('Brass valve');
  await form.getByTestId('item-field-baseUnit').fill('pcs');
  await form.getByTestId('item-field-reorderPoint').fill('20');
  await form.getByTestId('item-field-orderUpToLevel').fill('10');
  await form.getByTestId('item-field-purchaseLeadTimeDays').fill('2.5');
  await form.getByTestId('item-save').click();
  await expect(form.getByText('This must be above the reorder point.', { exact: true })).toBeVisible();
  await expect(form.getByText('Enter a whole number, zero or greater.', { exact: true })).toBeVisible();
  await form.getByTestId('item-field-orderUpToLevel').fill('60');
  await form.getByTestId('item-field-purchaseLeadTimeDays').fill('7');
  await form.getByTestId('item-form-more').click();
  await form.getByTestId('item-field-barcode').fill('0123456789');
  await form.getByTestId('item-save').click();

  await expect(page.getByTestId('item-detail-title')).toHaveText('Brass valve');
  await expect(page.getByTestId('item-detail-sku')).toHaveText(sku);
  await expect(form).toHaveCount(0);
  const stored = async () => (await (await page.request.get('/api/master-data/items?managed=true', { headers })).json()).items.find((item: { sku: string }) => item.sku === sku);
  expect(await stored()).toMatchObject({ itemName: 'Brass valve', reorderPoint: 20, orderUpToLevel: 60, purchaseLeadTimeDays: 7, barcode: '0123456789', purchasable: true, inventoryItem: true });

  // The same SKU again is refused under the SKU.
  await page.goto('/app/master-data/items');
  await page.getByRole('button', { name: 'New item', exact: true }).click();
  await form.getByTestId('item-field-sku').fill(sku);
  await form.getByTestId('item-field-itemName').fill('Another valve');
  await form.getByTestId('item-field-baseUnit').fill('pcs');
  await form.getByTestId('item-save').click();
  await expect(form.getByText('This SKU is already in use.', { exact: true })).toBeVisible();
  // What was typed is not dropped without a word: Cancel and a link ask
  // (Back: customer-form.spec.ts, whose form has an address).
  const leaving = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(leaving).toContainText('What you entered here will be lost.');
  await leaving.getByRole('button', { name: 'Keep editing' }).click();
  await expect(form.getByTestId('item-field-itemName')).toHaveValue('Another valve');
  await page.getByRole('navigation').getByRole('button', { name: 'Reports' }).first().click();
  await expect(leaving).toBeVisible();
  await leaving.getByRole('button', { name: 'Keep editing' }).click();
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await leaving.getByRole('button', { name: 'Discard changes' }).click();
  await expect(form).toHaveCount(0);
  await expect(leaving).toHaveCount(0);
  // An untouched form closes at once.
  await page.getByRole('button', { name: 'New item', exact: true }).click();
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(form).toHaveCount(0);

  // Editing: the SKU is locked, and what the item already has is unfolded.
  await page.goto(`/app/master-data/items/${sku}`);
  await page.getByRole('button', { name: 'Edit item', exact: true }).click();
  await expect(form.getByRole('heading', { name: `Edit item ${sku}` })).toBeVisible();
  await expect(form.getByTestId('item-field-sku')).toBeDisabled();
  await expect(form.getByTestId('item-field-barcode')).toHaveValue('0123456789');
  await shot(page, 'en-edit');
  await form.getByTestId('item-field-reorderPoint').fill('');
  await form.getByTestId('item-save').click();
  await expect(form).toHaveCount(0);
  await expect.poll(async () => (await stored()).recorded.reorderPoint).toBeNull();
  expect((await stored()).orderUpToLevel).toBe(60);
});

test('the item form reads in Chinese and says what is missing in Chinese', async ({ page }) => {
  await login(page, 'zh-CN');
  await page.goto('/app/master-data/items');
  await page.getByRole('button', { name: '新建物料', exact: true }).click();
  const form = page.getByTestId('item-form');
  await expect(form.getByRole('heading', { name: '基本信息' })).toBeVisible();
  await expect(form.getByRole('heading', { name: '库存与补货' })).toBeVisible();
  await form.getByTestId('item-form-more').click();
  await expect(form.getByTestId('item-field-comments')).toBeVisible();
  await form.getByTestId('item-save').click();
  await expect(form.getByText('请填写 SKU。', { exact: true })).toBeVisible();
  await expect(form.getByTestId('item-form-errors')).toHaveText('请检查标出的字段。');
  await shot(page, 'zh-refused');
});
