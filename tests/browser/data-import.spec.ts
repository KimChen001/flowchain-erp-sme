import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// The CSV import page: template download, a file with a bad row, the fix,
// the import, and the Chinese labels. Runs in the settings browser harness
// (scripts/run-settings-playwright.mjs), which enables FLOWCHAIN_ENABLE_DATA_IMPORT.

async function login(page: Page, language = 'en-US', role = 'manager') {
  const response = await page.request.post('/api/auth/login', { data: { email: `${role}@example.com`, name: 'Ignored', company: 'Ignored' } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.route('**/api/me/localization', route => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York' } }));
  await page.addInitScript(({ token, user }) => { localStorage.setItem('flowchain:auth-token', token); localStorage.setItem('flowchain:current-user', JSON.stringify(user)); }, session);
  return { Authorization: `Bearer ${session.token}` };
}

const csvFile = (name: string, lines: string[]) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(`﻿${lines.join('\r\n')}\r\n`, 'utf8') });

test('items: download the template, see a bad row, fix the file and import it', async ({ page }) => {
  const headers = await login(page);
  await page.goto('/app/master-data/items');
  await page.getByTestId('data-import-link-items').click();
  await expect(page).toHaveURL(/\/app\/master-data\/import\?type=items$/);
  const importPage = page.getByTestId('data-import-page');
  await expect(page.getByTestId('data-import-type')).toHaveValue('items');
  await expect(importPage).not.toContainText(/[㐀-鿿]/);

  const downloading = page.waitForEvent('download');
  await page.getByTestId('data-import-template').click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('flowchain-items-template.csv');
  const template = readFileSync(await download.path() as string, 'utf8');
  expect(template.startsWith('﻿SKU,Item name,Category,Specification,Unit,')).toBeTruthy();

  const stamp = Date.now();
  await page.getByTestId('data-import-file').setInputFiles(csvFile('items.csv', ['SKU,Item name,Unit,Safety stock', `UI-${stamp}-1,Browser valve,EA,5`, `UI-${stamp}-2,Browser pump,,"1,000"`]));
  await expect(page.getByTestId('data-import-counts')).toHaveText('2 rows: 1 to create, 1 with errors');
  const badRow = page.getByTestId('data-import-row-3');
  await expect(badRow).toContainText('Error');
  await expect(badRow).toContainText('Safety stock: Write the number with digits and a decimal point only');
  await expect(badRow).toContainText('Unit: Enter a unit.');
  // The reason is on screen in a phone's width, not past the edge of the table.
  await page.setViewportSize({ width: 390, height: 844 });
  const reason = await badRow.getByText('Unit: Enter a unit.').boundingBox();
  expect(reason!.x + reason!.width).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 720 });
  // What is wrong is at the top, whatever its row in the file.
  await expect(page.getByTestId('data-import-preview-table').locator('tbody tr').first()).toHaveAttribute('data-testid', 'data-import-row-3');
  await expect(page.getByTestId('data-import-row-2')).toContainText('Browser valve');
  await page.getByTestId('data-import-errors-only').check();
  await expect(page.getByTestId('data-import-row-2')).toHaveCount(0);
  await expect(page.getByTestId('data-import-commit')).toHaveText(/Import 1 row$/);

  // Fixed in the file and uploaded again: nothing was written meanwhile.
  expect((await (await page.request.get('/api/master-data/items', { headers })).json()).items.some((item: { sku: string }) => item.sku === `UI-${stamp}-1`)).toBe(false);
  await page.getByTestId('data-import-file').setInputFiles(csvFile('items-fixed.csv', ['SKU,Item name,Unit,Safety stock', `UI-${stamp}-1,Browser valve,EA,5`, `UI-${stamp}-2,Browser pump,EA,1000`]));
  await expect(page.getByTestId('data-import-counts')).toHaveText('2 rows: 2 to create');
  await page.getByTestId('data-import-commit').click();
  await expect(page.getByTestId('data-import-result-counts')).toHaveText('2 rows: 2 created');
  await expect(page.getByTestId('data-import-result-2')).toContainText('Created');
  const items = (await (await page.request.get('/api/master-data/items', { headers })).json()).items as Array<{ sku: string; safetyStock: number }>;
  expect(items.find(item => item.sku === `UI-${stamp}-2`)?.safetyStock).toBe(1000);

  const resultsDownload = page.waitForEvent('download');
  await page.getByTestId('data-import-download-results').click();
  expect((await resultsDownload).suggestedFilename()).toBe('flowchain-items-import-results.csv');

  // The same file again: every row already exists and is skipped.
  await page.getByTestId('data-import-file').setInputFiles(csvFile('items-fixed.csv', ['SKU,Item name,Unit,Safety stock', `UI-${stamp}-1,Renamed,EA,5`]));
  await expect(page.getByTestId('data-import-row-2')).toContainText('Skipped — already exists');
  // Nothing new in the file, so there is nothing to import.
  await expect(page.getByTestId('data-import-commit')).toHaveCount(0);
});

