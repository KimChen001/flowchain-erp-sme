import { can } from '../auth/authorization-service.mjs'
import { recordedItemUnit } from '../repositories/db-master-data-repository.mjs'
import { procurementDocumentNumber } from '../../shared/document-numbering.mjs'
import { purchaseOrderLineRemaining, reportCalendarDay } from './open-purchase-order.mjs'
import { isPurchaseOrderPending, isPurchaseOrderReceivable } from './procurement-status-authority.mjs'

// What can fill the short lines of one sales order: stock that can be
// reserved now, then the purchase orders bringing the item, then what nobody
// has ordered yet. GET /api/sales-demand/orders/:id/cover, read when the order
// is opened on the Delivery risk page.
//
// It states what is there; it promises nothing. Other orders may want the same
// stock and the same deliveries, and a purchase order names no warehouse.

const text = (value) => String(value ?? '').trim()
const list = (value) => (Array.isArray(value) ? value : [])
const number = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value))
const round = (value) => Math.round(value * 10000) / 10000
const sameUnit = (a, b) => !a || !b || a.toLowerCase() === b.toLowerCase()

// Ordered less reserved and shipped, as the order's own shortage counts it.
const shortOf = (line) => round(Math.max(0, (number(line.orderedQuantity) ?? 0) - (number(line.reservedQuantity) ?? 0) - (number(line.fulfilledQuantity) ?? 0)))

// Orders agreed with a supplier first, by the day they are due (one with no
// day last), then the ones still to be approved.
const inOrder = (a, b) => Number(b.committed) - Number(a.committed)
  || (a.dueDay || '9999').localeCompare(b.dueDay || '9999')
  || a.number.localeCompare(b.number)

/**
 * One entry per short line, in the order's own line order:
 *   stock      how much of the shortage stock on hand can cover; null when the
 *              reader cannot see stock
 *   orders     the purchase orders for the rest, only as many as it takes, each
 *              with what it covers; null when the reader cannot see them
 *   uncovered  what neither covers; null when either is hidden
 * Two lines of one item share its stock and its deliveries: nothing is counted
 * twice. A line in another unit than the item's stock has no figures.
 */
export function shortLineCover({ lines, units = new Map(), stock = null, incoming = null, today = '' }) {
  const stockLeft = stock ? new Map(stock) : null
  const ordersLeft = incoming ? [...incoming].sort(inOrder).map((row) => ({ ...row, left: row.remaining })) : null
  return list(lines).filter((line) => shortOf(line) > 0).map((line) => {
    const itemId = text(line.itemId)
    const short = shortOf(line)
    const entry = { lineId: text(line.id), itemId, sku: text(line.sku), short, unit: text(line.unit) || null }
    if (!sameUnit(text(line.unit), text(units.get(itemId)))) return { ...entry, stock: null, orders: null, uncovered: null, otherUnit: true }
    let rest = short
    let fromStock = null
    if (stockLeft) {
      fromStock = round(Math.min(rest, Math.max(0, stockLeft.get(itemId) ?? 0)))
      stockLeft.set(itemId, round((stockLeft.get(itemId) ?? 0) - fromStock))
      rest = round(rest - fromStock)
    }
    let orders = null
    if (ordersLeft) {
      orders = []
      for (const row of ordersLeft) {
        if (rest <= 0) break
        if (row.itemId !== itemId || row.left <= 0) continue
        const quantity = round(Math.min(rest, row.left))
        row.left = round(row.left - quantity)
        rest = round(rest - quantity)
        orders.push({ id: row.id, number: row.number, quantity, dueDay: row.dueDay || null, late: Boolean(row.committed && row.dueDay && today && row.dueDay < today), approved: row.committed })
      }
    }
    return { ...entry, stock: fromStock, orders, uncovered: stockLeft && ordersLeft ? rest : null }
  })
}

