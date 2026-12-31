import { test, expect, type APIRequestContext, type Page } from '@playwright/test'

// Drives the purchase request panel and the PO detail page against the real
// PostgreSQL API started by scripts/browser-receiving-api.mjs.
const field = (page: Page, label: string) => page.locator('div.space-y-1\\.5', { has: page.locator('label', { hasText: new RegExp(`^${label}( \\(\\w+\\))?$`) }) })

test('a manager takes a purchase request to an issued purchase order in the browser', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const api = async (path: string) => (await request.get(path, { headers: { Authorization: `Bearer ${session.token}` } })).json()

  await page.goto('/app/procurement/requests')
  // The new request's form has an address: Back returns to the list (design audit U-13).
  await page.getByRole('button', { name: 'New purchase request' }).click()
  await expect(page).toHaveURL(/\/app\/procurement\/requests\?mode=create$/)
  await expect(page.getByTestId('purchase-request-form')).toBeVisible()
  await page.goBack()
  await expect(page.getByTestId('purchase-request-list-page')).toBeVisible()
  await expect(page.getByTestId('purchase-request-form')).toHaveCount(0)
  await page.getByRole('button', { name: 'New purchase request' }).click()
  // A catalog line asks for the item, not for what the item already says; an
  // empty request shows no total.
  const form = page.getByTestId('purchase-request-form')
  await expect(form.locator('input[readonly]')).toHaveCount(0)
  await expect(form.getByTestId('purchase-request-total')).toHaveCount(0)
  // A date for the whole request goes to its lines.
  await page.getByLabel('Default need by').fill('2026-12-20')
  await expect(field(page, 'Need by').locator('input').first()).toHaveValue('2026-12-20')
  await page.getByLabel('Default need by').fill('')
  await expect(field(page, 'Need by').locator('input').first()).toHaveValue('')
  // Something not in the catalog is described instead.
  await form.getByRole('button', { name: 'Not in the catalog' }).click()
  await expect(page.getByLabel('Item name / description 1')).toBeVisible()
  await expect(field(page, 'Specification').locator('input')).toBeEditable()
  await form.getByRole('button', { name: 'Catalog item' }).click()
  await page.getByLabel('Item 1').selectOption('browser-pr-item')
  const supplier = page.getByLabel('Supplier 1')
  await expect(supplier.locator('option[value="browser-supplier"]')).toHaveCount(1)
  await expect(supplier).toHaveValue('browser-supplier')
  await expect(page.getByLabel('Estimated unit price 1')).toHaveValue('4.25')
  // Earlier PO prices show beside the price; the item has none yet, and the
  // price stays the supplier's reference price. A retry reuses the first
  // attempt's database, where the item may already have an issued PO.
  const firstAttempt = test.info().retry === 0
  if (firstAttempt) await expect(page.getByTestId('pr-line-price-history-1')).toHaveText('No issued PO for this item yet')
  // The buyer agrees a price below the reference price, so the PO price
  // (4.10) and the reference price (4.25) tell the two sources apart below.
  await page.getByLabel('Estimated unit price 1').fill('4.10')
  // Required fields are marked; a missing one is named under it and gets focus.
  await expect(page.getByTestId('form-required-note')).toHaveText('* Required')
  await expect(field(page, 'Quantity').locator('input')).toHaveAttribute('aria-required', 'true')
  await page.getByRole('button', { name: 'Save and submit' }).click()
  await expect(field(page, 'Quantity').locator('input')).toHaveAccessibleDescription('Enter a quantity above 0.')
  await expect(field(page, 'Quantity').locator('input')).toBeFocused()
  await expect(page.getByTestId('purchase-request-form-errors')).toHaveText('Check the highlighted fields.')
  await field(page, 'Quantity').locator('input').fill('12')
  await expect(field(page, 'Quantity').locator('input')).not.toHaveAttribute('aria-invalid', 'true')
  await expect(form.getByTestId('purchase-request-total')).toHaveText('Estimated total $49.20')
  await field(page, 'Destination warehouse or service location').locator('select').selectOption('browser-warehouse')
  // No default need-by date of today, and this supplier has no lead time, so
  // the line's date is the requester's to pick (design audit L7-09).
  await expect(page.getByLabel('Default need by')).toHaveValue('')
  await expect(field(page, 'Need by').locator('input').first()).toHaveValue('')
  await page.getByRole('button', { name: 'Save and submit' }).click()
  await expect(field(page, 'Need by').locator('input').first()).toHaveAccessibleDescription('Choose a need-by date.')
  await field(page, 'Need by').locator('input').first().fill('2026-12-15')
  await page.getByRole('button', { name: 'Save and submit' }).click()
  await expect(page.getByText('Purchase request submitted')).toBeVisible()

  const submitted = (await api('/api/procurement/requests')).find((pr: { status: string }) => pr.status === 'submitted')
  expect(submitted).toBeTruthy()
  expect(submitted.currency).toBe('USD')
  expect(submitted.totalAmount).toBe(49.2)
  // Pages show the document number (PR-YYYYMM-NNNN); the id stays in links and calls.
  const row = page.locator('tr', { hasText: submitted.number || submitted.id })
  // The number opens the request, and a More menu holds its steps by the
  // detail page's names (design audit U-10).
  await expect(row.getByRole('link', { name: submitted.number || submitted.id })).toBeVisible()
  await expect(row.getByRole('link', { name: 'View', exact: true })).toHaveCount(0)
  await row.locator('summary', { hasText: 'More' }).click()
  await row.getByRole('button', { name: 'Approve' }).click()
  // The list row says what happened, by number (UI review 7).
  await expect(page.getByText(`Approved ${submitted.number || submitted.id}`)).toBeVisible()
  await row.locator('summary', { hasText: 'More' }).click()
  await expect(row.getByRole('button', { name: 'Create purchase order' })).toBeVisible()
  await row.getByRole('button', { name: 'Create purchase order' }).click()
  // It first says what it will make (design audit L1-26).
  const convert = page.getByTestId('pr-convert-dialog')
  await expect(convert).toContainText(`Create a purchase order from ${submitted.number || submitted.id}?`)
  await expect(convert.getByTestId('pr-convert-order')).toHaveText([/^Browser Packaging Supply · USD · .+ · 1 line · \$49\.20$/])
  await expect(convert).toContainText('Each order starts approved, as the request was.')
  await convert.getByRole('button', { name: 'Create purchase order' }).click()

  await expect.poll(async () => (await api('/api/procurement/orders')).filter((po: { sourceRequest: string }) => po.sourceRequest === submitted.id).length).toBe(1)
  const po = (await api('/api/procurement/orders')).find((order: { sourceRequest: string }) => order.sourceRequest === submitted.id)
  // Approved with the request: no second approval (owner decision D3).
  expect(po.status).toBe('approved')
  expect(po.amount).toBe(49.2)
  expect(po.currency).toBe('USD')

  await page.goto(`/app/procurement/orders/${encodeURIComponent(po.id)}`)
  // Not issued yet, so the step line says so rather than "not recorded".
  await expect(page.getByTestId('po-progress')).toContainText('Not issued yet')
  await expect(page.getByText('Issue date not recorded')).toHaveCount(0)
  // The PO's own line is not its own history.
  if (firstAttempt) await expect(page.locator('[data-testid^="po-line-price-history-"]').first()).toContainText('No earlier purchase orders for this item')
  await expect(page.getByTestId('po-action-submit')).toHaveCount(0)
  await expect(page.getByTestId('po-action-approve')).toHaveCount(0)
  await expect(page.getByTestId('po-action-issue')).toBeVisible()
  await page.getByTestId('po-action-issue').click()
  // An issued PO still offers a manager Change order and Close, both behind the dots.
  await expect(page.getByTestId('po-action-issue')).toHaveCount(0)
  await page.getByTestId('po-more').click()
  await expect(page.getByTestId('po-change')).toHaveText('Change order')
  await expect(page.getByTestId('po-action-close')).toHaveText('Close PO')
  await page.keyboard.press('Escape')
  // The issue date in the workspace date format (en-US: "Nov 4, 2026").
  await expect(page.getByTestId('po-progress')).not.toContainText('Not issued yet')
  await expect(page.getByTestId('po-progress')).toContainText(/[A-Z][a-z]{2} \d{1,2}, \d{4}/)

  const issued = await api(`/api/procurement/orders/${encodeURIComponent(po.id)}`)
  expect(issued.status).toBe('issued')
  expect(issued.version).toBe(1)
  expect(issued.totalAmount).toBe('49.2000')
  expect(issued.currency).toBe('USD')

  // The next request for the item shows this PO's price (4.10) as the last
  // PO price, labelled as an ordered price, and the estimated price stays the
  // supplier's reference price (4.25): nothing is filled in from history.
  await page.goto('/app/procurement/requests?mode=create')
  await page.getByLabel('Item 1').selectOption('browser-pr-item')
  await expect(page.getByTestId('pr-line-price-history-1-latest')).toContainText(`Last PO $4.10 / ea · ${po.number || po.id}`)
  await expect(page.getByTestId('pr-line-price-history-1')).toHaveAttribute('title', /not invoiced or paid prices/)
  await expect(page.getByLabel('Estimated unit price 1')).toHaveValue('4.25')
})

