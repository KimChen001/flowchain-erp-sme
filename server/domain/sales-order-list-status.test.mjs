import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SALES_ORDER_STAGES, salesOrderStage, salesOrderStageHint } from '../../src/modules/sales/salesOrderStatus.ts'
import { outboundOrderStatuses } from './outbound-transaction-policy.mjs'
import { salesOrderStageWhere } from './sales-order-stage.mjs'
import { createSalesOrderReadService } from './sales-order-workbench-service.mjs'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const identity = { authenticated: true, tenantId: 'T', userId: 'U', role: 'manager' }
const order = (workflowStatus, reservationStatus, fulfillmentStatus) => ({ workflowStatus, reservationStatus, fulfillmentStatus })
const label = (statuses, language = 0) => SALES_ORDER_STAGES[salesOrderStage(statuses)].label[language]
const hint = (statuses) => salesOrderStageHint(statuses)?.[0] ?? null

test('the sales order list shows one status per order, never "Not reserved" for a shipped order', () => {
  // Shipping uses up the reservations, so a shipped order stores not_reserved.
  const shipped = order('confirmed', 'not_reserved', 'fully_fulfilled')
  assert.equal(label(shipped), 'Fulfilled')
  assert.equal(label(shipped, 1), '已履约')
  assert.equal(hint(shipped), null)

  assert.equal(label(order('draft', 'not_reserved', 'not_fulfilled')), 'Draft')
  assert.equal(label(order('confirmed', 'not_reserved', 'not_fulfilled')), 'Confirmed')
  assert.equal(label(order('confirmed', 'partially_reserved', 'not_fulfilled')), 'Partly reserved')
  assert.equal(label(order('confirmed', 'fully_reserved', 'not_fulfilled')), 'Ready to ship')
  assert.equal(label(order('cancelled', 'not_reserved', 'not_fulfilled')), 'Cancelled')
  // Part shipped: the hint says whether stock is held for the rest.
  assert.equal(label(order('confirmed', 'fully_reserved', 'partially_fulfilled')), 'Partly fulfilled')
  assert.equal(hint(order('confirmed', 'fully_reserved', 'partially_fulfilled')), 'Stock reserved')
  assert.equal(hint(order('confirmed', 'not_reserved', 'partially_fulfilled')), null)
  // On hold: the hint says how far the order had got.
  assert.equal(label(order('on_hold', 'partially_reserved', 'partially_fulfilled')), 'On hold')
  assert.equal(hint(order('on_hold', 'partially_reserved', 'partially_fulfilled')), 'Partly fulfilled')
  assert.equal(hint(order('on_hold', 'partially_reserved', 'not_fulfilled')), 'Partly reserved')
  assert.equal(hint(order('on_hold', 'not_reserved', 'not_fulfilled')), null)
})

test('every status the outbound policy can store gives one labelled status in both languages', () => {
  const shapes = [[[4, 0, 0]], [[4, 2, 0]], [[4, 4, 0]], [[4, 0, 2]], [[4, 2, 2]], [[4, 0, 4]], [[4, 0, 4], [3, 0, 0]], [[4, 4, 0], [3, 0, 0]], [[4, 0, 4], [3, 3, 0]]]
  for (const workflowStatus of ['draft', 'confirmed', 'on_hold', 'closed', 'cancelled']) {
    for (const quantities of shapes) {
      const lines = quantities.map(([orderedQuantity, reservedQuantity, fulfilledQuantity]) => ({ orderedQuantity, reservedQuantity, fulfilledQuantity }))
      const statuses = { workflowStatus, ...outboundOrderStatuses(lines) }
      const stage = SALES_ORDER_STAGES[salesOrderStage(statuses)]
      assert.ok(stage, JSON.stringify(statuses))
      assert.match(stage.label[0], /^[A-Z][a-z ]+$/)
      assert.match(stage.label[1], /[㐀-鿿]/)
      if (statuses.fulfillmentStatus === 'fully_fulfilled' && workflowStatus === 'confirmed') assert.equal(stage.label[0], 'Fulfilled')
      const extra = salesOrderStageHint(statuses)
      if (extra) assert.notEqual(extra[0], stage.label[0])
    }
  }
})

