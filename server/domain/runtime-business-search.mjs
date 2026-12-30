const array = value => Array.isArray(value) ? value : []
const text = value => String(value ?? '').trim()
const lower = value => text(value).toLowerCase()

// A query that matches a record's words however they are spaced or plural:
// "cake stand" and "cakestands" find "Regency Cakestand 3 Tier" (2026-11-11
// on Flash: "Order 100 cakestands" answered that no cake stand was found).
// Spaces, hyphens and slashes are left out, a word's plural s or es is
// dropped, and every word of the query must be there.
const squeeze = value => value.replace(/[\s\-_/]+/g, '')
const singular = word => (word.length > 4 && word.endsWith('es') && !word.endsWith('ses') ? word.slice(0, -2) : word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word)
function looseMatch(haystack, query) {
  const words = query.split(/[\s\-_/]+/).filter(Boolean)
  if (!words.length || squeeze(query).length < 3) return false
  const flat = squeeze(haystack)
  // A query with digits is a code or number: whole, however it is spaced
  // ("SKU-2" never finds SKU-1).
  if (/\d/.test(query)) return flat.includes(squeeze(query))
  if (flat.includes(squeeze(query)) || flat.includes(words.map(singular).join(''))) return true
  // A letter on its own ("t light holder") says nothing to look for.
  const meaningful = words.filter(word => word.length >= 2)
  if (!meaningful.some(word => word.length >= 3)) return false
  return meaningful.every(word => haystack.includes(singular(word)) || flat.includes(singular(word)))
}
const idOf = (row, keys) => text(keys.map(key => row?.[key]).find(Boolean))

// Purchase requests, RFQs and purchase orders are found by the number they
// show (PR-202611-0001) as well as by their id; a result names its number. A
// sales order names its number when it has one.
const NUMBERED = new Set(['purchase_request', 'rfq', 'purchase_order'])
const numberOf = row => text(row?.number || row?.orderNumber || row?.documentNumber)
// An imported order is also found by the number it had in the system used
// before, and the result names that number when it is what was searched for.
const earlierNumberOf = (entityType, row) => (['purchase_order', 'sales_order'].includes(entityType) ? text(row?.importedNumber) : '')
// The code a person knows a master record by (SKU, supplier or customer code),
// shown under the name; the id stays in the link.
const CODE_KEYS = { item: ['sku'], supplier: ['supplierCode', 'code'], customer: ['code', 'customerCode'], inventory_item: ['sku'], warehouse: ['code'] }

const definitions = [
  ['item', 'items', ['itemId', 'sku', 'id'], ['itemName', 'name', 'sku'], '/app/master-data/items', 'masterData.itemRuntime'],
  ['supplier', 'suppliers', ['id', 'supplierCode', 'code'], ['supplierName', 'name', 'supplierCode'], '/app/master-data/suppliers', 'masterData.supplierRuntime'],
  ['customer', 'customers', ['id', 'code', 'customerCode'], ['name', 'customerName', 'code'], '/app/master-data/customers', 'masterData.customerRuntime'],
  ['sales_order', 'salesOrders', ['salesOrderId', 'id'], ['customerName', 'salesOrderId'], '/app/sales/orders', 'salesOrders'],
  ['purchase_request', 'purchaseRequests', ['id', 'pr'], ['title', 'number', 'id'], '/app/procurement/requests', 'procurementRuntime'],
  ['rfq', 'rfqs', ['id'], ['title', 'number', 'id'], '/app/procurement/rfq', 'procurementRuntime'],
  ['purchase_order', 'purchaseOrders', ['id', 'po'], ['supplierSnapshot.supplierName', 'orderNumber', 'id'], '/app/procurement/orders', 'procurementRuntime'],
  // Stock has no page of its own: a stock row opens the stock list filtered to its SKU.
  ['inventory_item', 'inventoryItems', ['sku', 'itemId', 'id'], ['itemName', 'name', 'sku'], '/app/inventory/stock?sku=', 'inventoryRuntime'],
  ['warehouse', 'warehouses', ['id', 'warehouseId', 'code'], ['name', 'warehouseName', 'code'], '/app/master-data/warehouses', 'warehouseRuntime'],
]

function nested(row, key) { return key.split('.').reduce((value, part) => value?.[part], row) }

