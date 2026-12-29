import { expect, test, type Page } from '@playwright/test'
import { buildRuntimeGovernedReport } from '../../server/domain/runtime-report-read-model.mjs'
import { reportMenu } from './report-page'

async function authenticate(page: Page) {
  const response = await page.request.post('/api/auth/login', { data: { email: 'manager@example.com', name: 'Ignored', company: 'Ignored' } })
  expect(response.ok()).toBeTruthy()
  const session = await response.json()
  await page.route('**/api/me/localization', route => route.fulfill({
    json: {
      languagePreference: 'en-US',
      defaultLanguage: 'zh-CN',
      effectiveLanguage: 'en-US',
      locale: 'en-US',
      timezone: 'America/New_York',
      workspaceName: 'FlowChain Operations',
    },
  }))
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
}

function collectRuntimeErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  return errors
}

// The scope of the figures is in the panel the menu opens.
async function expectScopeCurrency(page: Page, label: string) {
  await reportMenu(page, 'Metric definitions')
  await expect(page.getByTestId('metric-definitions')).toContainText(label)
}

test('reports overview presents a business-safe empty amount state', async ({ page }) => {
  await authenticate(page)
  const errors = collectRuntimeErrors(page)
  await page.goto('/app/reports/overview')
  await expect(page.getByTestId('bi-dashboard')).toHaveAttribute('data-view', 'overview')
  // No figure: a dash in the figure's place and the reason under it, never a sentence in the figure's font.
  const amount = page.getByTestId('report-kpi-purchase_order_amount')
  await expect(amount.getByTestId('report-kpi-value')).toHaveText('—')
  await expect(amount).toContainText('No monetary records in this range')
  await expect(page.getByTestId('reports-multi-currency-status')).toHaveCount(0)
  await expect(page.getByText('Select a currency')).toHaveCount(0)
  await expect(page.getByTestId('reports-data-scope-limitations')).toContainText('Data scope notes')
  await expect(page.locator('body')).not.toContainText(/_runtime_|\b[a-z]+(?:_[a-z]+)+\b/)
  expect(errors.join('\n')).not.toContain('Invalid currency code')
})

test('reports overview renders an unfiltered single-currency scope safely', async ({ page }) => {
  await authenticate(page)
  const errors = collectRuntimeErrors(page)
  await page.route('**/api/reports/query', async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.dataScope = {
      ...payload.dataScope,
      currencyCode: 'CNY',
      currencyLabel: '人民币（CNY）',
      currencies: ['CNY'],
      currencyAggregationStatus: 'single_currency',
      currencyAmounts: [{ currencyCode: 'CNY', currencyLabel: '人民币（CNY）', amount: 100 }],
      fxConverted: false,
    }
    payload.kpis = payload.kpis.map((item: { unit: string }) => item.unit === 'currency' ? { ...item, value: 100, currentValue: 100, dataStatus: 'complete', limitations: [], currencyCode: payload.dataScope.currencyCode, currencyLabel: payload.dataScope.currencyLabel, currencies: payload.dataScope.currencies, currencyAggregationStatus: 'single_currency', currencyAmounts: payload.dataScope.currencyAmounts } : item)
    await route.fulfill({ response, json: payload })
  })
  await page.goto('/app/reports/overview')
  await expect(page.getByTestId('bi-dashboard')).toHaveAttribute('data-view', 'overview')
  await expectScopeCurrency(page, 'Chinese yuan (CNY)')
  await expect(page.getByRole('button', { name: /Committed PO amount/ })).toContainText(/¥\s?100/)
  await expect(page.getByText('Business overview module failed')).toHaveCount(0)
  expect(errors.join('\n')).not.toContain('Invalid currency code')
})