// `order` as the sales-demand read gives it (with its lines). `access` is the
// reader's (report-read-access.mjs): stock needs inventory.balance.read and is
// the reader's warehouses only; purchase orders need
// procurement.purchase_order.read, and no price is read.
export async function readSalesOrderCover({ prisma, actor, access, order, today, reservationEnabled = false }) {
  const tenantId = actor.tenantId
  const closed = ['cancelled', 'closed'].includes(text(order.workflowStatus))
  const lines = closed ? [] : list(order.lines).filter((line) => shortOf(line) > 0)
  const itemIds = [...new Set(lines.map((line) => text(line.itemId)).filter(Boolean))]
  const orderId = text(order.salesOrderId || order.id)
  if (!itemIds.length) return { orderId, stockScope: 'all', canReserve: false, lines: [] }
  const showStock = Boolean(access.collections?.inventoryItems)
  const showOrders = Boolean(access.collections?.purchaseOrders)
  const [items, balances, statuses, warehouses] = await Promise.all([
    prisma.item.findMany({ where: { tenantId, id: { in: itemIds } } }),
    showStock
      ? prisma.inventoryBalance.findMany({
        where: { tenantId, itemId: { in: itemIds }, ...(Array.isArray(access.warehouseIds) ? { warehouseId: { in: access.warehouseIds } } : {}) },
        select: { itemId: true, warehouseId: true, availableQuantity: true },
      })
      : [],
    showOrders ? prisma.purchaseOrder.groupBy({ by: ['status'], where: { tenantId } }) : [],
    prisma.warehouse.findMany({ where: { tenantId }, select: { id: true } }),
  ])
  // A person's warehouses are named one by one, so somebody who sees them all
  // has them all on the list (as the reorder list reads it).
  const stockScope = Array.isArray(access.warehouseIds) && !(warehouses.length && warehouses.every((row) => access.warehouseIds.includes(row.id))) ? 'reader' : 'all'
  const units = new Map(items.map((item) => [text(item.id), recordedItemUnit(item)]))
  // A purchase order line names its item by id, or on older rows by SKU alone.
  const bySku = new Map(items.map((item) => [text(item.sku), text(item.id)]))
  const ofItems = { OR: [{ itemId: { in: itemIds } }, { sku: { in: [...bySku.keys()] } }] }
  const open = statuses.map((row) => row.status).filter((status) => isPurchaseOrderReceivable(status) || isPurchaseOrderPending(status))
  const purchaseOrders = open.length
    ? await prisma.purchaseOrder.findMany({
      where: { tenantId, status: { in: open }, lines: { some: ofItems } },
      select: { id: true, number: true, metadata: true, status: true, expectedDate: true, lines: { where: ofItems, select: { itemId: true, sku: true, orderedQuantity: true, receivedQuantity: true, unit: true, metadata: true } } },
    })
    : []
  const stock = new Map()
  for (const row of balances) stock.set(text(row.itemId), round((stock.get(text(row.itemId)) || 0) + (number(row.availableQuantity) ?? 0)))
  const incoming = purchaseOrders.flatMap((po) => po.lines.flatMap((line) => {
    const itemId = text(line.itemId) || bySku.get(text(line.sku)) || ''
    const remaining = purchaseOrderLineRemaining({ ...line, orderedQuantity: line.orderedQuantity === null ? null : String(line.orderedQuantity), receivedQuantity: line.receivedQuantity === null ? null : String(line.receivedQuantity) })
    // Another unit than the item's stock is never added up (the inventory
    // page's rule), and neither is a remainder nobody knows.
    if (!remaining || !sameUnit(text(line.unit), text(units.get(itemId)))) return []
    return [{ id: po.id, number: procurementDocumentNumber(po), itemId, remaining, dueDay: reportCalendarDay(line.metadata?.promisedDate || po.expectedDate?.toISOString?.()), committed: isPurchaseOrderReceivable(po.status) }]
  }))
  const cover = shortLineCover({ lines, units, stock: showStock ? stock : null, incoming: showOrders ? incoming : null, today })
  // The order page offers Reserve under the same rule (salesOrderSteps in
  // outbound-workbench-read-service.mjs): a confirmed order, and stock of a
  // short line in a warehouse the reader works in.
  const works = (warehouseId) => actor.allWarehouses || Boolean(actor.operateWarehouseIds?.has(text(warehouseId)))
  const canReserve = reservationEnabled
    && text(order.workflowStatus) === 'confirmed'
    && can({ actor, permission: 'shipment.prepare', tenantId })
    && cover.some((line) => line.stock > 0 && balances.some((row) => text(row.itemId) === line.itemId && works(row.warehouseId) && (number(row.availableQuantity) ?? 0) > 0))
  return { orderId, stockScope, canReserve, lines: cover }
}
