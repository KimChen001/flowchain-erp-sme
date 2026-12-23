import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPurchaseOrderDocument } from '../../shared/business-documents.mjs'
import { earlierReceivedQuantity } from '../../src/domain/receiving/earlierReceived.ts'
import { nextOpenAction, notInvoicedOf } from '../../src/modules/purchasing/components/purchaseOrderStory.ts'
import { receiptsNotInvoiced } from './ai-assistant-v2-money-tools.mjs'
import { importedReceivedQuantity, isImportedHistory } from './imported-history.mjs'
import { buildOperationsControlTowerV2 } from './operations-control-tower-v2.mjs'
import { purchaseOrderLinesProjection, purchaseOrderListProjection } from './purchase-order-lines-projection.mjs'

// Goods received before their order was imported moved no stock and may be
// invoiced in the system used before, so nothing may ask for that invoice.
const imported = { grn: 'R1', po: 'PO-1', importedHistory: true, lines: [{ grnLineId: 'RL1', poLineId: 'L1', acceptedQty: 4 }] }
const live = { grn: 'R2', po: 'PO-1', lines: [{ grnLineId: 'RL2', poLineId: 'L1', acceptedQty: 6 }] }

test('an imported receipt is known by its mark, stored or mapped', () => {
  assert.deepEqual([{ metadata: { historical: true } }, imported, live, { metadata: null }, null].map(isImportedHistory), [true, true, false, false, false])
  assert.equal(importedReceivedQuantity([imported, live], 'L1'), 4)
  assert.equal(importedReceivedQuantity([imported, live], 'L2'), 0)
})

test('what came in before the import waits for no invoice, unless one here is for it', () => {
  assert.equal(earlierReceivedQuantity([imported, live], [], 'L1'), 4)
  assert.equal(earlierReceivedQuantity([imported, live], []), 4)
  assert.equal(earlierReceivedQuantity([imported, live], [], 'L2'), 0)
  assert.equal(earlierReceivedQuantity([imported, live], [{ relatedGrn: 'R1' }], 'L1'), 0)
  // 10 ordered, 4 before the import, 6 received and invoiced here: nothing left.
  const line = { ordered: 10, accepted: 10, invoiced: 6, unit: 'ea' }
  assert.equal(notInvoicedOf([{ ...line, earlier: 4 }]), null)
  assert.equal(notInvoicedOf([line]).quantity, 4)
  assert.equal(nextOpenAction({ receivable: false, lines: [{ ...line, invoiced: 0, earlier: 4 }], invoices: [] }).remaining.quantity, 6)
  assert.equal(nextOpenAction({ receivable: false, lines: [{ ...line, invoiced: 0, earlier: 10 }], invoices: [] }).kind, 'done_before_import')
})

test('the assistant and the work list leave it out of received, not invoiced', () => {
  const receipt = (id, extra) => ({ id, documentNumber: id, poId: 'PO-1', arrivedAt: new Date('2026-12-01'), lines: [{ id: `${id}-L`, purchaseOrderLineId: 'L1', acceptedQty: '4' }], ...extra })
  const facts = { linkedReceipts: new Set(), linkedLines: new Set(), orderLines: new Map([['L1', 2]]), orders: new Map([['PO-1', { number: 'PO-1', currency: 'USD' }]]) }
  assert.deepEqual(receiptsNotInvoiced([receipt('OLD', { metadata: { historical: true } }), receipt('NEW')], facts).map((row) => row.receipt), ['NEW'])
  const waiting = (receivingDocs, received) => buildOperationsControlTowerV2({ purchaseOrders: [{ po: 'PO-1', number: 'PO-1', status: 'partially_received', supplier: 'Acme', currency: 'USD', lines: [{ poLineId: 'L1', sku: 'A', quantityOrdered: 20, quantityReceived: received, unitPrice: 2 }] }], receivingDocs }).items.filter((item) => item.category === 'received_not_invoiced')
  assert.equal(waiting([imported], 4).length, 0)
  assert.match(waiting([imported, live], 10)[0].reason, /未开票数量 6/)
})

test('the order list and the order lines keep what the rule needs', () => {
  const snapshot = { receivingDocs: [imported, live], supplierInvoices: [{ id: 'I1', relatedGrn: 'R1', lines: [] }] }
  const [first, second] = purchaseOrderListProjection(snapshot).receivingDocs
  assert.deepEqual([first.lines, second.lines], [[{ poLineId: 'L1', acceptedQty: 4 }], undefined])
  const lines = purchaseOrderLinesProjection(snapshot)
  assert.deepEqual(lines.receivingDocs[0], { grn: 'R1', po: 'PO-1', lines: [{ poLineId: 'L1', acceptedQty: 4 }], importedHistory: true })
  assert.deepEqual(lines.receivingDocs[1], { grn: 'R2', po: 'PO-1', lines: [{ poLineId: 'L1' }] })
  assert.equal(lines.supplierInvoices[0].relatedGrn, 'R1')
})

test('the printed order carries the number the supplier knows', () => {
  const order = { id: 'po', orderNumber: 'PO-202611-0001', status: 'issued', currency: 'USD', lines: [] }
  const document = buildPurchaseOrderDocument({ order: { ...order, importedNumber: '4501', orderDate: '2026-11-03T12:00:00.000Z' }, access: { prices: true } })
  assert.deepEqual([document.number, document.earlierNumber, document.orderDate], ['PO-202611-0001', '4501', '2026-11-03'])
  const own = buildPurchaseOrderDocument({ order, access: { prices: true } })
  assert.deepEqual([own.earlierNumber, own.orderDate], [null, null])
})
