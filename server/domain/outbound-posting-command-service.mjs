import { createHash, randomUUID } from 'node:crypto'
import { assertAuthorized } from '../auth/authorization-service.mjs'
import { assertWarehouseAccess, resolveProvisionedActor } from './pilot-identity.mjs'
import {
  buildReservationReleasePlan,
  buildSalesOrderReservationPlan,
  buildShipmentCancellationPlan,
  buildShipmentDraftPlan,
  buildShipmentPostingPlan,
  buildShipmentReversalPlan,
  outboundDecimalString as decimalString,
  outboundDecimalUnits as decimalUnits,
  outboundReservationStatus,
  outboundText as text,
} from './outbound-transaction-policy.mjs'
import { allocateDocumentNumber } from './document-numbering.mjs'
import {
  closeReasonText,
  closedByShipping,
  closedLines,
  remainderCloseIssues,
  remainderClosedLineMetadata,
  remainderClosedOrderData,
  reopenIssue,
  reopenedByReversal,
  reopenedLineMetadata,
  reopenedOrderData,
  SALES_ORDER_CLOSE_REASONS,
} from './sales-order-close.mjs'
import { planSalesOrderRevision, removedLineMetadata, revisedOrderData, SalesOrderRevisionError } from './sales-order-revision.mjs'
import { CUSTOMER_NAMESPACE, customerCreditStatus } from './master-data-commands.mjs'

export const OUTBOUND_COMMAND_TYPES = Object.freeze({
  reserve: 'reserve_sales_order_inventory',
  release: 'release_sales_order_reservation',
  draft: 'create_shipment_draft',
  cancel: 'cancel_shipment_draft',
  post: 'post_sales_shipment',
  reverse: 'reverse_sales_shipment',
  cancelOrder: 'cancel_sales_order',
  closeOrder: 'close_sales_order_remainder',
  reopenOrder: 'reopen_sales_order',
  changeOrder: 'change_sales_order',
})
const commandPermissions = Object.freeze({
  [OUTBOUND_COMMAND_TYPES.reserve]: 'shipment.prepare',
  [OUTBOUND_COMMAND_TYPES.release]: 'shipment.prepare',
  [OUTBOUND_COMMAND_TYPES.draft]: 'shipment.prepare',
  [OUTBOUND_COMMAND_TYPES.cancel]: 'shipment.prepare',
  [OUTBOUND_COMMAND_TYPES.post]: 'shipment.post',
  [OUTBOUND_COMMAND_TYPES.reverse]: 'shipment.reverse',
  [OUTBOUND_COMMAND_TYPES.cancelOrder]: 'sales_order.cancel',
  // Closing the rest cancels what has not shipped, so the same people do it.
  [OUTBOUND_COMMAND_TYPES.closeOrder]: 'sales_order.cancel',
  [OUTBOUND_COMMAND_TYPES.reopenOrder]: 'sales_order.cancel',
  [OUTBOUND_COMMAND_TYPES.changeOrder]: 'sales_order.revise',
})

export class OutboundCommandError extends Error {
  constructor(code, message, status = 400, details) {
    super(message)
    this.name = 'OutboundCommandError'
    this.code = code
    this.status = status
    this.details = details
  }
}

const fail = (code, message, status = 400, details) => { throw new OutboundCommandError(code, message, status, details) }

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]))
  return value
}

export const outboundRequestHash = (value) => createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex')
const executionWhere = (tenantId, commandType, idempotencyKey) => ({ tenantId_commandType_idempotencyKey: { tenantId, commandType, idempotencyKey } })
const quantity = (value, label = 'quantity') => {
  try { const units = decimalUnits(value); if (units <= 0n) fail('RESERVATION_VALIDATION_FAILED', `${label} must be positive.`, 422); return decimalString(units) }
  catch (error) { if (error instanceof OutboundCommandError) throw error; fail('RESERVATION_VALIDATION_FAILED', `${label} must be a positive quantity with at most four decimal places.`, 422) }
}
const required = (value, label, code = 'RESERVATION_VALIDATION_FAILED') => { const result = text(value); if (!result) fail(code, `${label} is required.`, code === 'IDEMPOTENCY_KEY_REQUIRED' ? 400 : 422); return result }
const expectedVersion = (value, label) => { const version = Number(value); if (!Number.isInteger(version) || version < 0) fail('RESERVATION_VALIDATION_FAILED', `${label} must be a non-negative integer.`, 422); return version }

function mutationScope(identity) {
  if (!identity?.authenticated || !text(identity.tenantId) || !text(identity.userId)) fail('ACTOR_NOT_PROVISIONED', 'A signed, provisioned actor is required.', 403)
  return { tenantId: text(identity.tenantId), actorId: text(identity.userId), identity }
}

function assertEnabled(env) {
  if (text(env.FLOWCHAIN_ENABLE_DB_OUTBOUND_POSTING).toLowerCase() !== 'true') {
    fail('OUTBOUND_CAPABILITY_NOT_AVAILABLE', 'Database outbound posting is not enabled for this runtime.', 409)
  }
}

// Why the rest is closed: one of the listed reasons, with a note when it is
// none of them.
function closeReason(input) {
  const reasonCode = text(input.reasonCode), note = text(input.note).slice(0, 500)
  if (!Object.hasOwn(SALES_ORDER_CLOSE_REASONS, reasonCode)) fail('SALES_ORDER_CLOSE_REASON_REQUIRED', 'Choose why the rest of the order is closed.', 422)
  if (reasonCode === 'other' && !note) fail('SALES_ORDER_CLOSE_NOTE_REQUIRED', 'Say why the rest of the order is closed.', 422)
  return { reasonCode, note }
}

// A change to a confirmed order as it was asked for; its values are read by
// planSalesOrderRevision. A field left out stays as it is on the order.
function orderChange(input) {
  const list = (value) => (Array.isArray(value) ? value : [])
  const optional = (entry, key) => (entry?.[key] === undefined || entry[key] === null ? {} : { [key]: text(entry[key]) })
  return {
    reason: required(input.reason, 'reason', 'SALES_ORDER_CHANGE_REASON_REQUIRED').slice(0, 500),
    lines: list(input.lines).map((entry) => ({ salesOrderLineId: text(entry?.salesOrderLineId), ...(entry?.remove === true ? { remove: true } : { ...optional(entry, 'quantity'), ...optional(entry, 'unitPrice') }) })),
    addedLines: list(input.addedLines).map((entry) => ({ itemId: text(entry?.itemId), quantity: text(entry?.quantity), unitPrice: text(entry?.unitPrice) })),
    ...(input.promisedDate === undefined ? {} : { promisedDate: text(input.promisedDate) }),
  }
}

