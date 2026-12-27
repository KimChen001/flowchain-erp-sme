import {
  buildInventoryExceptions,
  buildInventoryItems,
  buildInventoryLots,
  buildInventoryMovements,
  buildInventorySerials,
  buildInventorySummary,
  filterInventoryRows,
  getInventoryItemBySku,
} from '../domain/inventory-read.mjs'
import { instantCalendarDay } from '../domain/tenant-calendar-day.mjs'
import { readClientTimezone } from '../domain/tenant-timezone.mjs'
import { getPrismaClient } from '../persistence/prisma-client.mjs'
import { validateDatabasePersistenceConfig } from '../persistence/persistence-config.mjs'
import { mapItem, recordedItemUnit } from './db-master-data-repository.mjs'
import { ALLOCATION_READ_LIMIT, findManyWithinLimit, requireTenantId } from './repository-read-scope.mjs'

function requireDatabaseConfig(env = process.env) {
  return validateDatabasePersistenceConfig(env)
}

async function resolvePrisma({ env = process.env, prisma } = {}) {
  requireDatabaseConfig(env)
  return prisma || getPrismaClient(env)
}

function text(value, fallback = '') {
  const next = String(value ?? '').trim()
  return next || fallback
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function numberFrom(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback
  if (typeof value?.toNumber === 'function') return value.toNumber()
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function isoDate(value) {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? text(value) : date.toISOString().slice(0, 10)
}

function metadata(record = {}) {
  return record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
    ? record.metadata
    : {}
}

function tenantWhere(filters = {}) {
  return { tenantId: requireTenantId(filters) }
}

function safeLimit(value, fallback = 500) {
  return Math.min(500, Math.max(1, Number(value || fallback)))
}

// Change and movement times are instants, so they show the workspace's day.
function mapBalance(record = {}, timeZone) {
  const meta = metadata(record)
  return {
    sku: text(record.sku),
    id: text(record.itemId || record.sku),
    itemId: text(record.itemId || record.sku),
    name: text(record.itemName || meta.itemName || record.sku),
    itemName: text(record.itemName || meta.itemName || record.sku),
    category: text(meta.category),
    supplier: text(meta.supplier || meta.supplierName || meta.preferredSupplierId),
    defaultWarehouseId: text(record.warehouseId || meta.defaultWarehouseId),
    warehouseId: text(record.warehouseId),
    location: text(record.location || meta.location),
    availableQuantity: numberFrom(record.availableQuantity, 0),
    onHandQuantity: numberFrom(record.onHandQuantity, numberFrom(record.availableQuantity, 0)),
    reservedQuantity: numberFrom(record.reservedQuantity, 0),
    safetyStock: numberFrom(record.safetyStock, 0),
    // Never the safety stock in its place (design audit L3-21).
    reorderPoint: numberFrom(record.reorderPoint, 0),
    status: text(record.status || meta.status),
    riskLevel: text(record.riskLevel || meta.riskLevel),
    riskReason: text(meta.riskReason || record.riskLevel),
    unit: text(record.unit || meta.unit || meta.uom),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

function mapItemWithoutBalance(record = {}, timeZone) {
  const meta = metadata(record)
  return {
    sku: text(record.sku),
    id: text(record.id || record.sku),
    itemId: text(record.id || record.sku),
    name: text(record.name || record.sku),
    itemName: text(record.name || record.sku),
    category: text(record.category || meta.category),
    supplier: text(meta.supplier || meta.supplierName || record.preferredSupplierId),
    defaultWarehouseId: text(meta.defaultWarehouseId || meta.warehouseId),
    location: text(meta.location),
    availableQuantity: numberFrom(meta.availableQuantity ?? meta.currentStock, 0),
    onHandQuantity: numberFrom(meta.onHandQuantity, numberFrom(meta.availableQuantity ?? meta.currentStock, 0)),
    reservedQuantity: numberFrom(meta.reservedQuantity, 0),
    safetyStock: numberFrom(record.safetyStock ?? meta.safetyStock, 0),
    reorderPoint: numberFrom(record.reorderPoint ?? meta.reorderPoint, 0),
    status: text(record.status || meta.status),
    riskLevel: text(meta.riskLevel),
    riskReason: text(meta.riskReason),
    unit: text(record.unit || meta.unit || meta.uom),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

function mapLot(record = {}) {
  return {
    lot: text(record.id),
    sku: text(record.sku),
    itemName: text(record.itemName),
    warehouse: text(record.warehouseId),
    location: text(record.location || record.warehouseId),
    quantity: numberFrom(record.quantity, 0),
    qaStatus: text(record.qaStatus),
    expiryDate: isoDate(record.expiryDate),
    supplier: text(record.supplierName || metadata(record).supplier),
    sourceDocument: text(record.sourceDocument),
    status: text(record.status, 'available'),
  }
}

function mapSerial(record = {}, timeZone) {
  return {
    serialId: text(record.id),
    sku: text(record.sku),
    itemName: text(record.itemName),
    warehouseId: text(record.warehouseId),
    location: text(record.location || record.warehouseId),
    status: text(record.status, 'in_stock'),
    owner: text(record.owner),
    sourceDocument: text(record.sourceDocument),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

function mapMovement(record = {}, timeZone) {
  return {
    movementId: text(record.id),
    movementType: text(record.movementType),
    movementLabel: text(record.movementLabel || record.movementType),
    date: instantCalendarDay(record.movementDate || record.createdAt, timeZone),
    sku: text(record.sku),
    itemName: text(record.itemName),
    warehouse: text(record.warehouseId),
    location: text(record.location || record.warehouseId),
    sourceDocument: text(record.sourceDocument),
    quantityIn: numberFrom(record.quantityIn, 0),
    quantityOut: numberFrom(record.quantityOut, 0),
    adjustmentQty: numberFrom(record.adjustmentQty, 0),
    status: text(record.status, 'registered'),
    owner: text(record.owner),
    unit: text(record.unit),
    relatedPo: text(record.relatedPoId),
    relatedGrn: text(record.relatedGrnId),
    relatedReturn: text(record.relatedReturnId),
    relatedSalesOrder: text(record.relatedSalesOrderId),
    inventoryImpact: text(record.inventoryImpact),
    reason: text(record.reason),
    evidence: asArray(record.evidence),
    timeline: asArray(record.timeline),
  }
}

function mapException(record = {}) {
  return {
    id: text(record.id),
    type: text(record.type, 'inventory_exception'),
    sku: text(record.sku),
    itemName: text(record.itemName),
    warehouse: text(record.warehouseId),
    location: text(record.location || record.warehouseId),
    quantityImpact: numberFrom(record.quantityImpact, 0),
    unit: text(record.unit),
    status: text(record.status, 'open'),
    owner: text(record.owner),
    linkedMovement: text(record.linkedMovementId),
    linkedDocument: text(record.linkedDocument),
    nextAction: text(record.nextAction),
    reason: text(record.reason),
  }
}

// filters.warehouseIds, when given, is the reader's warehouse scope: only
// balances, lots, serials, movements and exceptions in those warehouses are
// read. An empty list reads none. An item with stock only outside the scope is
// left out rather than listed as an item without stock.
//
// only: the collections one list serves (products, lots, serials, movements,
// exceptions); the others are not read. The lot, serial, movement and
// exception lists read every record, up to ALLOCATION_READ_LIMIT, and
// filterInventoryRows applies the caller's limit after its filters. They
// stopped at the 500 changed last, so a lot or serial number nobody had
// touched for a while was neither on its page nor found by a search.
async function loadInventorySnapshot(client, filters = {}, only = null) {
  const where = tenantWhere(filters)
  const warehouseIds = Array.isArray(filters.warehouseIds) ? filters.warehouseIds.map((id) => text(id)).filter(Boolean) : null
  const inScope = warehouseIds ? { ...where, warehouseId: { in: warehouseIds } } : where
  const take = safeLimit(filters.limit)
  const bounded = { limit: take, subject: 'inventory_items', onTruncated: filters.onTruncated }
  const listed = only ? ALLOCATION_READ_LIMIT : take
  const read = (collection, rows) => (!only || only.includes(collection) ? rows() : [])
  const [items, balances, lots, serials, movements, exceptions, stockedSkus, timeZone] = await Promise.all([
    read('products', () => findManyWithinLimit(client.item, { where, orderBy: [{ sku: 'asc' }] }, bounded)),
    read('products', () => findManyWithinLimit(client.inventoryBalance, { where: inScope, orderBy: [{ sku: 'asc' }] }, bounded)),
    read('lots', () => client.inventoryLot.findMany({ where: inScope, orderBy: [{ updatedAt: 'desc' }], take: listed })),
    read('serials', () => client.inventorySerial.findMany({ where: inScope, orderBy: [{ updatedAt: 'desc' }], take: listed })),
    read('movements', () => client.inventoryMovement.findMany({ where: inScope, orderBy: [{ movementDate: 'desc' }, { createdAt: 'desc' }], take: listed })),
    read('exceptions', () => client.inventoryException.findMany({ where: inScope, orderBy: [{ updatedAt: 'desc' }], take: listed })),
    warehouseIds && (!only || only.includes('products')) ? client.inventoryBalance.findMany({ where, select: { sku: true }, distinct: ['sku'] }) : null,
    readClientTimezone(client, where.tenantId),
  ])
  const balanceSkus = new Set((stockedSkus || balances).map((item) => text(item.sku).toLowerCase()).filter(Boolean))
  return {
    products: [
      ...balances.map((record) => mapBalance(record, timeZone)),
      ...items.filter((item) => !balanceSkus.has(text(item.sku).toLowerCase())).map((record) => mapItemWithoutBalance(record, timeZone)),
    ],
    inventoryLots: lots.map(mapLot),
    inventorySerials: serials.map((record) => mapSerial(record, timeZone)),
    inventoryMovements: movements.map((record) => mapMovement(record, timeZone)),
    inventoryExceptions: exceptions.map(mapException),
  }
}

// One SKU's balance rows added up, as mapBalance would list each of them:
// on hand falls back to available, a missing reservation is 0, and the safety
// stock and reorder point are the sums of the rows' values above 0 (a row's
// reorder point falls back to its safety stock), which is all the allocation
// model reads of them.
function mapStockTotal(row = {}) {
  const sku = text(row.sku)
  const itemName = text(row.itemName || row.metadataItemName || sku)
  return {
    sku,
    id: text(row.itemId || sku),
    itemId: text(row.itemId || sku),
    name: itemName,
    itemName,
    availableQuantity: numberFrom(row.available, 0),
    onHandQuantity: numberFrom(row.onHand, 0),
    reservedQuantity: numberFrom(row.reserved, 0),
    safetyStock: numberFrom(row.safetyStock, 0),
    reorderPoint: numberFrom(row.reorderPoint, 0),
  }
}

// The allocation model's stock inputs over every record, in the database
// (design audit 2026-11-15, L15): balance rows added up per SKU in the
// reader's warehouses, where loadInventorySnapshot lists only the first 500
// rows, so a SKU past them lost its stock or part of it. Then, as there,
// every item with no balance row in any warehouse, read from its record, and
// no row for an item stocked only outside the reader's warehouses. Also every
// item as the master data list maps it (thresholds, name, recorded unit),
// where the read context's item list holds 200. inventoryItems are the rows
// listItems would return if it read everything. More than
// ALLOCATION_READ_LIMIT SKUs or items is reported to onTruncated as
// inventory_items.
async function loadAllocationStock(client, filters = {}) {
  const tenantId = requireTenantId(filters)
  const warehouseIds = Array.isArray(filters.warehouseIds) ? filters.warehouseIds.map((id) => text(id)).filter(Boolean) : null
  const limit = ALLOCATION_READ_LIMIT
  const truncated = () => { if (typeof filters.onTruncated === 'function') filters.onTruncated({ subject: 'inventory_items', limit }) }
  const [totals, stocked, items] = await Promise.all([
    client.$queryRaw`
      SELECT b.sku,
        min(b."itemId") AS "itemId",
        min(NULLIF(trim(b."itemName"), '')) AS "itemName",
        min(NULLIF(trim(b.metadata->>'itemName'), '')) AS "metadataItemName",
        sum(COALESCE(b."onHandQuantity", b."availableQuantity", 0))::text AS "onHand",
        sum(COALESCE(b."reservedQuantity", 0))::text AS reserved,
        sum(COALESCE(b."availableQuantity", 0))::text AS available,
        COALESCE(sum(b."safetyStock") FILTER (WHERE b."safetyStock" > 0), 0)::text AS "safetyStock",
        COALESCE(sum(COALESCE(b."reorderPoint", b."safetyStock")) FILTER (WHERE COALESCE(b."reorderPoint", b."safetyStock") > 0), 0)::text AS "reorderPoint"
      FROM "InventoryBalance" b
      WHERE b."tenantId" = ${tenantId}
        AND (${!warehouseIds} OR b."warehouseId" = ANY(${warehouseIds || []}::text[]))
      GROUP BY b.sku
      ORDER BY b.sku
      LIMIT ${limit + 1}`,
    client.$queryRaw`SELECT DISTINCT sku FROM "InventoryBalance" WHERE "tenantId" = ${tenantId}`,
    findManyWithinLimit(client.item, { where: { tenantId }, orderBy: [{ sku: 'asc' }] }, { limit, subject: 'inventory_items', onTruncated: filters.onTruncated }),
  ])
  if (totals.length > limit) truncated()
  const stockedSkus = new Set(stocked.map((row) => text(row.sku).toLowerCase()).filter(Boolean))
  return {
    inventoryItems: buildInventoryItems({
      products: [
        ...totals.slice(0, limit).map(mapStockTotal),
        ...items.filter((item) => !stockedSkus.has(text(item.sku).toLowerCase())).map((record) => mapItemWithoutBalance(record)),
      ],
    }),
    items: items.map(mapItem),
    itemUnits: items.map((record) => ({ sku: text(record.sku), itemId: text(record.id), unit: recordedItemUnit(record) })),
  }
}

export function createDbInventoryReadRepository({ env = process.env, prisma } = {}) {
  return {
    mode: 'database',
    adapter: 'db-inventory-read-v1',
    // The allocation model's stock inputs (loadAllocationStock).
    listAllocationStock: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      return loadAllocationStock(client, filters)
    },
    listItems: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, filters)
      return filterInventoryRows(buildInventoryItems(snapshot), filters)
    },
    listInventoryItems: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, filters)
      return filterInventoryRows(buildInventoryItems(snapshot), filters)
    },
    getItem: async (idOrSku = '', options = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, options)
      return getInventoryItemBySku(snapshot, idOrSku)
    },
    getInventoryItem: async (idOrSku = '', options = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, options)
      return getInventoryItemBySku(snapshot, idOrSku)
    },
    listLots: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, filters, ['lots'])
      return filterInventoryRows(buildInventoryLots(snapshot), filters)
    },
    listSerials: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, filters, ['serials'])
      return filterInventoryRows(buildInventorySerials(snapshot), filters)
    },
    listMovements: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, filters, ['movements'])
      return filterInventoryRows(buildInventoryMovements(snapshot), filters)
    },
    listExceptions: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, filters, ['exceptions', 'movements'])
      return filterInventoryRows(buildInventoryExceptions(snapshot), filters)
    },
    getSummary: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadInventorySnapshot(client, filters)
      return buildInventorySummary(snapshot)
    },
  }
}
