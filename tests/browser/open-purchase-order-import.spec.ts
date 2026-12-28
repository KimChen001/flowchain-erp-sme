import { expect, test, type Page } from '@playwright/test'

// Orders already out with suppliers come in from a file: the list's import
// link, the check, the new number next to the earlier one, the order, and the
// receipt of what had arrived, which moved no stock. Finished orders come in
// the same way, and their file is taken out again as a whole. Runs against the
// PostgreSQL API started by scripts/browser-receiving-api.mjs.
const shots = process.env.FLOWCHAIN_SHOTS
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) }
const HEADER = 'PO number,Supplier code,Order date,SKU,Ordered quantity,Unit price,Promised date,Received quantity,Received date'
const file = (...lines: string[]) => ({ name: 'open-orders.csv', mimeType: 'text/csv', buffer: Buffer.from([HEADER, ...lines].join('\r\n'), 'utf8') })
const historyFile = (name: string, lines: string[], header = HEADER) => ({ name, mimeType: 'text/csv', buffer: Buffer.from([header, ...lines].join('\r\n'), 'utf8') })
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)

async function login(page: Page, language = 'en-US') {
  const response = await page.request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(response.ok()).toBeTruthy()
  const session = await response.json()
  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York' } }))
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
}

test('open orders are imported, renumbered, and their earlier receipt moved no stock', async ({ page }) => {
  await login(page)
  await page.goto('/app/procurement/orders')
  await page.getByTestId('data-import-link-open-purchase-orders').click()
  await expect(page).toHaveURL(/\/app\/master-data\/import\?type=open-purchase-orders$/)
  const importPage = page.getByTestId('data-import-page')
  await expect(page.getByTestId('data-import-open-orders-note')).toBeVisible()
  await expect(importPage).not.toContainText(/[㐀-鿿]/)

  // One bad line holds its whole order; the other order is not held.
  await page.getByTestId('data-import-file').setInputFiles(file(
    'OLD-77,SUP-BROWSER,2026-11-03,BROWSER-IMPORT-SKU,10,4.25,2027-01-15,4,2026-12-01',
    'OLD-78,SUP-BROWSER,2026-10-20,BROWSER-IMPORT-SKU,5,4.10,,,',
    'OLD-78,SUP-BROWSER,2026-10-20,NO-SUCH-SKU,5,1,,,',
  ))
  await page.getByTestId('data-import-check').click()
  await expect(page.getByTestId('data-import-counts')).toHaveText('3 rows: 1 to create, 0 already exist, 2 with errors')
  await expect(page.getByTestId('data-import-row-3')).toContainText('Another line of this PO has a problem')
  await shot(page, '1-check-en')

  await page.getByTestId('data-import-file').setInputFiles(file(
    'OLD-77,SUP-BROWSER,2026-11-03,BROWSER-IMPORT-SKU,10,4.25,2027-01-15,4,2026-12-01',
    'OLD-78,SUP-BROWSER,2026-10-20,BROWSER-IMPORT-SKU,5,4.10,,,',
  ))
  await page.getByTestId('data-import-check').click()
  await page.getByTestId('data-import-commit').click()
  await expect(page.getByTestId('data-import-result-counts')).toHaveText('2 rows: 2 created, 0 already existed, 0 not imported')
  const orders = page.getByTestId('data-import-orders')
  await expect(orders).toContainText('OLD-77')
  await expect(orders).toContainText('PO-202611-')
  await expect(orders).toContainText('PO-202610-')
  await shot(page, '2-results-en')

  await orders.getByRole('link', { name: /^PO-202611-/ }).click()
  const heading = page.getByRole('heading', { name: /^PO-202611-/ })
  await expect(heading).toBeVisible()
  await expect(page.getByText('Earlier number')).toBeVisible()
  await expect(page.getByText('OLD-77').first()).toBeVisible()
  // No made-up warehouse, no issue date, and no invoice asked for goods that
  // came in before the import.
  await expect(page.getByText('MAIN', { exact: true })).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/[㐀-鿿]/)
  await expect(page.getByText('Issue date not recorded', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Missing invoice', { exact: true })).toHaveCount(0)
  await shot(page, '3-order-en')
  const orderUrl = page.url()

  // The list finds the order by its earlier number.
  await page.goto('/app/procurement/orders')
  await page.getByRole('textbox', { name: 'PO number' }).fill('OLD-77')
  await expect(page.getByRole('row').filter({ hasText: /PO-202611-/ })).toHaveCount(1)
  // One box also takes part of the item's or the supplier's name, and the
  // expected day is behind one button.
  const imported = page.getByTestId('po-list-table').locator('tbody tr')
  await page.getByRole('textbox', { name: 'PO number' }).fill('old-77 browser-imp')
  await expect(imported).toHaveCount(1)
  const arrival = page.getByTestId('po-list-eta')
  await arrival.locator('summary').click()
  await arrival.getByLabel('From').fill('2027-01-16')
  await expect(page.getByTestId('list-count')).toContainText('0 of ')
  await arrival.getByLabel('From').fill('2027-01-15')
  await arrival.getByLabel('To', { exact: true }).fill('2027-01-15')
  await expect(imported).toContainText(['PO-202611-'])
  await expect(page).toHaveURL(/etaFrom=2027-01-15&etaTo=2027-01-15$/)
  await arrival.getByRole('button', { name: 'Any date' }).click()
  await expect(arrival.locator('summary')).toHaveText('Expected arrival')
  await expect(arrival.locator('summary')).toBeFocused()
  await expect(page).toHaveURL(/\/orders\?q=old-77\+browser-imp$/)
  // What a link asked for is named, and a click takes it off.
  await page.goto('/app/procurement/orders?item=BROWSER-IMPORT-SKU&po=OLD-77')
  await page.getByRole('button', { name: 'Remove filter: Item BROWSER-IMPORT-SKU' }).click()
  await expect(page).toHaveURL(/\/orders\?po=OLD-77$/)
  await expect(imported).toHaveCount(1)

  // The printed order carries the number the supplier knows.
  await page.goto(`${orderUrl}/document`)
  await expect(page.getByTestId('po-document-earlier-number')).toHaveText('OLD-77')
  await expect(page.getByTestId('po-document-order-date')).toBeVisible()

  const session = await page.evaluate(() => localStorage.getItem('flowchain:auth-token'))
  const headers = { Authorization: `Bearer ${session}` }
  const id = decodeURIComponent(new URL(orderUrl).pathname.split('/').pop() || '')
  const detail = await (await page.request.get(`/api/purchase-orders-workbench/${id}`, { headers })).json()
  const receiptId = JSON.stringify(detail).match(/"grn":"([^"]+)"/)?.[1]
  expect(receiptId).toBeTruthy()
  await page.goto(`/app/procurement/receiving/${receiptId}`)
  await expect(page.getByTestId('receiving-imported-note')).toBeVisible()
  await expect(page.getByTestId('receiving-primary-action')).toHaveCount(0)
  await expect(page.getByTestId('receiving-reconciliation')).toHaveCount(0)
  await shot(page, '4-receipt-en')

  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(orderUrl)
  await expect(page.getByText('Earlier number')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await shot(page, '5-order-phone')
})

test('the open order import reads in Chinese and fits a phone', async ({ page }) => {
  await login(page, 'zh-CN')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/app/master-data/import?type=open-purchase-orders')
  await expect(page.getByTestId('data-import-type-open-purchase-orders')).toHaveText('未完成的采购订单')
  await page.getByTestId('data-import-file').setInputFiles({ name: 'orders.csv', mimeType: 'text/csv', buffer: Buffer.from(['采购订单号,供应商编号,下单日期,SKU,订购数量,单价,承诺交期', '旧-90,SUP-BROWSER,2026-12-02,BROWSER-IMPORT-SKU,3,4.25,2027-01-20', '旧-91,SUP-BROWSER,2026-12-02,BROWSER-IMPORT-SKU,3,,2027-01-20'].join('\r\n'), 'utf8') })
  await page.getByTestId('data-import-check').click()
  await expect(page.getByTestId('data-import-row-2')).toContainText('新建')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await shot(page, '6-check-zh-phone')
  await page.getByTestId('data-import-commit').click()
  await expect(page.getByTestId('data-import-orders')).toContainText('旧-90')
  await page.setViewportSize({ width: 1280, height: 900 })
  await shot(page, '7-results-zh')
  await page.getByTestId('data-import-orders').getByRole('link').first().click()
  await expect(page.getByText('原单号')).toBeVisible()
  await shot(page, '8-order-zh')
})

test('order history is imported, kept with its earlier numbers, and removed as a whole file', async ({ page }) => {
  await login(page)
  await page.goto('/app/master-data/import?type=purchase-order-history')
  const importPage = page.getByTestId('data-import-page')
  await expect(page.getByTestId('data-import-history-note')).toBeVisible()
  await expect(importPage).not.toContainText(/[㐀-鿿]/)
  await expect(page.getByTestId('data-import-files')).toHaveCount(0)

  await page.getByTestId('data-import-file').setInputFiles(historyFile('erp-history.csv', [
    `HIS-1,SUP-BROWSER,${ago(200)},BROWSER-IMPORT-SKU,10,4.25,${ago(180)},10,${ago(181)}`,
    `HIS-2,SUP-BROWSER,${ago(150)},BROWSER-IMPORT-SKU,8,4.30,${ago(130)},5,${ago(128)}`,
    `HIS-3,SUP-BROWSER,${ago(900)},BROWSER-IMPORT-SKU,8,4.30,,8,${ago(880)}`,
    `HIS-4,SUP-BROWSER,${ago(100)},BROWSER-IMPORT-SKU,8,4.30,${ago(90)},0,`,
  ]))
  await page.getByTestId('data-import-check').click()
  await expect(page.getByTestId('data-import-counts')).toHaveText('4 rows: 2 to create, 0 already exist, 2 with errors')
  await expect(page.getByTestId('data-import-row-4')).toContainText('Order history goes back 24 months')
  await expect(page.getByTestId('data-import-row-5')).toContainText('Nothing on this PO was received')
  await shot(page, 'h1-check-en')
  await page.getByTestId('data-import-commit').click()
  await expect(page.getByTestId('data-import-result-counts')).toHaveText('4 rows: 2 created, 0 already existed, 2 not imported')
  await expect(page.getByTestId('data-import-orders')).toContainText('HIS-1')
  const row = page.getByTestId('data-import-file-row').filter({ hasText: 'erp-history.csv' })
  await expect(row).toContainText('Kim')
  await expect(row.getByRole('cell').nth(2)).toHaveText('2')
  await shot(page, 'h2-results-en')

  // The order that closed short still says what it was and where it came from.
  await page.getByTestId('data-import-orders').getByRole('link').nth(1).click()
  await expect(page.getByText('Earlier number')).toBeVisible()
  await expect(page.getByText('HIS-2').first()).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/[㐀-鿿]/)
  await expect(page.getByText('Missing invoice', { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('po-next-action')).toHaveText('Nothing left to do: finished before it was imported')
  await shot(page, 'h3-order-en')
  const orderUrl = page.url()

  // The search at the top finds it by that number and says so.
  await page.goto('/app/overview')
  await page.getByPlaceholder('Search business records').fill('HIS-2')
  await page.getByRole('button', { name: 'Search business records' }).click()
  const found = page.getByRole('button', { name: /Earlier number HIS-2/ })
  await expect(found).toHaveCount(1)
  await shot(page, 'h3b-search-en')
  await found.click()
  await expect(page).toHaveURL((url) => url.href.startsWith(orderUrl))

  // The report that counts them says so, in one line.
  await page.goto('/app/reports/procurement')
  await expect(page.getByTestId('reports-data-scope-limitations')).toContainText('Includes purchase orders imported from the system you used before.')

  await page.goto('/app/master-data/import?type=purchase-order-history')
  await row.getByRole('button', { name: 'Remove' }).click()
  const dialog = page.getByTestId('data-import-remove')
  await expect(dialog).toContainText('This deletes its 2 orders and 2 receipts. Stock does not change.')
  await shot(page, 'h4-remove-en')
  await page.getByTestId('data-import-remove-cancel').click()
  await expect(row).not.toContainText('Removed')
  await row.getByRole('button', { name: 'Remove' }).click()
  await page.getByTestId('data-import-remove-confirm').click()
  await expect(page.getByTestId('data-import-files-message')).toHaveText('erp-history.csv was removed.')
  await expect(row).toContainText('Removed')
  await expect(row.getByRole('button')).toHaveCount(0)
  const session = await page.evaluate(() => localStorage.getItem('flowchain:auth-token'))
  const id = new URL(orderUrl).pathname.split('/').pop() || ''
  expect((await page.request.get(`/api/purchase-orders-workbench/${id}`, { headers: { Authorization: `Bearer ${session}` } })).status()).toBe(404)
})

test('order history reads in Chinese on a phone, and a long file is drawn in part', async ({ page }) => {
  await login(page, 'zh-CN')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/app/master-data/import?type=purchase-order-history')
  await expect(page.getByTestId('data-import-type-purchase-order-history')).toHaveText('历史采购订单')
  const header = '采购订单号,供应商编号,下单日期,SKU,订购数量,单价,承诺交期,已收数量,收货日期'
  await page.getByTestId('data-import-file').setInputFiles(historyFile('历史.csv', Array.from({ length: 600 }, (_, index) => `长-${index},SUP-BROWSER,${ago(60)},BROWSER-IMPORT-SKU,3,4.25,${ago(40)},3,${ago(41)}`), header))
  await page.getByTestId('data-import-check').click()
  await expect(page.getByTestId('data-import-counts')).toContainText('共 600 行')
  await expect(page.getByTestId('data-import-drawn')).toHaveText('共 600 行，仅显示前 500 行。')
  await expect(page.getByTestId('data-import-preview-table').locator('tbody tr')).toHaveCount(500)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await page.getByTestId('data-import-file').setInputFiles(historyFile('历史.csv', [`旧-1,SUP-BROWSER,${ago(60)},BROWSER-IMPORT-SKU,3,4.25,${ago(40)},3,${ago(41)}`], header))
  await page.getByTestId('data-import-check').click()
  await page.getByTestId('data-import-commit').click()
  const row = page.getByTestId('data-import-file-row').filter({ hasText: '历史.csv' })
  await expect(row).toBeVisible()
  await expect(page.getByTestId('data-import-files')).toContainText('已导入的文件')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await shot(page, 'h5-files-zh-phone')
  await row.getByRole('button', { name: '移除' }).click()
  await expect(page.getByTestId('data-import-remove')).toContainText('将删除其中的 1 张订单和 1 张收货单，库存不变。')
  await page.getByTestId('data-import-remove-confirm').click()
  await expect(page.getByTestId('data-import-files-message')).toHaveText('历史.csv 已移除。')
})

// Past sales orders: twelve weeks of one item, so the demand page has enough
// to forecast from, and one order that closed short.
const SALES_HEADER = 'Sales order number,Customer code,Order date,SKU,Ordered quantity,Unit price,Shipped quantity,Shipped date,Promised date'
test('sales history is imported, counts in demand, and is removed as a whole file', async ({ page }) => {
  await login(page)
  await page.goto('/app/sales/orders')
  await page.getByTestId('data-import-link-sales-order-history').click()
  await expect(page).toHaveURL(/\/app\/master-data\/import\?type=sales-order-history$/)
  await expect(page.getByTestId('data-import-history-note')).toBeVisible()
  await expect(page.getByTestId('data-import-page')).not.toContainText(/[㐀-鿿]/)

  const weekly = Array.from({ length: 12 }, (_, week) => `SALE-${week + 1},CUST-BROWSER,${ago(3 + 7 * week)},BROWSER-IMPORT-SKU,14,9.50,14,${ago(2 + 7 * week)},`)
  await page.getByTestId('data-import-file').setInputFiles(historyFile('sales-history.csv', [
    ...weekly,
    `SALE-90,CUST-BROWSER,${ago(120)},BROWSER-IMPORT-SKU,10,9.50,6,${ago(110)},${ago(112)}`,
    `SALE-91,NO-SUCH-CUSTOMER,${ago(120)},BROWSER-IMPORT-SKU,10,9.50,10,${ago(110)},`,
    `SALE-92,CUST-BROWSER,${ago(20)},BROWSER-IMPORT-SKU,10,9.50,0,,`,
  ], SALES_HEADER))
  await page.getByTestId('data-import-check').click()
  await expect(page.getByTestId('data-import-counts')).toHaveText('15 rows: 13 to create, 0 already exist, 2 with errors')
  await expect(page.getByTestId('data-import-row-15')).toContainText('No customer has this code')
  await expect(page.getByTestId('data-import-row-16')).toContainText('Nothing on this order was shipped')
  await shot(page, 's1-check-en')
  await page.getByTestId('data-import-commit').click()
  await expect(page.getByTestId('data-import-result-counts')).toHaveText('15 rows: 13 created, 0 already existed, 2 not imported')
  const row = page.getByTestId('data-import-file-row').filter({ hasText: 'sales-history.csv' })
  await expect(row.getByRole('cell').nth(2)).toHaveText('13')
  await shot(page, 's2-results-en')

  // The order that closed short says where it came from and asks for nothing.
  await page.getByTestId('data-import-orders').locator('li').filter({ hasText: 'SALE-90' }).getByRole('link').click()
  await expect(page.getByTestId('sales-order-imported')).toHaveText('Imported history · earlier number SALE-90')
  await expect(page.locator('main')).not.toContainText(/[㐀-鿿]/)
  // Orders can be written here, and still nothing can be done to this one.
  await expect(page.locator('main')).not.toContainText('Sales order changes are not enabled')
  await expect(page.locator('main').getByRole('button', { name: /reopen|change|reserve|ship|close|invoice/i })).toHaveCount(0)
  await expect(page.getByTestId('sales-order-progress')).toHaveCount(0)
  await shot(page, 's3-order-en')
  const orderUrl = page.url()
  await page.goto('/app/sales/orders')
  await expect(page.getByText('Imported SALE-1', { exact: true })).toBeVisible()
  await shot(page, 's4-list-en')

  await page.goto('/app/inventory/demand?item=browser-import-item')
  await expect(page.getByText('Includes imported sales history.')).toBeVisible()
  await shot(page, 's5-demand-en')

  await page.goto('/app/master-data/import?type=sales-order-history')
  await row.getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByTestId('data-import-remove')).toContainText('This deletes its 13 orders. Stock does not change.')
  await page.getByTestId('data-import-remove-confirm').click()
  await expect(page.getByTestId('data-import-files-message')).toHaveText('sales-history.csv was removed.')
  await expect(row).toContainText('Removed')
  await page.goto(orderUrl)
  await expect(page.getByTestId('sales-order-imported')).toHaveCount(0)
  await page.goto('/app/sales/orders')
  await expect(page.getByText(/^Imported /)).toHaveCount(0)
})

test('the sales history import reads in Chinese and fits a phone', async ({ page }) => {
  await login(page, 'zh-CN')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/app/master-data/import?type=sales-order-history')
  await expect(page.getByTestId('data-import-type-sales-order-history')).toHaveText('历史销售订单')
  await page.getByTestId('data-import-file').setInputFiles(historyFile('历史销售.csv', [`销-1,CUST-BROWSER,${ago(60)},BROWSER-IMPORT-SKU,3,9.5,3,${ago(58)},`], SALES_HEADER))
  await page.getByTestId('data-import-check').click()
  await expect(page.getByTestId('data-import-row-2')).toContainText('新建')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.getByTestId('data-import-commit').click()
  await expect(page.getByTestId('data-import-files')).toContainText('历史销售.csv')
  await shot(page, 's6-results-zh-phone')
  await page.getByTestId('data-import-orders').getByRole('link').click()
  await expect(page.getByTestId('sales-order-imported')).toHaveText('导入的历史订单 · 原单号 销-1')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await shot(page, 's7-order-zh-phone')
})
