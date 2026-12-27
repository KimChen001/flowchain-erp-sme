import { test, expect } from '@playwright/test'

// A PO command refused because the order changed elsewhere (another user, or
// the mobile approval) says so in plain words and reloads the order, instead
// of leaving buttons for the version the page no longer matches. Runs against
// the PostgreSQL API started by scripts/browser-receiving-api.mjs; only the
// refused command is stubbed, the page and its reload read the real API.
test('a PO action refused for a stale version says the order changed and reloads it', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  await page.route('**/api/procurement/orders/browser-po/close', (route) => route.fulfill({
    status: 409,
    json: { code: 'SYNC_VERSION_CONFLICT', message: 'Purchase order changed concurrently.', entityId: 'browser-po', expectedVersion: 0, currentVersion: 1, availableActions: ['reload'] },
  }))

  await page.goto('/app/procurement/orders/browser-po')
  await page.getByTestId('po-more').click()
  await expect(page.getByTestId('po-action-close')).toBeVisible()
  // The detail reloads only its own order.
  const reload = page.waitForRequest((req) => req.method() === 'GET' && req.url().endsWith('/api/purchase-orders-workbench/browser-po'))
  await page.getByTestId('po-action-close').click()
  await page.getByTestId('confirm-dialog-field').fill('Supplier stopped the line')
  await page.getByTestId('confirm-dialog-confirm').click()
  await reload
  await expect(page.getByText('This purchase order was changed elsewhere, so nothing was done. It has been reloaded; check it and try again.')).toBeVisible()
  await page.getByTestId('po-more').click()
  await expect(page.getByTestId('po-action-close')).toBeEnabled()
})

// A role that may not see the audit log (a buyer) is told so on the order's
// history, and a failed read says it failed: neither reads as "no changes".
test("an order's history says when it cannot be shown", async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  let answer = { status: 403, json: { code: 'AUTHORIZATION_PERMISSION_DENIED', message: 'The actor is not authorized to perform this operation.' } }
  await page.route('**/api/audit-log?*', (route) => route.fulfill(answer))
  const history = page.getByTestId('document-history')

  await page.goto('/app/procurement/orders/browser-po')
  await expect(history).toContainText('Your role cannot see this history.')
  await expect(history).not.toContainText('0 records')
  answer = { status: 500, json: { code: 'INTERNAL_ERROR', message: 'Internal error.' } }
  await page.reload()
  await expect(history).toContainText('The history could not be loaded. Refresh to try again.')

  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: 'zh-CN', defaultLanguage: 'en-US', effectiveLanguage: 'zh-CN', locale: 'en-US', timezone: 'America/New_York' } }))
  await page.reload()
  await expect(history).toContainText('历史记录加载失败，请刷新重试。')
})
