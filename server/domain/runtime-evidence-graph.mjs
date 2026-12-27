const array = value => Array.isArray(value) ? value : []
const text = value => String(value ?? '').trim()

const typeAliases = { sales_order: 'sales_order', customer_order: 'sales_order', sku: 'item', inventory_availability: 'inventory_item', inventory: 'inventory_item', po: 'purchase_order', pr: 'purchase_request', grn: 'receiving_doc', receiving: 'receiving_doc', invoice: 'supplier_invoice' }
const collectionType = {
  items: 'item', suppliers: 'supplier', inventoryItems: 'inventory_item', salesOrders: 'sales_order', purchaseRequests: 'purchase_request',
  rfqs: 'rfq', purchaseOrders: 'purchase_order', receipts: 'receiving_doc', supplierInvoices: 'supplier_invoice',
  // The anchor order's own, which the route reads for it (orderDocuments).
  orderShipments: 'shipment', orderInvoices: 'customer_invoice',
}
const sourceByType = { item: 'masterData.itemRuntime', supplier: 'masterData.supplierRuntime', inventory_item: 'inventoryRuntime', sales_order: 'salesOrders', purchase_request: 'procurementRuntime', rfq: 'procurementRuntime', purchase_order: 'procurementRuntime', receiving_doc: 'procurementRuntime', supplier_invoice: 'procurementRuntime', shipment: 'salesOrders', customer_invoice: 'operationalFinance' }

function idOf(type, row) {
  if (type === 'item' || type === 'inventory_item') return text(row.sku || row.itemId || row.id)
  if (type === 'supplier') return text(row.id || row.supplierCode || row.code)
  if (type === 'sales_order') return text(row.salesOrderId || row.id)
  if (type === 'purchase_request') return text(row.id || row.pr)
  if (type === 'purchase_order') return text(row.id || row.po)
  if (type === 'receiving_doc') return text(row.id || row.grn || row.receiptId)
  if (type === 'supplier_invoice') return text(row.id || row.invoiceNumber || row.invoiceId)
  return text(row.id)
}

function routeFor(type, id) {
  const key = encodeURIComponent(id)
  return ({ item: '/app/master-data/items', supplier: '/app/master-data/suppliers', inventory_item: '/app/inventory/items', sales_order: '/app/sales/orders', purchase_request: '/app/procurement/requests', rfq: '/app/procurement/rfq', purchase_order: '/app/procurement/orders', receiving_doc: '/app/procurement/receiving', supplier_invoice: '/app/finance/invoices', shipment: '/app/sales/shipments', customer_invoice: '/app/sales/invoices' })[type] + `/${key}`
}

function labelOf(type, row, id) {
  if (type === 'sales_order') return text(row.orderNumber || row.customerName || id)
  if (type === 'shipment' || type === 'customer_invoice') return text(row.number || id)
  if (type === 'item' || type === 'inventory_item') return text(row.itemName || row.name || row.sku || id)
  return text(row.name || row.supplierName || row.customerName || row.title || row.invoiceNumber || id)
}

