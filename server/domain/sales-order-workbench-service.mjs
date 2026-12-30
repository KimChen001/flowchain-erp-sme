import { randomUUID } from 'node:crypto'
import { resolveProvisionedActor } from './pilot-identity.mjs'
import { overdueSalesOrderWhere } from './sales-promises.mjs'
import { tenantCalendarDay } from './tenant-calendar-day.mjs'
import { assertAuthorized, can } from '../auth/authorization-service.mjs'
import { escapeLikePattern } from '../persistence/like-pattern.mjs'
import { outboundRequestHash } from './outbound-posting-command-service.mjs'
import { outboundDecimalString as fixed, outboundDecimalUnits as units, SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES } from './outbound-transaction-policy.mjs'
import { lessReleasedGoods } from './return-quantity-ledger.mjs'
import { CUSTOMER_NAMESPACE, customerCreditStatus } from './master-data-commands.mjs'
import { allocateDocumentNumber } from './document-numbering.mjs'
import { currentSalesOrderLines } from './sales-order-revision.mjs'
import { importedSalesOrderFields, isImportedSalesOrder } from './imported-history.mjs'
import { salesOrderStageWhere } from './sales-order-stage.mjs'
import { SALES_ORDER_DEMAND_FILTERS, salesOrderRiskWhere } from '../repositories/db-sales-order-read-repository.mjs'

export class SalesWorkbenchError extends Error {
  constructor(code, message, status = 400, details) { super(message); this.name = 'SalesWorkbenchError'; this.code = code; this.status = status; this.details = details }
}
const fail = (code, message, status = 400, details) => { throw new SalesWorkbenchError(code, message, status, details) }
const text = (value) => String(value ?? '').trim()
// A serialization failure or deadlock, however Prisma and the pg adapter report it.
const isConcurrencyConflict = (error) => error?.code === 'P2034'
  || ['40001', '40P01'].includes(error?.cause?.originalCode) || ['40001', '40P01'].includes(error?.cause?.code)
  || (error?.code === 'P2010' && /40001|40P01/.test(JSON.stringify(error?.meta || {})))
  || /serializ|deadlock|write conflict|40001|40P01/i.test(text(error?.message))
const iso = (value) => value ? new Date(value).toISOString() : null
const quantity = (value) => { try { const result = units(value); if (result <= 0n) throw new Error(); return fixed(result) } catch { fail('SALES_ORDER_VALIDATION_FAILED', 'Line quantity must be positive with at most four decimal places.', 422) } }
const price = (value) => {
  if (value === null || value === undefined || text(value) === '') return null
  try {
    const result = units(value)
    if (result < 0n) throw new Error()
    return fixed(result)
  } catch {
    fail('SALES_ORDER_VALIDATION_FAILED', 'Line unit price must be non-negative with at most four decimal places.', 422)
  }
}
const amount = (quantityValue, priceValue) => {
  if (priceValue === null) return null
  const product = units(quantityValue) * units(priceValue)
  return fixed((product + 5_000n) / 10_000n)
}
const commandPermission = (commandType) => commandType === 'create_sales_order_draft' ? 'sales_order.create' : commandType === 'revise_sales_order_draft' ? 'sales_order.revise' : commandType === 'hold_sales_order' ? 'sales_order.hold' : 'sales_order.submit'

async function actorFor(prisma, context) { return resolveProvisionedActor(prisma, context?.identity || context) }

// A customer from the workspace's Customers master data.
const customerOf = (record) => {
  const payload = record?.payload && typeof record.payload === 'object' ? record.payload : {}
  return { id: text(payload.id) || record.id, code: record.recordKey, name: text(payload.name), currency: text(payload.currency) || null, paymentTerms: text(payload.paymentTerms) || null, status: text(payload.status) || 'active', creditStatus: customerCreditStatus(payload.creditStatus) }
}

