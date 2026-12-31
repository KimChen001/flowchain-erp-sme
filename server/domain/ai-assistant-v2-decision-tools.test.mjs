import test from 'node:test'
import assert from 'node:assert/strict'
import { safeParsePartProps } from '../../shared/assistant-protocol.mjs'
import { decisionItemsResult } from './ai-assistant-v2-decision-tools.mjs'
import { AI_ASSISTANT_V2_UI_TOOLS } from './ai-assistant-v2-ui-tools.mjs'

const row = (kind, recordId, fields = {}) => ({ id: `${kind}:${recordId}`, kind, entityType: fields.entityType || 'item', recordId, label: fields.label || recordId, name: fields.name || null, date: fields.date || '2026-11-12', dateKind: fields.dateKind || 'due', overdueDays: fields.overdueDays || 0, detail: {} })

const decisions = {
  available: true,
  canDecide: true,
  supplierEmail: { enabled: true, canSend: true, outbox: true },
  waiting: [
    {
      key: 'purchase_order_overdue:PO-1', returned: true,
      row: row('purchase_order_overdue', 'PO-1', { entityType: 'purchase_order', label: 'PO-202610-0021', name: 'Acme Home Goods', date: '2026-11-06', overdueDays: 6 }),
      draft: { type: 'supplier_follow_up', orderNumber: 'PO-202610-0021', dueDate: '2026-11-06', overdueDays: 6, supplier: { id: 'SUP-1', name: 'Acme Home Goods', contactName: 'Acme order desk', email: 'orders@acme-homegoods.example' }, lines: [{ sku: '85123A', remaining: 120, unit: 'pcs', promisedDate: '2026-11-06' }], moreLines: 0 },
    },
    {
      key: 'reorder_now:ITEM-1',
      row: row('reorder_now', 'ITEM-1', { label: '22065', name: 'Christmas Pudding Trinket Pot', dateKind: 'order_by' }),
      draft: { type: 'purchase_request', itemId: 'ITEM-1', sku: '22065', unit: 'pcs', quantity: 80, raisedToMinimum: true, shortfall: 47, position: 191, reorderPoint: 238, orderByDate: '2026-11-12', supplier: { id: 'SUP-2', name: 'Supplier of 22xxx codes', minimumOrderQuantity: 80, leadTimeDays: 14 }, openRequests: [] },
    },
  ],
  setAside: [
    { key: 'reorder_now:ITEM-2', row: row('reorder_now', 'ITEM-2', { label: '22423' }), decision: 'not_needed', reasonCode: 'seasonal', note: null, returnOn: null, decidedOn: '2026-11-11', decidedBy: { name: 'Sam' }, documentType: null, documentIds: [], documentNumber: null },
  ],
}

test('the assistant reads the same decisions as Today, without any email address or contact name', () => {
  const result = decisionItemsResult(decisions, { include: 'all' })
  assert.equal(result.waitingTotal, 2)
  assert.equal(result.setAsideTotal, 1)
  assert.equal(result.canDecide, true)
  assert.equal(result.supplierEmailOn, true)
  const followUp = result.waiting[0]
  assert.equal(followUp.key, 'purchase_order_overdue:PO-1')
  assert.equal(followUp.returned, true)
  assert.deepEqual(followUp.prepared, {
    type: 'supplier_follow_up', orderNumber: 'PO-202610-0021', supplier: 'Acme Home Goods', dueDate: '2026-11-06', overdueDays: 6, linesStillToReceive: 1,
    lines: [{ sku: '85123A', remaining: 120, unit: 'pcs', promisedDate: '2026-11-06' }], emailOnRecord: true,
  })
  const serialized = JSON.stringify(result)
  assert.ok(!serialized.includes('@'), 'no email address reaches the model')
  assert.ok(!serialized.includes('order desk'), 'no contact name reaches the model')
  assert.deepEqual(result.waiting[1].prepared, {
    type: 'purchase_request', quantity: 80, unit: 'pcs', supplier: 'Supplier of 22xxx codes', raisedToMinimum: true, minimumOrderQuantity: 80, leadTimeDays: 14,
    shortfall: 47, position: 191, reorderPoint: 238, orderByDate: '2026-11-12', openRequests: [],
  })
  assert.deepEqual(result.setAside[0], {
    key: 'reorder_now:ITEM-2', kind: 'reorder_now', label: '22423', name: null, date: '2026-11-12', dateKind: 'due', overdueDays: 0,
    ref: result.setAside[0].ref, decision: 'not_needed', reasonCode: 'seasonal', note: null, returnOn: null, decidedOn: '2026-11-11', decidedBy: 'Sam', documentNumber: null,
  })
})