// Every node and edge the context holds, before an anchor picks the part
// around it: the evidence graph below, and the assistant's document chain
// (ai-assistant-v2-chain-tools.mjs), which walks further than one step.
// rowOf(node) is the record a node was built from, for a reader that needs
// more than the node; it is never served. An edge names the types of its ends
// too (fromType, toType), since ids of different kinds may repeat.
export function buildRuntimeEvidenceIndex(context) {
  const nodes = []
  const edges = []
  const index = new Map()
  const rows = new Map()
  const addNode = (type, row) => {
    const id = idOf(type, row)
    if (!id) return null
    const key = `${type}:${id.toLowerCase()}`
    if (index.has(key)) return index.get(key)
    const canonicalRoute = routeFor(type, id)
    const node = {
      entityType: type,
      entityId: id,
      label: labelOf(type, row, id),
      canonicalRoute,
      sourceRepository: sourceByType[type],
      id,
      type,
      route: canonicalRoute,
      status: text(row.status || row.statusLabel),
      riskLevel: text(row.riskLevel || row.deliveryRiskLevel),
      riskLabel: text(row.riskLabel || row.deliveryRiskLabel),
      summary: text(row.deliveryRiskReason || row.summary),
      dataLimitations: [],
    }
    nodes.push(node); index.set(key, node); rows.set(node, row); return node
  }
  const edgeKeys = new Set()
  const addEdge = (from, to, relation) => {
    if (!from || !to) return
    const key = `${relation}\u0000${from.entityType}:${from.entityId}\u0000${to.entityType}:${to.entityId}`
    if (edgeKeys.has(key)) return
    edgeKeys.add(key)
    edges.push({ id: `${relation}:${from.entityId}:${to.entityId}`, from: from.entityId, to: to.entityId, fromType: from.entityType, toType: to.entityType, relation, relationLabel: relation, sourceRepository: 'BusinessReadContext' })
  }

  for (const [collection, type] of Object.entries(collectionType)) for (const row of array(context[collection])) addNode(type, row)
  const find = (type, id) => index.get(`${type}:${text(id).toLowerCase()}`)
  // An item by its SKU, or by the other keys its records use. A record that
  // names no item has none.
  const itemByKey = new Map()
  for (const row of array(context.items)) for (const value of [row.itemId, row.sku, row.id]) {
    const key = text(value).toLowerCase()
    if (key && !itemByKey.has(key)) itemByKey.set(key, find('item', idOf('item', row)))
  }
  const itemNode = key => find('item', key) || itemByKey.get(text(key).toLowerCase())

  // What an order was shipped and invoiced with, before what is on it.
  for (const row of array(context.orderShipments)) addEdge(find('sales_order', row.salesOrderId), find('shipment', row.id), 'shipped_by')
  for (const row of array(context.orderInvoices)) {
    addEdge(find('sales_order', row.salesOrderId), find('customer_invoice', row.id), 'invoiced_by')
    addEdge(find('shipment', row.shipmentId), find('customer_invoice', row.id), 'invoiced_by')
  }

  // Every line's item, in the order of the lines. An order's own SKU is only
  // its first line's.
  for (const row of array(context.salesOrders)) {
    const order = find('sales_order', idOf('sales_order', row))
    const lines = array(row.lines)
    for (const line of lines.length ? lines : [row]) addEdge(order, itemNode(line.sku) || itemNode(line.itemId), 'references_item')
  }
  for (const row of array(context.inventoryItems)) addEdge(find('inventory_item', idOf('inventory_item', row)), itemNode(row.sku || row.itemId), 'balance_for_item')
  for (const rel of array(context.itemSupplierRelationships)) {
    const item = itemNode(rel.itemId || rel.sku)
    const supplier = find('supplier', rel.supplierId || rel.supplierCode)
    addEdge(item, supplier, 'approved_supplier_relationship')
  }
  // A request quoted through an RFQ, and the order an RFQ was awarded to, as
  // the RFQ and the order record them (relationship types sourced_by_rfq and
  // awarded_to_po, src/domain/relationships/model.ts).
  for (const rfq of array(context.rfqs)) {
    const rfqNode = find('rfq', idOf('rfq', rfq))
    addEdge(find('purchase_request', rfq.sourcePrId || rfq.sourceRequest), rfqNode, 'sourced_by_rfq')
    addEdge(rfqNode, find('purchase_order', rfq.linkedPo), 'awarded_to_po')
  }
  const receiptsByPo = new Map()
  for (const receipt of array(context.receipts)) {
    const key = text(receipt.poId || receipt.po || receipt.sourcePoId || receipt.purchaseOrderId).toLowerCase()
    if (!key) continue
    if (receiptsByPo.has(key)) receiptsByPo.get(key).push(receipt)
    else receiptsByPo.set(key, [receipt])
  }
  for (const po of array(context.purchaseOrders)) {
    const poNode = find('purchase_order', idOf('purchase_order', po))
    const prNode = find('purchase_request', po.sourcePrId || po.sourceRequest || po.purchaseRequestId)
    addEdge(prNode, poNode, 'converted_to_po'); addEdge(poNode, prNode, 'sourced_from_pr')
    addEdge(find('rfq', po.sourceRfqId || po.sourceRfq), poNode, 'awarded_to_po')
    for (const receipt of receiptsByPo.get(text(poNode?.entityId).toLowerCase()) || []) addEdge(poNode, find('receiving_doc', idOf('receiving_doc', receipt)), 'received_by')
  }
  for (const invoice of array(context.supplierInvoices)) {
    const invoiceNode = find('supplier_invoice', idOf('supplier_invoice', invoice))
    const receipt = find('receiving_doc', invoice.receiptId || invoice.grnId || invoice.relatedGrn)
    const po = find('purchase_order', invoice.poId || invoice.relatedPo || invoice.purchaseOrderId)
    addEdge(receipt, invoiceNode, 'invoiced_by'); addEdge(po, invoiceNode, 'invoiced_by')
  }
  return { nodes, edges, find, rowOf: (node) => rows.get(node) }
}

