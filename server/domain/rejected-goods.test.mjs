import test from 'node:test'
import assert from 'node:assert/strict'
import { REJECTED_TAKEN_OFF_ACTION, isWaitedFor, orderHasMore, rejectedGoodsOf, takeOffOrderChange } from './rejected-goods.mjs'
import { replacementDrafts, replacementEmail, replacementListText } from './rejected-goods-email.mjs'

// What an order still waits for because a receipt turned it away, and the
// letter that asks the supplier to replace it.
const order = (lines, status = 'partially_received') => ({ id: 'PO-1', status, lines: lines.map(([id, ordered, received, extra = {}]) => ({ id, sku: id, orderedQuantity: ordered, receivedQuantity: received, unit: 'EA', ...extra })) })
const receipt = (lines, extra = {}) => ({ id: 'GRN-1', postingStatus: 'posted', lines: lines.map(([id, poLine, rejected, reason]) => ({ id, purchaseOrderLineId: poLine, sku: poLine, itemName: `Item ${poLine}`, unit: 'EA', rejectedQty: rejected, metadata: reason ? { rejectionReason: reason } : {} })), ...extra })
const waiting = (...args) => rejectedGoodsOf(...args).map((line) => line.waitingQuantity)

test('the order waits for what was rejected, and never for more than it has open', () => {
  const goods = rejectedGoodsOf({ receivingDocument: receipt([['r1', 'A', '5', 'Crushed'], ['r2', 'B', '0']]), purchaseOrder: order([['A', '120', '115'], ['B', '3', '3']]) })
  assert.deepEqual(goods.map((line) => [line.sku, line.rejectedQuantity, line.waitingQuantity, line.orderedQuantity, line.reason]), [['A', '5.0000', '5.0000', '120.0000', 'Crushed']])
  // Two of the five came again; then all of them.
  assert.deepEqual(waiting({ receivingDocument: receipt([['r1', 'A', '5']]), purchaseOrder: order([['A', '120', '117']]) }), ['3.0000'])
  assert.deepEqual(waiting({ receivingDocument: receipt([['r1', 'A', '5']]), purchaseOrder: order([['A', '120', '120']], 'fully_received') }), ['0.0000'])
  // Two receipt lines of one order line share what is open on it.
  assert.deepEqual(waiting({ receivingDocument: receipt([['r1', 'A', '2'], ['r2', 'A', '2']]), purchaseOrder: order([['A', '10', '7']]) }), ['2.0000', '1.0000'])
  // A fraction stays exact.
  assert.deepEqual(waiting({ receivingDocument: receipt([['r1', 'A', '0.3']]), purchaseOrder: order([['A', '1', '0.9']]) }), ['0.1000'])
})

test('nothing is waited for on a receipt or an order that is over', () => {
  const purchaseOrder = order([['A', '10', '5']])
  for (const extra of [{ postingStatus: 'unposted' }, { postingStatus: 'reversed' }]) assert.deepEqual(waiting({ receivingDocument: receipt([['r1', 'A', '5']], extra), purchaseOrder }), ['0.0000'])
  for (const status of ['closed', 'cancelled']) assert.deepEqual(waiting({ receivingDocument: receipt([['r1', 'A', '5']]), purchaseOrder: { ...purchaseOrder, status } }), ['0.0000'])
})

test('what was taken off the order is no longer waited for', () => {
  const audits = [{ action: REJECTED_TAKEN_OFF_ACTION, metadata: { lines: [{ receivingLineId: 'r1', quantity: '5.0000' }] } }, { action: 'something_else', metadata: { lines: [{ receivingLineId: 'r2', quantity: '1.0000' }] } }]
  const goods = rejectedGoodsOf({ receivingDocument: receipt([['r1', 'A', '5'], ['r2', 'B', '1']]), purchaseOrder: order([['A', '115', '100'], ['B', '4', '3']]), audits })
  assert.deepEqual(goods.map((line) => [line.waitingQuantity, line.takenOffQuantity]), [['0.0000', '5.0000'], ['1.0000', '0.0000']])
  assert.deepEqual(goods.map(isWaitedFor), [false, true])
})