function normalizeInput(commandType, input = {}) {
  const idempotencyKey = required(input.idempotencyKey, 'idempotencyKey', 'IDEMPOTENCY_KEY_REQUIRED')
  let payload
  if (commandType === OUTBOUND_COMMAND_TYPES.reserve) payload = {
    salesOrderId: required(input.salesOrderId, 'salesOrderId'), expectedOrderVersion: expectedVersion(input.expectedOrderVersion, 'expectedOrderVersion'),
    allocations: (input.allocations || []).map((entry) => ({ salesOrderLineId: required(entry.salesOrderLineId, 'salesOrderLineId'), warehouseId: required(entry.warehouseId, 'warehouseId'), location: text(entry.location), quantity: quantity(entry.quantity) })),
  }
  else if (commandType === OUTBOUND_COMMAND_TYPES.release) payload = {
    salesOrderId: required(input.salesOrderId, 'salesOrderId'), expectedOrderVersion: expectedVersion(input.expectedOrderVersion, 'expectedOrderVersion'), reason: required(input.reason, 'reason'),
    releases: (input.releases || []).map((entry) => ({ reservationId: required(entry.reservationId, 'reservationId'), quantity: quantity(entry.quantity), expectedReservationVersion: expectedVersion(entry.expectedReservationVersion, 'expectedReservationVersion') })),
  }
  // The shipment number is assigned by the server (DN-YYYYMM-NNNN); a number
  // the client sends is ignored and is not part of the request fingerprint.
  else if (commandType === OUTBOUND_COMMAND_TYPES.draft) payload = {
    salesOrderId: required(input.salesOrderId, 'salesOrderId'), expectedOrderVersion: expectedVersion(input.expectedOrderVersion, 'expectedOrderVersion'),
    lines: (input.lines || []).map((line) => ({ salesOrderLineId: required(line.salesOrderLineId, 'salesOrderLineId'), allocations: (line.allocations || []).map((entry) => ({ reservationId: required(entry.reservationId, 'reservationId'), quantity: quantity(entry.quantity) })) })),
  }
  else if (commandType === OUTBOUND_COMMAND_TYPES.cancel) payload = { shipmentId: required(input.shipmentId, 'shipmentId'), expectedShipmentVersion: expectedVersion(input.expectedShipmentVersion, 'expectedShipmentVersion'), reason: required(input.reason, 'reason') }
  else if (commandType === OUTBOUND_COMMAND_TYPES.post) payload = { shipmentId: required(input.shipmentId, 'shipmentId'), expectedShipmentVersion: expectedVersion(input.expectedShipmentVersion, 'expectedShipmentVersion') }
  else if (commandType === OUTBOUND_COMMAND_TYPES.reverse) payload = { shipmentId: required(input.shipmentId, 'shipmentId'), expectedShipmentVersion: expectedVersion(input.expectedShipmentVersion, 'expectedShipmentVersion'), reason: required(input.reason, 'reason') }
  else if (commandType === OUTBOUND_COMMAND_TYPES.cancelOrder) payload = { salesOrderId: required(input.salesOrderId, 'salesOrderId'), expectedOrderVersion: expectedVersion(input.expectedOrderVersion, 'expectedOrderVersion'), reason: required(input.reason, 'reason', 'SALES_ORDER_CANCEL_REASON_REQUIRED') }
  else if (commandType === OUTBOUND_COMMAND_TYPES.closeOrder) payload = { salesOrderId: required(input.salesOrderId, 'salesOrderId'), expectedOrderVersion: expectedVersion(input.expectedOrderVersion, 'expectedOrderVersion'), ...closeReason(input) }
  else if (commandType === OUTBOUND_COMMAND_TYPES.reopenOrder) payload = { salesOrderId: required(input.salesOrderId, 'salesOrderId'), expectedOrderVersion: expectedVersion(input.expectedOrderVersion, 'expectedOrderVersion') }
  else if (commandType === OUTBOUND_COMMAND_TYPES.changeOrder) payload = { salesOrderId: required(input.salesOrderId, 'salesOrderId'), expectedOrderVersion: expectedVersion(input.expectedOrderVersion, 'expectedOrderVersion'), ...orderChange(input) }
  else fail('RESERVATION_VALIDATION_FAILED', 'Unknown outbound command type.', 422)
  return { idempotencyKey, payload, requestHash: outboundRequestHash(payload) }
}

function replay(execution, hash) {
  if (!execution) return null
  if (execution.requestHash !== hash) fail('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD', 'The idempotency key was already used with a different payload.', 409)
  if (execution.status !== 'completed' || !execution.resultPayload) fail('COMMAND_EXECUTION_IN_PROGRESS', 'The command is already in progress.', 409)
  return { ...execution.resultPayload, idempotentReplay: true }
}

const isConcurrencyError = (error) => error?.code === 'P2034' || (error?.code === 'P2010' && /40001|40P01|serialization|deadlock/i.test(JSON.stringify(error?.meta || error))) || ['40001', '40P01'].includes(error?.cause?.originalCode) || /serializ|deadlock|write conflict/i.test(text(error?.message))
const isUniqueError = (error) => error?.code === 'P2002'
// A shipment draft takes the next number from the workspace's sequence row,
// so two drafts saved at the same moment meet there; the loser under
// serializable isolation runs again instead of failing.
const COMMAND_RETRIES = Object.freeze({ [OUTBOUND_COMMAND_TYPES.draft]: 2 })

async function lockIds(tx, table, tenantId, ids) {
  for (const id of [...new Set(ids.map(text).filter(Boolean))].sort()) {
    const rows = await tx.$queryRawUnsafe(`SELECT "id" FROM "${table}" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE`, tenantId, id)
    if (!rows.length) return false
  }
  return true
}

async function lockChildIds(tx, table, ids) {
  for (const id of [...new Set(ids.map(text).filter(Boolean))].sort()) await tx.$queryRawUnsafe(`SELECT "id" FROM "${table}" WHERE "id" = $1 FOR UPDATE`, id)
}

async function lockBalanceKeys(tx, tenantId, keys) {
  const normalized = keys.map((key) => ({ tenantId, sku: text(key.sku || key.reservation?.sku), warehouseId: text(key.warehouseId), locationKey: text(key.locationKey) }))
    .sort((a, b) => `${a.tenantId}|${a.sku}|${a.warehouseId}|${a.locationKey}`.localeCompare(`${b.tenantId}|${b.sku}|${b.warehouseId}|${b.locationKey}`))
  for (const key of normalized) await tx.$queryRawUnsafe('SELECT "id" FROM "InventoryBalance" WHERE "tenantId" = $1 AND "sku" = $2 AND "warehouseKey" = $3 AND "locationKey" = $4 FOR UPDATE', key.tenantId, key.sku, key.warehouseId, key.locationKey)
}

async function lockOrderAggregate(tx, tenantId, salesOrderId, lineIds = []) {
  if (!await lockIds(tx, 'SalesOrder', tenantId, [salesOrderId])) fail('SALES_ORDER_NOT_FOUND', 'Sales order was not found.', 404)
  await lockChildIds(tx, 'SalesOrderLine', lineIds)
}

async function lockShipmentAggregate(tx, tenantId, shipmentId) {
  if (!await lockIds(tx, 'ShipmentDocument', tenantId, [shipmentId])) fail('SHIPMENT_NOT_FOUND', 'Shipment was not found.', 404)
  const lines = await tx.shipmentLine.findMany({ where: { shipmentId }, select: { id: true, salesOrderLineId: true } })
  await lockChildIds(tx, 'ShipmentLine', lines.map((line) => line.id))
  const allocations = await tx.shipmentAllocation.findMany({ where: { tenantId, shipmentLineId: { in: lines.map((line) => line.id) } }, select: { id: true, reservationId: true, warehouseId: true, locationKey: true, reservation: { select: { sku: true } } } })
  await lockIds(tx, 'ShipmentAllocation', tenantId, allocations.map((allocation) => allocation.id))
  await lockIds(tx, 'InventoryReservation', tenantId, allocations.map((allocation) => allocation.reservationId))
  return { lines, allocations }
}