test('the sales order list follows the purchase order list: one status column, amount, promised date, 50 a page', () => {
  const source = read('src/modules/sales/OutboundWorkbench.tsx')
  const list = source.slice(source.indexOf('function OrderList()'), source.indexOf('const DEMAND_FILTERS'))
  assert.match(source, /const ORDER_LIST_PAGE_SIZE = 50;/)
  assert.match(list, /pageSize = ORDER_LIST_PAGE_SIZE/)
  // One status column, marked as the phone card's status.
  assert.match(list, /data-card-status="">\{copy\("状态"\)\}<\/th>/)
  assert.doesNotMatch(list, /copy\("预留状态"\)\]|copy\("履约状态"\)\]/)
  assert.doesNotMatch(list, /<Badge value=\{row\.reservationStatus\}/)
  assert.match(list, /\{copy\("订单金额"\)\}<\/th>/)
  assert.match(list, /\{copy\("承诺交期"\)\}<\/th>/)
  assert.match(list, /<ListPager /)
  // The order detail's tables become phone cards too.
  assert.match(source, /ref=\{listTableCardsRef\} data-testid="sales-order-lines-table"/)
  assert.match(source, /<div className=\{tableScrollClass\} ref=\{listTableCardsRef\}>/)

  const sales = read('src/modules/sales/Page.tsx')
  // Order evidence pages 50 as well, so the same orders read the same pages.
  assert.match(sales, /const EVIDENCE_PAGE_SIZE = 50;/)
  // A shipped order reads "Fulfilled" / 已履约 there too, not "Completed".
  assert.match(sales, /"fulfilled": "已履约"/)
  assert.match(sales, /StatusChip label=\{copy\(orderStatusLabel\(order\)\)\}/)
  // The Shipment risks card: "3,548 / Sales orders", the list's own term.
  assert.match(sales, /label=\{say\("Sales orders", "销售订单"\)\} value=\{figure\(summary\?\.totalOrders, qty\)\}/)
  assert.doesNotMatch(sales, /"Customer order"/)
})

// Whether a stored order is one a database filter selects.
const selects = (where, statuses) => Object.entries(where).every(([field, rule]) => {
  if (typeof rule === 'string') return statuses[field] === rule
  if (rule.notIn) return !rule.notIn.includes(statuses[field])
  return statuses[field] !== rule.not
})

test('choosing a status lists exactly the orders that show it', () => {
  const stages = Object.keys(SALES_ORDER_STAGES)
  for (const workflow of ['draft', 'confirmed', 'on_hold', 'closed', 'cancelled'])
    for (const reservation of ['not_reserved', 'partially_reserved', 'fully_reserved'])
      for (const fulfillment of ['not_fulfilled', 'partially_fulfilled', 'fully_fulfilled']) {
        const stored = order(workflow, reservation, fulfillment)
        const shown = salesOrderStage(stored)
        assert.deepEqual(stages.filter((stage) => selects(salesOrderStageWhere(stage), stored)), [shown], JSON.stringify(stored))
        // The two that stand for several statuses.
        assert.equal(selects(salesOrderStageWhere('to_fulfill'), stored), ['confirmed', 'partially_reserved', 'ready_to_ship'].includes(shown))
        assert.equal(selects(salesOrderStageWhere('unshipped'), stored), ['confirmed', 'partially_reserved', 'ready_to_ship', 'partially_fulfilled'].includes(shown))
      }
  for (const none of ['', 'nonsense', 'toString']) assert.equal(salesOrderStageWhere(none), null)
})

test('the order list reads the status from its address, next to the filters old links still carry', async () => {
  const seen = []
  const prisma = {
    user: { findFirst: async () => ({
      id: 'U', tenantId: 'T', role: 'manager', status: 'active', rolesAssignedAt: new Date('2026-11-01T00:00:00Z'), warehouseScopes: [],
      roleAssignments: [{ status: 'active', role: { id: 'R', roleKey: 'sales', name: 'Sales', status: 'active', permissions: [{ permissionCode: 'sales_order.read' }] } }],
    }) },
    salesOrder: { count: async ({ where }) => { seen.push(where); return 0 }, findMany: async () => [] },
  }
  const ask = async (query) => { await createSalesOrderReadService({ prisma }).listOrders(query, { identity }); return seen.at(-1) }
  assert.deepEqual((await ask({ status: 'unshipped' })).AND, [salesOrderStageWhere('unshipped')])
  assert.deepEqual(await ask({ workflowStatus: 'draft' }), { tenantId: 'T', workflowStatus: 'draft' })
  assert.equal((await ask({ status: 'nonsense' })).AND, undefined)
})

test('every address that opens the order list on a status names one the list has', () => {
  const page = read('src/modules/sales/OutboundWorkbench.tsx')
  const choices = JSON.parse(page.match(/const ORDER_STATUS_CHOICES = (\[[^\]]*\])/)[1])
  assert.deepEqual([...choices].sort(), [...Object.keys(SALES_ORDER_STAGES), 'to_fulfill'].sort())
  const links = ['src/modules/sales/OutboundWorkbench.tsx', 'src/modules/overview/Page.tsx', 'server/domain/report-semantic-layer.mjs']
    .flatMap((file) => [...read(file).matchAll(/(?:\/app\/sales\/orders\?|filter: ")status=(\w+)/g)].map((match) => match[1]))
  assert.ok(links.length >= 6, String(links))
  for (const status of links) assert.ok(salesOrderStageWhere(status), status)
})
