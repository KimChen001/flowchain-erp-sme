import { test, expect } from '@playwright/test'

// A draft order is corrected on its own page instead of being cancelled and
// raised again, and one that waits for approval is returned for changes first.
// Runs against the PostgreSQL API started by scripts/browser-receiving-api.mjs.
test('a draft order is edited, submitted, returned for changes and edited again', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const order = async () => (await request.get('/api/procurement/orders/browser-draft-po', { headers: { Authorization: `Bearer ${session.token}` } })).json()
  // A retry reuses the first attempt's database, where the order has moved on.
  test.skip((await order()).version !== 0, 'The draft order was already used')

  await page.goto('/app/procurement/orders/browser-draft-po')
  await page.getByTestId('po-edit-draft').click()
  const dialog = page.getByRole('dialog', { name: 'Edit PO-202612-0099' })
  await expect(dialog.getByLabel('Quantity (EA)').first()).toHaveValue('10')
  await expect(dialog.getByTestId('po-edit-total')).toHaveText('Order total$150.00')

  // Nothing changed, then something that cannot be saved.
  await dialog.getByTestId('po-edit-save').click()
  await expect(dialog.getByTestId('po-edit-message')).toHaveText('Nothing has changed yet.')
  const quantity = dialog.getByTestId('po-edit-quantity-browser-draft-line-1')
  await quantity.fill('0')
  await dialog.getByTestId('po-edit-save').click()
  await expect(quantity).toHaveAccessibleDescription('Enter a number above 0.')
  await expect(quantity).toBeFocused()

  await quantity.fill('12')
  await dialog.getByTestId('po-edit-price-browser-draft-line-1').fill('9.5')
  await dialog.getByTestId('po-edit-date-browser-draft-line-1').fill('2027-01-15')
  await expect(dialog.getByTestId('po-edit-amount-browser-draft-line-1')).toHaveText('$114.00')
  await expect(dialog.getByTestId('po-edit-total')).toHaveText('Order total$150.00 →$164.00')
  if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/edit-desktop.png` })
  const answer = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().endsWith('/api/procurement/orders/browser-draft-po'))
  await dialog.getByTestId('po-edit-save').click()
  // The answer names the order and its version, never its prices.
  expect(Object.keys(await (await answer).json())).not.toContain('purchaseOrder')
  await expect(page.getByText('Saved the changes to PO-202612-0099')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  // The edited line is still the first one.
  await expect(page.getByTestId('po-line-cards').locator('tbody tr').first()).toContainText('BROWSER-SKU')
  await expect(page.getByTestId('po-line-cards').locator('tbody tr').first()).toContainText('$114.00')

  // Waiting for approval it cannot be edited; returned, it says why and can.
  await page.getByTestId('po-action-submit').click()
  await expect(page.getByTestId('po-action-return-for-revision')).toBeVisible()
  await expect(page.getByTestId('po-edit-draft')).toHaveCount(0)
  await page.getByTestId('po-action-return-for-revision').click()
  await page.getByTestId('confirm-dialog-field').fill('Cartons are not needed')
  await page.getByTestId('confirm-dialog-confirm').click()
  await expect(page.getByTestId('po-returned-reason')).toHaveText('Returned for changes: Cartons are not needed')
  if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/returned-desktop.png` })

  // On a phone the dialog fits; the last line cannot be taken off.
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByTestId('po-edit-draft').click()
  await dialog.getByRole('button', { name: 'Remove BROWSER-PR-SKU · Browser Carton' }).click()
  await expect(dialog.getByRole('button', { name: /^Remove / })).toHaveCount(0)
  await expect(dialog.getByTestId('po-edit-total')).toHaveText('Order total$164.00 →$114.00')
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/edit-phone.png` })
  await dialog.getByTestId('po-edit-save').click()
  await expect(dialog).toHaveCount(0)
  const saved = await order()
  expect([saved.status, saved.totalAmount, saved.lines.map((line: { sku: string }) => line.sku)]).toEqual(['draft', '114.0000', ['BROWSER-SKU']])

  // The same in Chinese, with the order's own words left as they were typed.
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: 'zh-CN', defaultLanguage: 'en-US', effectiveLanguage: 'zh-CN', locale: 'en-US', timezone: 'America/New_York' } }))
  await page.reload()
  await expect(page.getByTestId('po-returned-reason')).toHaveText('退回修改： Cartons are not needed')
  await expect(page.getByTestId('po-workflow-actions').getByRole('button')).toHaveText(['提交审批', '修改订单'])
  // What ends the order waits behind the dots.
  await page.getByTestId('po-more').click()
  await expect(page.getByTestId('po-action-cancel')).toHaveText('取消采购订单')
  await page.keyboard.press('Escape')
  await page.getByTestId('po-edit-draft').click()
  await expect(page.getByRole('dialog', { name: '修改 PO-202612-0099' }).getByTestId('po-edit-form')).toContainText('订单总额$114.00')
  if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/edit-zh.png` })
})