test('a purchase request opened from the assistant arrives prefilled, labels each value, and saves only when asked', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const api = async (path: string) => (await request.get(path, { headers: { Authorization: `Bearer ${session.token}` } })).json()
  const before = new Set((await api('/api/procurement/requests')).map((pr: { id: string }) => pr.id))

  // The query the assistant's purchase request draft opens the form with.
  const reason = '3 available against a reorder point of 20; nothing incoming covers it.'
  await page.goto(`/app/procurement/requests?mode=create&itemId=browser-pr-item&sku=browser-pr-item&quantity=17&reason=${encodeURIComponent(reason)}&origin=ai_assistant`)
  await expect(page.getByTestId('prefill-banner')).toContainText('Prefilled from the assistant')
  await expect(page.getByLabel('Item 1')).toHaveValue('browser-pr-item')
  await expect(page.getByLabel('Supplier 1')).toHaveValue('browser-supplier')
  await expect(field(page, 'Quantity').locator('input')).toHaveValue('17')
  await expect(page.getByLabel('Estimated unit price 1')).toHaveValue('4.25')
  await expect(field(page, 'Destination warehouse or service location').locator('select')).toHaveValue('browser-warehouse')
  await expect(page.getByLabel('Internal line notes 1')).toHaveValue(reason)
  await expect(page.getByTestId('prefill-source-quantity')).toHaveText('From the stock check')
  await expect(page.getByTestId('prefill-source-supplierId')).toHaveText('Preferred supplier')
  await expect(page.getByTestId('prefill-source-estimatedUnitPrice')).toHaveText('Reference price')
  await expect(page.getByTestId('prefill-source-targetWarehouseId')).toHaveText('Item default warehouse')
  await expect(page.getByTestId('prefill-source-internalLineComment')).toHaveText('Reason from the assistant')
  // No due date and no supplier lead time: the line has no need-by date
  // until the requester picks one, and the header follows the line (design
  // audit L7-09; 2026-11-04).
  await expect(field(page, 'Need by').locator('input').first()).toHaveValue('')
  await expect(page.getByLabel('Default need by')).toHaveValue('')
  // Opening the form saves nothing.
  expect((await api('/api/procurement/requests')).filter((pr: { id: string }) => !before.has(pr.id))).toHaveLength(0)

  // A changed value is no longer the suggestion, so it loses its label.
  await field(page, 'Quantity').locator('input').fill('20')
  await expect(page.getByTestId('prefill-source-quantity')).toHaveCount(0)
  await field(page, 'Need by').locator('input').first().fill(new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10))
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect(page.getByText('Purchase request draft saved')).toBeVisible()
  await expect(page.getByTestId('prefill-banner')).toHaveCount(0)

  const saved = (await api('/api/procurement/requests')).filter((pr: { id: string }) => !before.has(pr.id))
  expect(saved).toHaveLength(1)
  expect(saved[0].status).toBe('draft')
  expect(Number(saved[0].lines[0].quantity)).toBe(20)
  expect(saved[0].lines[0].supplierId).toBe('browser-supplier')
  expect(saved[0].lines[0].internalLineComment).toBe(reason)

  // A need-by date from the assistant that is not today moves the header's
  // default date with the line (the showcase, 2026-11-04: header today, line
  // 11-21).
  const due = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  await page.goto(`/app/procurement/requests?mode=create&itemId=browser-pr-item&sku=browser-pr-item&quantity=17&due=${due}&origin=ai_assistant`)
  await expect(field(page, 'Need by').locator('input').first()).toHaveValue(due)
  await expect(page.getByLabel('Default need by')).toHaveValue(due)

  // A reorder list row whose shortfall (19) was raised to the supplier's
  // minimum (20) labels the quantity as that minimum, not as the shortfall
  // (UI review 7: "20 · Shortfall from the reorder list").
  await page.goto('/app/procurement/requests?itemId=browser-pr-item&quantity=20&quantityFrom=supplier_minimum&shortfall=19&suppliers=browser-supplier&origin=reorder_list&reason=Reorder')
  await expect(field(page, 'Quantity').locator('input')).toHaveValue('20')
  await expect(page.getByTestId('prefill-source-quantity')).toHaveText('Supplier minimum (shortfall 19 ea)')
  await expect(page.getByTestId('prefill-source-quantity')).toHaveAttribute('data-prefill-ref', 'reorder_list:supplier_minimum')
  // A plain reorder quantity keeps its own label.
  await page.goto('/app/procurement/requests?itemId=browser-pr-item&quantity=19&suppliers=browser-supplier&origin=reorder_list&reason=Reorder&plain=1')
  await expect(page.getByTestId('prefill-source-quantity')).toHaveText('Quantity from the reorder list')
  // Several reorder list rows (design audit L3-24): a line each, planned and
  // labelled as one row is.
  await page.goto(`/app/procurement/requests?origin=reorder_list&reason=Reorder&line=${encodeURIComponent('browser-pr-item~20~browser-supplier~19')}&line=${encodeURIComponent('browser-item~5~~')}`)
  await expect(page.getByLabel('Item 1')).toHaveValue('browser-pr-item')
  await expect(page.getByLabel('Item 2')).toHaveValue('browser-item')
  const quantities = page.getByTestId('prefill-source-quantity')
  await expect(quantities).toHaveCount(2)
  await expect(quantities.nth(0)).toHaveText('Supplier minimum (shortfall 19 ea)')
  await expect(quantities.nth(1)).toHaveText('Quantity from the reorder list')
})

