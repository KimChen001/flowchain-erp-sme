import { addCalendarDays } from '../../shared/purchase-request-prefill.mjs'
import { OPEN_PURCHASE_REQUEST_STATUSES } from '../../shared/purchase-suggestion.mjs'
import { findManyWithinLimit, requireTenantId } from '../repositories/repository-read-scope.mjs'
import { hasImportedLines, importedShippedLines } from './imported-shipped-lines.mjs'
import { listItemSupplierRecords } from './master-data-commands.mjs'
import { DEMAND_WINDOW_DAYS, buildReorderList } from './reorder-list.mjs'
import { FORECAST_HISTORY_DAYS, attachReorderPointForecasts } from './reorder-point-forecast.mjs'
import { attachReorderPointSuggestions } from './reorder-point-suggestion.mjs'

// Reads what the reorder list needs from the workspace's records, scoped to
// its tenant: items as stored (the recorded reorder point, never the balance
// row's, which falls back to safety stock), posted shipments of the demand
// window, item-supplier links as stored and suppliers. Stock and incoming come
// in as the runtime allocation model's rows over every warehouse.
//
// A reader who sees only some of the workspace's warehouses gets every item
// with a reorder point listed as not checked: the reorder point is one figure
// for the whole item, and incoming purchase orders name no warehouse, so no
// part of the stock is set against it. Nothing else is read for that reader.
//
// Each row also carries a suggested reorder point from the same shipment
// lines and the preferred supplier's lead time (reorder-point-suggestion.mjs),
// with its inputs. It never changes the row: the list is dated by the
// recorded reorder point until a person changes it on the item.
//
// The lines of open purchase requests (draft, submitted or approved) are read
// too: they are in the position (design audit C2), and their numbers are shown
// with showPurchaseRequests.
//
// Given a forecast client (reorder-point-forecast.mjs), the shipments are read
// over FORECAST_HISTORY_DAYS instead, the list itself still uses the last 90
// days of them, and each row also carries the model's suggestion.

// The business context's truncated reads that can change a stock position:
// stock balances, sales orders (open demand and reservations) and purchase
// orders (incoming). Sales orders cut only from history, with every order
// that can still need stock read, do not change it.
export function stockTruncatedSubjects(entries = []) {
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => ['inventory_items', 'sales_orders', 'purchase_orders'].includes(entry?.subject))
    .filter((entry) => !(entry.subject === 'sales_orders' && entry.openDemandComplete === true))
}

// The same for the stock positions built from a business read context: with
// allocationInputs (read over every record), only those reads that passed
// their safety bound; without, the context's own truncated lists.
export function allocationTruncatedSubjects(context = {}) {
  return context?.allocationInputs
    ? stockTruncatedSubjects(context.allocationInputs.truncatedSubjects)
    : stockTruncatedSubjects(context?.truncatedSubjects)
}

const ITEM_LIMIT = 2000
const REQUEST_LINE_LIMIT = 20000
const SHIPMENT_LINE_LIMIT = 20000
// Two years of shipments for the model forecast: more lines, fewer fields.
const FORECAST_SHIPMENT_LINE_LIMIT = 200000