test('a reorder says when an order placed today would arrive, by the recorded lead time', () => {
  const prepared = decisionItemsResult(decisions, {}, { today: '2026-11-12' }).waiting[1].prepared
  assert.equal(prepared.arrivesIfOrderedToday, '2026-11-26')
  assert.equal(decisionItemsResult(decisions).waiting[1].prepared.arrivesIfOrderedToday, undefined, 'no day without today')
})

test('waiting by default, and a limit', () => {
  const waitingOnly = decisionItemsResult(decisions)
  assert.equal(waitingOnly.setAside, undefined)
  assert.equal(waitingOnly.waiting.length, 2)
  assert.equal(decisionItemsResult(decisions, { limit: 1 }).waiting.length, 1)
  assert.equal(decisionItemsResult(decisions, { include: 'set_aside' }).waiting, undefined)
})

const showDecisions = AI_ASSISTANT_V2_UI_TOOLS.find((tool) => tool.name === 'show_decisions')
const ctxWith = (output, tool = 'decision_items') => ({ results: new Map([['toolu_1', { tool, output }]]) })

test('show_decisions shows the waiting items of a decision_items result as cards', () => {
  const output = decisionItemsResult(decisions)
  const all = showDecisions.build({ source: 'toolu_1' }, ctxWith(output))
  assert.equal(all.component, 'decisions')
  assert.deepEqual(all.props.keys, ['purchase_order_overdue:PO-1', 'reorder_now:ITEM-1'])
  assert.equal(all.props.more, 0)
  const one = showDecisions.build({ source: 'toolu_1', keys: ['reorder_now:ITEM-1'] }, ctxWith(output))
  assert.deepEqual(one.props.keys, ['reorder_now:ITEM-1'])
  assert.equal(one.props.more, 1)
  assert.equal(showDecisions.build({ source: 'toolu_1', keys: ['reorder_now:ITEM-9'] }, ctxWith(output)).error.code, 'unknown_key')
  assert.equal(showDecisions.build({ source: 'toolu_1' }, ctxWith(output, 'attention_list')).error.code, 'wrong_source')
  assert.equal(showDecisions.build({ source: 'toolu_1' }, ctxWith({ ...output, waiting: [] })).error.code, 'nothing_waiting')
})

test('the decisions part carries keys of the drafted kinds only', () => {
  assert.equal(safeParsePartProps('decisions', { keys: ['purchase_order_overdue:UCI-PO-00331'], more: 2 }).success, true)
  // A held supplier invoice has its prepared step on Today too (2026-12-31:
  // its card never showed in the chat).
  assert.equal(safeParsePartProps('decisions', { keys: ['bill_exception:B-1'] }).success, true)
  assert.equal(safeParsePartProps('decisions', { keys: ['bill_to_match:B-1'] }).success, false)
  assert.equal(safeParsePartProps('decisions', { keys: [] }).success, false)
  assert.equal(safeParsePartProps('decisions', { keys: Array.from({ length: 6 }, (_, i) => `reorder_now:I-${i}`) }).success, false)
})

test('a held invoice reads as its differences and causes, never the supplier\'s address', () => {
  const draft = {
    type: 'invoice_exception', invoiceNumber: 'BILL-7', orderNumber: 'PO-202610-0022', currency: 'GBP', step: 'review_price', moreDifferences: 0,
    supplier: { name: 'Acme Home Goods', contactName: 'Order desk', email: 'orders@acme.example' },
    differences: [{ exceptionId: 'EX-1', kind: 'price', cause: 'price_changed', sku: '85123A', unit: 'pcs', expected: 1.27, actual: 1.32, percent: 3.9, evidenceOrder: 'PO-202611-0003' }],
  }
  const result = decisionItemsResult({ available: true, waiting: [{ key: 'bill_exception:INV-1', row: { kind: 'bill_exception', entityType: 'supplier_invoice', recordId: 'INV-1', label: 'BILL-7' }, draft }] })
  const prepared = result.waiting[0].prepared
  assert.equal(prepared.type, 'invoice_exception')
  assert.equal(prepared.step, 'review_price')
  assert.deepEqual([prepared.differences[0].cause, prepared.differences[0].orderPrice, prepared.differences[0].invoicePrice, prepared.differences[0].orderWithInvoicePrice], ['price_changed', 1.27, 1.32, 'PO-202611-0003'])
  assert.equal(prepared.emailOnRecord, true)
  const written = JSON.stringify(result)
  assert.ok(!written.includes('orders@acme.example') && !written.includes('Order desk'))
})