export function buildRuntimeEvidenceGraph(context, { entityType, entityId } = {}) {
  const { nodes, edges, find } = buildRuntimeEvidenceIndex(context)
  const normalizedType = typeAliases[text(entityType).toLowerCase()] || text(entityType).toLowerCase()
  let anchor = find(normalizedType, entityId)
  if (!anchor && normalizedType === 'item') anchor = find('inventory_item', entityId)
  if (!anchor && normalizedType === 'inventory_item') anchor = find('item', entityId)
  if (!anchor) return { anchor: { entityType: normalizedType, entityId: text(entityId), type: normalizedType, id: text(entityId) }, nodes: [], edges: [], relatedRecords: {}, riskSignals: [], dataLimitations: ['record_not_found', ...array(context.dataLimitations)] }
  const connectedIds = new Set([anchor.entityId])
  edges.forEach(edge => { if (edge.from === anchor.entityId) connectedIds.add(edge.to); if (edge.to === anchor.entityId) connectedIds.add(edge.from) })
  // The anchor first, then what it is linked to in the order it is linked: an
  // order's items as its lines name them.
  const place = new Map([...connectedIds].map((id, index) => [id, index]))
  const selectedNodes = nodes.filter(node => connectedIds.has(node.entityId)).sort((a, b) => place.get(a.entityId) - place.get(b.entityId))
  const selectedEdges = edges.filter(edge => connectedIds.has(edge.from) && connectedIds.has(edge.to))
  const relatedRecords = { salesOrders: [], purchaseRequests: [], rfqs: [], purchaseOrders: [], receivingDocs: [], supplierInvoices: [], suppliers: [], items: [], inventoryItems: [], shipments: [], customerInvoices: [] }
  const bucket = { sales_order: 'salesOrders', purchase_request: 'purchaseRequests', rfq: 'rfqs', purchase_order: 'purchaseOrders', receiving_doc: 'receivingDocs', supplier_invoice: 'supplierInvoices', supplier: 'suppliers', item: 'items', inventory_item: 'inventoryItems', shipment: 'shipments', customer_invoice: 'customerInvoices' }
  for (const node of selectedNodes.filter(node => node !== anchor)) relatedRecords[bucket[node.entityType]]?.push({ id: node.entityId, label: node.label, entityType: node.entityType, canonicalRoute: node.canonicalRoute, sourceRepository: node.sourceRepository })
  const riskSignals = selectedNodes
    .filter(node => /blocked|high|shortage|low.stock|高风险|低库存|阻塞|异常|缺货/i.test(`${node.status} ${node.riskLevel} ${node.riskLabel}`))
    .map(node => ({ type: node.entityType, label: node.riskLabel || node.status || node.label, severity: /blocked|high|高风险|阻塞/i.test(`${node.status} ${node.riskLevel} ${node.riskLabel}`) ? 'high' : 'medium', summary: node.summary || `${node.label} 需要复核。`, affectedNodes: [node.entityId] }))
  return {
    anchor: { ...anchor, type: anchor.entityType, id: anchor.entityId },
    nodes: selectedNodes,
    edges: selectedEdges,
    relatedRecords,
    riskSignals,
    summary: { nodeCount: selectedNodes.length, edgeCount: selectedEdges.length, riskSignalCount: riskSignals.length, anchorLabel: anchor.label, topRiskLabel: riskSignals[0]?.label || '' },
    dataLimitations: [...new Set(array(context.dataLimitations))],
  }
}
