import { test, expect, type Page } from '@playwright/test'

// A delivery with rejected goods: its receipt asks what happens with them. The
// supplier is asked to replace some, the others are taken off the order.
// Runs against the PostgreSQL API started by scripts/browser-receiving-api.mjs.
const PO = '/api/procurement/orders/browser-reject-po'

test('rejected goods are replaced by the supplier or taken off the order', async ({ browser, request }) => {
  const signIn = async (email: string) => (await request.post('/api/auth/login', { data: { company: 'Browser Company', name: email, email } })).json()
  const session = await signIn('kim@example.com')
  const settings = { Authorization: `Bearer ${(await signIn('ada@example.com')).token}` }
  const headers = { Authorization: `Bearer ${session.token}` }
  const order = async () => (await request.get(PO, { headers })).json()
  // A retry reuses the first attempt's database, where the order has moved on.
  test.skip((await order()).status !== 'issued', 'The order was already used')
  const post = async (path: string, data: object) => {
    const answer = await request.post(path, { headers, data: { idempotencyKey: `browser-reject-${path}`, ...data } })
    expect(answer.ok(), await answer.text()).toBeTruthy()
    return answer.json()
  }
  const { entityId: receipt } = await post('/api/procurement/receiving', { poId: 'browser-reject-po', warehouseId: 'browser-warehouse', arrivedAt: new Date().toISOString(), lines: [
    { purchaseOrderLineId: 'browser-reject-1', acceptedQuantity: '8', rejectedQuantity: '2', rejectionReason: 'Crushed corners', location: 'D-01' },
    { purchaseOrderLineId: 'browser-reject-2', acceptedQuantity: '4', rejectedQuantity: '1', rejectionReason: 'Wrong size', location: 'D-01' },
  ] })
  await post(`/api/procurement/receiving/${receipt}/submit`, { expectedVersion: 0 })
  await post(`/api/procurement/receiving/${receipt}/post`, { expectedVersion: 1 })

  const review = (await (await request.get('/api/settings-runtime', { headers: settings })).json()).review
  const supplierEmail = async (on: boolean) => {
    const saved = await request.patch('/api/settings-runtime/review', { headers: settings, data: { settings: { ...review, supplierFollowUpEmail: on } } })
    expect(saved.ok(), await saved.text()).toBeTruthy()
  }
  const context = await browser.newContext()
  await context.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const page = await context.newPage()
  const shot = async (target: Page, name: string) => { if (process.env.FLOWCHAIN_SHOTS) await target.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/${name}.png` }) }
  const state = page.getByTestId('rejected-goods-state')

  // Supplier email is off: the letter is there to copy.
  await page.goto(`/app/procurement/receiving/${receipt}`)
  await expect(state).toHaveText('2 items rejected. What happens with them?')
  await page.getByTestId('rejected-goods-ask').click()
  await expect(page.getByTestId('rejected-letter-send')).toHaveText('Copy')
  await expect(page.getByTestId('rejected-letter-to')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await supplierEmail(true)
  try {
    await page.reload()
    // One of the two is not wanted any more.
    await page.getByTestId('rejected-goods-off').click()
    const off = page.getByTestId('rejected-off-form')
    await expect(off.getByTestId('rejected-off-line')).toHaveCount(2)
    const line = (name: string) => off.getByTestId('rejected-off-line').filter({ hasText: name })
    await expect(line('Browser Crate')).toContainText('10 → 8')
    await expect(line('Browser Lid')).toContainText('5 → 4')
    await line('Browser Crate').getByRole('checkbox').uncheck()
    await shot(page, 'rejected-off')
    await page.getByTestId('rejected-off-confirm').click()
    await expect(page.getByTestId('rejected-goods-taken-off')).toContainText('taken off PO-202612-0095.')
    const revised = await order()
    expect(Object.fromEntries(revised.lines.map((entry: { sku: string; orderedQuantity: string }) => [entry.sku, entry.orderedQuantity]))).toEqual({ 'BROWSER-CRATE': '10.0000', 'BROWSER-LID': '4.0000' })
    expect(revised.metadata.revisionNumber).toBe(1)

    // The supplier replaces the other. The order does not change.
    await expect(state).toContainText('What happens with them?')
    await page.getByTestId('rejected-goods-ask').click()
    const dialog = page.getByRole('dialog', { name: 'Ask Harbor Mail Supply to replace them' })
    await expect(dialog.getByTestId('rejected-letter-to')).toHaveValue('orders@harbor-mail.test')
    await expect(dialog.getByTestId('rejected-letter-subject')).toHaveValue(/^Purchase order PO-202612-0095: please replace 2 EA Browser Crate$/)
    await expect(dialog.getByTestId('rejected-letter-listed')).toContainText('Crushed corners')
    await expect(dialog.getByTestId('rejected-letter-listed')).not.toContainText('Wrong size')
    await dialog.getByRole('button', { name: '中文' }).click()
    await expect(dialog.getByTestId('rejected-letter-message')).toHaveValue(/请安排补发/)
    await dialog.getByRole('button', { name: 'English' }).click()
    await page.setViewportSize({ width: 375, height: 812 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    await expect(dialog.getByTestId('rejected-letter-send')).toBeInViewport()
    await shot(page, 'rejected-letter-phone')
    await page.setViewportSize({ width: 1280, height: 720 })
    await expect(dialog.getByTestId('rejected-letter-send')).toHaveText('Send to orders@harbor-mail.test')
    await dialog.getByTestId('rejected-letter-send').click()
    await expect(dialog).toHaveCount(0)
    await expect(state).toContainText('PO-202612-0095 waits for them.')
    await expect(page.getByTestId('rejected-goods-ask')).toHaveCount(0)
    await expect(page.getByTestId('rejected-goods-off')).toBeVisible()
    expect((await order()).version).toBe(revised.version)
    await shot(page, 'rejected-asked')
  } finally {
    await supplierEmail(false)
    await context.close()
  }
})
