import { test, expect, type Browser, type Page } from '@playwright/test'

// A standing instruction seen from the assistant: the list shows what it does
// and when, a dry run comes before it drafts anything, the drafts it left are
// named until someone deals with them, and one click switches it off.
// Runs against the PostgreSQL API started by scripts/browser-receiving-api.mjs,
// whose workspace has two items to order now, one of them without a price.

async function signIn(browser: Browser, session: { token: string; user: unknown }, language: 'en-US' | 'zh-CN') {
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } })
  await context.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const page = await context.newPage()
  await page.route('**/api/me/localization', (route) => route.fulfill({ json: { languagePreference: language, defaultLanguage: 'en-US', effectiveLanguage: language, locale: 'en-US', timezone: 'America/New_York' } }))
  return page
}
const shot = async (page: Page, name: string) => { if (process.env.FLOWCHAIN_SHOTS) await page.screenshot({ path: `${process.env.FLOWCHAIN_SHOTS}/${name}.png` }) }
async function openList(page: Page) {
  await page.getByTestId('ai-more-menu').click()
  await page.getByTestId('ai-standing-instructions').click()
}

test('a standing instruction is listed, run after a dry run, and switched off', async ({ browser, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  const session = await login.json()
  const headers = { Authorization: `Bearer ${session.token}` }
  const rules = async () => (await (await request.get('/api/automation-rules', { headers })).json()).rules
  // A retry reuses the first attempt's database.
  test.skip((await rules()).length > 0, 'The instruction was already set up')

  const page = await signIn(browser, session, 'en-US')
  await page.goto('/app/overview')
  await page.getByTestId('ai-assistant-toggle').click()
  await openList(page)
  await expect(page.getByTestId('ai-instructions-empty')).toHaveText('You have none yet.')

  const spec = { template: 'reorder_drafts', trigger: { frequency: 'weekly', weekday: 1, time: '08:00' } }
  const { fingerprint } = await (await request.post('/api/automation-rules/preview', { headers, data: { spec } })).json()
  expect((await request.post('/api/automation-rules', { headers, data: { spec, fingerprint, sourceText: 'Every Monday, draft what needs reordering' } })).status()).toBe(201)

  await page.getByTestId('ai-instructions-back').click()
  await expect(page.getByTestId('ai-welcome')).toBeVisible()
  await openList(page)
  const row = page.getByTestId('ai-instruction')
  await expect(row).toContainText('Draft purchase requests for what needs reordering')
  await expect(row.getByTestId('ai-instruction-when')).toContainText(/^Every Monday at 08:00 · next \w{3} \d/)
  await expect(row.getByTestId('ai-instruction-last')).toHaveText('Not run yet')

  // The first click shows what it would do; nothing is drafted until the second.
  await row.getByTestId('ai-instruction-run').click()
  await expect(row.getByTestId('ai-instruction-check')).toContainText('Today it would draft 1 request:')
  await expect(row.getByTestId('ai-instruction-check')).toContainText('Browser Packaging Supply · 1 item · $180.00')
  await expect(row.getByTestId('ai-instruction-check')).toContainText('1 item left out')
  expect((await rules())[0].lastRun).toBeNull()
  await shot(page, 'instructions-check')
  await row.getByTestId('ai-instruction-confirm').click()
  await expect(row.getByTestId('ai-instruction-last')).toContainText('1 request drafted')
  await row.getByTestId('ai-instruction-left-out').click()
  await expect(row).toContainText('BROWSER-FILM · no price recorded')
  const [waiting] = (await rules())[0].waitingDrafts.documents
  await expect(row.getByTestId('ai-instruction-drafts')).toContainText(waiting.number)
  await shot(page, 'instructions-ran')

  // The next time the assistant opens it says so first, and the draft says where it came from.
  const zh = await signIn(browser, session, 'zh-CN')
  await zh.goto('/app/overview')
  await zh.getByTestId('ai-assistant-toggle').click()
  const news = zh.getByTestId('ai-instruction-news')
  await expect(news).toHaveText('1 张补货申请草稿等你检查')
  await shot(zh, 'instructions-news-zh')
  await news.click()
  const zhRow = zh.getByTestId('ai-instruction')
  await expect(zhRow.getByTestId('ai-instruction-when')).toContainText('每周一 08:00')
  await shot(zh, 'instructions-list-zh')
  await zhRow.getByRole('button', { name: waiting.number }).click()
  await expect(zh.getByTestId('pr-detail-meta')).toContainText('由定时任务起草')
  await shot(zh, 'instructions-request-zh')

  // Off with one click; on again only after another look.
  await row.getByTestId('ai-instruction-off').click()
  await expect(row).toHaveAttribute('data-state', 'off')
  await expect(row.getByTestId('ai-instruction-when')).toContainText('switched off')
  await row.getByTestId('ai-instruction-on').click()
  await expect(row.getByTestId('ai-instruction-check')).toContainText('Today it would draft nothing.')
  await row.getByTestId('ai-instruction-confirm').click()
  await expect(row).toHaveAttribute('data-state', 'on')

  // Cancelled, the draft no longer waits, and the assistant stops saying so.
  const request_ = await (await request.get(`/api/procurement/requests/${waiting.id}`, { headers })).json()
  const cancelled = await request.post(`/api/procurement/requests/${waiting.id}/cancel`, { headers, data: { expectedVersion: request_.version ?? request_.purchaseRequest?.version, reason: 'Not needed', idempotencyKey: `cancel-${waiting.id}` } })
  expect(cancelled.ok(), await cancelled.text()).toBeTruthy()
  await page.getByTestId('ai-instructions-back').click()
  await page.reload()
  await page.getByTestId('ai-assistant-toggle').click()
  await expect(page.getByTestId('ai-welcome')).toBeVisible()
  await openList(page)
  await expect(row).toBeVisible()
  await expect(row.getByTestId('ai-instruction-drafts')).toHaveCount(0)
  await page.getByTestId('ai-instructions-back').click()
  await expect(page.getByTestId('ai-instruction-news')).toHaveCount(0)
})
