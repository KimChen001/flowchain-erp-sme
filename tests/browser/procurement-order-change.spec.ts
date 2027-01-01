import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test'

// An issued order is changed on its own page: what makes it bigger waits for
// someone who may approve it, what makes it smaller applies at once, and the
// supplier is sent the new version by hand.
// Runs against the PostgreSQL API started by scripts/browser-receiving-api.mjs.
const PO = '/api/procurement/orders/browser-change-po'

async function signIn(browser: Browser, request: APIRequestContext, email: string) {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: email, email } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  const context = await browser.newContext()
  await context.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  return { page: await context.newPage(), headers: { Authorization: `Bearer ${session.token}` } }
}

test('an issued order is changed, approved, sent to the supplier and changed again', async ({ browser, request }) => {
  const buyer = await signIn(browser, request, 'buyer@example.com')
  const approver = await signIn(browser, request, 'kim@example.com')
  const order = async () => (await request.get(PO, { headers: approver.headers })).json()
  // A retry reuses the first attempt's database, where the order has moved on.
  test.skip((await order()).version !== 0, 'The order was already used')
  const shot = async (page: Page, name: string) => { if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/${name}.png` }) }

  const page = buyer.page
  await page.goto('/app/procurement/orders/browser-change-po')
  await page.getByTestId('po-more').click()
  await page.getByTestId('po-change').click()
  const dialog = page.getByRole('dialog', { name: 'Change PO-202612-0097' })
  await dialog.getByTestId('po-change-save').click()
  await expect(dialog.getByTestId('po-change-message')).toHaveText('Nothing has changed yet.')

  // Not below what arrived, a complete new line, and a reason.
  const crate = dialog.getByTestId('po-change-quantity-browser-change-1')
  await crate.fill('3')
  await dialog.getByTestId('po-change-add').click()
  await dialog.getByTestId('po-change-save').click()
  await expect(crate).toHaveAccessibleDescription('At least 4: that much was received.')
  await expect(dialog.getByTestId('po-change-reason')).toHaveAccessibleDescription('Say why the order changes.')
  // The reason stands first, so it is the first one to put right.
  await expect(dialog.getByTestId('po-change-reason')).toBeFocused()
  await crate.fill('12')
  await dialog.getByRole('combobox', { name: 'Item' }).fill('lid')
  await dialog.getByRole('option', { name: /BROWSER-LID/ }).click()
  await dialog.getByTestId('po-change-new-quantity').fill('3')
  await dialog.getByTestId('po-change-new-price').fill('2.5')
  await dialog.getByTestId('po-change-new-date').fill('2027-01-15')
  await dialog.getByTestId('po-change-reason').fill('Demand is higher than planned')
  await expect(dialog.getByTestId('po-change-total')).toHaveText('Order total$150.00 →$177.50')
  await expect(dialog.getByTestId('po-change-message')).toHaveText('This makes the order bigger, so it needs approval. Until then the order stays as it is.')
  await shot(page, 'change-dialog')
  const answer = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`${PO}/revisions`))
  await dialog.getByRole('button', { name: 'Send for approval' }).click()
  // The answer names the order and the change, never its prices.
  expect(Object.keys(await (await answer).json())).not.toContain('purchaseOrder')
  await expect(page.getByText('Sent the change to PO-202612-0097 for approval')).toBeVisible()

  // The order stays as it is; the buyer can only take the change back.
  const waiting = page.getByTestId('po-waiting-change')
  await expect(waiting.getByTestId('po-waiting-change-list').getByRole('listitem')).toHaveText(['BROWSER-CRATE: quantity 10 → 12 ea', 'BROWSER-LID: new line, 3 ea at $2.50, expected Jan 15, 2027'])
  await expect(waiting.getByTestId('po-waiting-change-total')).toHaveText('Order total $150.00 → $177.50')
  // The card says it waits, so no line under the buttons repeats it.
  await expect(page.getByTestId('po-next-action')).toHaveCount(0)
  await expect(page.getByTestId('po-change')).toHaveCount(0)
  await expect(waiting.getByRole('button')).toHaveText(['Withdraw change'])
  expect(Number((await order()).totalAmount)).toBe(150)
  await shot(page, 'change-waiting')

  // Kim meets it on Today and approves it on the order.
  const desk = approver.page
  await desk.goto('/app/overview')
  await expect(desk.getByText('PO-202612-0097').first()).toBeVisible()
  await shot(desk, 'change-today')
  await desk.goto('/app/procurement/orders/browser-change-po')
  await expect(desk.getByTestId('po-waiting-change').getByRole('button')).toHaveText(['Approve change', 'Reject change'])
  await desk.getByTestId('po-change-approve').click()
  await expect(desk.getByText('Approved the change to PO-202612-0097')).toBeVisible()
  await expect(desk.getByTestId('po-waiting-change')).toHaveCount(0)
  await expect(desk.getByTestId('po-next-action')).toHaveText('Send Rev 1 to the supplier, then mark it sent')
  await expect(desk.getByTestId('po-line-cards').locator('tbody tr')).toHaveCount(3)
  const history = desk.getByTestId('po-revisions')
  await expect(history).toContainText('Rev 1 · Not sent yet')
  await history.getByTestId('po-revisions-toggle').click()
  await expect(history.getByTestId('po-revision')).toContainText(['Rev 1Not sent yet'])
  await expect(history).toContainText('Asked by Bea Buyer')
  await expect(history).toContainText('approved by Kim')
  await history.scrollIntoViewIfNeeded()
  await shot(desk, 'change-history')

  // The order to send says its version and marks what changed.
  await desk.goto('/app/procurement/orders/browser-change-po/document')
  await expect(desk.getByTestId('po-document-revision')).toHaveText('Rev 1')
  await expect(desk.getByTestId('po-document-changes')).toContainText('BROWSER-CRATE: quantity 10 → 12 EA')
  await expect(desk.getByTestId('po-document-line-change')).toHaveText(['Changed in Rev 1', 'New in Rev 1'])
  await shot(desk, 'change-document')
  await desk.goto('/app/procurement/orders/browser-change-po')
  await desk.getByTestId('po-revision-sent').click()
  await desk.getByTestId('confirm-dialog-confirm').click()
  await expect(desk.getByText('Marked Rev 1 of PO-202612-0097 as sent')).toBeVisible()
  await expect(desk.getByTestId('po-revision-sent')).toHaveCount(0)
  await expect(desk.getByTestId('po-next-action')).toHaveCount(0)

  // A smaller order needs no approval.
  await page.reload()
  await page.getByTestId('po-more').click()
  await page.getByTestId('po-change').click()
  await dialog.getByRole('button', { name: 'Remove BROWSER-STRAP · Browser Strap' }).click()
  await dialog.getByTestId('po-change-reason').fill('Straps come with the crates')
  await expect(dialog.getByTestId('po-change-message')).toHaveText('This takes effect when you save it.')
  await dialog.getByRole('button', { name: 'Save change' }).click()
  await expect(page.getByText('Changed PO-202612-0097')).toBeVisible()
  await expect(page.getByTestId('po-line-cards').locator('tbody tr')).toHaveCount(2)
  await page.getByTestId('po-revisions-toggle').click()
  await expect(page.getByTestId('po-revision')).toHaveCount(2)
  await expect(page.getByTestId('po-revision').first()).toContainText('BROWSER-STRAP: removed (was 5 ea)')
  const saved = await order()
  expect([Number(saved.totalAmount), saved.revisions.map((revision: { number: number; status: string }) => [revision.number, revision.status])]).toEqual([127.5, [[1, 'applied'], [2, 'applied']]])

  // On a phone the dialog and the page fit.
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByTestId('po-more').click()
  await page.getByTestId('po-change').click()
  await dialog.getByTestId('po-change-quantity-browser-change-1').fill('20')
  await expect(dialog.getByTestId('po-change-message')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  await shot(page, 'change-phone')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // The same in Chinese, with the reason left as it was typed.
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: 'zh-CN', defaultLanguage: 'en-US', effectiveLanguage: 'zh-CN', locale: 'en-US', timezone: 'America/New_York' } }))
  await page.reload()
  await expect(page.getByTestId('po-next-action')).toHaveText('将第 2 版发给供应商，然后标记为已发送')
  await page.getByTestId('po-revisions-toggle').click()
  await expect(page.getByTestId('po-revision').first()).toContainText('BROWSER-STRAP：已移除')
  await expect(page.getByTestId('po-revision').first()).toContainText('Straps come with the crates')
  await page.getByTestId('po-revisions').scrollIntoViewIfNeeded()
  await shot(page, 'change-zh')
  await page.getByTestId('po-more').click()
  await page.getByTestId('po-change').click()
  await expect(page.getByRole('dialog', { name: '修改 PO-202612-0097' })).toBeVisible()
  await shot(page, 'change-dialog-zh')
})