// Suppliers and items made through the API, so each run has its own:
// an item with a preferred supplier (Acme) and a second approved source
// (Bolt), and an item with two approved sources and none preferred.
async function supplierChoiceData(request: APIRequestContext, headers: Record<string, string>) {
  const stamp = Date.now()
  const supplier = async (name: string) => (await (await request.post('/api/master-data/suppliers', { headers, data: { supplierCode: `SC-${name}-${stamp}`, supplierName: `${name} ${stamp}`, defaultCurrency: 'USD' } })).json()).supplier.id as string
  const item = async (name: string) => {
    const created = await request.post('/api/master-data/items', { headers, data: { sku: `SC-${name}-${stamp}`, itemName: `${name} ${stamp}`, baseUnit: 'EA', defaultWarehouseId: 'browser-warehouse' } })
    expect(created.status()).toBe(201)
    const body = (await created.json()).item
    return String(body.itemId || body.id)
  }
  const ids = { acme: await supplier('Acme'), bolt: await supplier('Bolt'), crane: await supplier('Crane'), withPreferred: await item('Wrap'), nonePreferred: await item('Tape'), stamp }
  for (const [itemId, supplierId, preferred] of [[ids.withPreferred, ids.acme, true], [ids.withPreferred, ids.bolt, false], [ids.nonePreferred, ids.bolt, false], [ids.nonePreferred, ids.crane, false]] as const) {
    const link = await request.post(`/api/master-data/items/${encodeURIComponent(itemId)}/suppliers`, { headers, data: { supplierId, preferred, approved: true, currency: 'USD', referencePrice: 3.5, leadTimeDays: 5 } })
    expect(link.ok()).toBeTruthy()
  }
  return ids
}

