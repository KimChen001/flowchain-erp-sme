import assert from 'node:assert/strict'
import test from 'node:test'
import { auditSummaryText } from '../../src/i18n/auditSummaries.ts'
import { changeRequest, changeSentences, lineProblems, newLineProblems, nothingLeftToShip, orderFields, orderTotal, refusalText, releasedByChange } from '../../src/modules/sales/orderChange.ts'
import { currentSalesOrderLines, nextLineIds, planSalesOrderRevision, removedLineMetadata, revisedOrderData, salesOrderRevisionIssue } from './sales-order-revision.mjs'

// Changing a confirmed sales order (docs/order-changes-history-reverse-design.md §2.3, OC7).
const BATCH = '11111111-2222-4333-8444-555555555555'
const line = (id, ordered, reserved, fulfilled, price = '10', metadata = null) => ({ id: `${BATCH}-${id}`, itemId: `I-${id}`, sku: `SKU-${id}`, itemName: `Item ${id}`, unit: 'pcs', orderedQuantity: ordered, reservedQuantity: reserved, fulfilledQuantity: fulfilled, unitPrice: price, amount: price === null ? null : String(Number(ordered) * Number(price)), metadata })
const [A, B] = ['0001', '0002'].map((id) => `${BATCH}-${id}`)
const held = (id, lineId, reserved, { allocated = '0', consumed = '0', at = '2026-12-01' } = {}) => ({ id, salesOrderLineId: lineId, reservedQuantity: reserved, allocatedQuantity: allocated, consumedQuantity: consumed, releasedQuantity: '0', reservedAt: new Date(at), version: 0 })
const order = (extra = {}) => ({ id: 'SO-1', workflowStatus: 'confirmed', promisedDate: new Date('2027-01-10T12:00:00Z'), metadata: null, lines: [line('0001', '6', '4', '2'), line('0002', '3', '0', '0')], reservations: [held('R-1', A, '4', { consumed: '2' }), held('R-2', A, '2', { at: '2026-12-02' })], shipments: [], ...extra })
const facts = { items: new Map([['I-N', { id: 'I-N', sku: 'NEW', name: 'New item', unit: 'box' }]]) }
const plan = (input, value = order(), given = facts) => planSalesOrderRevision(value, input, given)
const refusedWith = (code, input, value, given) => assert.throws(() => plan(input, value, given), (error) => error.code === code)

test('only a confirmed or held order with something left to ship can be changed', () => {
  assert.equal(salesOrderRevisionIssue(order()), null)
  assert.equal(salesOrderRevisionIssue(order({ workflowStatus: 'on_hold' })), null)
  const codes = ['draft', 'cancelled', 'closed'].map((workflowStatus) => salesOrderRevisionIssue(order({ workflowStatus })).code)
  assert.deepEqual(codes, ['SALES_ORDER_INVALID_STATE', 'SALES_ORDER_INVALID_STATE', 'SALES_ORDER_ALREADY_CLOSED'])
  assert.equal(salesOrderRevisionIssue(order({ lines: [line('0001', '2', '0', '2')] })).code, 'SALES_ORDER_NOTHING_OPEN')
})

test('a lower quantity releases what is reserved beyond it, newest reservation first', () => {
  // 2 of 6 shipped and 4 reserved: at 5 the line still needs 3.
  const lower = plan({ lines: [{ salesOrderLineId: A, quantity: '5' }] })
  assert.deepEqual(lower.releases, [{ reservationId: 'R-2', quantity: '1.0000', expectedReservationVersion: 0 }])
  assert.deepEqual(plan({ lines: [{ salesOrderLineId: A, quantity: '3' }] }).releases.map((row) => [row.reservationId, row.quantity]), [['R-2', '2.0000'], ['R-1', '1.0000']])
  assert.deepEqual(plan({ lines: [{ salesOrderLineId: A, quantity: '8' }] }).releases, [])
  assert.deepEqual([lower.amount, lower.bigger, lower.changes.lines[0].quantity], [{ from: '90.0000', to: '80.0000' }, false, { from: '6.0000', to: '5.0000' }])
  assert.equal(plan({ lines: [{ salesOrderLineId: A, quantity: '8' }] }).bigger, true)
})

