import { test, expect } from '@playwright/test'
import { openReceiptRecord, receiptMenuAction } from './receipt-page'

// Receives an issued PO on the desktop and posts the receipt against the real
// PostgreSQL API started by scripts/browser-receiving-api.mjs, which enables
// receiving posting and leaves mobile operations off.
test('a manager receives an issued purchase order on the desktop and posts the receipt', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { company: 'Browser Company', name: 'Kim', email: 'kim@example.com' } })
  expect(login.ok()).toBeTruthy()
  const session = await login.json()
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token)
    localStorage.setItem('flowchain:current-user', JSON.stringify(user))
  }, session)
  const api = async (path: string) => (await request.get(path, { headers: { Authorization: `Bearer ${session.token}` } })).json()
  const capabilities = await api('/api/capabilities')
  expect(capabilities.capabilities.find((entry: { id: string }) => entry.id === 'mobile-operations')?.enabled).toBe(false)

  await page.goto('/app/procurement/orders/browser-receive-po')
  await page.getByTestId('po-action-receive').click()
  await expect(page).toHaveURL(/\/app\/procurement\/receiving\/new\?po=browser-receive-po$/)
  const form = page.getByTestId('receiving-form')
  await expect(form).toBeVisible()
  // The list of orders to receive has one thing to do per row, so a click
  // anywhere on the row starts that order's receipt.
  await page.goto('/app/procurement/receiving/new')
  const toReceive = page.getByTestId('receiving-po-chooser-row').filter({ has: page.locator('a[href$="?po=browser-receive-po"]') })
  await toReceive.locator('td').last().click()
  await expect(page).toHaveURL(/\/app\/procurement\/receiving\/new\?po=browser-receive-po$/)
  await expect(form).toBeVisible()
  await expect(form.getByLabel('Receiving warehouse')).toHaveValue('browser-warehouse')
  await expect(form.getByTestId('receiving-form-line')).toContainText('BROWSER-SKU')
  // A new receipt says where its prefilled values came from.
  await expect(form.getByTestId('receiving-prefill-warehouse')).toHaveText(/^(Purchase order warehouse|Your default warehouse|Your only warehouse)$/)
  await expect(form.getByTestId('receiving-prefill-arrival')).toHaveText('Now')
  // The reason is asked once something is rejected, and what is rejected comes
  // off the accepted quantity until the person types their own.
  await expect(form.getByLabel('Accepted BROWSER-SKU')).toHaveValue('8')
  await expect(form.getByLabel('Rejection reason BROWSER-SKU')).toHaveCount(0)
  await form.getByLabel('Rejected BROWSER-SKU').fill('2')
  await expect(form.getByLabel('Accepted BROWSER-SKU')).toHaveValue('6')
  await expect(form.getByLabel('Rejection reason BROWSER-SKU')).toBeVisible()
  await form.getByLabel('Rejected BROWSER-SKU').fill('0')
  await expect(form.getByLabel('Accepted BROWSER-SKU')).toHaveValue('8')
  await expect(form.getByLabel('Rejection reason BROWSER-SKU')).toHaveCount(0)
  await form.getByLabel('Accepted BROWSER-SKU').fill('4')
  await form.getByLabel('Rejected BROWSER-SKU').fill('1')
  await form.getByTestId('receiving-form-save').click()
  // The message sits under the field it is about, and focus goes there.
  await expect(form.getByLabel('Rejection reason BROWSER-SKU')).toHaveAccessibleDescription('Enter a reason for the rejected quantity.')
  await expect(form.getByLabel('Rejection reason BROWSER-SKU')).toBeFocused()
  await expect(form.getByTestId('receiving-form-errors')).toHaveText('Check the highlighted fields.')
  await form.getByLabel('Rejection reason BROWSER-SKU').fill('Carton crushed in transit')
  await form.getByLabel('Location BROWSER-SKU').fill('B-02')
  await form.getByTestId('receiving-form-save').click()

  // The draft opens in the receiving workbench; edit it, then post it.
  await expect(page.getByTestId('receiving-workbench')).toBeVisible()
  await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible()
  // Whoever may post it does so from the draft; submitting it for someone
  // else to post is in the menu.
  await expect(page.getByTestId('receiving-primary-action')).toHaveText('Post receipt')
  await expect(page.getByTestId('receiving-submit-draft')).toBeHidden()
  await page.getByTestId('receiving-edit-draft').click()
  await expect(page.getByTestId('receiving-form')).toBeVisible()
  // Editing a saved receipt shows its saved values, with no prefill labels.
  await expect(page.getByTestId('receiving-prefill-arrival')).toHaveCount(0)
  await expect(page.getByLabel('Accepted BROWSER-SKU')).toHaveValue('4')
  await expect(page.getByLabel('Rejection reason BROWSER-SKU')).toHaveValue('Carton crushed in transit')
  await page.getByLabel('Accepted BROWSER-SKU').fill('5')
  // Saving and posting is one go: the receipt opens with what the posting
  // changes. Cancel leaves it a draft that can still be edited, and a reload
  // does not ask again.
  await expect(page.getByTestId('receiving-form-post')).toHaveText('Save and post')
  await page.getByTestId('receiving-form-post').click()
  await expect(page.getByTestId('balance-impact')).toContainText('0 → 5')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('receiving-edit-draft')).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('receiving-workbench')).toBeVisible()
  await expect(page.getByTestId('impact-preview')).toHaveCount(0)
  await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible()
  // The rejected quantity shows its recorded reason.
  await expect(page.getByTestId('receiving-line-rejection-reason')).toHaveText('Reason: Carton crushed in transit')
  await page.getByTestId('receiving-primary-action').click()
  await expect(page.getByTestId('impact-preview')).toBeVisible()
  await expect(page.getByTestId('balance-impact')).toContainText('0 → 5')
  await page.getByTestId('confirm-receiving-action').click()
  await expect(page.getByText('Posted', { exact: true }).first()).toBeVisible()
  await openReceiptRecord(page, 'reconciliation')
  await expect(page.getByText(/Movements · 1/)).toBeVisible()
  await openReceiptRecord(page, 'evidence')
  await expect(page.getByText(/Audit · 4/)).toBeVisible()
  // Posted, it has one status: no "Workflow: Ready to post" beside "Posted".
  await expect(page.getByText('Workflow', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Ready to post', { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('receiving-ready-note')).toHaveCount(0)
  // The receipt's creation is recorded, not posted.
  await page.getByTestId('receiving-evidence-toggle').click()
  await expect(page.getByTestId('evidence-event').filter({ hasText: 'Receipt created' }).first()).toContainText('Recorded')

  const po = await api('/api/procurement/orders/browser-receive-po')
  expect(po.status).toBe('partially_received')
  expect(po.lines[0].receivedQuantity).toBe('5.0000')
  expect(po.lines[0].remainingQuantity).toBe('3.0000')
  const receipts = (await api('/api/procurement/receiving?poId=browser-receive-po')).items
  expect(receipts).toHaveLength(1)
  expect(receipts[0].documentNumber).toMatch(/^GRN-\d{6}-\d{4,}$/)
  expect(receipts[0]).toMatchObject({ workflowStatus: 'ready_for_receiving', postingStatus: 'posted', acceptedQuantity: '5.0000', rejectedQuantity: '1.0000' })

  await page.goto('/app/procurement/receiving')
  const row = page.getByTestId('receiving-record-list').locator('tr', { hasText: receipts[0].documentNumber })
  // A receipt is found by what came in, too.
  const search = page.getByPlaceholder('Receipt, order, supplier or item')
  await search.fill('no-such-item')
  await expect(row).toHaveCount(0)
  await search.fill('browser-sku')
  await expect(row).toBeVisible()
  await expect(row).toBeVisible()
  await expect(row.getByTestId('receipt-posting-status')).toHaveText('Posted')
  await expect(row).toContainText('Browser Warehouse')

  // The supplier drops the last 3. A receipt started by mistake is cancelled,
  // then the PO is closed and offers no more receiving.
  const stray = await (await request.post('/api/procurement/receiving', { headers: { Authorization: `Bearer ${session.token}` }, data: { poId: 'browser-receive-po', warehouseId: 'browser-warehouse', idempotencyKey: `stray-${Date.now()}`, lines: [{ purchaseOrderLineId: po.lines[0].id, acceptedQuantity: '1', location: 'B-02' }] } })).json()
  await page.goto(`/app/procurement/receiving/${stray.entityId}`)
  // Submitted only: the page says it is not posted yet and puts Post receipt first.
  await receiptMenuAction(page, 'receiving-submit-draft')
  await expect(page.getByText('Ready to post', { exact: true }).first()).toBeVisible()
  await expect(page.getByTestId('receiving-ready-note')).toContainText('Post the receipt to add the accepted quantity to stock')
  await expect(page.getByTestId('receiving-primary-action')).toHaveText('Post receipt')
  await receiptMenuAction(page, 'receiving-cancel')
  await page.getByTestId('confirm-dialog-field').fill('Started by mistake')
  await page.getByTestId('confirm-dialog-confirm').click()
  await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible()
  await expect(page.getByTestId('receiving-cancel')).toHaveCount(0)

  await page.goto('/app/procurement/orders/browser-receive-po')
  await page.getByTestId('po-more').click()
  await page.getByTestId('po-action-close').click()
  await page.getByTestId('confirm-dialog-field').fill('Supplier cancelled the remaining 3')
  await page.getByTestId('confirm-dialog-confirm').click()
  await expect(page.getByText('Closed', { exact: true }).first()).toBeVisible()
  await expect(page.getByTestId('po-action-receive')).toHaveCount(0)
  const closed = await api('/api/procurement/orders/browser-receive-po')
  expect(closed.status).toBe('closed')
  expect(closed.lines[0].receivedQuantity).toBe('5.0000')
})