test('reports overview localizes a USD scope for the English workspace', async ({ page }) => {
  await authenticate(page)
  const errors = collectRuntimeErrors(page)
  await page.route('**/api/reports/query', async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.dataScope = {
      ...payload.dataScope,
      currencyCode: 'USD',
      currencyLabel: '美元（USD）',
      currencies: ['USD'],
      currencyAggregationStatus: 'single_currency',
      currencyAmounts: [{ currencyCode: 'USD', currencyLabel: '美元（USD）', amount: 100 }],
      fxConverted: false,
    }
    payload.kpis = payload.kpis.map((item: { unit: string }) => item.unit === 'currency' ? { ...item, value: 100, currentValue: 100, dataStatus: 'complete', limitations: [], currencyCode: payload.dataScope.currencyCode, currencyLabel: payload.dataScope.currencyLabel, currencies: payload.dataScope.currencies, currencyAggregationStatus: 'single_currency', currencyAmounts: payload.dataScope.currencyAmounts } : item)
    await route.fulfill({ response, json: payload })
  })
  await page.goto('/app/reports/overview')
  await expect(page.getByTestId('bi-dashboard')).toHaveAttribute('data-view', 'overview')
  await expectScopeCurrency(page, 'US dollar (USD)')
  await expect(page.getByRole('button', { name: /Committed PO amount/ })).toContainText(/\$100/)
  await expect(page.locator('body')).not.toContainText('美元')
  expect(errors.join('\n')).not.toContain('Invalid currency code')
})

test('reports overview presents an unconverted multi-currency scope without crashing', async ({ page }) => {
  await authenticate(page)
  const errors = collectRuntimeErrors(page)
  await page.route('**/api/reports/query', async route => {
    const response = await route.fetch()
    const payload = await response.json()
    payload.dataScope = {
      ...payload.dataScope,
      currencyCode: null,
      currencyLabel: '多币种，未折算',
      currencies: ['CNY', 'USD'],
      currencyAggregationStatus: 'multi_currency_unconverted',
      currencyAmounts: [
        { currencyCode: 'CNY', currencyLabel: '人民币（CNY）', amount: 100 },
        { currencyCode: 'USD', currencyLabel: '美元（USD）', amount: 200 },
      ],
      fxConverted: false,
    }
    payload.kpis = payload.kpis.map((item: { unit: string }) => item.unit === 'currency' ? { ...item, value: null, currentValue: null, dataStatus: 'incomplete', limitations: ['multi_currency_unconverted'], currencyCode: null, currencyLabel: payload.dataScope.currencyLabel, currencies: payload.dataScope.currencies, currencyAggregationStatus: 'multi_currency_unconverted', currencyAmounts: payload.dataScope.currencyAmounts } : item)
    await route.fulfill({ response, json: payload })
  })
  await page.goto('/app/reports/overview')
  await expect(page.getByTestId('bi-dashboard')).toHaveAttribute('data-view', 'overview')
  await expect(page.getByTestId('reports-multi-currency-status')).toContainText('Multiple currencies, not converted')
  await expect(page.getByTestId('reports-multi-currency-status')).toContainText('Select a currency')
  await expect(page.getByText('Business overview module failed')).toHaveCount(0)
  expect(errors.join('\n')).not.toContain('Invalid currency code')
})

const reportContext = (extra: Record<string, unknown>) => ({ purchaseOrders: [], salesOrders: [], suppliers: [], items: [], inventoryItems: [], supplierInvoices: [], receipts: [], dataLimitations: [], ...extra })

test('a money metric is shown in its own currency, not the dashboard currency', async ({ page }) => {
  await authenticate(page)
  const errors = collectRuntimeErrors(page)
  const context = reportContext({
    salesOrders: [{ id: 'SO-USD', orderedQty: 1, fulfilledQty: 0, currency: 'USD', totalAmount: 90, status: 'confirmed', createdAt: '2026-09-02' }],
    purchaseOrders: [{ id: 'PO-EUR', status: 'issued', totalAmount: 300, currency: 'EUR', createdAt: '2026-09-02', lines: [] }],
  })
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(context, { ...route.request().postDataJSON(), measures: ['sales_order_count', 'purchase_order_amount'] }) }))
  await page.goto('/app/reports/sales')
  await expectScopeCurrency(page, 'US dollar (USD)')
  await expect(page.getByRole('button', { name: /Committed PO amount/ })).toContainText(/€300/)
  expect(errors.join('\n')).not.toContain('Invalid currency code')
})

test('a missing currency code blocks the total instead of borrowing a currency', async ({ page }) => {
  await authenticate(page)
  const errors = collectRuntimeErrors(page)
  const context = reportContext({ purchaseOrders: [
    { id: 'PO-USD', status: 'issued', totalAmount: 100, currency: 'USD', createdAt: '2026-09-02', lines: [] },
    { id: 'PO-BLANK', status: 'issued', totalAmount: 50, currency: '', createdAt: '2026-09-02', lines: [] },
  ] })
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON()) }))
  await page.goto('/app/reports/overview')
  const amount = page.getByRole('button', { name: /Committed PO amount/ })
  await expect(amount).toContainText('Missing or invalid currency')
  await expect(amount).not.toContainText(/\$|¥|150/)
  await expect(page.getByTestId('reports-data-scope-limitations')).toContainText('missing or invalid currency code')
  expect(errors.join('\n')).not.toContain('Invalid currency code')
})

