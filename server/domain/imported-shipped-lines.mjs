import { findManyWithinLimit } from '../repositories/repository-read-scope.mjs'

// What left on imported sales orders, for every read that takes shipped
// quantities as demand (order changes and history import design, HI4). An
// imported order has no shipment document: its line keeps the quantity and the
// day it left. That day comes back as a plain YYYY-MM-DD in postedAt, which the
// demand rules read as it is, without the workspace timezone
// (instantCalendarDay).
//
// The history names no warehouse, so it is read only where the shipments of
// every warehouse are.
const array = (value) => (Array.isArray(value) ? value : [])

export async function importedShippedLines(prisma, { tenantId, itemIds = null, from, to, limit = null, onTruncated } = {}) {
  if (typeof prisma.salesOrderLine?.findMany !== 'function') return []
  const args = {
    where: { importedShippedOn: { gte: from, lt: to }, ...(itemIds ? { itemId: { in: itemIds } } : {}), salesOrder: { tenantId } },
    select: { id: true, itemId: true, unit: true, fulfilledQuantity: true, unitPrice: true, importedShippedOn: true, salesOrder: { select: { currency: true } } },
    orderBy: [{ id: 'asc' }],
  }
  const rows = limit ? await findManyWithinLimit(prisma.salesOrderLine, args, { limit, subject: 'shipment_lines', onTruncated }) : await prisma.salesOrderLine.findMany(args)
  return array(rows).filter((row) => row.importedShippedOn).map((row) => ({
    itemId: row.itemId,
    unit: row.unit,
    quantity: Number(row.fulfilledQuantity),
    postedAt: row.importedShippedOn.toISOString().slice(0, 10),
    unitPrice: row.unitPrice ?? null,
    currency: row.salesOrder?.currency || null,
    imported: true,
  }))
}

// What an answer says of a shipped rate that counts them.
export const IMPORTED_SHIPMENTS_NOTE = 'Part of these shipments came from the imported sales history of the system used before.'

// Whether imported lines are part of the days from `since` on, so a page or an
// answer can say so.
export const hasImportedLines = (lines, since = '') => array(lines).some((line) => line.imported === true && line.quantity > 0 && line.postedAt >= since)