// The order form's item search: the matches shown at a time, and how many of a
// draft's own items are added by id. The customer list's bound.
const ENTRY_ITEM_OPTIONS = 50
const ENTRY_ITEM_IDS = 200
const ENTRY_CUSTOMER_LIMIT = 10000

// An order placed for a chosen customer keeps the customer's id and the name
// recorded in Customers, so its invoices and receivables follow one customer
// and a typo cannot split it in two. Orders sent with only a name (older
// clients and imports) keep that name, as before.
async function chosenCustomer(tx, tenantId, customerId) {
  const record = await tx.runtimeRecord.findFirst({ where: { tenantId, namespace: CUSTOMER_NAMESPACE, OR: [{ payload: { path: ['id'], equals: customerId } }, { recordKey: customerId }] } })
  const customer = record ? customerOf(record) : null
  if (!customer?.name || customer.status !== 'active') fail('SALES_ORDER_CUSTOMER_NOT_FOUND', 'Choose an active customer from Customers.', 422)
  return customer
}
// requireActive: a new or revised order needs active items; holding or
// resuming one already confirmed does not (design audit L4-03).
async function authoritativeLines(prisma, tenantId, lines, { requireActive = true } = {}) {
  if (!Array.isArray(lines) || !lines.length) fail('SALES_ORDER_VALIDATION_FAILED', 'At least one sales order line is required.', 422)
  const normalized = lines.map((line) => {
    const orderedQuantity = quantity(line.quantity ?? line.orderedQuantity)
    const unitPrice = price(line.unitPrice)
    return { itemId: text(line.itemId), orderedQuantity, unitPrice, amount: amount(orderedQuantity, unitPrice) }
  })
  if (normalized.some((line) => !line.itemId)) fail('SALES_ORDER_VALIDATION_FAILED', 'Every line requires an item.', 422)
  const items = await prisma.item.findMany({ where: { tenantId, id: { in: [...new Set(normalized.map((line) => line.itemId))] }, ...(requireActive ? { status: 'active' } : {}) } })
  const map = new Map(items.map((item) => [item.id, item]))
  if (normalized.some((line) => !map.has(line.itemId))) fail('SALES_ORDER_ITEM_INVALID', requireActive ? 'Every line must reference an active item in this workspace.' : 'Every line must reference an item in this workspace.', 422)
  // Lines are read back ordered by id, so the ids of one order's lines share
  // a random part and end in their position: they show in the order entered.
  const batch = randomUUID()
  return normalized.map((line, index) => { const item = map.get(line.itemId); return { id: `${batch}-${String(index + 1).padStart(4, '0')}`, itemId: item.id, sku: item.sku, itemName: item.name, orderedQuantity: line.orderedQuantity, unit: text(item.unit) || 'EA', unitPrice: line.unitPrice, amount: line.amount } })
}

function publicOrder(order) {
  return {
    id: order.id, orderNumber: order.orderNumber, customerId: order.customerId, customerName: order.customerName,
    promisedDate: iso(order.promisedDate), currency: order.currency, workflowStatus: order.workflowStatus,
    reservationStatus: order.reservationStatus, fulfillmentStatus: order.fulfillmentStatus, version: order.version,
    createdAt: iso(order.createdAt), updatedAt: iso(order.updatedAt), ...importedSalesOrderFields(order),
    lines: currentSalesOrderLines(order.lines).map((line) => ({ id: line.id, itemId: line.itemId, sku: line.sku, itemName: line.itemName, orderedQuantity: fixed(units(line.orderedQuantity)), reservedQuantity: fixed(units(line.reservedQuantity)), fulfilledQuantity: fixed(units(line.fulfilledQuantity)), unit: line.unit, unitPrice: line.unitPrice === null || line.unitPrice === undefined ? null : fixed(units(line.unitPrice)), amount: line.amount === null || line.amount === undefined ? null : fixed(units(line.amount)), version: line.version })),
  }
}