// What cancelling a sales order does, or why it cannot be cancelled. A draft,
// confirmed or on-hold order with no posted shipment can be cancelled: its
// unposted shipments are cancelled, every active reservation is released and
// the reserved stock becomes available again. An order with goods shipped is
// not cancelled; reverse the shipment first, or close what is left of it
// (mode 'close'): the same release of stock and unposted shipments, for an
// order that shipped in part (sales-order-close.mjs).
const CANCELLABLE_ORDER_STATUSES = ['draft', 'confirmed', 'on_hold']
export async function buildSalesOrderCancellationPlan({ prisma, tenantId, salesOrderId, mode = 'cancel' }) {
  const order = await prisma.salesOrder.findFirst({
    where: { id: text(salesOrderId), tenantId },
    include: { lines: true, reservations: true, shipments: { include: { lines: { include: { allocations: true } } } } },
  })
  if (!order) return { allowed: false, blockingIssues: [{ code: 'SALES_ORDER_NOT_FOUND', message: 'Sales order was not found.', status: 404 }] }
  const closing = mode === 'close'
  const blockingIssues = closing ? remainderCloseIssues(order) : []
  if (!closing && !CANCELLABLE_ORDER_STATUSES.includes(order.workflowStatus)) blockingIssues.push({ code: 'SALES_ORDER_INVALID_STATE', message: `A ${order.workflowStatus} sales order cannot be cancelled.`, status: 409 })
  const posted = order.shipments.filter((shipment) => shipment.postingStatus === 'posted')
  if (!closing && posted.length) blockingIssues.push({ code: 'SALES_ORDER_HAS_POSTED_SHIPMENTS', message: `Goods have shipped on this order (${posted.map((shipment) => shipment.shipmentNumber).join(', ')}). Reverse the shipment before cancelling the order.`, status: 409, details: { shipmentIds: posted.map((shipment) => shipment.id) } })
  const openShipments = order.shipments.filter((shipment) => shipment.postingStatus === 'unposted' && shipment.workflowStatus !== 'cancelled')
  const allocations = openShipments.flatMap((shipment) => shipment.lines.flatMap((line) => line.allocations)).filter((allocation) => allocation.status === 'allocated')
  const deallocate = new Map()
  for (const allocation of allocations) deallocate.set(allocation.reservationId, (deallocate.get(allocation.reservationId) || 0n) + decimalUnits(allocation.quantity))
  const reservationImpacts = []
  for (const reservation of order.reservations) {
    const active = decimalUnits(reservation.reservedQuantity) - decimalUnits(reservation.consumedQuantity) - decimalUnits(reservation.releasedQuantity)
    if (active <= 0n) continue
    const allocatedAfter = decimalUnits(reservation.allocatedQuantity) - (deallocate.get(reservation.id) || 0n)
    if (allocatedAfter !== 0n) blockingIssues.push({ code: 'RESERVATION_ALLOCATION_CONFLICT', message: `Reservation ${reservation.id} is allocated outside this order's open shipments.`, status: 409 })
    const after = { ...reservation, allocatedQuantity: '0', releasedQuantity: decimalString(decimalUnits(reservation.releasedQuantity) + active) }
    reservationImpacts.push({ reservation, reservationId: reservation.id, releaseUnits: active, deallocateUnits: deallocate.get(reservation.id) || 0n, releasedAfter: after.releasedQuantity, statusAfter: outboundReservationStatus(after) })
  }
  const byLine = new Map()
  for (const impact of reservationImpacts) byLine.set(impact.reservation.salesOrderLineId, (byLine.get(impact.reservation.salesOrderLineId) || 0n) + impact.releaseUnits)
  const salesOrderLineImpacts = order.lines.filter((line) => byLine.has(line.id)).map((line) => {
    const reserved = decimalUnits(line.reservedQuantity)
    const release = byLine.get(line.id)
    if (reserved < release) blockingIssues.push({ code: 'RESERVATION_QUANTITY_CONFLICT', message: `Sales order line ${line.sku} has less reserved than its reservations.`, status: 409 })
    return { salesOrderLineId: line.id, version: line.version, quantityUnits: release, reservedAfter: decimalString(reserved >= release ? reserved - release : 0n) }
  })
  const byBalance = new Map()
  for (const impact of reservationImpacts) {
    const key = `${impact.reservation.sku}|${impact.reservation.warehouseId}|${impact.reservation.locationKey}`
    const entry = byBalance.get(key) || { sku: impact.reservation.sku, warehouseId: impact.reservation.warehouseId, locationKey: impact.reservation.locationKey, quantityUnits: 0n }
    entry.quantityUnits += impact.releaseUnits
    byBalance.set(key, entry)
  }
  const balanceImpacts = []
  for (const entry of byBalance.values()) {
    const balance = await prisma.inventoryBalance.findUnique({ where: { tenantId_sku_warehouseKey_locationKey: { tenantId, sku: entry.sku, warehouseKey: entry.warehouseId, locationKey: entry.locationKey } } })
    if (!balance || decimalUnits(balance.reservedQuantity) < entry.quantityUnits) { blockingIssues.push({ code: 'RESERVATION_BALANCE_CONFLICT', message: `Inventory balance for ${entry.sku} does not hold the reserved quantity.`, status: 409 }); continue }
    balanceImpacts.push({ balanceId: balance.id, version: balance.version, sku: entry.sku, warehouseId: entry.warehouseId, quantityUnits: entry.quantityUnits, reservedAfter: decimalString(decimalUnits(balance.reservedQuantity) - entry.quantityUnits), availableAfter: decimalString(decimalUnits(balance.availableQuantity) + entry.quantityUnits) })
  }
  return {
    operation: closing ? OUTBOUND_COMMAND_TYPES.closeOrder : OUTBOUND_COMMAND_TYPES.cancelOrder,
    allowed: blockingIssues.length === 0,
    blockingIssues,
    order,
    shipmentImpacts: openShipments.map((shipment) => ({ shipmentId: shipment.id, shipmentNumber: shipment.shipmentNumber, version: shipment.version, allocationIds: shipment.lines.flatMap((line) => line.allocations).filter((allocation) => allocation.status === 'allocated').map((allocation) => allocation.id) })),
    reservationImpacts,
    salesOrderLineImpacts,
    balanceImpacts,
    ...(closing ? { closedLines: closedLines(order) } : {}),
  }
}

// The cancellation plan as the preview endpoint returns it.
export function publicCancellationPlan(plan) {
  return {
    operation: plan.operation || OUTBOUND_COMMAND_TYPES.cancelOrder,
    allowed: plan.allowed,
    ...(plan.closedLines ? { closedLines: plan.closedLines } : {}),
    blockingIssues: plan.blockingIssues.map(({ code, message, details }) => ({ code, message, ...(details ? { details } : {}) })),
    salesOrder: plan.order ? { id: plan.order.id, orderNumber: plan.order.orderNumber, workflowStatus: plan.order.workflowStatus, version: plan.order.version } : null,
    shipmentImpacts: (plan.shipmentImpacts || []).map(({ shipmentId, shipmentNumber }) => ({ shipmentId, shipmentNumber, workflowStatusAfter: 'cancelled' })),
    reservationImpacts: (plan.reservationImpacts || []).map((impact) => ({ reservationId: impact.reservationId, sku: impact.reservation.sku, warehouseId: impact.reservation.warehouseId, releasedQuantity: decimalString(impact.releaseUnits), statusAfter: impact.statusAfter })),
    balanceImpacts: (plan.balanceImpacts || []).map((impact) => ({ balanceId: impact.balanceId, sku: impact.sku, warehouseId: impact.warehouseId, quantity: decimalString(impact.quantityUnits), reservedAfter: impact.reservedAfter, availableAfter: impact.availableAfter })),
    releasedQuantity: decimalString((plan.reservationImpacts || []).reduce((sum, impact) => sum + impact.releaseUnits, 0n)),
  }
}

function enforce(plan) {
  if (!plan.allowed) { const issue = plan.blockingIssues[0]; fail(issue.code, issue.message, issue.status || 422, issue.details) }
  return plan
}

function plainReservation(reservation) {
  return { id: reservation.id, salesOrderId: reservation.salesOrderId, salesOrderLineId: reservation.salesOrderLineId, sku: reservation.sku, warehouseId: reservation.warehouseId, location: reservation.location || '', reservedQuantity: decimalString(decimalUnits(reservation.reservedQuantity)), allocatedQuantity: decimalString(decimalUnits(reservation.allocatedQuantity)), consumedQuantity: decimalString(decimalUnits(reservation.consumedQuantity)), releasedQuantity: decimalString(decimalUnits(reservation.releasedQuantity)), status: reservation.status, version: reservation.version }
}

function auditData({ idFactory, tenantId, actorId, action, entityType, entityId, summary, commandType, idempotencyKey, metadata = {} }) {
  return { id: idFactory(), tenantId, actorId, source: 'outbound_command_service', module: 'sales_outbound', action, entityType, entityId, summary, metadata: { commandType, idempotencyKey, ...metadata } }
}