export function createReorderListReadService({ prisma }) {
  return {
    async read({ tenantId, warehouseIds = null, today, timeZone, allocationRows = [], showPurchaseOrders = true, showPurchaseRequests = showPurchaseOrders, truncatedSubjects = [], forecastClient = null, noReorderPointListed }) {
      const scopedTenantId = requireTenantId({ tenantId })
      const truncated = new Map(truncatedSubjects.map((entry) => [entry.subject, entry]))
      const onTruncated = (entry) => truncated.set(entry.subject, entry)
      const warehouses = await prisma.warehouse.findMany({ where: { tenantId: scopedTenantId }, select: { id: true } })
      // A reader whose scope holds every warehouse of the workspace reads all of them.
      const scopeIds = Array.isArray(warehouseIds) && !(warehouses.length && warehouses.every((row) => warehouseIds.includes(row.id))) ? warehouseIds : null
      // Posting instants a day either side of the window; the rules keep the
      // ones on a window day in the workspace timezone.
      const forecasting = Boolean(forecastClient) && !scopeIds
      const from = new Date(`${addCalendarDays(today, -(forecasting ? FORECAST_HISTORY_DAYS : DEMAND_WINDOW_DAYS) - 1)}T00:00:00Z`)
      const to = new Date(`${addCalendarDays(today, 1)}T12:00:00Z`)
      const lineLimit = forecasting ? FORECAST_SHIPMENT_LINE_LIMIT : SHIPMENT_LINE_LIMIT
      const [items, shipmentRows, importedLines, supplierLinks, suppliers, requestRows] = await Promise.all([
        findManyWithinLimit(prisma.item, {
          where: { tenantId: scopedTenantId },
          select: { id: true, sku: true, name: true, unit: true, reorderPoint: true, orderUpToLevel: true, lotSize: true, metadata: true, preferredSupplierId: true, status: true },
          orderBy: [{ sku: 'asc' }],
        }, { limit: ITEM_LIMIT, subject: 'items', onTruncated }),
        // A reversed shipment is no longer posted, so it drops out.
        scopeIds ? [] : findManyWithinLimit(prisma.shipmentLine, {
          where: { shipment: { tenantId: scopedTenantId, postingStatus: 'posted', postedAt: { gte: from, lt: to } } },
          select: { id: true, itemId: true, unit: true, postedQuantity: true, shipment: { select: { postedAt: true } } },
          orderBy: [{ id: 'asc' }],
        }, { limit: lineLimit, subject: 'shipment_lines', onTruncated }),
        scopeIds ? [] : importedShippedLines(prisma, { tenantId: scopedTenantId, from, to, limit: lineLimit, onTruncated }),
        scopeIds ? [] : listItemSupplierRecords(prisma, scopedTenantId),
        scopeIds ? [] : prisma.supplier.findMany({ where: { tenantId: scopedTenantId }, select: { id: true, code: true, name: true, status: true } }),
        scopeIds || typeof prisma.purchaseRequestLine?.findMany !== 'function' ? [] : findManyWithinLimit(prisma.purchaseRequestLine, {
          where: { purchaseRequest: { tenantId: scopedTenantId, status: { in: [...OPEN_PURCHASE_REQUEST_STATUSES] } } },
          select: { id: true, itemId: true, sku: true, quantity: true, unit: true, purchaseRequest: { select: { id: true, number: true, status: true } } },
          orderBy: [{ id: 'asc' }],
        }, { limit: REQUEST_LINE_LIMIT, subject: 'purchase_requests', onTruncated }),
      ])
      const purchaseRequestLines = requestRows.map((line) => ({ itemId: line.itemId, sku: line.sku, quantity: line.quantity === null ? null : Number(line.quantity), unit: line.unit, request: line.purchaseRequest }))
      const longLines = shipmentRows.map((line) => ({
        itemId: line.itemId,
        unit: line.unit,
        postedAt: line.shipment?.postedAt?.toISOString?.() || null,
        quantity: Number(line.postedQuantity),
      })).concat(importedLines)
      // The list and the history suggestion read the demand window only; the
      // rules drop lines outside it anyway, this keeps them from being walked.
      const windowFrom = new Date(`${addCalendarDays(today, -DEMAND_WINDOW_DAYS - 1)}T00:00:00Z`).getTime()
      const shipmentLines = forecasting ? longLines.filter((line) => line.postedAt && Date.parse(line.postedAt) >= windowFrom) : longLines
      const withSuggestions = attachReorderPointSuggestions(buildReorderList({
        allocationRows: scopeIds ? [] : allocationRows,
        items,
        shipmentLines,
        supplierLinks,
        suppliers,
        purchaseRequestLines,
        today,
        timeZone,
        scope: { warehouseIds: scopeIds, totalWarehouses: warehouses.length },
        showPurchaseOrders,
        showPurchaseRequests,
        noReorderPointListed,
      }), shipmentLines)
      // A truncated long read would show a seasonal item as quieter than it
      // is, so the model is not asked then.
      const list = !forecasting
        ? withSuggestions
        : truncated.has('shipment_lines')
          ? { ...withSuggestions, forecast: { status: 'unavailable', error: 'history truncated' } }
          : await attachReorderPointForecasts(withSuggestions, longLines, { client: forecastClient })
      return {
        ...list,
        ...(hasImportedLines(importedLines, addCalendarDays(today, -DEMAND_WINDOW_DAYS)) ? { includesImportedHistory: true } : {}),
        dataLimitations: ['transfers_not_considered', ...[...truncated.values()].map((entry) => `truncated:${entry.subject}`)],
        truncatedSubjects: [...truncated.values()],
      }
    },
  }
}
