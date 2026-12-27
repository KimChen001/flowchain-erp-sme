import test from 'node:test'
import assert from 'node:assert/strict'
import { OLDER_OPEN_ORDERS_MAX, createBusinessReadContextService } from '../services/business-read-context-service.mjs'
import { orderHasOpenDemand } from '../repositories/db-sales-order-read-repository.mjs'
import { stockTruncatedSubjects } from './reorder-list-read-service.mjs'
import { tenantCalendarDay } from './tenant-calendar-day.mjs'

const shipped = (id) => ({ id, workflowStatus: 'confirmed', fulfillmentStatus: 'fully_fulfilled', lines: [] })
const open = (id) => ({ id, workflowStatus: 'confirmed', fulfillmentStatus: 'not_fulfilled', lines: [] })

// A workspace whose sales order read stops at `read` orders; openTotal is what
// the database counts as still needing stock, and older the open orders it
// holds outside that read (asked collects each request for them).
function contextWith({ read, openTotal, older = null, cut = false, asked = [] }) {
  const repositories = {
    salesOrders: {
      async listOrders(scope) {
        scope.onTruncated({ subject: 'sales_orders', limit: read.length })
        return read
      },
      async countOrdersWithOpenDemand() { return openTotal },
      ...(older ? { async listOrdersWithOpenDemand(filters) {
        asked.push(filters)
        if (cut) filters.onTruncated({ subject: 'sales_orders', limit: filters.limit })
        return older
      } } : {}),
    },
  }
  return createBusinessReadContextService({ repositories, dataMode: 'user' }).read({ tenantId: 'tenant-a' })
}

test('sales orders cut only from history do not make stock views warn', async () => {
  const context = await contextWith({ read: [shipped('SO-3'), open('SO-2')], openTotal: 1 })
  const entry = context.truncatedSubjects.find((row) => row.subject === 'sales_orders')
  assert.equal(entry.openDemandComplete, true)
  assert.deepEqual(stockTruncatedSubjects(context.truncatedSubjects), [])
})

test('an open order left out of the read keeps the stock views warning', async () => {
  const context = await contextWith({ read: [shipped('SO-3'), open('SO-2')], openTotal: 2 })
  const entry = context.truncatedSubjects.find((row) => row.subject === 'sales_orders')
  assert.equal(entry.openDemandComplete, undefined)
  assert.deepEqual(stockTruncatedSubjects(context.truncatedSubjects).map((row) => row.subject), ['sales_orders'])
})

test('open orders older than the latest ones are read too', async () => {
  const asked = []
  const context = await contextWith({ read: [shipped('SO-3'), open('SO-2')], openTotal: 3, older: [open('SO-1'), open('SO-0')], asked })
  const entry = context.truncatedSubjects.find((row) => row.subject === 'sales_orders')
  assert.deepEqual(context.salesOrders.map((row) => row.id), ['SO-3', 'SO-2', 'SO-1', 'SO-0'])
  assert.deepEqual(entry, { subject: 'sales_orders', limit: 2, openDemandComplete: true })
  assert.deepEqual(asked.map(({ tenantId, exceptIds, limit }) => ({ tenantId, exceptIds, limit })), [{ tenantId: 'tenant-a', exceptIds: ['SO-3', 'SO-2'], limit: OLDER_OPEN_ORDERS_MAX }])
  assert.deepEqual(stockTruncatedSubjects(context.truncatedSubjects), [])
})

test('older open orders are not read when every open one is among the latest', async () => {
  const asked = []
  const context = await contextWith({ read: [shipped('SO-3'), open('SO-2')], openTotal: 1, older: [open('SO-1')], asked })
  assert.deepEqual(asked, [])
  assert.equal(context.salesOrders.length, 2)
})

test('too many older open orders leave the list and its warning as they were', async () => {
  const asked = []
  const many = await contextWith({ read: [open('SO-3')], openTotal: OLDER_OPEN_ORDERS_MAX + 2, older: [open('SO-1')], asked })
  assert.deepEqual(asked, [])
  assert.deepEqual([many.salesOrders.length, many.truncatedSubjects], [1, [{ subject: 'sales_orders', limit: 1 }]])
  // Orders added between the count and the read can still pass the bound.
  const cut = await contextWith({ read: [open('SO-3')], openTotal: 2, older: [open('SO-1')], cut: true })
  assert.deepEqual([cut.salesOrders.length, cut.truncatedSubjects], [1, [{ subject: 'sales_orders', limit: 1 }]])
})

test('stock views keep the truncations that change a position', () => {
  const entries = [
    { subject: 'inventory_items', limit: 10 },
    { subject: 'purchase_orders', limit: 10 },
    { subject: 'customers', limit: 10 },
    { subject: 'sales_orders', limit: 10, openDemandComplete: true },
  ]
  assert.deepEqual(stockTruncatedSubjects(entries).map((row) => row.subject), ['inventory_items', 'purchase_orders'])
  assert.deepEqual(stockTruncatedSubjects(undefined), [])
  assert.equal(orderHasOpenDemand({ workflowStatus: 'confirmed', fulfillmentStatus: 'partially_fulfilled' }), true)
  assert.equal(orderHasOpenDemand({ workflowStatus: 'draft', fulfillmentStatus: 'not_fulfilled' }), false)
  assert.equal(orderHasOpenDemand({ workflowStatus: 'cancelled', fulfillmentStatus: 'not_fulfilled' }), false)
  assert.equal(orderHasOpenDemand({ workflowStatus: 'closed', fulfillmentStatus: 'partially_fulfilled' }), false)
  assert.equal(orderHasOpenDemand({ workflowStatus: 'confirmed', fulfillmentStatus: 'fully_fulfilled' }), false)
})

test('the tenant calendar day is the same from a cached formatter', () => {
  const instant = new Date('2026-11-07T03:30:00Z')
  assert.equal(tenantCalendarDay(instant, 'America/Los_Angeles'), '2026-11-06')
  assert.equal(tenantCalendarDay(instant, 'Europe/London'), '2026-11-07')
  assert.equal(tenantCalendarDay(instant, 'America/Los_Angeles'), '2026-11-06')
  assert.equal(tenantCalendarDay(instant, 'Not/AZone'), '2026-11-06')
})