export function createOutboundPostingCommandService({ prisma, env = process.env, idFactory = randomUUID, now = () => new Date(), faultInjector = async () => {} } = {}) {
  if (!prisma) throw new Error('prisma is required')

  async function execute(commandType, input, context, work) {
    assertEnabled(env)
    const scope = mutationScope(context?.identity || context)
    // Finish any one-time legacy assignment provisioning before opening the
    // serializable business transaction so concurrent commands share it.
    await resolveProvisionedActor(prisma, scope.identity)
    const normalized = normalizeInput(commandType, input)
    const existing = await prisma.businessCommandExecution.findUnique({ where: executionWhere(scope.tenantId, commandType, normalized.idempotencyKey) })
    const existingReplay = replay(existing, normalized.requestHash)
    if (existingReplay) return existingReplay
    const retries = COMMAND_RETRIES[commandType] || 0
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await prisma.$transaction(async (tx) => {
          const actor = await resolveProvisionedActor(tx, scope.identity)
          assertAuthorized({ actor, permission: commandPermissions[commandType], tenantId: actor.tenantId })
          const inside = await tx.businessCommandExecution.findUnique({ where: executionWhere(scope.tenantId, commandType, normalized.idempotencyKey) })
          const insideReplay = replay(inside, normalized.requestHash)
          if (insideReplay) return insideReplay
          const execution = await tx.businessCommandExecution.create({ data: { id: idFactory(), tenantId: scope.tenantId, commandType, idempotencyKey: normalized.idempotencyKey, requestHash: normalized.requestHash, status: 'pending' } })
          await tx.$queryRawUnsafe('SELECT "id" FROM "BusinessCommandExecution" WHERE "id" = $1 FOR UPDATE', execution.id)
          const result = await work(tx, actor, normalized.payload, normalized, execution)
          await faultInjector('before_command_complete', { tx, commandType, result })
          await tx.businessCommandExecution.update({ where: { id: execution.id }, data: { status: 'completed', entityType: result.entityType, entityId: result.entityId, resultPayload: result, completedAt: now() } })
          return { ...result, idempotentReplay: false }
        }, { isolationLevel: 'Serializable', maxWait: 10_000, timeout: 30_000 })
      } catch (error) {
        if (error instanceof OutboundCommandError || error?.name === 'PilotIdentityError') throw error
        if (isUniqueError(error)) {
          const concurrent = await prisma.businessCommandExecution.findUnique({ where: executionWhere(scope.tenantId, commandType, normalized.idempotencyKey) })
          const result = replay(concurrent, normalized.requestHash)
          if (result) return result
        }
        if (isConcurrencyError(error)) {
          if (attempt < retries) { await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 25)); continue }
          fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Outbound inventory changed in another transaction. Retry with fresh state.', 409)
        }
        throw error
      }
    }
  }

  async function reserveSalesOrderInventory(input, context) {
    return execute(OUTBOUND_COMMAND_TYPES.reserve, input, context, async (tx, actor, payload, normalized, execution) => {
      const lineIds = payload.allocations.map((entry) => entry.salesOrderLineId)
      await lockOrderAggregate(tx, actor.tenantId, payload.salesOrderId, lineIds)
      const order = await tx.salesOrder.findFirst({ where: { id: payload.salesOrderId, tenantId: actor.tenantId }, include: { lines: true } })
      if (order.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      const lineMap = new Map(order.lines.map((line) => [line.id, line]))
      await lockBalanceKeys(tx, actor.tenantId, payload.allocations.map((entry) => ({ ...entry, sku: lineMap.get(entry.salesOrderLineId)?.sku, locationKey: text(entry.location).toLowerCase() })))
      const plan = enforce(await buildSalesOrderReservationPlan({ prisma: tx, tenantId: actor.tenantId, ...payload }))
      assertWarehouseAccess(actor, plan.quantityPlans.map((entry) => entry.warehouseId), 'operate')
      for (const impact of plan.balanceImpacts) {
        const updated = await tx.inventoryBalance.updateMany({ where: { id: impact.balanceId, tenantId: actor.tenantId, version: impact.version, availableQuantity: { gte: decimalString(impact.quantityUnits) } }, data: { reservedQuantity: impact.reservedAfter, availableQuantity: impact.availableAfter, version: { increment: 1 } } })
        if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Inventory balance changed during reservation.', 409)
      }
      for (const impact of plan.salesOrderLineImpacts) {
        const updated = await tx.salesOrderLine.updateMany({ where: { id: impact.salesOrderLineId, salesOrderId: order.id, version: impact.version }, data: { reservedQuantity: impact.reservedAfter, version: { increment: 1 } } })
        if (updated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order line changed during reservation.', 409)
      }
      const reservations = []
      for (const entry of plan.quantityPlans) {
        const reservation = await tx.inventoryReservation.create({ data: { id: idFactory(), tenantId: actor.tenantId, salesOrderId: order.id, salesOrderLineId: entry.salesOrderLineId, itemId: entry.itemId, sku: entry.sku, warehouseId: entry.warehouseId, location: entry.location || null, locationKey: entry.locationKey, reservedQuantity: decimalString(entry.quantity), allocatedQuantity: '0', consumedQuantity: '0', releasedQuantity: '0', status: 'active', reservedById: actor.user.id } })
        reservations.push(reservation)
        await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: reservation.id, eventType: 'reserved', quantity: decimalString(entry.quantity), commandType: OUTBOUND_COMMAND_TYPES.reserve, commandExecutionId: execution.id, actorId: actor.user.id } })
      }
      const orderUpdated = await tx.salesOrder.updateMany({ where: { id: order.id, tenantId: actor.tenantId, version: order.version }, data: { reservationStatus: plan.salesOrderStatusImpacts.after.reservationStatus, version: { increment: 1 } } })
      if (orderUpdated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order changed during reservation.', 409)
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'sales_inventory_reserved', entityType: 'SalesOrder', entityId: order.id, summary: `Inventory reserved for sales order ${order.orderNumber}.`, commandType: OUTBOUND_COMMAND_TYPES.reserve, idempotencyKey: normalized.idempotencyKey, metadata: { reservationIds: reservations.map((entry) => entry.id), balanceIds: plan.balanceImpacts.map((entry) => entry.balanceId) } })
      await tx.auditLog.create({ data: audit })
      return { entityType: 'SalesOrder', entityId: order.id, salesOrder: { id: order.id, version: order.version + 1, reservationStatus: plan.salesOrderStatusImpacts.after.reservationStatus, fulfillmentStatus: order.fulfillmentStatus }, reservations: reservations.map(plainReservation), auditEventId: audit.id }
    })
  }

  // The stock side of a release plan: the balances and the reservations with
  // their events. The caller writes the order lines.
  async function applyRelease(tx, actor, plan, { commandType, execution, reason }) {
    for (const impact of plan.balanceImpacts) {
      const updated = await tx.inventoryBalance.updateMany({ where: { id: impact.balanceId, version: impact.version, reservedQuantity: { gte: decimalString(impact.quantityUnits) } }, data: { reservedQuantity: impact.reservedAfter, availableQuantity: impact.availableAfter, version: { increment: 1 } } })
      if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Inventory balance changed during release.', 409)
    }
    const changed = []
    for (const impact of plan.reservationImpacts) {
      const updated = await tx.inventoryReservation.updateMany({ where: { id: impact.reservationId, tenantId: actor.tenantId, version: impact.reservation.version }, data: { releasedQuantity: impact.releasedAfter, status: impact.statusAfter, version: { increment: 1 } } })
      if (updated.count !== 1) fail('RESERVATION_VERSION_CONFLICT', 'Reservation changed during release.', 409)
      await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: impact.reservationId, eventType: 'released', quantity: decimalString(impact.quantityUnits), commandType, commandExecutionId: execution.id, actorId: actor.user.id, reason } })
      changed.push({ ...impact.reservation, releasedQuantity: impact.releasedAfter, status: impact.statusAfter, version: impact.reservation.version + 1 })
    }
    return changed
  }

  async function releaseSalesOrderReservation(input, context) {
    return execute(OUTBOUND_COMMAND_TYPES.release, input, context, async (tx, actor, payload, normalized, execution) => {
      await lockOrderAggregate(tx, actor.tenantId, payload.salesOrderId)
      const order = await tx.salesOrder.findFirst({ where: { id: payload.salesOrderId, tenantId: actor.tenantId } })
      if (order.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      if (!await lockIds(tx, 'InventoryReservation', actor.tenantId, payload.releases.map((entry) => entry.reservationId))) fail('RESERVATION_NOT_FOUND', 'Reservation was not found.', 404)
      const reservations = await tx.inventoryReservation.findMany({ where: { tenantId: actor.tenantId, id: { in: payload.releases.map((entry) => entry.reservationId) } } })
      await lockChildIds(tx, 'SalesOrderLine', reservations.map((entry) => entry.salesOrderLineId))
      await lockBalanceKeys(tx, actor.tenantId, reservations)
      const plan = enforce(await buildReservationReleasePlan({ prisma: tx, tenantId: actor.tenantId, ...payload }))
      assertWarehouseAccess(actor, plan.reservationImpacts.map((entry) => entry.reservation.warehouseId), 'operate')
      const changed = await applyRelease(tx, actor, plan, { commandType: OUTBOUND_COMMAND_TYPES.release, execution, reason: payload.reason })
      for (const impact of plan.salesOrderLineImpacts) { const updated = await tx.salesOrderLine.updateMany({ where: { id: impact.salesOrderLineId, version: impact.version, reservedQuantity: { gte: decimalString(impact.quantityUnits) } }, data: { reservedQuantity: impact.reservedAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('RESERVATION_QUANTITY_CONFLICT', 'Sales order line changed during release.', 409) }
      await tx.salesOrder.update({ where: { id: order.id }, data: { reservationStatus: plan.salesOrderStatusImpacts.after.reservationStatus, version: { increment: 1 } } })
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'sales_reservation_released', entityType: 'SalesOrder', entityId: order.id, summary: `Inventory reservation released: ${payload.reason}`, commandType: OUTBOUND_COMMAND_TYPES.release, idempotencyKey: normalized.idempotencyKey, metadata: { reservationIds: changed.map((entry) => entry.id), reason: payload.reason } }); await tx.auditLog.create({ data: audit })
      return { entityType: 'SalesOrder', entityId: order.id, salesOrder: { id: order.id, version: order.version + 1, reservationStatus: plan.salesOrderStatusImpacts.after.reservationStatus, fulfillmentStatus: order.fulfillmentStatus }, reservations: changed.map(plainReservation), auditEventId: audit.id }
    })
  }

  async function createShipmentDraft(input, context) {
    return execute(OUTBOUND_COMMAND_TYPES.draft, input, context, async (tx, actor, payload, normalized, execution) => {
      await lockOrderAggregate(tx, actor.tenantId, payload.salesOrderId, payload.lines.map((line) => line.salesOrderLineId))
      const order = await tx.salesOrder.findFirst({ where: { id: payload.salesOrderId, tenantId: actor.tenantId } })
      if (order.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      const reservationIds = payload.lines.flatMap((line) => line.allocations.map((entry) => entry.reservationId))
      if (!await lockIds(tx, 'InventoryReservation', actor.tenantId, reservationIds)) fail('RESERVATION_NOT_FOUND', 'Reservation was not found.', 404)
      const plan = enforce(await buildShipmentDraftPlan({ prisma: tx, tenantId: actor.tenantId, ...payload }))
      assertWarehouseAccess(actor, plan.reservationImpacts.map((entry) => entry.reservation.warehouseId), 'operate')
      const shipmentNumber = await allocateDocumentNumber(tx, {
        tenantId: actor.tenantId,
        documentType: 'shipment',
        at: now(),
        isTaken: async (number) => Boolean(await tx.shipmentDocument.findFirst({ where: { tenantId: actor.tenantId, shipmentNumber: number }, select: { id: true } })),
      })
      const shipment = await tx.shipmentDocument.create({ data: { id: idFactory(), tenantId: actor.tenantId, shipmentNumber, salesOrderId: order.id, workflowStatus: 'ready', postingStatus: 'unposted' } })
      const allocations = []
      for (const linePlan of plan.quantityPlans) {
        const shipmentLine = await tx.shipmentLine.create({ data: { id: idFactory(), shipmentId: shipment.id, salesOrderLineId: linePlan.salesOrderLineId, itemId: linePlan.orderLine.itemId, sku: linePlan.orderLine.sku, requestedQuantity: decimalString(linePlan.requestedQuantityUnits), postedQuantity: '0', unit: linePlan.orderLine.unit } })
        for (const entry of linePlan.allocations) allocations.push(await tx.shipmentAllocation.create({ data: { id: idFactory(), tenantId: actor.tenantId, shipmentLineId: shipmentLine.id, reservationId: entry.reservationId, warehouseId: entry.reservation.warehouseId, location: entry.reservation.location, locationKey: entry.reservation.locationKey, quantity: decimalString(entry.quantityUnits), status: 'allocated' } }))
      }
      for (const impact of plan.reservationImpacts) { const updated = await tx.inventoryReservation.updateMany({ where: { id: impact.reservationId, version: impact.reservation.version }, data: { allocatedQuantity: impact.allocatedAfter, status: impact.statusAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Reservation changed during shipment allocation.', 409); await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: impact.reservationId, eventType: 'allocated', quantity: decimalString(impact.quantityUnits), commandType: OUTBOUND_COMMAND_TYPES.draft, commandExecutionId: execution.id, actorId: actor.user.id, metadata: { shipmentId: shipment.id } } }) }
      await tx.salesOrder.update({ where: { id: order.id }, data: { version: { increment: 1 } } })
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'shipment_draft_created', entityType: 'ShipmentDocument', entityId: shipment.id, summary: `Shipment ${shipment.shipmentNumber} draft created.`, commandType: OUTBOUND_COMMAND_TYPES.draft, idempotencyKey: normalized.idempotencyKey, metadata: { salesOrderId: order.id, allocationIds: allocations.map((entry) => entry.id) } }); await tx.auditLog.create({ data: audit })
      return { entityType: 'ShipmentDocument', entityId: shipment.id, shipment: { id: shipment.id, shipmentNumber: shipment.shipmentNumber, workflowStatus: 'ready', postingStatus: 'unposted', version: shipment.version }, salesOrderVersion: order.version + 1, allocationIds: allocations.map((entry) => entry.id), auditEventId: audit.id }
    })
  }

  async function cancelShipmentDraft(input, context) {
    return execute(OUTBOUND_COMMAND_TYPES.cancel, input, context, async (tx, actor, payload, normalized, execution) => {
      const locked = await lockShipmentAggregate(tx, actor.tenantId, payload.shipmentId)
      const shipment = await tx.shipmentDocument.findFirst({ where: { id: payload.shipmentId, tenantId: actor.tenantId } })
      if (shipment.version !== payload.expectedShipmentVersion) fail('SHIPMENT_VERSION_CONFLICT', 'Shipment version does not match.', 409)
      const plan = enforce(await buildShipmentCancellationPlan({ prisma: tx, tenantId: actor.tenantId, ...payload }))
      assertWarehouseAccess(actor, locked.allocations.map((entry) => entry.warehouseId), 'operate')
      for (const impact of plan.reservationImpacts) { const updated = await tx.inventoryReservation.updateMany({ where: { id: impact.reservationId, version: impact.reservation.version }, data: { allocatedQuantity: impact.allocatedAfter, status: impact.statusAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Reservation changed during cancellation.', 409); await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: impact.reservationId, eventType: 'deallocated', quantity: decimalString(impact.quantityUnits), commandType: OUTBOUND_COMMAND_TYPES.cancel, commandExecutionId: execution.id, actorId: actor.user.id, reason: payload.reason, metadata: { shipmentId: shipment.id } } }) }
      await tx.shipmentAllocation.updateMany({ where: { tenantId: actor.tenantId, shipmentLineId: { in: locked.lines.map((line) => line.id) }, status: 'allocated' }, data: { status: 'deallocated', version: { increment: 1 } } })
      await tx.shipmentDocument.update({ where: { id: shipment.id }, data: { workflowStatus: 'cancelled', version: { increment: 1 }, metadata: { cancellationReason: payload.reason } } })
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'shipment_draft_cancelled', entityType: 'ShipmentDocument', entityId: shipment.id, summary: `Shipment ${shipment.shipmentNumber} cancelled: ${payload.reason}`, commandType: OUTBOUND_COMMAND_TYPES.cancel, idempotencyKey: normalized.idempotencyKey }); await tx.auditLog.create({ data: audit })
      return { entityType: 'ShipmentDocument', entityId: shipment.id, shipment: { id: shipment.id, workflowStatus: 'cancelled', postingStatus: shipment.postingStatus, version: shipment.version + 1 }, auditEventId: audit.id }
    })
  }

  // Cancelling an order and closing what is left of one release the same
  // stock; they differ in what the order then says.
  const cancelSalesOrder = (input, context) => endSalesOrder(OUTBOUND_COMMAND_TYPES.cancelOrder, input, context)
  const closeSalesOrderRemainder = (input, context) => endSalesOrder(OUTBOUND_COMMAND_TYPES.closeOrder, input, context)

  async function endSalesOrder(commandType, input, context) {
    const closing = commandType === OUTBOUND_COMMAND_TYPES.closeOrder, doing = closing ? 'closing' : 'cancellation'
    return execute(commandType, input, context, async (tx, actor, payload, normalized, execution) => {
      const reason = closing ? closeReasonText(payload) : payload.reason
      const lineIds = (await tx.salesOrderLine.findMany({ where: { salesOrderId: payload.salesOrderId }, select: { id: true } })).map((line) => line.id)
      await lockOrderAggregate(tx, actor.tenantId, payload.salesOrderId, lineIds)
      const order = await tx.salesOrder.findFirst({ where: { id: payload.salesOrderId, tenantId: actor.tenantId } })
      if (order.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      const openShipments = await tx.shipmentDocument.findMany({ where: { tenantId: actor.tenantId, salesOrderId: order.id, postingStatus: 'unposted', workflowStatus: { not: 'cancelled' } }, select: { id: true } })
      for (const shipment of openShipments) await lockShipmentAggregate(tx, actor.tenantId, shipment.id)
      const reservations = await tx.inventoryReservation.findMany({ where: { tenantId: actor.tenantId, salesOrderId: order.id } })
      await lockIds(tx, 'InventoryReservation', actor.tenantId, reservations.map((entry) => entry.id))
      await lockBalanceKeys(tx, actor.tenantId, reservations)
      const plan = enforce(await buildSalesOrderCancellationPlan({ prisma: tx, tenantId: actor.tenantId, salesOrderId: order.id, mode: closing ? 'close' : 'cancel' }))
      assertWarehouseAccess(actor, plan.reservationImpacts.map((entry) => entry.reservation.warehouseId), 'operate')
      for (const shipment of plan.shipmentImpacts) {
        await tx.shipmentAllocation.updateMany({ where: { tenantId: actor.tenantId, id: { in: shipment.allocationIds }, status: 'allocated' }, data: { status: 'deallocated', version: { increment: 1 } } })
        const updated = await tx.shipmentDocument.updateMany({ where: { id: shipment.shipmentId, tenantId: actor.tenantId, version: shipment.version }, data: { workflowStatus: 'cancelled', version: { increment: 1 }, metadata: { cancellationReason: reason, cancelledWithSalesOrder: true } } })
        if (updated.count !== 1) fail('SHIPMENT_VERSION_CONFLICT', `A shipment changed during the order ${doing}.`, 409)
      }
      for (const impact of plan.reservationImpacts) {
        const updated = await tx.inventoryReservation.updateMany({ where: { id: impact.reservationId, tenantId: actor.tenantId, version: impact.reservation.version }, data: { allocatedQuantity: '0', releasedQuantity: impact.releasedAfter, status: impact.statusAfter, version: { increment: 1 } } })
        if (updated.count !== 1) fail('RESERVATION_VERSION_CONFLICT', `A reservation changed during the order ${doing}.`, 409)
        if (impact.deallocateUnits > 0n) await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: impact.reservationId, eventType: 'deallocated', quantity: decimalString(impact.deallocateUnits), commandType, commandExecutionId: execution.id, actorId: actor.user.id, reason } })
        await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: impact.reservationId, eventType: 'released', quantity: decimalString(impact.releaseUnits), commandType, commandExecutionId: execution.id, actorId: actor.user.id, reason } })
      }
      const at = now()
      const reservedAfter = new Map(plan.salesOrderLineImpacts.map((impact) => [impact.salesOrderLineId, impact.reservedAfter]))
      const closedQuantity = new Map((plan.closedLines || []).map((line) => [line.salesOrderLineId, line.closedQuantity]))
      for (const line of plan.order.lines) {
        const data = {
          ...(reservedAfter.has(line.id) ? { reservedQuantity: reservedAfter.get(line.id) } : {}),
          ...(closedQuantity.has(line.id) ? { metadata: remainderClosedLineMetadata(line, closedQuantity.get(line.id), at) } : {}),
        }
        if (!Object.keys(data).length) continue
        const updated = await tx.salesOrderLine.updateMany({ where: { id: line.id, salesOrderId: order.id, version: line.version }, data: { ...data, version: { increment: 1 } } })
        if (updated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', `A sales order line changed during the order ${doing}.`, 409)
      }
      for (const impact of plan.balanceImpacts) {
        const updated = await tx.inventoryBalance.updateMany({ where: { id: impact.balanceId, tenantId: actor.tenantId, version: impact.version, reservedQuantity: { gte: decimalString(impact.quantityUnits) } }, data: { reservedQuantity: impact.reservedAfter, availableQuantity: impact.availableAfter, version: { increment: 1 } } })
        if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', `Inventory balance changed during the order ${doing}.`, 409)
      }
      const ended = closing
        ? remainderClosedOrderData(order, { ...payload, actorId: actor.user.id, at })
        : { workflowStatus: 'cancelled', reservationStatus: 'not_reserved', metadata: { ...(order.metadata || {}), cancelledAt: at.toISOString(), cancelledById: actor.user.id, cancelReason: payload.reason, statusBeforeCancel: order.workflowStatus } }
      const orderUpdated = await tx.salesOrder.updateMany({ where: { id: order.id, tenantId: actor.tenantId, version: order.version }, data: { ...ended, version: { increment: 1 } } })
      if (orderUpdated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', `Sales order changed during ${doing}.`, 409)
      const releasedQuantity = decimalString(plan.reservationImpacts.reduce((sum, impact) => sum + impact.releaseUnits, 0n))
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: closing ? 'sales_order_remainder_closed' : 'sales_order_cancelled', entityType: 'SalesOrder', entityId: order.id, summary: closing ? `Sales order ${order.orderNumber} closed with quantity not shipped: ${reason}` : `Sales order ${order.orderNumber} cancelled: ${reason}`, commandType, idempotencyKey: normalized.idempotencyKey, metadata: { reason, ...(closing ? { reasonCode: payload.reasonCode, closedLines: plan.closedLines } : {}), statusBefore: order.workflowStatus, releasedQuantity, reservationIds: plan.reservationImpacts.map((entry) => entry.reservationId), cancelledShipmentIds: plan.shipmentImpacts.map((entry) => entry.shipmentId), balanceIds: plan.balanceImpacts.map((entry) => entry.balanceId) } })
      await tx.auditLog.create({ data: audit })
      return { entityType: 'SalesOrder', entityId: order.id, salesOrder: { id: order.id, version: order.version + 1, workflowStatus: ended.workflowStatus, reservationStatus: 'not_reserved', fulfillmentStatus: order.fulfillmentStatus }, ...(closing ? { closedLines: plan.closedLines } : {}), releasedQuantity, releasedReservationIds: plan.reservationImpacts.map((entry) => entry.reservationId), cancelledShipmentIds: plan.shipmentImpacts.map((entry) => entry.shipmentId), auditEventId: audit.id }
    })
  }

  // The plan, without changing anything; needs the same permission as the command.
  const previewSalesOrderCancellation = (input, context) => previewOrderEnd(OUTBOUND_COMMAND_TYPES.cancelOrder, input, context)
  const previewSalesOrderRemainderClose = (input, context) => previewOrderEnd(OUTBOUND_COMMAND_TYPES.closeOrder, input, context)

  async function previewOrderEnd(commandType, input, context) {
    assertEnabled(env)
    const actor = await resolveProvisionedActor(prisma, mutationScope(context?.identity || context).identity)
    assertAuthorized({ actor, permission: commandPermissions[commandType], tenantId: actor.tenantId })
    const plan = await buildSalesOrderCancellationPlan({ prisma, tenantId: actor.tenantId, salesOrderId: required(input.salesOrderId, 'salesOrderId'), mode: commandType === OUTBOUND_COMMAND_TYPES.closeOrder ? 'close' : 'cancel' })
    if (plan.blockingIssues.some((issue) => issue.code === 'SALES_ORDER_NOT_FOUND')) fail('SALES_ORDER_NOT_FOUND', 'Sales order was not found.', 404)
    assertWarehouseAccess(actor, plan.reservationImpacts.map((entry) => entry.reservation.warehouseId), 'operate')
    return publicCancellationPlan(plan)
  }

  // The closed quantity is open again. Stock released when it was closed is not
  // taken back: reserving is the next step, as on any open order.
  async function reopenSalesOrder(input, context) {
    return execute(OUTBOUND_COMMAND_TYPES.reopenOrder, input, context, async (tx, actor, payload, normalized) => {
      const lineIds = (await tx.salesOrderLine.findMany({ where: { salesOrderId: payload.salesOrderId }, select: { id: true } })).map((line) => line.id)
      await lockOrderAggregate(tx, actor.tenantId, payload.salesOrderId, lineIds)
      const order = await tx.salesOrder.findFirst({ where: { id: payload.salesOrderId, tenantId: actor.tenantId }, include: { lines: true } })
      if (order.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      const issue = reopenIssue(order)
      if (issue) fail(issue.code, issue.message, issue.status)
      const reopenedLines = order.lines.filter((line) => line.metadata?.closedQuantity !== undefined)
      for (const line of reopenedLines) {
        const updated = await tx.salesOrderLine.updateMany({ where: { id: line.id, salesOrderId: order.id, version: line.version }, data: { metadata: reopenedLineMetadata(line), version: { increment: 1 } } })
        if (updated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', 'A sales order line changed while the order was reopened.', 409)
      }
      const data = reopenedOrderData(order)
      const updated = await tx.salesOrder.updateMany({ where: { id: order.id, tenantId: actor.tenantId, version: order.version }, data: { ...data, version: { increment: 1 } } })
      if (updated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order changed while it was reopened.', 409)
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'sales_order_reopened', entityType: 'SalesOrder', entityId: order.id, summary: `Sales order ${order.orderNumber} reopened.`, commandType: OUTBOUND_COMMAND_TYPES.reopenOrder, idempotencyKey: normalized.idempotencyKey, metadata: { statusAfter: data.workflowStatus, closeReason: order.metadata?.closeReason ?? null, reopenedLines: reopenedLines.map((line) => ({ salesOrderLineId: line.id, sku: line.sku, quantity: line.metadata.closedQuantity })) } })
      await tx.auditLog.create({ data: audit })
      return { entityType: 'SalesOrder', entityId: order.id, salesOrder: { id: order.id, version: order.version + 1, workflowStatus: data.workflowStatus, reservationStatus: order.reservationStatus, fulfillmentStatus: order.fulfillmentStatus }, auditEventId: audit.id }
    })
  }

  // What changes, or why it cannot, with the invoices and items it depends on.
  async function planOrderChange(tx, tenantId, order, payload) {
    const billed = await tx.customerInvoiceLine.findMany({
      where: { salesOrderLineId: { in: payload.lines.map((line) => line.salesOrderLineId) }, customerInvoice: { tenantId, status: { not: 'cancelled' } } },
      select: { salesOrderLineId: true, customerInvoice: { select: { invoiceNumber: true } } },
      orderBy: { id: 'asc' },
    })
    const items = payload.addedLines.length ? await tx.item.findMany({ where: { tenantId, status: 'active', id: { in: payload.addedLines.map((line) => line.itemId) } } }) : []
    try {
      return planSalesOrderRevision(order, payload, {
        invoices: new Map(billed.map((row) => [row.salesOrderLineId, row.customerInvoice.invoiceNumber])),
        items: new Map(items.map((item) => [item.id, item])),
      })
    } catch (error) {
      if (error instanceof SalesOrderRevisionError) fail(error.code, error.message, error.status, error.details)
      throw error
    }
  }

  // Changing a confirmed order (sales-order-revision.mjs): one command writes
  // the lines, releases what is reserved beyond them and records the change.
  async function changeSalesOrder(input, context) {
    const commandType = OUTBOUND_COMMAND_TYPES.changeOrder
    return execute(commandType, input, context, async (tx, actor, payload, normalized, execution) => {
      const lineIds = (await tx.salesOrderLine.findMany({ where: { salesOrderId: payload.salesOrderId }, select: { id: true } })).map((line) => line.id)
      await lockOrderAggregate(tx, actor.tenantId, payload.salesOrderId, lineIds)
      const order = await tx.salesOrder.findFirst({ where: { id: payload.salesOrderId, tenantId: actor.tenantId }, include: { lines: { orderBy: { id: 'asc' } }, reservations: true, shipments: { include: { lines: { include: { allocations: true } } }, orderBy: { createdAt: 'asc' } } } })
      if (order.version !== payload.expectedOrderVersion) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order version does not match.', 409)
      const plan = await planOrderChange(tx, actor.tenantId, order, payload)
      if (plan.bigger && order.customerId) {
        const record = await tx.runtimeRecord.findFirst({ where: { tenantId: actor.tenantId, namespace: CUSTOMER_NAMESPACE, OR: [{ payload: { path: ['id'], equals: order.customerId } }, { recordKey: order.customerId }] } })
        if (customerCreditStatus(record?.payload?.creditStatus) === 'restricted') fail('SALES_ORDER_CUSTOMER_RESTRICTED', `${order.customerName} is restricted in Customers, so nothing can be added to its orders.`, 409)
      }
      const reservedAfter = new Map()
      let released = []
      if (plan.releases.length) {
        const rows = order.reservations.filter((row) => plan.releases.some((entry) => entry.reservationId === row.id))
        assertWarehouseAccess(actor, rows.map((row) => row.warehouseId), 'operate')
        await lockIds(tx, 'InventoryReservation', actor.tenantId, rows.map((row) => row.id))
        await lockBalanceKeys(tx, actor.tenantId, rows)
        const release = enforce(await buildReservationReleasePlan({ prisma: tx, tenantId: actor.tenantId, salesOrderId: order.id, reason: payload.reason, releases: plan.releases }))
        released = await applyRelease(tx, actor, release, { commandType, execution, reason: payload.reason })
        for (const impact of release.salesOrderLineImpacts) reservedAfter.set(impact.salesOrderLineId, impact.reservedAfter)
      }
      const at = now()
      for (const line of order.lines.filter((row) => plan.lineWrites.has(row.id))) {
        const { removed, ...values } = plan.lineWrites.get(line.id)
        const data = { ...values, ...(reservedAfter.has(line.id) ? { reservedQuantity: reservedAfter.get(line.id) } : {}), ...(removed ? { metadata: removedLineMetadata(line, { actorId: actor.user.id, at }) } : {}) }
        const updated = await tx.salesOrderLine.updateMany({ where: { id: line.id, salesOrderId: order.id, version: line.version }, data: { ...data, version: { increment: 1 } } })
        if (updated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', 'A sales order line changed at the same time.', 409)
      }
      if (plan.addedLines.length) await tx.salesOrderLine.createMany({ data: plan.addedLines.map((line) => ({ ...line, salesOrderId: order.id })) })
      const data = revisedOrderData(order, plan, { actorId: actor.user.id, at })
      const updated = await tx.salesOrder.updateMany({ where: { id: order.id, tenantId: actor.tenantId, version: order.version }, data: { ...data, version: { increment: 1 } } })
      if (updated.count !== 1) fail('SALES_ORDER_VERSION_CONFLICT', 'Sales order changed at the same time.', 409)
      const releasedQuantity = decimalString(plan.releases.reduce((sum, entry) => sum + decimalUnits(entry.quantity), 0n))
      const statusAfter = data.workflowStatus || order.workflowStatus
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'sales_order_changed', entityType: 'SalesOrder', entityId: order.id, summary: `Sales order ${order.orderNumber} changed: ${payload.reason}`, commandType, idempotencyKey: normalized.idempotencyKey, metadata: { reason: payload.reason, changes: plan.changes, amount: plan.amount, statusBefore: order.workflowStatus, statusAfter, releasedQuantity, reservationIds: released.map((entry) => entry.id) } })
      await tx.auditLog.create({ data: audit })
      return { entityType: 'SalesOrder', entityId: order.id, salesOrder: { id: order.id, version: order.version + 1, workflowStatus: statusAfter, ...plan.statuses }, changes: plan.changes, amount: plan.amount, releasedQuantity, auditEventId: audit.id }
    })
  }

  async function postShipment(input, context) {
    return execute(OUTBOUND_COMMAND_TYPES.post, input, context, async (tx, actor, payload, normalized, execution) => {
      const initial = await tx.shipmentDocument.findFirst({ where: { id: payload.shipmentId, tenantId: actor.tenantId } })
      if (!initial) fail('SHIPMENT_NOT_FOUND', 'Shipment was not found.', 404)
      await lockOrderAggregate(tx, actor.tenantId, initial.salesOrderId)
      const orderState = await tx.salesOrder.findFirst({ where: { id: initial.salesOrderId, tenantId: actor.tenantId }, select: { workflowStatus: true } })
      if (orderState?.workflowStatus === 'on_hold') fail('SALES_ORDER_ON_HOLD', 'Sales order is on hold and cannot be posted. Resume the order first.', 409)
      if (orderState?.workflowStatus !== 'confirmed') fail('SALES_ORDER_INVALID_STATE', 'Sales order must be confirmed before its shipment can be posted.', 409)
      const locked = await lockShipmentAggregate(tx, actor.tenantId, payload.shipmentId)
      await lockChildIds(tx, 'SalesOrderLine', locked.lines.map((line) => line.salesOrderLineId))
      const current = await tx.shipmentDocument.findFirst({ where: { id: payload.shipmentId, tenantId: actor.tenantId } })
      if (current.version !== payload.expectedShipmentVersion) fail('SHIPMENT_VERSION_CONFLICT', 'Shipment version does not match.', 409)
      await lockBalanceKeys(tx, actor.tenantId, locked.allocations)
      const plan = enforce(await buildShipmentPostingPlan({ prisma: tx, tenantId: actor.tenantId, ...payload }))
      assertWarehouseAccess(actor, locked.allocations.map((entry) => entry.warehouseId), 'operate')
      const postingBatchId = idFactory(), occurredAt = now(), movements = []
      for (const entry of plan.quantityPlans) {
        const { allocation } = entry; const line = allocation.shipmentLine; const reservation = allocation.reservation
        const orderLine = plan.shipment.salesOrder.lines.find((candidate) => candidate.id === line.salesOrderLineId)
        movements.push(await tx.inventoryMovement.create({ data: { id: idFactory(), tenantId: actor.tenantId, itemId: reservation.itemId, sku: reservation.sku, itemName: orderLine?.itemName || null, warehouseId: allocation.warehouseId, location: allocation.location, locationKey: allocation.locationKey, movementType: 'shipment_posting', movementLabel: 'Sales shipment posted', movementDate: occurredAt, occurredAt, sourceDocument: plan.shipment.shipmentNumber, sourceDocumentType: 'ShipmentDocument', sourceDocumentId: plan.shipment.id, sourceDocumentLineId: allocation.id, quantityIn: '0', quantityOut: decimalString(entry.quantityUnits), adjustmentQty: '0', status: 'posted', owner: actor.user.id, actorId: actor.user.id, unit: line.unit, relatedSalesOrderId: plan.shipment.salesOrderId, postingBatchId, inventoryImpact: 'decrease_on_hand_and_reserved_available_unchanged_v1' } }))
      }
      for (const impact of plan.balanceImpacts) { const updated = await tx.inventoryBalance.updateMany({ where: { id: impact.balanceId, version: impact.version, onHandQuantity: { gte: decimalString(impact.quantityUnits) }, reservedQuantity: { gte: decimalString(impact.quantityUnits) } }, data: { onHandQuantity: impact.onHandAfter, reservedQuantity: impact.reservedAfter, availableQuantity: impact.availableAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Inventory balance changed during posting.', 409) }
      for (const impact of plan.reservationImpacts) { const updated = await tx.inventoryReservation.updateMany({ where: { id: impact.reservationId, version: impact.reservation.version }, data: { allocatedQuantity: impact.allocatedAfter, consumedQuantity: impact.consumedAfter, status: impact.statusAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Reservation changed during posting.', 409); await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: impact.reservationId, eventType: 'consumed', quantity: decimalString(impact.quantityUnits), commandType: OUTBOUND_COMMAND_TYPES.post, commandExecutionId: execution.id, actorId: actor.user.id, metadata: { shipmentId: plan.shipment.id, postingBatchId } } }) }
      for (const impact of plan.salesOrderLineImpacts) { const updated = await tx.salesOrderLine.updateMany({ where: { id: impact.salesOrderLineId, version: impact.version }, data: { reservedQuantity: impact.reservedAfter, fulfilledQuantity: impact.fulfilledAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Sales order line changed during posting.', 409) }
      for (const impact of plan.shipmentLineImpacts) await tx.shipmentLine.update({ where: { id: impact.shipmentLineId }, data: { postedQuantity: impact.postedAfter, version: { increment: 1 } } })
      await tx.shipmentAllocation.updateMany({ where: { tenantId: actor.tenantId, shipmentLineId: { in: locked.lines.map((line) => line.id) }, status: 'allocated' }, data: { status: 'consumed', version: { increment: 1 } } })
      await tx.salesOrder.update({ where: { id: plan.shipment.salesOrderId }, data: { reservationStatus: plan.salesOrderStatusImpacts.after.reservationStatus, fulfillmentStatus: plan.salesOrderStatusImpacts.after.fulfillmentStatus, ...closedByShipping(plan.shipment.salesOrder, plan.salesOrderStatusImpacts.after.fulfillmentStatus, { actorId: actor.user.id, at: occurredAt }), version: { increment: 1 } } })
      await tx.shipmentDocument.update({ where: { id: plan.shipment.id }, data: { postingStatus: 'posted', postedAt: occurredAt, postedById: actor.user.id, version: { increment: 1 } } })
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'sales_shipment_posted', entityType: 'ShipmentDocument', entityId: plan.shipment.id, summary: `Shipment ${plan.shipment.shipmentNumber} posted.`, commandType: OUTBOUND_COMMAND_TYPES.post, idempotencyKey: normalized.idempotencyKey, metadata: { postingBatchId, movementIds: movements.map((entry) => entry.id) } }); await tx.auditLog.create({ data: audit })
      return { entityType: 'ShipmentDocument', entityId: plan.shipment.id, shipment: { id: plan.shipment.id, workflowStatus: plan.shipment.workflowStatus, postingStatus: 'posted', version: plan.shipment.version + 1 }, postingBatchId, movementIds: movements.map((entry) => entry.id), auditEventId: audit.id }
    })
  }

  async function reverseShipment(input, context) {
    return execute(OUTBOUND_COMMAND_TYPES.reverse, input, context, async (tx, actor, payload, normalized, execution) => {
      const initial = await tx.shipmentDocument.findFirst({ where: { id: payload.shipmentId, tenantId: actor.tenantId } })
      if (!initial) fail('SHIPMENT_NOT_FOUND', 'Shipment was not found.', 404)
      await lockOrderAggregate(tx, actor.tenantId, initial.salesOrderId)
      const locked = await lockShipmentAggregate(tx, actor.tenantId, payload.shipmentId)
      await lockChildIds(tx, 'SalesOrderLine', locked.lines.map((line) => line.salesOrderLineId))
      const current = await tx.shipmentDocument.findFirst({ where: { id: payload.shipmentId, tenantId: actor.tenantId } })
      if (current.version !== payload.expectedShipmentVersion) fail('SHIPMENT_VERSION_CONFLICT', 'Shipment version does not match.', 409)
      await lockBalanceKeys(tx, actor.tenantId, locked.allocations)
      const plan = enforce(await buildShipmentReversalPlan({ prisma: tx, tenantId: actor.tenantId, ...payload }))
      assertWarehouseAccess(actor, locked.allocations.map((entry) => entry.warehouseId), 'operate')
      const postingBatchId = idFactory(), occurredAt = now(), movements = []
      for (const entry of plan.quantityPlans) {
        const original = entry.movement, allocation = entry.allocation, reservation = allocation.reservation
        const reversal = await tx.inventoryMovement.create({ data: { id: idFactory(), tenantId: actor.tenantId, itemId: original.itemId || reservation.itemId, sku: original.sku, itemName: original.itemName, warehouseId: original.warehouseId, location: original.location, locationKey: original.locationKey, movementType: 'shipment_reversal', movementLabel: 'Sales shipment reversed', movementDate: occurredAt, occurredAt, sourceDocument: plan.shipment.shipmentNumber, sourceDocumentType: 'ShipmentDocument', sourceDocumentId: plan.shipment.id, sourceDocumentLineId: allocation.id, quantityIn: decimalString(entry.quantityUnits), quantityOut: '0', adjustmentQty: '0', status: 'posted', owner: actor.user.id, actorId: actor.user.id, unit: original.unit, relatedSalesOrderId: plan.shipment.salesOrderId, postingBatchId, reversalOfMovementId: original.id, inventoryImpact: 'increase_on_hand_and_reserved_available_unchanged_v1', reason: payload.reason } })
        await tx.inventoryMovement.update({ where: { id: original.id }, data: { reversedByMovementId: reversal.id } }); movements.push(reversal)
      }
      for (const impact of plan.balanceImpacts) { const updated = await tx.inventoryBalance.updateMany({ where: { id: impact.balanceId, version: impact.version }, data: { onHandQuantity: impact.onHandAfter, reservedQuantity: impact.reservedAfter, availableQuantity: impact.availableAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Inventory balance changed during reversal.', 409) }
      for (const impact of plan.reservationImpacts) { const updated = await tx.inventoryReservation.updateMany({ where: { id: impact.reservationId, version: impact.reservation.version }, data: { consumedQuantity: impact.consumedAfter, status: impact.statusAfter, version: { increment: 1 } } }); if (updated.count !== 1) fail('OUTBOUND_CONCURRENT_TRANSACTION_CONFLICT', 'Reservation changed during reversal.', 409); await tx.inventoryReservationEvent.create({ data: { id: idFactory(), tenantId: actor.tenantId, reservationId: impact.reservationId, eventType: 'restored', quantity: decimalString(impact.quantityUnits), commandType: OUTBOUND_COMMAND_TYPES.reverse, commandExecutionId: execution.id, actorId: actor.user.id, reason: payload.reason, metadata: { shipmentId: plan.shipment.id, postingBatchId } } }) }
      for (const impact of plan.salesOrderLineImpacts) await tx.salesOrderLine.update({ where: { id: impact.salesOrderLineId }, data: { reservedQuantity: impact.reservedAfter, fulfilledQuantity: impact.fulfilledAfter, version: { increment: 1 } } })
      for (const impact of plan.shipmentLineImpacts) await tx.shipmentLine.update({ where: { id: impact.shipmentLineId }, data: { postedQuantity: impact.postedAfter, version: { increment: 1 } } })
      await tx.shipmentAllocation.updateMany({ where: { tenantId: actor.tenantId, shipmentLineId: { in: locked.lines.map((line) => line.id) }, status: 'consumed' }, data: { status: 'reversed', version: { increment: 1 } } })
      await tx.salesOrder.update({ where: { id: plan.shipment.salesOrderId }, data: { reservationStatus: plan.salesOrderStatusImpacts.after.reservationStatus, fulfillmentStatus: plan.salesOrderStatusImpacts.after.fulfillmentStatus, ...reopenedByReversal(plan.shipment.salesOrder), version: { increment: 1 } } })
      await tx.shipmentDocument.update({ where: { id: plan.shipment.id }, data: { postingStatus: 'reversed', reversedAt: occurredAt, reversedById: actor.user.id, reversalReason: payload.reason, version: { increment: 1 } } })
      const audit = auditData({ idFactory, tenantId: actor.tenantId, actorId: actor.user.id, action: 'sales_shipment_reversed', entityType: 'ShipmentDocument', entityId: plan.shipment.id, summary: `Shipment ${plan.shipment.shipmentNumber} reversed: ${payload.reason}`, commandType: OUTBOUND_COMMAND_TYPES.reverse, idempotencyKey: normalized.idempotencyKey, metadata: { postingBatchId, movementIds: movements.map((entry) => entry.id), reason: payload.reason } }); await tx.auditLog.create({ data: audit })
      return { entityType: 'ShipmentDocument', entityId: plan.shipment.id, shipment: { id: plan.shipment.id, workflowStatus: plan.shipment.workflowStatus, postingStatus: 'reversed', version: plan.shipment.version + 1, reversalReason: payload.reason }, postingBatchId, movementIds: movements.map((entry) => entry.id), auditEventId: audit.id }
    })
  }

  return { reserveSalesOrderInventory, releaseSalesOrderReservation, createShipmentDraft, cancelShipmentDraft, postShipment, reverseShipment, cancelSalesOrder, previewSalesOrderCancellation, closeSalesOrderRemainder, previewSalesOrderRemainderClose, reopenSalesOrder, changeSalesOrder }
}
