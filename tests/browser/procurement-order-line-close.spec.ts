import { test, expect } from '@playwright/test'

// The supplier will not send the rest of one line while another line is still
// coming: that remainder is closed on the order's page, with a reason.
// Runs against the PostgreSQL API started by scripts/browser-receiving-api.mjs.
test('what is left of one order line is closed while the other line stays open', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const order = async () => (await request.get('/api/procurement/orders/browser-line-close-po', { headers: { Authorization: `Bearer ${session.token}` } })).json()
  // A retry reuses the first attempt's database, where the line is closed.
  test.skip((await order()).version !== 0, 'The order was already used')
  const shot = async (name: string) => { if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/${name}.png` }) }

  await page.goto('/app/procurement/orders/browser-line-close-po')
  const lines = page.getByTestId('po-line-cards').locator('tbody tr')
  const line = lines.filter({ hasText: 'Browser Item' })
  await expect(line).toContainText('6 to come')
  // Closing what is left is behind the line's dots, not a link on every row.
  await expect(page.getByTestId('po-line-close-browser-line-close-1')).toBeHidden()
  const more = page.getByTestId('po-line-more-browser-line-close-1').locator('summary')
  await line.scrollIntoViewIfNeeded()
  await shot('line-close-before')

  // Going back changes nothing.
  const close = page.getByTestId('po-line-close-browser-line-close-1')
  await more.click()
  await close.click()
  const dialog = page.getByRole('alertdialog', { name: 'Close what is left of this line?' })
  await expect(dialog).toContainText('The remaining 6 ea of BROWSER-SKU will not be received. Goods already received stay in stock, and the other lines are not affected.')
  await shot('line-close-dialog')
  await dialog.getByRole('button', { name: 'Go back' }).click()
  expect((await order()).version).toBe(0)

  await more.click()
  await close.click()
  await page.getByTestId('confirm-dialog-field').fill('Discontinued by the supplier')
  const answer = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/lines/browser-line-close-1/close'))
  await page.getByTestId('confirm-dialog-confirm').click()
  // The answer names the order and its version, never its prices.
  expect(Object.keys(await (await answer).json())).not.toContain('purchaseOrder')
  await expect(page.getByText('Closed the remaining 6 ea of BROWSER-SKU')).toBeVisible()
  await expect(line.getByTestId('po-line-closed-remainder')).toHaveText('6 closed')
  await expect(line.getByTestId('po-line-close-reason')).toHaveText('Discontinued by the supplier')
  await expect(line).not.toContainText('to come')
  // The last line still to come is ended with Close PO, so it offers nothing here.
  await expect(lines.filter({ hasText: 'Browser Liner' })).toContainText('Not received')
  await expect(page.locator('[data-testid^="po-line-more-"]')).toHaveCount(0)
  await expect(page.getByTestId('po-progress')).toContainText('5 ea to come')
  await expect(page.getByTestId('po-next-action')).toHaveCount(0)
  await shot('line-close-after')
  const saved = await order()
  expect([saved.status, saved.lines.map((row: { sku: string; remainingQuantity: string }) => [row.sku, Number(row.remainingQuantity)]).sort()]).toEqual(['partially_received', [['BROWSER-LINER', 5], ['BROWSER-SKU', 0]]])

  // On a phone the closed quantity and its reason stay inside the card.
  await page.setViewportSize({ width: 375, height: 812 })
  await line.scrollIntoViewIfNeeded()
  await expect(line.getByTestId('po-line-closed-remainder')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  await shot('line-close-phone')

  // The same in Chinese, with the reason left as it was typed.
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: 'zh-CN', defaultLanguage: 'en-US', effectiveLanguage: 'zh-CN', locale: 'en-US', timezone: 'America/New_York' } }))
  await page.reload()
  await expect(line.getByTestId('po-line-closed-remainder')).toHaveText('已关闭 6')
  await expect(line.getByTestId('po-line-close-reason')).toHaveText('Discontinued by the supplier')
  await line.scrollIntoViewIfNeeded()
  await shot('line-close-zh')
})