// The item field is a menu up to 12 items; a longer list is typed into, and
// the items these tests add take the workspace past that.
async function chooseItem(page: Page, id: string, sku: string) {
  const item = page.getByLabel('Item 1')
  await expect(async () => {
    if ((await item.evaluate((element) => element.tagName)) === 'SELECT') return void (await item.selectOption(id, { timeout: 500 }))
    await item.fill(sku)
    await page.getByRole('option', { name: sku }).click({ timeout: 1000 })
  }).toPass()
}

async function signIn(page: Page, request: APIRequestContext) {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  return { Authorization: `Bearer ${session.token}` }
}

test('with several approved sources and none preferred, the supplier stays empty and the sources are listed by last PO date', async ({ page, request }) => {
  const headers = await signIn(page, request)
  const ids = await supplierChoiceData(request, headers)
  // Crane was ordered from on 2026-09-14; Bolt never.
  await page.route('**/api/procurement/item-supplier-orders**', (route) => route.fulfill({ json: { itemId: ids.nonePreferred, timeZone: 'America/New_York', lastOrders: [{ supplierId: ids.crane, purchaseOrderId: 'PO-0031', orderNumber: 'PO-0031', day: '2026-09-14', dateSource: 'issue_date' }] } }))

  await page.goto(`/app/procurement/requests?mode=create&itemId=${encodeURIComponent(ids.nonePreferred)}&quantity=5&origin=ai_assistant`)
  await expect(page.getByLabel('Item 1')).toHaveValue(new RegExp(`${ids.nonePreferred}|SC-Tape-${ids.stamp}`))
  await expect(page.getByLabel('Supplier 1')).toHaveValue('')
  await expect(page.getByTestId('prefill-source-supplierId')).toHaveText('Choose a supplier: several approved sources, none preferred')
  // Nothing of a supplier nobody chose: no reference price, no lead-time date.
  await expect(page.getByLabel('Estimated unit price 1')).toHaveValue('')
  await expect(page.getByTestId('prefill-source-needByDate')).toHaveCount(0)
  const choices = page.getByTestId('pr-supplier-choices')
  await expect(choices).toContainText('Approved sources, most recent PO first')
  const options = choices.getByTestId('pr-supplier-choices-option')
  await expect(options).toHaveCount(2)
  await expect(options.nth(0)).toHaveAttribute('data-supplier-id', ids.crane)
  await expect(options.nth(0)).toContainText('Last PO 2026-09-14 · PO-0031')
  await expect(options.nth(1)).toHaveAttribute('data-supplier-id', ids.bolt)
  await expect(options.nth(1)).toContainText('No PO yet')
  // Choosing one sets the supplier only.
  await options.nth(1).click()
  await expect(page.getByLabel('Supplier 1')).toHaveValue(ids.bolt)
  await expect(page.getByLabel('Estimated unit price 1')).toHaveValue('')
  await expect(page.getByTestId('supplier-override-reason-1')).toHaveCount(0)

  // A PO received without being issued in FlowChain shows its order date and
  // says so; the row never calls it issued.
  await page.unroute('**/api/procurement/item-supplier-orders**')
  await page.route('**/api/procurement/item-supplier-orders**', (route) => route.fulfill({ json: { itemId: ids.nonePreferred, timeZone: 'America/New_York', lastOrders: [{ supplierId: ids.crane, purchaseOrderId: 'PO-0040', orderNumber: 'PO-0040', day: '2026-07-01', dateSource: 'order_date_not_issued' }] } }))
  await page.goto(`/app/procurement/requests?mode=create&itemId=${encodeURIComponent(ids.nonePreferred)}&quantity=5&origin=ai_assistant&received=1`)
  await expect(page.getByTestId('pr-supplier-choices-option').nth(0)).toContainText('Last PO 2026-07-01 · PO-0040 (order date; received, not issued in FlowChain)')
  await expect(page.getByTestId('pr-supplier-choices')).not.toContainText('issued PO')

  // Without the PO dates the list is A-Z and says the dates are not available.
  await page.unroute('**/api/procurement/item-supplier-orders**')
  await page.route('**/api/procurement/item-supplier-orders**', (route) => route.fulfill({ status: 403, json: { code: 'AUTHORIZATION_PERMISSION_DENIED', message: 'Denied' } }))
  await page.goto(`/app/procurement/requests?mode=create&itemId=${encodeURIComponent(ids.nonePreferred)}&quantity=5&origin=ai_assistant&again=1`)
  await expect(page.getByTestId('pr-supplier-choices-no-dates')).toHaveText('PO dates not available')
  await expect(page.getByTestId('pr-supplier-choices')).toContainText('Approved sources, A–Z')
  await expect(page.getByTestId('pr-supplier-choices')).not.toContainText('No PO yet')
  await expect(page.getByTestId('pr-supplier-choices-option').nth(0)).toHaveAttribute('data-supplier-id', ids.bolt)
})