export function createSalesOrderWorkbenchService({ prisma, idFactory = randomUUID, now = () => new Date() } = {}) {
  if (!prisma) throw new Error('prisma is required')

  async function execute(commandType, idempotencyKey, payload, context, work) {
    const actor = await actorFor(prisma, context)
    assertAuthorized({ actor, permission: commandPermission(commandType), tenantId: actor.tenantId })
    const key = text(idempotencyKey)
    if (!key) fail('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.', 400)
    const requestHash = outboundRequestHash(payload)
    const where = { tenantId_commandType_idempotencyKey: { tenantId: actor.tenantId, commandType, idempotencyKey: key } }
    const replay = (row) => {
      if (!row) return null
      if (row.requestHash !== requestHash) fail('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD', 'The idempotency key was used with a different request.', 409)
      if (row.status !== 'completed' || !row.resultPayload) fail('COMMAND_EXECUTION_IN_PROGRESS', 'The command is already in progress.', 409)
      return { ...row.resultPayload, idempotentReplay: true }
    }
    const existing = replay(await prisma.businessCommandExecution.findUnique({ where })); if (existing) return existing
    // A create takes the next order number from the workspace's sequence row,
    // so two orders saved at the same moment meet there; the one that loses
    // under serializable isolation runs again rather than failing.
    const retries = commandType === 'create_sales_order_draft' ? 2 : 0
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await prisma.$transaction(async (tx) => {
          const inside = replay(await tx.businessCommandExecution.findUnique({ where })); if (inside) return inside
          const execution = await tx.businessCommandExecution.create({ data: { id: idFactory(), tenantId: actor.tenantId, commandType, idempotencyKey: key, requestHash, status: 'pending' } })
          const result = await work(tx, actor, execution)
          await tx.auditLog.create({ data: { id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: 'sales_order_workbench', module: 'sales_outbound', action: commandType, entityType: 'SalesOrder', entityId: result.order.id, summary: result.summary, metadata: { commandType, commandExecutionId: execution.id, idempotencyKey: key } } })
          const response = { entityType: 'SalesOrder', entityId: result.order.id, order: publicOrder(result.order), commandExecutionId: execution.id }
          await tx.businessCommandExecution.update({ where: { id: execution.id }, data: { status: 'completed', entityType: 'SalesOrder', entityId: result.order.id, resultPayload: response, completedAt: now() } })
          return { ...response, idempotentReplay: false }
        }, { isolationLevel: 'Serializable', maxWait: 10_000, timeout: 30_000 })
      } catch (error) {
        if (error instanceof SalesWorkbenchError || error?.name === 'PilotIdentityError') throw error
        if (error?.code === 'P2002') {
          const concurrent = replay(await prisma.businessCommandExecution.findUnique({ where })); if (concurrent) return concurrent
        }
        if (isConcurrencyConflict(error)) {
          if (attempt < retries) { await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 25)); continue }
          fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Sales order changed in another transaction. Refresh and retry.', 409)
        }
        throw error
      }
    }
  }

  // The order number is the workspace's next SO-YYYYMM-NNNN, assigned here in
  // the creating transaction. A number the client sends is ignored and is not
  // part of the request fingerprint.
  async function createOrder(input, context) {
    const payload = { customerName: text(input.customerName), customerId: text(input.customerId) || null, promisedDate: input.promisedDate || null, currency: text(input.currency).toUpperCase(), lines: input.lines || [] }
    if (!(payload.customerName || payload.customerId) || !/^[A-Z]{3}$/.test(payload.currency)) fail('SALES_ORDER_VALIDATION_FAILED', 'Customer and a three-letter currency code are required.', 422)
    return execute('create_sales_order_draft', input.idempotencyKey, payload, context, async (tx, actor) => {
      const customer = payload.customerId ? await chosenCustomer(tx, actor.tenantId, payload.customerId) : null
      const lines = await authoritativeLines(tx, actor.tenantId, payload.lines)
      const orderNumber = await allocateDocumentNumber(tx, {
        tenantId: actor.tenantId,
        documentType: 'sales_order',
        at: now(),
        isTaken: async (number) => Boolean(await tx.salesOrder.findFirst({ where: { tenantId: actor.tenantId, orderNumber: number }, select: { id: true } })),
      })
      const order = await tx.salesOrder.create({ data: { id: idFactory(), tenantId: actor.tenantId, orderNumber, customerName: customer?.name || payload.customerName, customerId: customer?.id || null, promisedDate: payload.promisedDate ? new Date(payload.promisedDate) : null, currency: payload.currency, workflowStatus: 'draft', reservationStatus: 'not_reserved', fulfillmentStatus: 'not_fulfilled', lines: { create: lines } }, include: { lines: { orderBy: { id: 'asc' } } } })
      return { order, summary: `Sales order ${order.orderNumber} draft created.` }
    })
  }

  async function reviseOrder(id, input, context) {
    const payload = { id: text(id), expectedOrderVersion: Number(input.expectedOrderVersion), revisionMode: text(input.revisionMode), expectedLineIds: Array.isArray(input.expectedLineIds) ? input.expectedLineIds.map(text) : [], header: input.header || {}, lines: input.lines || [] }
    if (!Number.isInteger(payload.expectedOrderVersion) || payload.expectedOrderVersion < 0) fail('SALES_ORDER_VALIDATION_FAILED', 'expectedOrderVersion is required.', 422)
    return execute('revise_sales_order_draft', input.idempotencyKey, payload, context, async (tx, actor) => {
      const current = await tx.salesOrder.findFirst({ where: { id: payload.id, tenantId: actor.tenantId }, include: { lines: { orderBy: { id: 'asc' } }, reservations: true, shipments: true } })
      if (!current) fail('SALES_ORDER_NOT_FOUND', 'Sales order was not found.', 404)
      if (current.workflowStatus !== 'draft') fail('SALES_ORDER_INVALID_STATE', 'Only draft sales orders can be edited.', 409)
      if (current.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      if (current.reservations.length || current.shipments.length) fail('SALES_ORDER_INVALID_STATE', 'Lines cannot be edited after fulfillment activity exists.', 409)
      const expectedIds = [...payload.expectedLineIds].sort(), currentIds = current.lines.map((line) => line.id).sort()
      if (payload.revisionMode !== 'replace_all' || expectedIds.length !== currentIds.length || expectedIds.some((id, index) => id !== currentIds[index])) fail('SALES_ORDER_DRAFT_REVISION_INCOMPLETE', 'Sales order lines changed and an incomplete draft replacement was blocked. Refresh before editing again.', 409)
      const lines = await authoritativeLines(tx, actor.tenantId, payload.lines)
      const currency = text(payload.header.currency || current.currency).toUpperCase()
      if (!/^[A-Z]{3}$/.test(currency)) fail('SALES_ORDER_VALIDATION_FAILED', 'Currency must be a three-letter code.', 422)
      // A header field the request leaves out keeps its value: a client that
      // sends only new lines does not clear the customer or the promised date
      // (design audit L4-14). Sent empty, it is cleared.
      const header = payload.header
      const customerSent = Object.hasOwn(header, 'customerId')
      const customer = customerSent && text(header.customerId) ? await chosenCustomer(tx, actor.tenantId, text(header.customerId)) : null
      const customerId = customerSent ? customer?.id || null : current.customerId
      const customerName = customer?.name || text(header.customerName || current.customerName)
      const promisedDate = Object.hasOwn(header, 'promisedDate') ? (header.promisedDate ? new Date(header.promisedDate) : null) : current.promisedDate
      await tx.salesOrderLine.deleteMany({ where: { salesOrderId: current.id } })
      const order = await tx.salesOrder.update({ where: { id: current.id }, data: { customerName, customerId, promisedDate, currency, version: { increment: 1 }, lines: { create: lines } }, include: { lines: { orderBy: { id: 'asc' } } } })
      return { order, summary: `Sales order ${order.orderNumber} draft revised.` }
    })
  }

  async function transition(id, action, input, context) {
    const definitions = { confirm: ['draft', 'confirmed'], hold: ['confirmed', 'on_hold'], resume: ['on_hold', 'confirmed'] }
    const definition = definitions[action]; if (!definition) fail('SALES_ORDER_INVALID_STATE', 'Unsupported sales order transition.', 409)
    const payload = { id: text(id), expectedOrderVersion: Number(input.expectedOrderVersion), action }
    if (!Number.isInteger(payload.expectedOrderVersion) || payload.expectedOrderVersion < 0) fail('SALES_ORDER_VALIDATION_FAILED', 'expectedOrderVersion is required.', 422)
    return execute(`${action}_sales_order`, input.idempotencyKey, payload, context, async (tx, actor) => {
      const current = await tx.salesOrder.findFirst({ where: { id: payload.id, tenantId: actor.tenantId }, include: { lines: true } })
      if (!current) fail('SALES_ORDER_NOT_FOUND', 'Sales order was not found.', 404)
      if (current.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      if (current.workflowStatus !== definition[0]) fail('SALES_ORDER_INVALID_STATE', `Sales order cannot ${action} from its current state.`, 409)
      // Everything is shipped, so there is nothing left to hold back.
      if (action === 'hold' && current.fulfillmentStatus === 'fully_fulfilled') fail('SALES_ORDER_INVALID_STATE', 'A fully shipped sales order cannot be put on hold.', 409)
      if (!current.lines.length) fail('SALES_ORDER_VALIDATION_FAILED', 'Sales order requires at least one line.', 422)
      // Confirming commits the order, so it needs what invoicing will: a price
      // on every line (zero for a free item) and a customer from Customers
      // that is active and not restricted (design audit L4-13, L4-26). An
      // order was invoiced only after it shipped, too late to fix.
      if (action === 'confirm') {
        const unpriced = current.lines.filter((line) => line.unitPrice === null || line.unitPrice === undefined)
        if (unpriced.length) fail('SALES_ORDER_PRICE_REQUIRED', 'Enter a price on every line before confirming; use 0 for a free item.', 422, { lineIds: unpriced.map((line) => line.id) })
        if (!current.customerId) fail('SALES_ORDER_CUSTOMER_REQUIRED', 'Choose the customer from Customers before confirming.', 422)
        const customer = await chosenCustomer(tx, actor.tenantId, current.customerId)
        if (customer.creditStatus === 'restricted') fail('SALES_ORDER_CUSTOMER_RESTRICTED', `${customer.name} is restricted in Customers, so its orders cannot be confirmed.`, 409)
      }
      await authoritativeLines(tx, actor.tenantId, currentSalesOrderLines(current.lines).map((line) => ({ itemId: line.itemId, quantity: fixed(units(line.orderedQuantity)), unitPrice: line.unitPrice === null || line.unitPrice === undefined ? null : fixed(units(line.unitPrice)) })), { requireActive: action === 'confirm' })
      const order = await tx.salesOrder.update({ where: { id: current.id }, data: { workflowStatus: definition[1], version: { increment: 1 } }, include: { lines: { orderBy: { id: 'asc' } } } })
      return { order, summary: `Sales order ${order.orderNumber} ${action} completed.` }
    })
  }

  return { createOrder, reviseOrder, confirmOrder: (id, input, context) => transition(id, 'confirm', input, context), holdOrder: (id, input, context) => transition(id, 'hold', input, context), resumeOrder: (id, input, context) => transition(id, 'resume', input, context) }
}

export function createSalesOrderReadService({ prisma, lifecycleCapability = { enabled: false }, now = () => new Date() } = {}) {
  if (!prisma) throw new Error('prisma is required')
  const workspaceToday = async (tenantId) => {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } })
    return tenantCalendarDay(now(), tenant?.timezone || undefined)
  }
  // status=<one status> lists the orders that show it (sales-order-stage.mjs).
  // overdue=true opens the orders the sales report counts as overdue
  // (sales-promises.mjs), as of today in the workspace timezone.
  // The delivery-risk filters open the orders the Delivery risk page counts
  // (db-sales-order-read-repository.mjs): risk=true|blocked|high, shortage=true
  // (short of stock) and reserved=true (stock reserved). `currencies` lists the
  // currencies the workspace's orders use, for the currency filter.
  async function listOrders(query, context) {
    const actor = await actorFor(prisma, context)
    assertAuthorized({ actor, permission: 'sales_order.read', tenantId: actor.tenantId })
    const page = Math.max(1, Number(query.page) || 1), pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20))
    const where = { tenantId: actor.tenantId }
    const search = escapeLikePattern(text(query.search)); if (search) where.OR = [{ orderNumber: { contains: search, mode: 'insensitive' } }, { importedNumber: { contains: search, mode: 'insensitive' } }, { customerName: { contains: search, mode: 'insensitive' } }, { lines: { some: { OR: [{ sku: { contains: search, mode: 'insensitive' } }, { itemName: { contains: search, mode: 'insensitive' } }] } } }]
    for (const key of ['workflowStatus', 'reservationStatus', 'fulfillmentStatus', 'currency']) if (text(query[key])) where[key] = text(query[key])
    if (text(query.customer)) where.customerName = { contains: escapeLikePattern(text(query.customer)), mode: 'insensitive' }
    const demand = [salesOrderStageWhere(text(query.status)), salesOrderRiskWhere(query.risk), text(query.shortage) === 'true' ? SALES_ORDER_DEMAND_FILTERS.shortage : null, text(query.reserved) === 'true' ? SALES_ORDER_DEMAND_FILTERS.reserved : null, text(query.overdue) === 'true' ? overdueSalesOrderWhere(await workspaceToday(actor.tenantId)) : null].filter(Boolean)
    if (demand.length) where.AND = demand
    const sort = ['promisedDate', 'orderNumber'].includes(query.sort) ? query.sort : 'updatedAt', direction = query.direction === 'asc' ? 'asc' : 'desc'
    const [total, rows, currencyRows] = await Promise.all([
      prisma.salesOrder.count({ where }),
      prisma.salesOrder.findMany({ where, include: { lines: true }, orderBy: [{ [sort]: direction }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.salesOrder.findMany({ where: { tenantId: actor.tenantId }, distinct: ['currency'], select: { currency: true }, orderBy: { currency: 'asc' } }),
    ])
    const currencies = [...new Set((currencyRows || []).map((row) => text(row.currency).toUpperCase()).filter(Boolean))]
    const invoiced = await invoicedQuantities(actor, rows)
    return { dataSource: 'Authoritative PostgreSQL', page, pageSize, total, currencies, capabilities: { salesOrderLifecycle: lifecycleCapability }, orders: rows.map((row) => { const order = publicOrder(row); return { ...order, totalLines: order.lines.length, orderedQuantity: fixed(row.lines.reduce((sum, line) => sum + units(line.orderedQuantity), 0n)), reservedQuantity: fixed(row.lines.reduce((sum, line) => sum + units(line.reservedQuantity), 0n)), fulfilledQuantity: fixed(row.lines.reduce((sum, line) => sum + units(line.fulfilledQuantity), 0n)), invoicedQuantity: invoiced && !isImportedSalesOrder(row) ? fixed(invoiced.get(row.id) || 0n) : null } }) }
  }
  // How much of each listed order's shipped goods is invoiced, for the list's
  // invoicing column: the quantities on customer invoices that hold their
  // shipment (submitted, approved, issued or disputed; a draft does not, nor
  // an invoice that a credit note cancelled), as
  // operational finance counts them. Read only, and only for a reader who may
  // read customer invoices; null for anyone else, and for an imported order,
  // whose invoices are in the system used before.
  async function invoicedQuantities(actor, rows) {
    if (!can({ actor, permission: 'finance.customer_invoice.read', tenantId: actor.tenantId })) return null
    const byOrder = new Map()
    if (!rows.length) return byOrder
    const lines = await lessReleasedGoods({ prisma, tenantId: actor.tenantId, sourceDocumentType: 'ShipmentDocument', lines: await prisma.customerInvoiceLine.findMany({
      where: { customerInvoice: { tenantId: actor.tenantId, salesOrderId: { in: rows.map((row) => row.id) }, status: { in: [...SHIPMENT_HOLDING_CUSTOMER_INVOICE_STATUSES] } } },
      select: { id: true, quantity: true, customerInvoice: { select: { salesOrderId: true } } },
    }) })
    for (const line of lines) {
      const orderId = line.customerInvoice?.salesOrderId
      if (orderId) byOrder.set(orderId, (byOrder.get(orderId) || 0n) + units(line.quantity))
    }
    return byOrder
  }
  // The order form searches items on the server (design audit L4-01): before,
  // it listed the first 200 active items by SKU and nothing past them could be
  // ordered. itemQuery matches SKU or name; itemIds adds the items a draft
  // already has, whatever their status, so its lines keep their names.
  // view=items answers the item search alone, without customers.
  async function entryData(context, params = {}) {
    const actor = await actorFor(prisma, context)
    assertAuthorized({ actor, permission: 'sales_order.read', tenantId: actor.tenantId })
    const itemQuery = text(params.itemQuery).slice(0, 100)
    const itemIds = [...new Set(text(params.itemIds).split(',').map(text).filter(Boolean))].slice(0, ENTRY_ITEM_IDS)
    const itemsOnly = text(params.view) === 'items'
    const itemSelect = { id: true, sku: true, name: true, unit: true }
    const itemWhere = { tenantId: actor.tenantId, status: 'active', ...(itemQuery ? { OR: [{ sku: { contains: itemQuery, mode: 'insensitive' } }, { name: { contains: itemQuery, mode: 'insensitive' } }] } : {}) }
    const [matches, chosen, customerRecords] = await Promise.all([
      prisma.item.findMany({ where: itemWhere, select: itemSelect, orderBy: { sku: 'asc' }, take: ENTRY_ITEM_OPTIONS + 1 }),
      itemIds.length ? prisma.item.findMany({ where: { tenantId: actor.tenantId, id: { in: itemIds } }, select: itemSelect }) : [],
      // Every customer up to a high bound (L4-19: it stopped at 2,000), in
      // record order; the form says so when the bound cuts the list.
      itemsOnly ? [] : prisma.runtimeRecord.findMany({ where: { tenantId: actor.tenantId, namespace: CUSTOMER_NAMESPACE }, orderBy: { recordKey: 'asc' }, take: ENTRY_CUSTOMER_LIMIT + 1 }),
    ])
    const seen = new Set()
    const items = [...chosen, ...matches.slice(0, ENTRY_ITEM_OPTIONS)].filter((item) => !seen.has(item.id) && seen.add(item.id))
    const itemsMore = matches.length > ENTRY_ITEM_OPTIONS
    const customersTruncated = customerRecords.length > ENTRY_CUSTOMER_LIMIT
    // The active customers an order can be placed for, by name, with the
    // country and address Customers records, so the order form can search them.
    const customers = customerRecords.slice(0, ENTRY_CUSTOMER_LIMIT).map((record) => ({ ...customerOf(record), country: text(record?.payload?.country) || null, address: text(record?.payload?.address) || null })).filter((customer) => customer.name && customer.status === 'active').sort((a, b) => a.name.localeCompare(b.name)).map(({ status, ...customer }) => customer)
    if (itemsOnly) return { dataSource: 'Authoritative PostgreSQL', capabilities: { salesOrderLifecycle: lifecycleCapability }, items: lifecycleCapability.enabled ? items : [], itemsMore }
    return { dataSource: 'Authoritative PostgreSQL', capabilities: { salesOrderLifecycle: lifecycleCapability }, items: lifecycleCapability.enabled ? items : [], itemsMore, customers: lifecycleCapability.enabled ? customers : [], customersTruncated }
  }
  return { listOrders, entryData }
}
