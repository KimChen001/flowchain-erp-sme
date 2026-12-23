import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import * as XLSX from 'xlsx'

async function login(page: Page, language: 'en-US' | 'zh-CN') {
  const response = await page.request.post('/api/auth/login', { data: { email: 'manager@example.com', name: 'Ignored', company: 'Ignored' } })
  expect(response.ok()).toBeTruthy()
  const session = await response.json()
  await page.route('**/api/me/localization', route => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York' } }))
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
}

// The server marks subjects it read only up to its row limit. Real truncation is
// covered by tests/postgres/report-truncation.test.mjs; here the response is
// marked so the page can be checked without seeding thousands of records.
async function markTruncated(page: Page) {
  await page.route('**/api/reports/query', async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.truncatedSubjects = [{ subject: 'purchase_orders', limit: 500 }, { subject: 'suppliers', limit: 200 }]
    await route.fulfill({ response, json: payload })
  })
}

test('a complete report shows no truncation notice', async ({ page }) => {
  await login(page, 'en-US')
  await page.goto('/app/reports/overview')
  await expect(page.getByTestId('bi-dashboard')).toHaveAttribute('data-view', 'overview')
  await expect(page.getByRole('button', { name: /Committed PO amount/ })).toBeVisible()
  await expect(page.getByTestId('reports-truncation-notice')).toHaveCount(0)
})

test('a truncated report says which records are missing in English', async ({ page }) => {
  await login(page, 'en-US')
  await markTruncated(page)
  await page.goto('/app/reports/procurement?view=analytics')
  const notice = page.getByTestId('reports-truncation-notice')
  await expect(notice).toContainText('Not every record is included')
  await expect(notice).toContainText('Showing the latest 500 purchase orders. Totals may be incomplete.')
  await expect(notice).toContainText('Showing the first 200 suppliers by name. Totals may be incomplete.')
  await expect(notice).not.toContainText(/[㐀-鿿]/)
})

test('a truncated report says which records are missing in Chinese', async ({ page }) => {
  await login(page, 'zh-CN')
  await markTruncated(page)
  await page.goto('/app/reports/overview')
  const notice = page.getByTestId('reports-truncation-notice')
  await expect(notice).toContainText('部分记录未纳入报表')
  await expect(notice).toContainText('仅显示最新的 500 张采购订单。 合计可能不完整。')
  await expect(notice).toContainText('仅显示按名称排序的前 200 个供应商。 合计可能不完整。')
})

// The open orders older than the latest ones are in the table as well.
test('the sales notice names the older open orders the table also lists', async ({ page }) => {
  for (const language of ['en-US', 'zh-CN'] as const) {
    await page.unrouteAll()
    await login(page, language)
    await page.route('**/api/reports/query', async route => {
      const response = await route.fetch()
      const payload = await response.json()
      payload.truncatedSubjects = [{ subject: 'sales_orders', limit: 500, figuresComplete: true, openDemandComplete: true, total: 3548, olderOpenOrders: 12 }]
      await route.fulfill({ response, json: payload })
    })
    await page.goto('/app/reports/sales')
    const notice = page.getByTestId('reports-truncation-notice')
    await expect(notice).toHaveAttribute('data-figures-complete', 'true')
    await expect(notice).toContainText(language === 'en-US'
      ? 'The details table and the download list the latest 500 and the older ones still open (12).'
      : '明细表和导出仅列出最新的 500 张，以及更早但仍未完成的 12 张。')
  }
})

// When the server counted every sales order from its totals, only the table
// and the download are cut, and the notice says just that. A customer list
// cut is named in words of its own.
test('sales figures over every order say only the table is cut, in English and Chinese', async ({ page }) => {
  for (const language of ['en-US', 'zh-CN'] as const) {
    await page.unrouteAll()
    await login(page, language)
    await page.route('**/api/reports/query', async route => {
      const response = await route.fetch()
      const payload = await response.json()
      payload.truncatedSubjects = [{ subject: 'sales_orders', limit: 500, figuresComplete: true, openDemandComplete: true, total: 3548 }, { subject: 'customers', limit: 200 }]
      await route.fulfill({ response, json: payload })
    })
    await page.goto('/app/reports/sales')
    const notice = page.getByTestId('reports-truncation-notice')
    if (language === 'en-US') {
      await expect(notice).toContainText('The figures count all 3,548 sales orders. The details table and the download list the latest 500.')
      await expect(notice).toContainText('Showing the first 200 customers by name. Totals may be incomplete.')
      await expect(notice).not.toContainText(/[㐀-鿿]/)
    } else {
      await expect(notice).toContainText('各项数据统计了全部 3,548 张销售订单；明细表和导出仅列出最新的 500 张。')
      await expect(notice).toContainText('仅显示按名称排序的前 200 个客户。')
    }
  }
})

// The page asks for the rows its table shows; every row is read when the
// workbook is downloaded, by the same filters.
test('the workbook holds every row while the page loads only the first ones', async ({ page }) => {
  await login(page, 'en-US')
  const rows = Array.from({ length: 120 }, (_, index) => ({ id: `PO-EVERY-${String(index + 1).padStart(3, '0')}`, status: 'issued', currency: 'USD', amount: 10 }))
  const asked: Array<{ export?: boolean; filters: Record<string, string> }> = []
  await page.route('**/api/reports/query', async route => {
    const body = route.request().postDataJSON()
    asked.push(body)
    const response = await route.fetch()
    const payload = await response.json()
    // The server sends every row only when asked to.
    expect('exportRows' in payload).toBe(body.export === true)
    payload.columnDefinitions = [{ key: 'id', label: 'PO', type: 'text', subject: 'purchase_orders' }, { key: 'amount', label: 'Amount', type: 'currency', subject: 'purchase_orders' }]
    payload.details = rows.slice(0, 50)
    payload.totalRecords = rows.length
    if (body.export) payload.exportRows = rows
    await route.fulfill({ response, json: payload })
  })
  await page.goto('/app/reports/procurement?view=analytics&currency=USD')
  await expect(page.getByTestId('bi-dashboard')).toContainText('PO-EVERY-015')
  await expect(page.getByTestId('bi-dashboard')).not.toContainText('PO-EVERY-016')
  expect(asked.some(body => body.export)).toBe(false)
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const workbook = XLSX.read(await readFile((await (await downloaded).path())!), { type: 'buffer' })
  expect(asked.at(-1)).toMatchObject({ export: true, filters: { currency: 'USD' } })
  const detail = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets['Detail data'])
  expect(detail).toHaveLength(120)
  expect(detail.at(-1)).toMatchObject({ PO: 'PO-EVERY-120' })
})