test('a line that skips the preferred supplier asks why, and the approver sees the reason on the request and the PO', async ({ page, request }) => {
  const headers = await signIn(page, request)
  const api = async (path: string) => (await request.get(path, { headers })).json()
  const ids = await supplierChoiceData(request, headers)
  const before = new Set((await api('/api/procurement/requests')).map((pr: { id: string }) => pr.id))

  await page.goto('/app/procurement/requests?mode=create')
  await chooseItem(page, ids.withPreferred, `SC-Wrap-${ids.stamp}`)
  await expect(page.getByLabel('Supplier 1')).toHaveValue(ids.acme)
  await expect(page.getByTestId('supplier-override-reason-1')).toHaveCount(0)
  // The preferred supplier's 5-day lead time sets the need-by date, so the
  // order is not due the day it is placed (walkthrough 2026-10-07); there is
  // no default date (design audit L7-09).
  await expect(page.getByLabel('Default need by')).toHaveValue('')
  const { timezone } = await (await request.get('/api/me/localization', { headers })).json()
  const workspaceDay = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const inFiveDays = new Date(Date.parse(`${workspaceDay}T12:00:00Z`) + 5 * 86400000).toISOString().slice(0, 10)
  await expect(field(page, 'Need by').locator('input').first()).toHaveValue(inFiveDays)
  await page.getByLabel('Supplier 1').selectOption(ids.bolt)
  const picker = page.getByTestId('supplier-override-reason-1')
  await expect(picker).toContainText(`Why not the preferred supplier (Acme ${ids.stamp})?`)
  await page.getByLabel('Estimated unit price 1').fill('3.20')
  await field(page, 'Quantity').locator('input').fill('6')
  await field(page, 'Destination warehouse or service location').locator('select').selectOption('browser-warehouse')
  // No reason yet: nothing is saved and the picker says what is missing.
  await page.getByRole('button', { name: 'Save and submit' }).click()
  await expect(picker.getByRole('alert')).toHaveText('Choose a reason')
  expect((await api('/api/procurement/requests')).filter((pr: { id: string }) => !before.has(pr.id))).toHaveLength(0)
  // Other needs a note.
  await picker.getByTestId('supplier-override-reason-1-code').selectOption('other')
  await page.getByRole('button', { name: 'Save and submit' }).click()
  await expect(picker.getByRole('alert')).toHaveText('Other needs a note of at least 3 characters')
  // A reason belongs to the supplier it was given for: switching away and
  // back asks again.
  await picker.getByTestId('supplier-override-reason-1-code').selectOption('stock_now')
  await page.getByLabel('Supplier 1').selectOption(ids.acme)
  await expect(picker).toHaveCount(0)
  await page.getByLabel('Supplier 1').selectOption(ids.bolt)
  await expect(picker.getByTestId('supplier-override-reason-1-code')).toHaveValue('')
  await picker.getByTestId('supplier-override-reason-1-code').selectOption('lead_time')
  await picker.getByTestId('supplier-override-reason-1-note').fill('Acme is out until November')
  await page.getByRole('button', { name: 'Save and submit' }).click()
  await expect(page.getByText('Purchase request submitted')).toBeVisible()

  const submitted = (await api('/api/procurement/requests')).find((pr: { id: string }) => !before.has(pr.id))
  expect(submitted.lines[0].supplierOverride).toMatchObject({ reasonCode: 'lead_time', note: 'Acme is out until November', preferredSupplierId: ids.acme })
  const flag = `Not preferred (Acme ${ids.stamp}). Reason: Lead time — Acme is out until November`
  // The list row's approve button skips the detail, so the row shows the reason too.
  const row = page.locator('tr', { hasText: submitted.number || submitted.id })
  await expect(row.getByTestId('pr-row-supplier-overrides')).toHaveText('1 line skips the preferred supplier')
  await expect(row.getByTestId('pr-row-supplier-override')).toHaveText(`SC-Wrap-${ids.stamp} · Bolt ${ids.stamp}: ${flag}`)
  await row.getByText(submitted.number || submitted.id).click()
  await expect(page.getByTestId('pr-line-supplier-override')).toHaveText(flag)

  // The approver acts on the detail page itself (UI review 7: a submitted
  // request's page had no Approve, an approved one no Create purchase order).
  const number = submitted.number || submitted.id
  await expect(page.getByTestId('pr-detail-meta')).toHaveText(/^Requester: .+ · Created: [A-Z][a-z]{2} \d{1,2}, \d{4}$/)
  await expect(page.getByTestId('pr-detail-line-quantity')).toHaveText('6 ea × $3.20')
  // The PO's header: "Purchase request" under the number, the main step first.
  await expect(page.getByTestId('document-header')).toContainText(`Purchase request · Requester: `)
  await expect(page.getByTestId('pr-detail-actions').getByRole('button')).toHaveText(['Approve', 'Reject', 'Withdraw'])
  // Cancelling waits behind the dots; its dialog stands outside the menu and
  // gives the focus back to the dots.
  await page.getByTestId('pr-more').click()
  await page.getByTestId('pr-detail-cancel').click()
  await expect(page.getByTestId('cancel-request-dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Go back' }).click()
  await expect(page.getByTestId('cancel-request-dialog')).toHaveCount(0)
  await expect(page.getByTestId('pr-more').locator('summary')).toBeFocused()
  // Copying opens a new request with the same item and quantity; nothing is saved.
  await page.getByTestId('pr-more').locator('summary').click()
  await page.getByTestId('pr-copy').click()
  await expect(page).toHaveURL(/origin=earlier_document/)
  await expect(field(page, 'Quantity').locator('input')).toHaveValue('6')
  await page.goto(`/app/procurement/requests/${encodeURIComponent(submitted.id)}`)
  await expect(page.getByTestId('pr-overview')).toContainText('Need by')
  // Needed before today and not ordered yet: said under the day, here and in the list.
  await expect(page.getByTestId('pr-detail-late')).toHaveCount(0)
  await page.route('**/api/procurement/requests', async (route) => {
    const response = await route.fetch()
    const requests = await response.json()
    for (const pr of requests) if (pr.id === submitted.id) for (const line of pr.lines) line.needByDate = '2026-01-05'
    await route.fulfill({ response, json: requests })
  })
  await page.reload()
  await expect(page.getByTestId('pr-detail-late')).toHaveText(/^\d+ days late$/)
  await page.goto('/app/procurement/requests')
  await expect(page.getByTestId(`pr-row-late-${submitted.id}`)).toHaveText(/^\d+ days late$/)
  await page.unroute('**/api/procurement/requests')
  // The request opens by its number as well as by its id (design audit U-08).
  if (submitted.number) {
    await page.goto(`/app/procurement/requests/${encodeURIComponent(submitted.number)}`)
    await expect(page.getByTestId('document-header')).toContainText(submitted.number)
  }
  // A note for colleagues: one line with the newest note, opened to write.
  await expect(page.getByTestId('record-notes-card')).toContainText('Write one for your colleagues')
  await page.getByTestId('record-notes-toggle').click()
  await page.getByTestId('record-note-text').fill('Quoted 3.20 by phone.')
  await page.getByTestId('record-note-text').press('Control+Enter')
  await expect(page.getByTestId('record-note')).toContainText('Quoted 3.20 by phone.')
  await page.getByTestId('record-notes-toggle').click()
  await expect(page.getByTestId('record-notes-toggle')).toContainText('Quoted 3.20 by phone.')
  await page.goto('/app/procurement/requests/PR-NOT-THERE')
  await expect(page.getByTestId('pr-not-found')).toHaveText('Purchase request not found.')
  await page.goto(`/app/procurement/requests/${encodeURIComponent(submitted.id)}`)
  // Withdraw asks first here too; going back changes nothing.
  await page.getByTestId('pr-detail-withdraw').click()
  await expect(page.getByTestId('withdraw-request-dialog')).toContainText(`Withdraw ${number}?`)
  await page.getByRole('button', { name: 'Go back' }).click()
  await expect(page.getByTestId('withdraw-request-dialog')).toHaveCount(0)
  await page.getByTestId('pr-detail-approve').click()
  await expect(page.getByText(`Approved ${number}`)).toBeVisible()
  // Request quotes (sourcing step 3) sits between the main step and Cancel.
  await expect(page.getByTestId('pr-detail-actions').getByRole('button')).toHaveText(['Create purchase order', 'Request quotes'])
  await page.getByTestId('pr-detail-create-po').click()
  await page.getByTestId('pr-convert-dialog').getByRole('button', { name: 'Create purchase order' }).click()
  await expect(page.getByText(new RegExp(`^Created PO-\\S+ from ${number}$`))).toBeVisible()
  await expect.poll(async () => (await api('/api/procurement/orders')).filter((po: { sourceRequest: string }) => po.sourceRequest === submitted.id).length).toBe(1)
  const po = (await api('/api/procurement/orders')).find((order: { sourceRequest: string }) => order.sourceRequest === submitted.id)
  await page.goto(`/app/procurement/orders/${encodeURIComponent(po.id)}`)
  await expect(page.getByTestId('po-line-supplier-override')).toHaveText(flag)
})