test('counts cover every waiting item, not only the rows listed', () => {
  const invoice = (id, differences) => ({ key: `bill_exception:${id}`, row: { kind: 'bill_exception', entityType: 'supplier_invoice', recordId: id, label: id }, draft: { type: 'invoice_exception', invoiceNumber: id, step: 'ask_supplier', supplier: {}, moreDifferences: 0, differences } })
  const above = { kind: 'price', cause: 'invoice_price', expected: 1, actual: 1.05 }
  const below = { kind: 'price', cause: 'invoice_price', expected: 1, actual: 0.9 }
  const early = { kind: 'quantity', cause: 'not_yet_received' }
  const waiting = [
    ...Array.from({ length: 12 }, (_, at) => invoice(`INV-${at}`, [above])),
    invoice('INV-B', [below, early]),
    invoice('INV-Q', [early]),
    { key: 'purchase_order_overdue:PO-1', row: { kind: 'purchase_order_overdue', recordId: 'PO-1', label: 'PO-1' }, draft: null },
  ]
  const result = decisionItemsResult({ available: true, waiting }, { limit: 5 })
  assert.equal(result.waiting.length, 5)
  assert.equal(result.waitingTotal, 15)
  assert.deepEqual(result.waitingByKind, { bill_exception: 14, purchase_order_overdue: 1 })
  assert.deepEqual(result.heldInvoices, { total: 14, withDifference: { price: 13, quantity: 2 }, byCause: { invoice_price: 13, not_yet_received: 2 }, priceAboveOrder: 12 })
  // The ones past the rows by key, so their cards can be shown; an item to
  // reorder is in the reorder list instead.
  assert.equal(result.alsoWaiting.length, 10)
  assert.equal(result.alsoWaiting.at(-1).key, 'purchase_order_overdue:PO-1')
  assert.deepEqual(showDecisions.build({ source: 'toolu_1', keys: ['purchase_order_overdue:PO-1'] }, ctxWith(result)).props, { source: 'toolu_1', keys: ['purchase_order_overdue:PO-1'], more: 14 })
  assert.deepEqual(showDecisions.build({ source: 'toolu_1' }, ctxWith(result)).props.keys, result.waiting.map((row) => row.key))
  assert.equal(decisionItemsResult({ available: true, waiting: [waiting.at(-1), { key: 'reorder_now:I-1', row: { kind: 'reorder_now', recordId: 'I-1', label: 'I-1' }, draft: null }] }, { limit: 1 }).alsoWaiting, undefined)
  // Without held invoices there is no invoice count.
  assert.equal(decisionItemsResult({ available: true, waiting: waiting.slice(-1) }).heldInvoices, undefined)
})

// 2026-11-20 question set (sme-waiting-approval-en): the decisions hold the
// four prepared kinds only, so the approvals waiting for the user on Today
// come beside them, as Today shows them; other Today rows do not.
test('decision_items also gives the approvals waiting for this user on Today', () => {
  const work = [
    row('purchase_request_to_approve', 'PR-4', { entityType: 'purchase_request', label: 'PR-202611-0004', date: '2026-11-26', dateKind: 'required' }),
    row('purchase_order_to_approve', 'PO-23', { entityType: 'purchase_order', label: 'PO-202611-0023', name: 'Acme Home Goods', date: '2026-12-03' }),
    row('bill_to_approve', 'SI-7', { entityType: 'supplier_invoice', label: 'INV-202611-0007' }),
    row('purchase_order_overdue', 'PO-1', { entityType: 'purchase_order', label: 'PO-202610-0021' }),
    row('sales_order_to_ship', 'SO-1', { entityType: 'sales_order', label: 'SO-202611-0001' }),
  ]
  const result = decisionItemsResult(decisions, {}, { workRows: work })
  assert.equal(result.approvalsTotal, 3)
  assert.deepEqual(result.approvals.map((entry) => [entry.kind, entry.label, entry.ref?.type]), [
    ['purchase_request_to_approve', 'PR-202611-0004', 'purchase_request'],
    ['purchase_order_to_approve', 'PO-202611-0023', 'purchase_order'],
    ['bill_to_approve', 'INV-202611-0007', 'supplier_invoice'],
  ])
  assert.equal(decisionItemsResult(decisions, { limit: 1 }, { workRows: work }).approvals.length, 1)
  assert.equal(decisionItemsResult(decisions, {}, { workRows: [] }).approvalsTotal, 0)
  // Set-aside reads and reads without Today's rows give none.
  assert.equal(decisionItemsResult(decisions, { include: 'set_aside' }, { workRows: work }).approvals, undefined)
  assert.equal(decisionItemsResult(decisions).approvals, undefined)
})