test('what has shipped, is on a shipment or is invoiced limits the change', () => {
  refusedWith('SALES_ORDER_QUANTITY_BELOW_SHIPPED', { lines: [{ salesOrderLineId: A, quantity: '1.5' }] })
  refusedWith('SALES_ORDER_LINE_SHIPPED', { lines: [{ salesOrderLineId: A, remove: true }] })
  const shipment = (workflowStatus, postingStatus) => order({ reservations: [held('R-1', A, '4', { consumed: '2', allocated: '1' }), held('R-2', A, '2', { at: '2026-12-02' })], shipments: [{ shipmentNumber: 'DN-1', workflowStatus, postingStatus, lines: [{ salesOrderLineId: A, allocations: [{ status: 'allocated', quantity: '1' }] }] }] })
  refusedWith('SALES_ORDER_LINE_IN_SHIPMENT', { lines: [{ salesOrderLineId: A, quantity: '2.5' }] }, shipment('ready', 'unposted'))
  // Down to what is on the shipment, the rest of the reserved stock goes back.
  assert.deepEqual(plan({ lines: [{ salesOrderLineId: A, quantity: '3' }] }, shipment('ready', 'unposted')).releases.map((row) => [row.reservationId, row.quantity]), [['R-2', '2.0000'], ['R-1', '1.0000']])
  const invoiced = { ...facts, invoices: new Map([[A, 'INV-1']]) }
  refusedWith('SALES_ORDER_PRICE_INVOICED', { lines: [{ salesOrderLineId: A, unitPrice: '9' }] }, order(), invoiced)
  assert.equal(plan({ lines: [{ salesOrderLineId: A, quantity: '5' }, { salesOrderLineId: B, unitPrice: '0' }] }, order(), invoiced).changes.lines.length, 2)
})

test('lines are added with a price, and removed only while others stay', () => {
  const added = plan({ addedLines: [{ itemId: 'I-N', quantity: '2.5', unitPrice: '3.3333' }] })
  assert.deepEqual(added.addedLines, [{ id: `${BATCH}-0003`, itemId: 'I-N', sku: 'NEW', itemName: 'New item', unit: 'box', orderedQuantity: '2.5000', unitPrice: '3.3333', amount: '8.3333' }])
  assert.equal(added.statuses.reservationStatus, 'partially_reserved')
  refusedWith('SALES_ORDER_ITEM_INVALID', { addedLines: [{ itemId: 'I-GONE', quantity: '1', unitPrice: '1' }] })
  refusedWith('SALES_ORDER_PRICE_INVALID', { addedLines: [{ itemId: 'I-N', quantity: '1', unitPrice: '' }] })
  refusedWith('SALES_ORDER_QUANTITY_INVALID', { lines: [{ salesOrderLineId: B, quantity: '0' }] })
  const single = order({ lines: [line('0002', '3', '0', '0')], reservations: [] })
  refusedWith('SALES_ORDER_LINE_REQUIRED', { lines: [{ salesOrderLineId: B, remove: true }] }, single)
  assert.equal(plan({ lines: [{ salesOrderLineId: B, remove: true }], addedLines: [{ itemId: 'I-N', quantity: '1', unitPrice: '1' }] }, single).changes.removed.length, 1)
  // The removed line keeps its row, at 0, and is no longer on the order.
  const gone = plan({ lines: [{ salesOrderLineId: B, remove: true }] })
  assert.deepEqual([gone.lineWrites.get(B), gone.amount.to], [{ orderedQuantity: '0.0000', unitPrice: '10.0000', amount: '0.0000', removed: true }, '60.0000'])
  const metadata = removedLineMetadata(order().lines[1], { actorId: 'U-1', at: new Date('2026-12-23T17:00:00Z') })
  assert.deepEqual([metadata.removedQuantity, currentSalesOrderLines([{ metadata }, { metadata: null }]).length], ['3.0000', 1])
})

test('new lines are read after the lines the order has', () => {
  assert.deepEqual(nextLineIds(order().lines, 2), [`${BATCH}-0003`, `${BATCH}-0004`])
  // Ids of another form are extended, never counted on: theirs may be another order's.
  assert.deepEqual(nextLineIds([{ id: 'SOL-0007' }], 1), ['SOL-0007-0001'])
})

test('an order with nothing left to ship closes, on hold or not, and dates are calendar days', () => {
  const at = new Date('2026-12-23T17:00:00Z'), done = plan({ lines: [{ salesOrderLineId: A, quantity: '2' }, { salesOrderLineId: B, remove: true }] }, order({ workflowStatus: 'on_hold' }))
  const data = revisedOrderData(order({ workflowStatus: 'on_hold' }), done, { actorId: 'U-1', at })
  assert.deepEqual([data.workflowStatus, data.fulfillmentStatus, data.reservationStatus, data.metadata.closeKind], ['closed', 'fully_fulfilled', 'not_reserved', 'shipped'])
  const moved = plan({ promisedDate: '2027-02-01' })
  assert.deepEqual([moved.promisedDate, revisedOrderData(order(), moved, { actorId: 'U-1', at }).promisedDate.toISOString()], [{ from: '2027-01-10', to: '2027-02-01' }, '2027-02-01T12:00:00.000Z'])
  assert.equal(revisedOrderData(order(), moved, { actorId: 'U-1', at }).workflowStatus, undefined)
  assert.equal(plan({ promisedDate: '' }).promisedDate.to, null)
  refusedWith('SALES_ORDER_PROMISED_DATE_INVALID', { promisedDate: '2027-02-30' })
  refusedWith('SALES_ORDER_REVISION_UNCHANGED', { promisedDate: '2027-01-10', lines: [{ salesOrderLineId: A, quantity: '6.00' }] })
  refusedWith('SALES_ORDER_LINE_NOT_FOUND', { lines: [{ salesOrderLineId: 'other', quantity: '1' }] })
  refusedWith('SALES_ORDER_LINE_DUPLICATED', { lines: [{ salesOrderLineId: A, quantity: '5' }, { salesOrderLineId: A, quantity: '4' }] })
})

