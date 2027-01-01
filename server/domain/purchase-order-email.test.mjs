import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPurchaseOrderDocument, documentSettingsSeed } from '../../shared/business-documents.mjs'
import { orderEmailDrafts, orderEmailStep, purchaseOrderEmail } from './purchase-order-email.mjs'

// The email that carries a purchase order to its supplier: the same facts as
// the printed document, in plain text and in HTML, whatever the person wrote
// above them.
const build = (order = {}, overrides = {}) => buildPurchaseOrderDocument({
  order: {
    id: 'PO-77', orderNumber: 'PO-2026-0077', status: 'approved', supplierId: 'SUP-1', currency: 'EUR', totalAmount: '1234.5600', expectedDate: '2026-11-03T00:00:00.000Z', metadata: {},
    lines: [
      { id: 'L1', itemId: 'ITEM-1', sku: 'VAL-10', itemName: 'Brass <valve> & cap', orderedQuantity: '1000.0000', unit: 'EA', unitPrice: '1.0012', amount: '1001.2340', requestedDate: '2026-11-01' },
      { id: 'L2', itemId: 'ITEM-2', sku: 'HOSE-2', itemName: 'Hose', orderedQuantity: '2.5000', unit: 'M', unitPrice: '93.3300', amount: '233.3260', requestedDate: null },
    ],
    ...order,
  },
  supplier: { id: 'SUP-1', name: 'Harbor Supply', metadata: { contactName: 'Dana Ruiz', email: 'orders@harbor.example', bankAccountNumber: '000111222333', taxIdentificationNumber: 'TAX-998877' } },
  warehouse: { id: 'WH-1', code: 'OAK', name: 'Oakland DC' },
  supplierSkus: [{ itemId: 'ITEM-1', supplierSku: 'HS-VAL-10' }],
  letterhead: documentSettingsSeed.letterhead,
  template: { ...documentSettingsSeed.purchaseOrder, termsText: 'Deliver to dock 4.\nNo substitutes.' },
  workspace: { name: 'Harbor Goods' },
  access: { prices: true },
  ...overrides,
})

test('the email holds the order as the document does, in text and in HTML', () => {
  const { text, html } = purchaseOrderEmail({ document: build(), message: 'Dear Dana,\n\nSee below.' })
  assert.ok(text.startsWith('Dear Dana,\n\nSee below.\n'))
  for (const body of [text, html]) {
    for (const fact of ['PO-2026-0077', 'Harbor Goods', 'Oakland DC', 'VAL-10', 'HS-VAL-10', '1,000 EA', '2.5 M', 'EUR', '1.0012', '1,001.234', '93.33', '1,234.56', 'Nov 3, 2026', 'Nov 1, 2026', 'Deliver to dock 4.']) assert.ok(body.includes(fact), fact)
    // What is on the supplier's record but not on the document stays out.
    for (const hidden of ['000111222333', 'TAX-998877', 'undefined', 'null', 'NaN']) assert.equal(body.includes(hidden), false, hidden)
  }
  assert.ok(text.includes('Brass <valve> & cap'))
})

test('nothing written in a record or in the message becomes markup', () => {
  const { html } = purchaseOrderEmail({ document: build(), message: 'Hi <img src=x onerror=alert(1)>\nbye' })
  assert.ok(html.includes('Hi &lt;img src=x onerror=alert(1)&gt;<br>bye'))
  assert.ok(html.includes('Brass &lt;valve&gt; &amp; cap'))
  assert.doesNotMatch(html, /<img|<valve>/)
})

test('the language changes the labels, never a figure or a date', () => {
  const { text } = purchaseOrderEmail({ document: build(), message: '您好', language: 'zh-CN' })
  for (const fact of ['采购订单', '1,000 EA', '1,234.56', 'Nov 3, 2026', 'PO-2026-0077']) assert.ok(text.includes(fact), fact)
  assert.doesNotMatch(text, /Purchase order|Quantity|Unit price/i)
})

test('a changed order says its version and what changed', () => {
  const document = build({ status: 'issued', issuedAt: '2026-12-01T12:00:00.000Z', revisions: [{ id: 'R1', number: 1, status: 'applied', effectiveAt: '2026-12-02T10:00:00.000Z', sentAt: null, changes: { lines: [{ purchaseOrderLineId: 'L1', sku: 'VAL-10', quantity: { from: '900.0000', to: '1000.0000' }, unit: 'EA', unitPrice: { from: '1.0012', to: '1.0012' } }], added: [], removed: [], warehouse: null } }] })
  const drafts = orderEmailDrafts(document)
  assert.equal(drafts['en-US'].subject, 'Purchase order PO-2026-0077 Rev 1 from Harbor Goods')
  assert.match(drafts['en-US'].message, /Rev 1 is below and replaces the version you have/)
  assert.match(drafts['zh-CN'].message, /第 1 版见下文/)
  for (const body of Object.values(purchaseOrderEmail({ document, message: 'x' }))) {
    assert.ok(body.includes('Rev 1'))
    assert.match(body, /VAL-10: quantity 900 → 1,000/)
  }
})

test('the message is signed by who sends it, and by the company', () => {
  const drafts = orderEmailDrafts(build(), { sender: 'Kim Lee' })
  assert.ok(drafts['en-US'].message.endsWith('\n\nThank you,\nKim Lee\nHarbor Goods'))
  assert.ok(drafts['zh-CN'].message.endsWith('\n\n谢谢！\nKim Lee\nHarbor Goods'))
})

test('the message starts with the contact on record, or without a name', () => {
  assert.match(orderEmailDrafts(build())['en-US'].message, /^Dear Dana Ruiz,\n\nPlease find our purchase order PO-2026-0077 below\./)
  assert.equal(orderEmailDrafts(build())['zh-CN'].subject, '采购订单 PO-2026-0077（Harbor Goods）')
  const nobody = orderEmailDrafts(build({}, { supplier: { id: 'SUP-1', name: 'Harbor Supply', metadata: {} } }))
  assert.match(nobody['en-US'].message, /^Dear Sir or Madam,/)
  assert.match(nobody['zh-CN'].message, /^您好：/)
})

test('only an approved order, or a version the supplier was not sent, can be sent', () => {
  const step = (status, metadata = {}) => orderEmailStep({ status, metadata })
  assert.equal(step('approved'), 'issue')
  assert.equal(step('approved', { revisionNumber: 1, revisionSent: false }), 'issue')
  for (const status of ['issued', 'partially_received']) {
    assert.equal(step(status), null)
    assert.equal(step(status, { revisionNumber: 2, revisionSent: false }), 'revision')
    assert.equal(step(status, { revisionNumber: 2, revisionSent: true }), null)
  }
  for (const status of ['draft', 'pending_approval', 'fully_received', 'closed', 'cancelled']) assert.equal(step(status, { revisionNumber: 1, revisionSent: false }), null, status)
  assert.equal(orderEmailStep(null), null)
})