test('the inventory report leads with the money in stock and how long it lasts', async ({ page }) => {
  await authenticate(page)
  const stock: Array<[string, number, number, number, string | null]> = [['CUP-1', 400, 4, 6, 'A'], ['LAMP-2', 900, 12.5, 2, 'B'], ['BAG-3', 60, 3, 4, 'C'], ['CLOCK-4', 35, 20, 0, null]]
  const context = reportContext({ inventoryItems: stock.map(([sku, onHand]) => ({ sku, itemName: sku, unit: 'pcs', currentStock: onHand, onHand, safetyStock: 0 })) })
  const stockFacts = { status: 'ok', currency: 'GBP', items: new Map(stock.map(([sku, , unitPrice, perDay, abc]) => [sku, { unitPrice, perDay, abc }])) }
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON(), { stockFacts }) }))
  await page.goto('/app/reports/inventory')
  // 1,600 + 11,250 + 180 + 700; 24 + 25 + 12 a day; the clocks never sold.
  // The amount stands over its chart; the other figures are the dark card beside it.
  await expect(page.locator('[data-chart-id="inventory_value_by_cover"]').getByTestId('report-kpi-stock_value')).toContainText('£13,730')
  await expect(page.getByTestId('overview-attention').getByRole('heading', { name: 'Key figures' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Days of supply/ }).first()).toContainText('225 days')
  await expect(page.getByRole('button', { name: /^Stock with no sales in 13 weeks/ }).first()).toContainText('£700')
  for (const title of ['Stock value by days of supply', 'Stock value by A/B/C class', 'Most stock beyond 90 days of sales']) await expect(page.getByText(title, { exact: true })).toBeVisible()
  await expect(page.getByText('On hand by SKU', { exact: true })).toHaveCount(0)
})

test('the sales report leads with how orders met their promised dates, and opens the overdue ones', async ({ page }) => {
  await authenticate(page)
  const context = reportContext({ salesOrders: [{ id: 'SO-1', orderNumber: 'SO-1', customerName: 'Harbor Homes', workflowStatus: 'confirmed', currency: 'GBP', orderDate: '2026-08-01', lines: [{ sku: 'CUP-1', orderedQuantity: 5, fulfilledQuantity: 5, unit: 'pcs', amount: 50 }] }] })
  const promised = (day: string, outcome: string, count: number) => ({ day, outcome, count, customer: 'Harbor Homes', currency: 'GBP' })
  const salesPromises = [promised('2026-08-14', 'on_time', 41), promised('2026-08-20', 'late', 5), promised('2026-09-09', 'on_time', 46), promised('2026-09-11', 'overdue', 7), promised('2026-09-12', 'short', 1)]
  await page.route('**/api/reports/query', route => route.fulfill({ json: buildRuntimeGovernedReport(context, route.request().postDataJSON(), { salesPromises }) }))
  let listed = ''
  await page.route('**/api/sales/orders?**', route => { if (route.request().url().includes('overdue=true')) listed = route.request().url(); return route.fulfill({ json: { orders: [], total: 0, page: 1, pageSize: 50, currencies: ['GBP'], capabilities: { salesOrderLifecycle: { enabled: true } } } }) })
  await page.goto('/app/reports/sales')
  await expect(page.getByTestId('report-kpi-shipped_on_time_rate')).toContainText('87.0%')
  await expect(page.getByTestId('report-kpi-overdue_sales_order_count')).toContainText('7')
  await expect(page.getByTestId('report-kpi-overdue_sales_order_count')).toContainText('As of today')
  await expect(page.getByText('Shipped by the promised date', { exact: true })).toBeVisible()
  await expect(page.getByText('Orders shipped in full', { exact: true })).toHaveCount(0)
  await page.getByTestId('report-kpi-overdue_sales_order_count').click()
  await expect(page).toHaveURL(/\/app\/sales\/orders\?overdue=true&sort=promisedDate&direction=asc/)
  await expect(page.getByTestId('outbound-order-list').getByText('Overdue', { exact: true })).toBeVisible()
  expect(listed).toContain('sort=promisedDate')
})