test('the import page and its results read in Chinese', async ({ page }) => {
  await login(page, 'zh-CN');
  await page.goto('/app/master-data/import?type=customers');
  const importPage = page.getByTestId('data-import-page');
  await expect(importPage).toContainText('把 CSV 或 XLSX 文件拖到这里');
  await expect(page.getByTestId('data-import-type')).toHaveValue('customers');
  await expect(page.getByTestId('data-import-template')).toHaveText('下载模板');
  const code = `CUST-UI-${Date.now()}`;
  await page.getByTestId('data-import-file').setInputFiles(csvFile('customers.csv', ['客户编号,客户名称,币种,邮箱', `${code},浏览器客户,,bad-email`]));
  await expect(page.getByTestId('data-import-row-2')).toContainText('邮箱: 请填写有效邮箱。');
  await page.getByTestId('data-import-file').setInputFiles(csvFile('customers.csv', ['客户编号,客户名称,币种', `${code},浏览器客户,`]));
  const row = page.getByTestId('data-import-row-2');
  await expect(row).toContainText('新建');
  // An empty customer currency stays empty: it is never guessed.
  await expect(row).toContainText('未记录');
  await page.getByTestId('data-import-commit').click();
  await expect(page.getByTestId('data-import-result-2')).toContainText('已创建');
  await page.getByTestId('data-import-file').setInputFiles(csvFile('customers.csv', ['客户编号,客户名称', `${code},浏览器客户`]));
  await expect(page.getByTestId('data-import-row-2')).toContainText('已存在，跳过');
  await page.getByTestId('data-import-type').selectOption({ label: '期初库存' });
  await expect(page.getByTestId('data-import-note')).toHaveText('期初库存将生成调整草稿，需由人工在库存中审核并过账。');
});

test('a dropped file is checked at once, and one that is not UTF-8 asks for its encoding', async ({ page }) => {
  await login(page);
  await page.goto('/app/master-data/import?type=items');
  const drop = (name: string, bytes: number[]) => page.evaluateHandle(({ name, bytes }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'text/csv' }));
    return transfer;
  }, { name, bytes });
  const stamp = Date.now();
  // The whole window takes the file, not only the marked area.
  const dataTransfer = await drop('dropped.csv', [...Buffer.from(`SKU,Item name,Unit\r\nDROP-${stamp},Dropped valve,EA\r\n`)]);
  await page.dispatchEvent('body', 'dragover', { dataTransfer });
  await expect(page.getByTestId('data-import-drop')).toHaveClass(/border-blue-500/);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
  await expect(page.getByTestId('data-import-counts')).toHaveText('1 row: 1 to create');
  await expect(page.getByTestId('data-import-file-name')).toHaveText('dropped.csv');
  await expect(page.getByTestId('data-import-drop')).not.toHaveClass(/border-blue-500/);
  await expect(page.getByTestId('data-import-encoding')).toHaveCount(0);

  // "阀门" as Chinese Excel on Windows saves it.
  const chinese = await drop('gb.csv', [...Buffer.from(`SKU,Item name,Unit\r\nGB-${stamp},`), 0xb7, 0xa7, 0xc3, 0xc5, ...Buffer.from(',EA\r\n')]);
  await page.dispatchEvent('body', 'drop', { dataTransfer: chinese });
  await expect(page.getByTestId('data-import-error')).toContainText('choose GB18030');
  await page.getByTestId('data-import-encoding').selectOption('gb18030');
  await expect(page.getByTestId('data-import-counts')).toHaveText('1 row: 1 to create');
  await expect(page.getByTestId('data-import-error')).toHaveCount(0);

  // Another kind of record starts without a file.
  await page.getByTestId('data-import-type').selectOption('suppliers');
  await expect(page.getByTestId('data-import-preview')).toHaveCount(0);
  await expect(page.getByTestId('data-import-file-name')).toHaveCount(0);
});
