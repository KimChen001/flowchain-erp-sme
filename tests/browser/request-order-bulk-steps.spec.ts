import { test, expect } from '@playwright/test'

// Several requests, then their orders, moved on in one go from the lists.
// Runs against the PostgreSQL API started by scripts/browser-receiving-api.mjs;
// only one refusal is stubbed, everything else is the real API.
test('ticked requests are submitted and approved together, and their orders marked issued', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const headers = { Authorization: `Bearer ${session.token}` }
  const requests = async () => (await request.get('/api/procurement/requests', { headers })).json()
  const make = async (quantity: number) => {
    const response = await request.post('/api/procurement/requests', { headers, data: {
      departmentId: 'operations', defaultCurrency: 'USD', defaultNeedByDate: '2027-02-15',
      lines: [{ lineId: `bulk-${quantity}-${Date.now()}`, sourceType: 'catalog_item', lineBasis: 'quantity', itemId: 'browser-pr-item', sku: 'BROWSER-PR-SKU', itemNameSnapshot: 'Browser Carton', unitSnapshot: 'EA', supplierId: 'browser-supplier', quantity, estimatedUnitPrice: 4, estimatedAmount: quantity * 4, currency: 'USD', targetWarehouseId: 'browser-warehouse', needByDate: '2027-02-15' }],
    } })
    expect(response.status(), await response.text()).toBe(201)
    const saved = await response.json()
    const id = (saved.purchaseRequest || saved).id
    return (await requests()).find((pr: { id: string }) => pr.id === id)
  }
  const made = [await make(10), await make(20), await make(30)]
  const [first, second, third] = made
  const statuses = async () => (await requests()).filter((pr: { id: string }) => made.some((row) => row.id === pr.id)).map((pr: { status: string }) => pr.status).sort()
  const box = (id: string) => page.getByTestId(`pr-bulk-select-${id}`)
  const bar = page.getByTestId('pr-bulk-bar')
  const dialog = page.getByTestId('pr-bulk-dialog')

  await page.goto('/app/procurement/requests')
  await expect(bar).toHaveCount(0)
  // One box finds a request by its number, item, supplier or requester, and
  // keeps its words for the way back from a request.
  const search = page.getByRole('textbox', { name: 'Number, item, supplier or requester' })
  const count = page.getByTestId('list-count')
  await search.fill('carton no-such-word')
  await expect(count).toContainText('0 of ')
  await search.fill(`carton ${second.number}`)
  await expect(count).toContainText('1 of ')
  await page.getByRole('link', { name: second.number }).click()
  await expect(page.getByTestId('pr-detail-meta')).toBeVisible()
  await page.goBack()
  await expect(search).toHaveValue(`carton ${second.number}`)
  await expect(count).toContainText('1 of ')
  await search.fill('')
  // Shift takes the rows between; the newest request is listed first.
  await box(third.id).check()
  await expect(bar).toContainText('1 selected')
  await box(first.id).click({ modifiers: ['Shift'] })
  await expect(box(second.id)).toBeChecked()
  await expect(bar).toContainText('3 selected')
  // Ticking opens nothing, and nothing is sent before the list is confirmed.
  await expect(page).toHaveURL(/\/app\/procurement\/requests$/)
  await page.getByTestId('pr-bulk-submit').click()
  await expect(dialog).toContainText('Submit 3 requests for approval?')
  await expect(page.getByTestId('pr-bulk-lines').locator('li')).toHaveCount(3)
  await expect(page.getByTestId('pr-bulk-total')).toHaveText('Total$240.00')
  await page.getByTestId('pr-bulk-dialog-cancel').click()
  expect(await statuses()).toEqual(['draft', 'draft', 'draft'])
  await page.getByTestId('pr-bulk-submit').click()
  await page.getByTestId('pr-bulk-dialog-confirm').click()
  await expect(page.getByText('Submitted 3 requests for approval')).toBeVisible()
  expect(await statuses()).toEqual(['submitted', 'submitted', 'submitted'])
  await expect(bar).toHaveCount(0)

  // One refused: the others go through, it stays ticked and says why.
  const refusal = `**/api/procurement/requests/${second.id}/approve`
  await page.route(refusal, (route) => route.fulfill({ status: 409, json: { code: 'SYNC_VERSION_CONFLICT', message: 'Changed concurrently.' } }))
  for (const row of made) await box(row.id).check()
  await page.getByTestId('pr-bulk-approve').click()
  await page.getByTestId('pr-bulk-dialog-confirm').click()
  await expect(page.getByText('Approved 2 of 3')).toBeVisible()
  await expect(page.getByTestId('pr-bulk-refused')).toContainText(`${second.number}: `)
  expect(await statuses()).toEqual(['approved', 'approved', 'submitted'])
  await expect(bar).toContainText('1 selected')
  await expect(box(second.id)).toBeChecked()
  await expect(box(first.id)).not.toBeChecked()

  // Ticked beside approved ones, each button says how many it covers.
  await page.unroute(refusal)
  await box(first.id).check()
  await box(third.id).check()
  await expect(page.getByTestId('pr-bulk-approve')).toHaveText('Approve (1)')
  await expect(page.getByTestId('pr-combine-action')).toHaveText('Combine into one order (2)')
  await page.getByTestId('pr-bulk-approve').click()
  await expect(dialog).toContainText('Approve 1 request?')
  await page.getByTestId('pr-bulk-dialog-confirm').click()
  await expect(page.getByText('Approved 1 request', { exact: true })).toBeVisible()
  expect(await statuses()).toEqual(['approved', 'approved', 'approved'])

  // Each of two gets an order of its own; the orders start approved and are
  // marked issued from the order list.
  await box(third.id).uncheck()
  await box(second.id).check()
  await expect(bar).toContainText('2 selected')
  await expect(page.getByTestId('pr-combine-action')).toHaveText('Combine into one order')
  await page.getByTestId('pr-bulk-order').click()
  await expect(dialog).toContainText('Create purchase orders from 2 requests?')
  await page.getByTestId('pr-bulk-dialog-confirm').click()
  await expect(page.getByText('Created purchase orders from 2 requests')).toBeVisible()
  expect(await statuses()).toEqual(['approved', 'converted', 'converted'])
  const orders = (await (await request.get('/api/procurement/orders', { headers })).json()).filter((order: { sourceRequest: string }) => [first.id, second.id].includes(order.sourceRequest))
  expect(orders).toHaveLength(2)
  await page.goto('/app/procurement/orders')
  for (const order of orders) await page.getByTestId(`po-bulk-select-${order.id}`).check()
  // An order with no step to take has no box.
  await expect(page.getByTestId('po-bulk-select-browser-receive-po')).toHaveCount(0)
  await page.getByTestId('po-bulk-issue').click()
  await expect(page.getByTestId('po-bulk-dialog')).toContainText('Mark 2 orders as issued?')
  await page.getByTestId('po-bulk-dialog-confirm').click()
  await expect(page.getByText('Marked 2 orders as issued')).toBeVisible()
  for (const order of orders) expect((await (await request.get(`/api/procurement/orders/${order.id}`, { headers })).json()).status).toBe('issued')
})
