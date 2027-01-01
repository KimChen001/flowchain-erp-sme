import { assertAuthorized } from '../auth/authorization-service.mjs'
import { currentSalesOrderLines } from './sales-order-revision.mjs'
import { tenantCalendarDay } from './tenant-calendar-day.mjs'

// The price an item was last sold at, for the unit price of a new order line
// (2026-12-31): the form asked for a price and suggested none, so a new
// employee opened old orders one by one to copy it, about 17 clicks an order.
// The customer's own last price comes first; an item they never bought gets
// the latest price anyone paid, and says so. Only what was sold counts: not a
// draft, a cancelled order, a line taken off its order, a free item, or
// another currency.

const MAX_ITEMS = 100
// A line taken off its order is told only from the order's own record, so a
// few of the newest are read.
const NEWEST = 5
const text = (value) => String(value ?? '').trim()

// The newest line first. An imported order has the day it was placed
// (orderDate); any other order's day is the day it was entered.
async function newestLines(prisma, line, order) {
  const select = { id: true, salesOrderId: true, orderedQuantity: true, unit: true, unitPrice: true, metadata: true, salesOrder: { select: { id: true, orderNumber: true, customerId: true, orderDate: true, createdAt: true } } }
  const read = (dated, orderBy) => prisma.salesOrderLine.findMany({ where: { ...line, salesOrder: { ...order, orderDate: dated ? { not: null } : null } }, select, orderBy: [{ salesOrder: orderBy }, { id: 'asc' }], take: NEWEST })
  const rows = (await Promise.all([read(false, { createdAt: 'desc' }), read(true, { orderDate: 'desc' })])).flat()
  const at = (row) => new Date(row.salesOrder.orderDate || row.salesOrder.createdAt).getTime()
  return currentSalesOrderLines(rows).sort((a, b) => at(b) - at(a))
}

// { prices: { [itemId]: { unitPrice, quantity, unit, orderId, orderNumber,
//   day, sameCustomer } | null } }, null for an item never sold.
export async function readLastSalesPrices({ prisma, actor, params = {} }) {
  assertAuthorized({ actor, permission: 'sales_order.read', tenantId: actor.tenantId })
  const itemIds = [...new Set(text(params.itemIds).split(',').map(text).filter(Boolean))].slice(0, MAX_ITEMS)
  const customerId = text(params.customerId), currency = text(params.currency).toUpperCase()
  if (!itemIds.length || !currency) return { prices: {} }
  const tenant = await prisma.tenant.findUnique({ where: { id: actor.tenantId }, select: { timezone: true } })
  const order = { tenantId: actor.tenantId, currency, workflowStatus: { notIn: ['draft', 'cancelled'] } }
  const entries = await Promise.all(itemIds.map(async (itemId) => {
    const line = { itemId, unitPrice: { gt: 0 } }
    const own = customerId ? (await newestLines(prisma, line, { ...order, customerId }))[0] : null
    const last = own || (await newestLines(prisma, line, order))[0]
    return [itemId, last ? {
      unitPrice: String(last.unitPrice), quantity: String(last.orderedQuantity), unit: last.unit || null,
      orderId: last.salesOrder.id, orderNumber: last.salesOrder.orderNumber,
      day: tenantCalendarDay(new Date(last.salesOrder.orderDate || last.salesOrder.createdAt), tenant?.timezone || undefined),
      sameCustomer: Boolean(own),
    } : null]
  }))
  return { prices: Object.fromEntries(entries) }
}
