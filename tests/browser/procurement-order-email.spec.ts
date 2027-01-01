import { test, expect, type Page } from '@playwright/test'

// An approved order is emailed to its supplier from its own page, and is
// issued by the same click. Only where the workspace turned supplier email on.
// Runs against the PostgreSQL API started by scripts/browser-receiving-api.mjs.
const PO = '/api/procurement/orders/browser-email-po'

test('an approved order is sent to the supplier in one click, and issued', async ({ browser, request }) => {
  const signIn = async (email: string) => (await request.post('/api/auth/login', { data: { company: 'Browser Company', name: email, email } })).json()
  const session = await signIn('kim@example.com')
  const settings = { Authorization: `Bearer ${(await signIn('ada@example.com')).token}` }
  const headers = { Authorization: `Bearer ${session.token}` }
  const context = await browser.newContext()
  await context.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const page = await context.newPage()
  const order = async () => (await request.get(PO, { headers })).json()
  const shot = async (target: Page, name: string) => { if (process.env.FLOWCHAIN_SHOTS) await target.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/${name}.png` }) }
  // A retry reuses the first attempt's database, where the order has moved on.
  test.skip((await order()).status !== 'approved', 'The order was already used')
  const review = (await (await request.get('/api/settings-runtime', { headers: settings })).json()).review
  const supplierEmail = async (on: boolean) => {
    const saved = await request.patch('/api/settings-runtime/review', { headers: settings, data: { settings: { ...review, supplierFollowUpEmail: on } } })
    expect(saved.ok(), await saved.text()).toBeTruthy()
  }

  // Off: the page is as it was, with Mark as issued as its blue button.
  await page.goto('/app/procurement/orders/browser-email-po')
  await expect(page.getByTestId('po-action-issue')).toBeVisible()
  await expect(page.getByTestId('po-email-open')).toHaveCount(0)

  await supplierEmail(true)
  try {
    await page.reload()
    await expect(page.getByTestId('po-email-open')).toHaveText('Send to supplier')
    // Mark as issued waits behind the dots, for an order sent some other way.
    await expect(page.getByTestId('po-action-issue')).toBeHidden()
    await page.getByTestId('po-more').click()
    await expect(page.getByTestId('po-action-issue')).toHaveText('Mark as issued')
    await page.keyboard.press('Escape')
    await shot(page, 'email-order')

    await page.getByTestId('po-email-open').click()
    const dialog = page.getByRole('dialog', { name: 'Send PO-202612-0096 to Harbor Mail Supply' })
    await expect(dialog.getByTestId('po-email-to')).toHaveValue('orders@harbor-mail.test')
    await expect(dialog.getByTestId('po-email-subject')).toHaveValue(/^Purchase order PO-202612-0096 from /)
    await expect(dialog.getByTestId('po-email-message')).toHaveValue(/^Dear Dana Ruiz,/)
    await expect(dialog.getByTestId('po-email-order')).toHaveText('The order goes under the message: 2 lines, $150.00.')
    await shot(page, 'email-dialog')
    // The supplier reads Chinese: the message and the labels do, the address stays.
    await dialog.getByRole('button', { name: '中文' }).click()
    await expect(dialog.getByTestId('po-email-message')).toHaveValue(/^Dana Ruiz，您好：/)
    await dialog.getByRole('button', { name: 'English' }).click()
    // Another address is said, and nothing can be sent to half of one.
    await dialog.getByTestId('po-email-to').fill('dana@')
    await expect(dialog.getByTestId('po-email-send')).toBeDisabled()
    await dialog.getByTestId('po-email-to').fill('dana@harbor-mail.test')
    await expect(dialog.getByTestId('po-email-not-on-record')).toBeVisible()
    await dialog.getByTestId('po-email-to').fill('orders@harbor-mail.test')
    await expect(dialog.getByTestId('po-email-not-on-record')).toHaveCount(0)
    await dialog.getByTestId('po-email-message').fill('Hello Dana, the order is below.')

    // On a phone the dialog fits.
    await page.setViewportSize({ width: 375, height: 812 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    await expect(dialog.getByTestId('po-email-send')).toBeInViewport()
    await shot(page, 'email-phone')
    await page.setViewportSize({ width: 1280, height: 720 })

    const answer = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`${PO}/email`))
    await expect(dialog.getByTestId('po-email-send')).toHaveText('Send to orders@harbor-mail.test')
    await dialog.getByTestId('po-email-send').click()
    expect(await (await answer).json()).toMatchObject({ repeated: false, marked: true, to: 'orders@harbor-mail.test' })
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText(/PO-202612-0096.*It is now issued\./)).toBeVisible()
    await expect(page.getByTestId('po-email-open')).toHaveCount(0)
    await expect(page.getByTestId('po-progress')).not.toContainText('Not issued yet')
    expect((await order()).status).toBe('issued')
    await shot(page, 'email-sent')

    // A change made afterwards is sent the same way.
    const version = (await order()).version
    const changed = await request.post(`${PO}/revisions`, { headers, data: { expectedVersion: version, idempotencyKey: 'browser-email-less', reason: 'We need fewer', lines: [{ purchaseOrderLineId: 'browser-email-1', quantity: '8' }] } })
    expect(changed.ok(), await changed.text()).toBeTruthy()
    await page.reload()
    await expect(page.getByTestId('po-email-open')).toHaveText('Send Rev 1 to supplier')
    await expect(page.getByTestId('po-next-action')).toHaveCount(0)
    await shot(page, 'email-revision')
    await page.getByTestId('po-email-open').click()
    await expect(page.getByTestId('po-email-message')).toHaveValue(/Rev 1 is below and replaces the version you have/)
    await page.getByTestId('po-email-send').click()
    await expect(page.getByTestId('po-email-open')).toHaveCount(0)
    expect((await order()).metadata.revisionSent).toBe(true)
  } finally {
    await supplierEmail(false)
  }
})
