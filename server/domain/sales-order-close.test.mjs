import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { SALES_ORDER_CLOSE_REASONS as SHOWN_REASONS, closeReasonInLanguage } from '../../src/i18n/salesOrderCloseReasons.ts'
import { auditSummaryText } from '../../src/i18n/auditSummaries.ts'
import { SALES_ORDER_STAGES, salesOrderStage, salesOrderStageHint } from '../../src/modules/sales/salesOrderStatus.ts'
import { timelineSummary } from '../../src/modules/sales/outboundTimeline.ts'
import { salesOrderReportAmount } from '../repositories/db-sales-order-read-repository.mjs'
import {
  SALES_ORDER_CLOSE_REASONS,
  closeReasonText,
  closedByShipping,
  closedLines,
  remainderCloseIssues,
  remainderClosedLineMetadata,
  remainderClosedOrderData,
  reopenIssue,
  reopenedByReversal,
  reopenedLineMetadata,
  reopenedOrderData,
  salesOrderCloseKind,
} from './sales-order-close.mjs'

// Closing what is left of a sales order (docs/order-changes-history-reverse-design.md §2.3).
const line = (id, ordered, reserved, fulfilled, metadata = null) => ({ id, sku: `SKU-${id}`, unit: 'pcs', orderedQuantity: ordered, reservedQuantity: reserved, fulfilledQuantity: fulfilled, metadata })
const order = (workflowStatus, lines, metadata = null) => ({ id: 'SO-1', workflowStatus, metadata, lines })
const codes = (value) => remainderCloseIssues(value).map((issue) => issue.code)
const at = new Date('2026-12-23T16:00:00Z')

test('only an open order that shipped in part has a remainder to close', () => {
  const part = [line('A', '6', '2', '2'), line('B', '3', '0', '3')]
  assert.deepEqual(codes(order('confirmed', part)), [])
  assert.deepEqual(codes(order('on_hold', part)), [])
  assert.deepEqual(codes(order('confirmed', [line('A', '6', '2', '0')])), ['SALES_ORDER_NOTHING_SHIPPED'])
  assert.deepEqual(codes(order('confirmed', [line('A', '6', '0', '6')])), ['SALES_ORDER_NOTHING_OPEN'])
  assert.deepEqual(codes(order('draft', part)), ['SALES_ORDER_INVALID_STATE'])
  assert.deepEqual(codes(order('cancelled', part)), ['SALES_ORDER_INVALID_STATE'])
  assert.deepEqual(codes(order('closed', part)), ['SALES_ORDER_ALREADY_CLOSED'])
  // Ordered less shipped, reserved or not; a line shipped in full has none.
  assert.deepEqual(closedLines(order('confirmed', part)), [{ salesOrderLineId: 'A', sku: 'SKU-A', unit: 'pcs', closedQuantity: '4.0000' }])
})

test('closing records who, when and why, and reopening takes exactly that away', () => {
  const before = order('on_hold', [line('A', '6', '2', '2', { source: 'web' })], { channel: 'phone' })
  const closed = remainderClosedOrderData(before, { reasonCode: 'cannot_supply', note: 'Out of season', actorId: 'U1', at })
  assert.deepEqual([closed.workflowStatus, closed.reservationStatus], ['closed', 'not_reserved'])
  assert.deepEqual(closed.metadata, { channel: 'phone', closedAt: at.toISOString(), closedById: 'U1', closeKind: 'remainder', closeReason: 'cannot_supply', closeNote: 'Out of season', statusBeforeClose: 'on_hold' })
  const closedLine = remainderClosedLineMetadata(before.lines[0], '4.0000', at)
  assert.deepEqual(closedLine, { source: 'web', closedQuantity: '4.0000', closedAt: at.toISOString() })
  const after = { ...before, ...closed }
  assert.equal(salesOrderCloseKind(after), 'remainder')
  assert.equal(reopenIssue(after), null)
  // Back to where it was: an order on hold is on hold again.
  assert.deepEqual(reopenedOrderData(after), { workflowStatus: 'on_hold', metadata: { channel: 'phone' } })
  assert.deepEqual(reopenedLineMetadata({ metadata: closedLine }), { source: 'web' })
  assert.equal(reopenIssue(order('confirmed', [])).code, 'SALES_ORDER_INVALID_STATE')
})