export function searchRuntimeBusinessContext(context, query, { limit = 15 } = {}) {
  return searchMatches(context, query).slice(0, Math.max(1, Math.min(100, Number(limit) || 15)))
}

// The search panel's read: the best few of each kind, so one kind with many
// matches (every stock row of a common word) never hides the others. `more`
// names the kinds that have more than are listed. A stock row is left out
// where its item is listed too: the item's page shows its stock. A record
// whose name has the words comes before one that only mentions them, and of
// documents that match alike the newest number comes first.
export function searchRuntimeByKind(context, query, { perKind = 5 } = {}) {
  const most = Math.max(1, Math.min(20, Number(perKind) || 5))
  const wanted = lower(query)
  const byName = row => [row.label, row.code].some(value => lower(value).includes(wanted) || looseMatch(lower(value), wanted))
  const matches = searchMatches(context, query)
    .map(row => (row.score < 90 && byName(row) ? { ...row, score: row.score + 10 } : row))
    .sort((a, b) => b.score - a.score || (b.number || '').localeCompare(a.number || '') || a.label.localeCompare(b.label))
  const items = new Set(matches.filter(row => row.type === 'item').flatMap(row => [row.code, row.entityId]).filter(Boolean))
  const kinds = new Map()
  for (const row of matches) {
    if (row.type === 'inventory_item' && items.has(row.code || row.entityId)) continue
    if (!kinds.has(row.type)) kinds.set(row.type, [])
    kinds.get(row.type).push(row)
  }
  return {
    results: [...kinds.values()].flatMap(rows => rows.slice(0, most)),
    more: [...kinds].filter(([, rows]) => rows.length > most).map(([type]) => type),
  }
}

function searchMatches(context, query) {
  const normalized = lower(query)
  if (!normalized) return []
  const results = []
  for (const [entityType, collection, idKeys, labelKeys, route, sourceRepository] of definitions) {
    for (const row of array(context[collection])) {
      const entityId = idOf(row, idKeys)
      if (!entityId) continue
      const label = text(labelKeys.map(key => nested(row, key)).find(Boolean)) || entityId
      const number = NUMBERED.has(entityType) ? numberOf(row) || entityId : entityType === 'sales_order' ? numberOf(row) : ''
      const code = text((CODE_KEYS[entityType] || []).map(key => row?.[key]).find(Boolean))
      const haystack = lower([entityId, number, label, ...Object.values(row).filter(value => typeof value !== 'object')].join(' '))
      const loose = !haystack.includes(normalized)
      if (loose && !looseMatch(haystack, normalized)) continue
      const earlierNumber = earlierNumberOf(entityType, row)
      const byEarlierNumber = Boolean(earlierNumber) && lower(earlierNumber).includes(normalized) && !lower(number).includes(normalized)
      const exact = lower(entityId) === normalized || lower(label) === normalized || (number && lower(number) === normalized) || lower(earlierNumber) === normalized
      const canonicalRoute = route.endsWith('=') ? `${route}${encodeURIComponent(entityId)}` : `${route}/${encodeURIComponent(entityId)}`
      results.push({
        id: `${entityType}:${entityId}`,
        type: entityType,
        entityType,
        entityId,
        entityLabel: label,
        label,
        ...(number ? { number } : {}),
        ...(byEarlierNumber ? { earlierNumber } : {}),
        ...(code && code !== label ? { code } : {}),
        subtitle: text(row.status || row.statusLabel || row.supplierName || row.customerName),
        status: text(row.status || row.statusLabel),
        canonicalRoute,
        deepLink: canonicalRoute,
        sourceRepository,
        score: exact ? 120 : lower(entityId).includes(normalized) || lower(number).includes(normalized) || byEarlierNumber ? 95 : loose ? 60 : 72,
        matchedFields: exact ? [number && lower(number) === normalized ? 'number' : byEarlierNumber ? 'earlierNumber' : 'entityId'] : ['runtimeRecord'],
        // sourceRepository names the internal repository the row came from; it is
        // for diagnostics and never shown, so the result carries no evidence row.
        evidence: [],
      })
    }
  }
  return results.sort((a, b) => b.score - a.score || a.entityId.localeCompare(b.entityId))
}