test('the dialog shows the total, the release and the close the server works out', () => {
  const lines = order().lines, fresh = { key: 'new-1', item: { id: 'I-N', sku: 'NEW', name: 'New item' }, quantity: '2.5', unitPrice: '3.3333' }
  const form = (patch = {}, added = []) => { const base = orderFields(lines, '2027-01-10'); return { ...base, added, lines: Object.fromEntries(lines.map((entry) => [entry.id, { ...base.lines[entry.id], ...(patch[entry.id] || {}) }])) } }
  const cases = [[{ [A]: { quantity: '5' } }], [{ [A]: { quantity: '2' }, [B]: { removed: true } }], [{ [B]: { unitPrice: '0' } }], [{ [A]: { quantity: '9.5', unitPrice: '1.1111' } }, [fresh]], [{ [B]: { removed: true } }, [fresh]]]
  for (const [patch, added] of cases) {
    const fields = form(patch, added), served = plan(changeRequest(lines, fields, '2027-01-10'))
    const released = lines.map((entry) => Number(releasedByChange(entry, fields.lines[entry.id]) || 0)).reduce((sum, value) => sum + value, 0)
    assert.deepEqual([orderTotal(lines, fields), released, nothingLeftToShip(lines, fields)], [served.amount.to, served.releases.reduce((sum, row) => sum + Number(row.quantity), 0), served.statuses.fulfillmentStatus === 'fully_fulfilled'], JSON.stringify(patch))
  }
  assert.equal(changeRequest(lines, form({ [A]: { quantity: '6.0' } }), '2027-01-10'), null)
  assert.deepEqual(lineProblems(lines[0], { quantity: '1', unitPrice: 'x', removed: false }), ['belowShipped', 'unitPrice'])
  assert.deepEqual(newLineProblems({ key: 'n', item: null, quantity: '0', unitPrice: '0' }), ['item', 'quantity'])
})

test('a change reads as sentences in both languages, and a refusal names its figures', () => {
  const { changes } = plan({ lines: [{ salesOrderLineId: A, quantity: '5', unitPrice: '9' }, { salesOrderLineId: B, remove: true }], addedLines: [{ itemId: 'I-N', quantity: '2', unitPrice: '4' }], promisedDate: '' })
  const words = (english) => ({ english, quantity: (value, unit) => `${Number(value)}${unit ? ` ${unit}` : ''}`, money: (value) => `$${Number(value)}`, day: (value) => value })
  assert.deepEqual(changeSentences(changes, words(true)), ['SKU-0001: quantity 6 → 5 pcs; unit price $10 → $9', 'NEW: added, 2 box at $4', 'SKU-0002: removed, was 3 pcs', 'Promised date: 2027-01-10 → not set'])
  assert.deepEqual(changeSentences(changes, words(false)), ['SKU-0001：数量 6 → 5 pcs；单价 $10 → $9', 'NEW：新增 2 box，单价 $4', 'SKU-0002：已移除，原为 3 pcs', '承诺交期：2027-01-10 → 未设置'])
  const refusal = { code: 'SALES_ORDER_LINE_IN_SHIPMENT', details: [{ field: 'lines.0.quantity', shipment: 'DN-1', quantity: '1.0000' }] }
  assert.equal(refusalText(refusal, '', true), '1 are on shipment DN-1, which is not posted. Cancel that shipment first.')
  assert.match(refusalText(refusal, '', false), /有 1 在未过账的发货单 DN-1 上/)
  assert.equal(refusalText({ code: 'SALES_ORDER_VERSION_CONFLICT', details: [] }, '', true), null)
  assert.equal(auditSummaryText({ action: 'sales_order_changed', summary: 'Sales order SO-202612-0001 changed: Customer asked' }, 'zh-CN'), '销售订单 SO-202612-0001 已修改：Customer asked')
})