// CI run at 00:03 UTC (2026-10-08): the form's default date started on the
// browser's UTC day before the workspace timezone loaded, while the lead-time
// date counted from the workspace day, so they disagreed for five hours a
// night. A browser on UTC at 00:30 UTC must show the workspace day.
test.describe('a browser on UTC just after midnight UTC', () => {
  test.use({ timezoneId: 'UTC' })
  test('the lead-time need-by date counts from the workspace day, and there is no default date', async ({ page, request }) => {
    const headers = await signIn(page, request)
    const ids = await supplierChoiceData(request, headers)
    const now = new Date()
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30))
    await page.clock.setFixedTime(at)
    const { timezone } = await (await request.get('/api/me/localization', { headers })).json()
    const workspaceDay = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
    const inFiveDays = new Date(Date.parse(`${workspaceDay}T12:00:00Z`) + 5 * 86400000).toISOString().slice(0, 10)

    await page.goto('/app/procurement/requests?mode=create')
    await chooseItem(page, ids.withPreferred, `SC-Wrap-${ids.stamp}`)
    await expect(page.getByLabel('Supplier 1')).toHaveValue(ids.acme)
    // No default date to disagree with (design audit L7-09); the lead-time
    // date counts from the workspace day.
    await expect(page.getByLabel('Default need by')).toHaveValue('')
    await expect(field(page, 'Need by').locator('input').first()).toHaveValue(inFiveDays)
  })
})