test('taking goods off lowers the order line, or removes one that is then empty', () => {
  const purchaseOrder = order([['A', '120', '115'], ['B', '4', '0']])
  const lines = [{ purchaseOrderLineId: 'A', waitingQuantity: '2.0000' }, { purchaseOrderLineId: 'A', waitingQuantity: '3.0000' }, { purchaseOrderLineId: 'B', waitingQuantity: '4.0000' }]
  assert.deepEqual(takeOffOrderChange(purchaseOrder, lines), [{ purchaseOrderLineId: 'A', quantity: '115.0000' }, { purchaseOrderLineId: 'B', remove: true }])
})

test('an order with nothing else on it is told apart', () => {
  const rejected = [{ purchaseOrderLineId: 'A', waitingQuantity: '4.0000' }]
  assert.equal(orderHasMore(order([['A', '4', '0']]), rejected), false)
  assert.equal(orderHasMore(order([['A', '10', '0']]), rejected), true)
  assert.equal(orderHasMore(order([['A', '5', '1']]), rejected), true)
  assert.equal(orderHasMore(order([['A', '4', '0'], ['B', '1', '0']]), rejected), true)
})

const facts = (lines, extra = {}) => ({ orderNumber: 'PO-2026-0077', receiptNumber: 'GRN-202701-0003', receivedDay: '2027-01-01', contactName: 'Dana Ruiz', companyName: 'Harbor Goods', sender: 'Kim Lee', lines, ...extra })
const valve = { sku: 'VAL-10', itemName: 'Brass <valve>', unit: 'EA', waitingQuantity: '5.0000', reason: 'Cracked', supplierSku: 'HS-VAL-10' }
const hose = { sku: 'HOSE-2', itemName: 'Hose', unit: 'M', waitingQuantity: '2.5000', reason: null, supplierSku: null }

test('the letter says what was rejected and that the order waits for it', () => {
  const one = replacementDrafts(facts([valve]))
  assert.equal(one['en-US'].subject, 'Purchase order PO-2026-0077: please replace 5 EA Brass <valve>')
  assert.equal(one['zh-CN'].subject, '采购订单 PO-2026-0077：请补发 5 EA Brass <valve>')
  assert.match(one['en-US'].message, /^Dear Dana Ruiz,\n\nYour delivery for our purchase order PO-2026-0077 arrived on Jan 1, 2027\./)
  assert.match(one['en-US'].message, /The order stays open for them\./)
  assert.ok(one['en-US'].message.endsWith('\n\nThank you,\nKim Lee\nHarbor Goods'))
  assert.match(one['zh-CN'].message, /^Dana Ruiz，您好：/)
  const several = replacementDrafts(facts([valve, hose], { contactName: '', receivedDay: null }))
  assert.equal(several['en-US'].subject, 'Purchase order PO-2026-0077: please replace rejected goods')
  assert.match(several['en-US'].message, /^Dear Sir or Madam,\n\nYour delivery for our purchase order PO-2026-0077 has arrived\./)
  assert.match(several['zh-CN'].message, /^您好：/)
})

test('the list carries every line in text and in HTML, and no markup from a record', () => {
  const { text, html } = replacementEmail({ facts: facts([valve, hose]), message: 'Hi <b>Dana</b>' })
  for (const body of [text, html]) {
    for (const fact of ['PO-2026-0077', 'GRN-202701-0003', 'VAL-10', 'HS-VAL-10', '5 EA', 'Cracked', 'HOSE-2', '2.5 M']) assert.ok(body.includes(fact), fact)
    for (const hidden of ['undefined', 'null', 'NaN']) assert.equal(body.includes(hidden), false, hidden)
  }
  assert.ok(html.includes('Hi &lt;b&gt;Dana&lt;/b&gt;') && html.includes('Brass &lt;valve&gt;'))
  // A column nobody filled is left out.
  assert.doesNotMatch(replacementListText(facts([hose])), /Your part no\.|Reason/)
  assert.match(replacementListText(facts([valve]), { language: 'zh-CN' }), /拒收数量: 5 EA\n {3}原因: Cracked/)
})