test('the last shipment closes the order; taking it back opens the order again', () => {
  const confirmed = order('confirmed', [], { channel: 'web' })
  assert.deepEqual(closedByShipping(confirmed, 'partially_fulfilled', { actorId: 'U1', at }), {})
  const data = closedByShipping(confirmed, 'fully_fulfilled', { actorId: 'U1', at })
  assert.deepEqual(data, { workflowStatus: 'closed', metadata: { channel: 'web', closedAt: at.toISOString(), closedById: 'U1', closeKind: 'shipped' } })
  const shipped = { ...confirmed, ...data }
  assert.equal(salesOrderCloseKind(shipped), 'shipped')
  assert.equal(reopenIssue(shipped).code, 'SALES_ORDER_NOTHING_OPEN')
  assert.deepEqual(reopenedByReversal(shipped), { workflowStatus: 'confirmed', metadata: { channel: 'web' } })
  // An order that never closed (shipped before this rule) keeps its status.
  assert.deepEqual(reopenedByReversal(confirmed), {})
})

test('a report counts what shipped of a closed order, and the whole of any other', () => {
  const lines = [{ orderedQuantity: 6, fulfilledQuantity: 2, amount: 60 }, { orderedQuantity: 3, fulfilledQuantity: 3, amount: 9 }]
  assert.equal(salesOrderReportAmount({ workflowStatus: 'confirmed', totalAmount: 69, lines }), 69)
  assert.equal(salesOrderReportAmount({ workflowStatus: 'closed', totalAmount: 69, lines }), 29)
  // Shipped in full: the whole order.
  assert.equal(salesOrderReportAmount({ workflowStatus: 'closed', totalAmount: 9, lines: [lines[1]] }), 9)
  // An amount never recorded stays unknown.
  assert.equal(salesOrderReportAmount({ workflowStatus: 'closed', totalAmount: null, lines: [{ ...lines[0], amount: null }, lines[1]] }), null)
})

test('the reasons read the same on the server and on screen, in both languages', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(SHOWN_REASONS).map(([code, [english]]) => [code, english])), { ...SALES_ORDER_CLOSE_REASONS })
  for (const [, chinese] of Object.values(SHOWN_REASONS)) assert.match(chinese, /[㐀-鿿]/)
  const recorded = closeReasonText({ reasonCode: 'substituted', note: 'SKU-9 instead' })
  assert.equal(recorded, 'Substituted with another item: SKU-9 instead')
  assert.equal(closeReasonInLanguage(recorded, 'en-US'), recorded)
  assert.equal(closeReasonInLanguage(recorded, 'zh-CN'), '已用其他物料替代：SKU-9 instead')
  assert.equal(closeReasonInLanguage(closeReasonText({ reasonCode: 'cannot_supply', note: '' }), 'zh-CN'), '剩余数量无法供货')

  // The order timeline and the audit log.
  const row = { eventType: 'sales_order_remainder_closed', entityType: 'SalesOrder', summary: `SO-1 · ${recorded}` }
  assert.equal(timelineSummary(row, { language: 'zh-CN' }), 'SO-1 · 已用其他物料替代：SKU-9 instead')
  assert.equal(timelineSummary(row, { language: 'en-US' }), row.summary)
  const audit = { action: 'sales_order_remainder_closed', summary: `Sales order SO-202612-0001 closed with quantity not shipped: ${recorded}` }
  assert.equal(auditSummaryText(audit, 'en-US'), audit.summary)
  assert.equal(auditSummaryText(audit, 'zh-CN'), '已关闭销售订单 SO-202612-0001 的剩余数量：已用其他物料替代: SKU-9 instead')
  assert.equal(auditSummaryText({ summary: 'Sales order SO-202612-0001 reopened.' }, 'zh-CN'), '销售订单 SO-202612-0001 已重新打开。')
})

test('the order list shows Closed for a remainder close and Fulfilled for an order shipped in full', () => {
  const closed = { workflowStatus: 'closed', reservationStatus: 'not_reserved', fulfillmentStatus: 'partially_fulfilled' }
  assert.deepEqual(SALES_ORDER_STAGES[salesOrderStage(closed)].label, ['Closed', '已关闭'])
  assert.deepEqual(salesOrderStageHint(closed), ['Partly fulfilled', '部分履约'])
  const shipped = { ...closed, fulfillmentStatus: 'fully_fulfilled' }
  assert.equal(salesOrderStage(shipped), 'fully_fulfilled')
  assert.equal(salesOrderStageHint(shipped), null)
})

test('the order page closes with a listed reason and reopens after a confirmation', () => {
  const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
  const page = read('src/modules/sales/OutboundWorkbench.tsx'), panel = read('src/modules/sales/SalesOrderClosePanel.tsx')
  assert.match(page, /a\.canCloseRemainder && \{ testId: "open-close-order"/)
  assert.match(page, /a\.canReopen && \(/)
  assert.match(page, /if \(confirmed\) await lifecycle\("reopen"\)/)
  // A note is needed only when the reason is none of the listed ones.
  assert.match(panel, /reasonCode !== "other" \|\| note\.trim\(\)/)
  assert.match(panel, /\/close-preview/)
})
