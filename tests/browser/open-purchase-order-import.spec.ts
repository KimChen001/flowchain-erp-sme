import { expect, test, type Page } from '@playwright/test'

// Orders already out with suppliers come in from a file: the list's import
// link, the check, the new number next to the earlier one, the order, and the
// receipt of what had arrived, which moved no stock. Runs against the
// PostgreSQL API started by scripts/browser-receiving-api.mjs.
const shots = process.env.FLOWCHAIN_SHOTS
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) }
const HEADER = 'PO number,Supplier code,Order date,SKU,Ordered quantity,Unit price,Promised date,Received quantity,Received date'
const file = (...lines: string[]) => ({ name: 'open-orders.csv', mimeType: 'text/csv', buffer: Buffer.from([HEADER, ...lines].join('\r\n'), 'utf8') })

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
  await page.getByPlaceholder('PO-202611-0001').fill('OLD-77')
  await expect(page.getByRole('row').filter({ hasText: /PO-202611-/ })).toHaveCount(1)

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
