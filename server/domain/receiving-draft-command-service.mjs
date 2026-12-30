import { createHash, randomUUID } from 'node:crypto'
import { sanitizeSuggestionTrail } from '../../shared/prefill-suggestions.mjs'
import { assertAuthorized } from '../auth/authorization-service.mjs'
import { escapeLikePattern } from '../persistence/like-pattern.mjs'
import { isTransactionConflict } from '../persistence/transaction-conflict.mjs'
import { allocateDocumentNumber } from './document-numbering.mjs'
import { procurementDocumentNumber } from '../../shared/document-numbering.mjs'
import { assertWarehouseAccess, hasWarehouseAccess, resolveProvisionedActor } from './pilot-identity.mjs'
import { isPrismaConcurrencyError } from './prisma-concurrency-error.mjs'
import { ReceivingCommandError } from './receiving-posting-command-service.mjs'
import { isPurchaseOrderReceivable, normalizeProcurementAuthorityStatus, PURCHASE_ORDER_STATUS, RECEIVABLE_PURCHASE_ORDER_INPUTS, RECEIVING_POSTING_STATUS, RECEIVING_WORKFLOW_STATUS } from './procurement-status-authority.mjs'
import { isPurchaseOrderLineClosed } from './open-purchase-order.mjs'
import { receivingDecimalString, receivingDecimalUnits } from './receiving-transaction-policy.mjs'

// The receiving draft commands (create, revise, submit) that both the desktop
// receiving routes and the mobile receiving facade call. A channel only names
// the command types recorded for idempotency, the audit source, the extra
// permission the channel needs and the channel fields kept on the document;
// the checks and the rows written are the same. Posting stays in
// receiving-posting-command-service.
export const RECEIVING_DRAFT_CHANNELS = Object.freeze({
  desktop: Object.freeze({
    commandPrefix: 'receiving',
    source: 'receiving_desktop',
    permissions: [],
    requireReviseKey: true,
    metadata: () => ({}),
  }),
  mobile: Object.freeze({
    commandPrefix: 'mobile.receiving',
    source: 'mobile_receiving_facade',
    permissions: ['mobile.receiving.prepare'],
    requireReviseKey: false,
    metadata: (input) => ({ clientMutationId: text(input.clientMutationId), sourceDeviceId: text(input.sourceDeviceId) }),
  }),
})

const text = (value) => String(value ?? '').trim()
const fail = (code, message, status = 400, details) => { throw new ReceivingCommandError(code, message, status, details) }
const serial = (value) => value?.toISOString?.() || value || null
const stable = (value) => Array.isArray(value)
  ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value
const digest = (value) => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
const decimal = (value) => receivingDecimalString(receivingDecimalUnits(value || 0))
const quantityUnits = (value, label) => {
  try { return receivingDecimalUnits(value || 0) } catch (error) { fail('RECEIVING_VALIDATION_FAILED', `${label}: ${error.message}`, 422) }
}
// Nothing is left to receive on a line whose remainder was closed.
const remainingUnits = (poLine) => isPurchaseOrderLineClosed(poLine) ? 0n : quantityUnits(poLine.orderedQuantity, 'orderedQuantity') - quantityUnits(poLine.receivedQuantity, 'receivedQuantity')
const expectedVersionOf = (value) => {
  const parsed = Number(value)
  if (value === undefined || value === null || value === '' || !Number.isInteger(parsed) || parsed < 0) fail('RECEIVING_VERSION_REQUIRED', 'expectedVersion must be a non-negative integer.', 422)
  return parsed
}

function documentSummary(row) {
  return { id: row.id, documentNumber: row.documentNumber, poId: row.poId, workflowStatus: row.workflowStatus, postingStatus: row.postingStatus, version: row.version }
}

function receivableLine(line) {
  return {
    id: line.id,
    itemId: line.itemId,
    sku: line.sku,
    itemName: line.itemName,
    orderedQuantity: decimal(line.orderedQuantity),
    receivedQuantity: decimal(line.receivedQuantity),
    remainingQuantity: receivingDecimalString(remainingUnits(line)),
    unit: line.unit,
  }
}

// Validates the requested lines against the PO. Accepted quantity is what goes
// to stock; rejected quantity stays out of stock and needs a reason. The
// accepted total per PO line may not exceed what is still open on it. A
// delivery rejected in full is recorded too, with nothing accepted (design
// audit L1-14): the receipt keeps the rejection and its reason, for the
// supplier's record and a claim, and nothing goes to stock.
function buildLines(po, inputLines, warehouseId, idFactory) {
  const poLines = new Map(po.lines.map((line) => [line.id, line]))
  const acceptedByPoLine = new Map()
  const lines = []
  for (const value of Array.isArray(inputLines) ? inputLines : []) {
    const source = poLines.get(text(value.purchaseOrderLineId))
    if (!source) fail('RECEIVING_LINE_INVALID', 'Each receiving line must reference the selected PO.', 422)
    const accepted = quantityUnits(value.acceptedQuantity ?? value.acceptedQty, 'acceptedQuantity')
    const rejected = quantityUnits(value.rejectedQuantity ?? value.rejectedQty, 'rejectedQuantity')
    const damaged = quantityUnits(value.damagedQuantity, 'damagedQuantity')
    if (accepted < 0n || rejected < 0n || damaged < 0n) fail('RECEIVING_VALIDATION_FAILED', 'Accepted, rejected and damaged quantities cannot be negative.', 422, { purchaseOrderLineId: source.id })
    if (accepted === 0n && rejected === 0n) fail('RECEIVING_QUANTITY_REQUIRED', 'Enter an accepted quantity, a rejected quantity, or both.', 422, { purchaseOrderLineId: source.id })
    const rejectionReason = text(value.rejectionReason)
    if (rejected > 0n && !rejectionReason) fail('RECEIVING_REJECTION_REASON_REQUIRED', 'A reason is required for rejected quantity.', 422, { purchaseOrderLineId: source.id })
    const acceptedOnLine = (acceptedByPoLine.get(source.id) || 0n) + accepted
    acceptedByPoLine.set(source.id, acceptedOnLine)
    const remaining = remainingUnits(source)
    if (acceptedOnLine > remaining) fail('RECEIVING_OVER_RECEIPT', 'Accepted quantity exceeds the PO remaining quantity.', 409, { purchaseOrderLineId: source.id, remainingQuantity: receivingDecimalString(remaining) })
    const location = text(value.location)
    lines.push({
      id: idFactory(), purchaseOrderLineId: source.id, itemId: source.itemId, sku: source.sku, itemName: source.itemName,
      acceptedQty: receivingDecimalString(accepted), rejectedQty: receivingDecimalString(rejected), unit: source.unit,
      warehouseId: text(value.warehouseId) || warehouseId, location, locationKey: location.toLowerCase(),
      metadata: { damagedQuantity: receivingDecimalString(damaged), note: text(value.note), ...(rejectionReason ? { rejectionReason } : {}) },
    })
  }
  if (!lines.length) fail('RECEIVING_LINES_REQUIRED', 'At least one receiving line is required.', 422)
  return lines
}

function arrivalTime(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) fail('RECEIVING_VALIDATION_FAILED', 'arrivedAt must be a valid date and time.', 422)
  return parsed
}

// The orders the New receipt page shows at most, earliest expected first,
// and the receivable orders it reads to find them in the reader's scope.
const ORDERS_TO_RECEIVE_LIMIT = 500
const RECEIVABLE_CANDIDATE_LIMIT = 20000
// Legacy stored statuses that read as approved, issued or partially
// received, as the purchase order list's status filter reads them
// (src/modules/purchasing/filters.ts); the status authority knows only
// some of these spellings.
const LEGACY_RECEIVABLE_STATUSES = ['已审批', '已批准', '已下发', '已下达', '已发出', '部分收货']
const LEGACY_STATUS_ALIASES = Object.freeze({ 已审批: 'approved', 已下达: 'issued', 已发出: 'issued' })
function receivableStatusOf(value) {
  const alias = LEGACY_STATUS_ALIASES[text(value)]
  if (alias) return alias
  try { return normalizeProcurementAuthorityStatus('purchaseOrder', value) } catch { return '' }
}

export function createReceivingDraftCommandService({ prisma, idFactory = randomUUID, now = () => new Date() } = {}) {
  if (!prisma) throw new Error('prisma is required')

  async function authorizedActor(client, context, channel, permission = 'receiving.prepare') {
    const actor = await resolveProvisionedActor(client, context?.identity || context)
    for (const code of channel.permissions) assertAuthorized({ actor, permission: code, tenantId: actor.tenantId })
    assertAuthorized({ actor, permission, tenantId: actor.tenantId })
    return actor
  }

  async function assertActiveWarehouses(tx, tenantId, warehouseIds) {
    const found = await tx.warehouse.count({ where: { tenantId, id: { in: warehouseIds }, status: 'active' } })
    if (found !== warehouseIds.length) fail('RECEIVING_WAREHOUSE_INVALID', 'Every receiving warehouse must be an active warehouse of this workspace.', 422)
  }

  // Replays a completed command, refuses a reused key with another payload,
  // and records the new command in the same transaction as its effects.
  // `attempts` above one runs a transaction that lost a serialization
  // conflict again: every create in a workspace advances the same receipt
  // number sequence (document-numbering.mjs), so two receipts saved at once
  // conflict and the later one takes the next number on its next attempt.
  async function idempotent({ tenantId, commandType, key, requestHash, entityId, attempts = 1 }, work) {
    const where = { tenantId_commandType_idempotencyKey: { tenantId, commandType, idempotencyKey: key } }
    const replay = (row) => {
      if (!row) return null
      if (row.requestHash !== requestHash) fail('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD', 'The idempotency key was reused with another payload.', 409)
      if (row.status !== 'completed' || !row.resultPayload) fail('RECEIVING_COMMAND_IN_PROGRESS', 'The command is already in progress.', 409)
      return { ...row.resultPayload, idempotentReplay: true }
    }
    for (let attempt = 1; ; attempt += 1) {
      const prior = replay(await prisma.businessCommandExecution.findUnique({ where }))
      if (prior) return prior
      try {
        return await prisma.$transaction(async (tx) => {
          const execution = await tx.businessCommandExecution.create({ data: { id: idFactory(), tenantId, commandType, idempotencyKey: key, requestHash, status: 'pending', entityType: 'ReceivingDocument', entityId: entityId || null } })
          const { result, entityId: resultEntityId } = await work(tx, execution)
          await tx.businessCommandExecution.update({ where: { id: execution.id }, data: { status: 'completed', entityId: resultEntityId, resultPayload: result, completedAt: now() } })
          return { ...result, idempotentReplay: false }
        }, { isolationLevel: 'Serializable' })
      } catch (error) {
        if (error?.code === 'P2002') {
          const committed = replay(await prisma.businessCommandExecution.findUnique({ where }))
          if (committed) return committed
        }
        if (isTransactionConflict(error) || isPrismaConcurrencyError(error)) {
          if (attempt < attempts) {
            await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.floor(Math.random() * 20)))
            continue
          }
          fail('RECEIVING_CONCURRENT_POSTING_CONFLICT', 'Receiving was changed by another transaction.', 409)
        }
        throw error
      }
    }
  }

  async function lockDraft(tx, actor, id) {
    await tx.$queryRawUnsafe('SELECT "id" FROM "ReceivingDocument" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', actor.tenantId, text(id))
    const row = await tx.receivingDocument.findFirst({ where: { id: text(id), tenantId: actor.tenantId }, include: { lines: true } })
    if (!row) fail('RECEIVING_NOT_FOUND', 'Receiving draft was not found.', 404)
    return row
  }

  const changeFeed = (tx, actor, channel, row, requestId) => tx.domainChangeFeed.create({ data: {
    tenantId: actor.tenantId, entityType: 'ReceivingDocument', entityId: row.id, operation: 'upsert', entityVersion: row.version,
    actorId: actor.user.id, source: channel.source, requestId: requestId || null, payloadHash: digest({ id: row.id, version: row.version }),
    sensitivityGroups: [], moduleKey: 'receiving', authorizationClass: 'receiving.read', scopeWarehouseIds: [row.warehouseId].filter(Boolean), resourceTenantId: actor.tenantId,
  } })

  const audit = (tx, actor, channel, row, action, summary, metadata) => tx.auditLog.create({ data: {
    id: idFactory(), tenantId: actor.tenantId, actorId: actor.user.id, source: channel.source, module: 'procurement_receiving',
    action, entityType: 'ReceivingDocument', entityId: row.id, summary, metadata,
  } })

  // A receipt starts from a PO that is approved, issued or partially received.
  // Its number is the workspace's next receipt number (GRN-YYYYMM-NNNN),
  // assigned here; a number the client sends is ignored.
  async function createDraft(input = {}, context, channel = RECEIVING_DRAFT_CHANNELS.desktop) {
    const actor = await authorizedActor(prisma, context, channel)
    const warehouseId = text(input.warehouseId)
    // Which prefilled values the user kept: codes only, for the audit row.
    const suggestions = sanitizeSuggestionTrail(input.suggestionTrail)
    if (!warehouseId) fail('RECEIVING_WAREHOUSE_REQUIRED', 'A receiving warehouse is required.', 422)
    const warehouseIds = [...new Set([warehouseId, ...(input.lines || []).map((line) => text(line.warehouseId) || warehouseId)])]
    assertWarehouseAccess(actor, warehouseIds, 'operate')
    const key = text(input.idempotencyKey)
    if (!key) fail('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.', 422)
    const commandType = `${channel.commandPrefix}.create`
    return idempotent({ tenantId: actor.tenantId, commandType, key, requestHash: digest(input), attempts: 5 }, async (tx, execution) => {
      const po = await tx.purchaseOrder.findFirst({ where: { id: text(input.poId), tenantId: actor.tenantId }, include: { lines: true } })
      if (!po) fail('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404)
      if (!isPurchaseOrderReceivable(po.status)) fail('RECEIVING_PURCHASE_ORDER_NOT_RECEIVABLE', `A ${po.status} purchase order cannot be received.`, 409, { purchaseOrderId: po.id, currentStatus: po.status })
      await assertActiveWarehouses(tx, actor.tenantId, warehouseIds)
      const lines = buildLines(po, input.lines, warehouseId, idFactory)
      const documentNumber = await allocateDocumentNumber(tx, {
        tenantId: actor.tenantId, documentType: 'receiving_document', at: now(),
        isTaken: async (number) => Boolean(await tx.receivingDocument.findFirst({ where: { tenantId: actor.tenantId, documentNumber: number }, select: { id: true } })),
      })
      const document = await tx.receivingDocument.create({ data: {
        id: idFactory(), tenantId: actor.tenantId, documentNumber,
        poId: po.id, supplierId: po.supplierId, supplierName: po.supplierName, status: 'receiving',
        workflowStatus: RECEIVING_WORKFLOW_STATUS.DRAFT, postingStatus: RECEIVING_POSTING_STATUS.UNPOSTED,
        warehouseId, receiver: actor.user.name, arrivedAt: arrivalTime(input.arrivedAt, now()), currency: po.currency,
        metadata: { note: text(input.note), ...channel.metadata(input) }, lines: { create: lines },
      } })
      const result = { entityId: document.id, receivingDocument: documentSummary(document), pendingSync: false }
      await audit(tx, actor, channel, document, 'receiving_draft_created', `Created receiving draft ${document.documentNumber}.`, { commandExecutionId: execution.id, commandType, idempotencyKey: key, poId: po.id, lineCount: lines.length, ...(suggestions ? { suggestions } : {}) })
      await changeFeed(tx, actor, channel, document, key)
      return { result, entityId: document.id }
    })
  }

  // Replaces the lines of a draft. Only an unposted draft at the expected
  // version can change.
  async function reviseDraft(id, input = {}, context, channel = RECEIVING_DRAFT_CHANNELS.desktop) {
    const actor = await authorizedActor(prisma, context, channel)
    const expected = expectedVersionOf(input.expectedVersion)
    const key = text(input.idempotencyKey)
    if (!key && channel.requireReviseKey) fail('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.', 422)
    const work = async (tx, execution) => {
      const row = await lockDraft(tx, actor, id)
      if (row.version !== expected) fail('SYNC_VERSION_CONFLICT', 'Receiving draft changed concurrently.', 409, { entityId: row.id, expectedVersion: expected, currentVersion: row.version })
      if (row.workflowStatus !== RECEIVING_WORKFLOW_STATUS.DRAFT || row.postingStatus !== RECEIVING_POSTING_STATUS.UNPOSTED) fail('RECEIVING_IMMUTABLE', 'Submitted or posted receiving documents cannot be revised.', 409)
      const warehouseId = text(input.warehouseId) || row.warehouseId
      const warehouseIds = [...new Set([warehouseId, ...row.lines.map((line) => line.warehouseId), ...(input.lines || []).map((line) => text(line.warehouseId) || warehouseId)].filter(Boolean))]
      assertWarehouseAccess(actor, warehouseIds, 'operate')
      await assertActiveWarehouses(tx, actor.tenantId, warehouseIds)
      const po = await tx.purchaseOrder.findFirst({ where: { id: row.poId, tenantId: actor.tenantId }, include: { lines: true } })
      if (!po) fail('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404)
      const lines = buildLines(po, input.lines, warehouseId, idFactory)
      await tx.receivingLine.deleteMany({ where: { receivingDocumentId: row.id } })
      await tx.receivingLine.createMany({ data: lines.map((line) => ({ ...line, receivingDocumentId: row.id })) })
      const updated = await tx.receivingDocument.update({ where: { id: row.id }, data: {
        warehouseId, arrivedAt: arrivalTime(input.arrivedAt, row.arrivedAt),
        metadata: { ...(row.metadata || {}), note: text(input.note), ...channel.metadata(input) }, version: { increment: 1 },
      } })
      const result = { entityId: row.id, receivingDocument: documentSummary(updated), pendingSync: false }
      await audit(tx, actor, channel, updated, 'receiving_draft_revised', `Revised receiving draft ${row.documentNumber}.`, { commandExecutionId: execution?.id || null, idempotencyKey: key || null, expectedVersion: expected, lineCount: lines.length })
      await changeFeed(tx, actor, channel, updated, key || text(input.clientMutationId))
      return { result, entityId: row.id }
    }
    if (!key) return prisma.$transaction(async (tx) => (await work(tx, null)).result, { isolationLevel: 'Serializable' })
    return idempotent({ tenantId: actor.tenantId, commandType: `${channel.commandPrefix}.revise`, key, requestHash: digest({ id: text(id), ...input, idempotencyKey: undefined }), entityId: text(id) }, work)
  }

  // Moves a draft to ready_for_receiving, the state posting accepts.
  async function submitDraft(id, input = {}, context, channel = RECEIVING_DRAFT_CHANNELS.desktop) {
    const actor = await authorizedActor(prisma, context, channel)
    const expected = expectedVersionOf(input.expectedVersion)
    const key = text(input.idempotencyKey)
    if (!key) fail('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.', 422)
    const commandType = `${channel.commandPrefix}.submit`
    return idempotent({ tenantId: actor.tenantId, commandType, key, requestHash: digest({ id: text(id), expectedVersion: expected }), entityId: text(id) }, async (tx, execution) => {
      const row = await lockDraft(tx, actor, id)
      assertWarehouseAccess(actor, [...new Set([row.warehouseId, ...row.lines.map((line) => line.warehouseId)].filter(Boolean))], 'operate')
      if (row.version !== expected) fail('SYNC_VERSION_CONFLICT', 'Receiving draft changed concurrently.', 409, { entityId: row.id, expectedVersion: expected, currentVersion: row.version, conflictFields: ['workflowStatus'], availableActions: ['reload'], serverTime: serial(now()) })
      if (row.workflowStatus !== RECEIVING_WORKFLOW_STATUS.DRAFT || row.postingStatus !== RECEIVING_POSTING_STATUS.UNPOSTED) fail('RECEIVING_WORKFLOW_CONFLICT', 'Only a draft may be submitted.', 409)
      const updated = await tx.receivingDocument.update({ where: { id: row.id }, data: { workflowStatus: RECEIVING_WORKFLOW_STATUS.READY_FOR_RECEIVING, version: { increment: 1 } } })
      const result = { entityId: row.id, receivingDocument: documentSummary(updated), pendingSync: false }
      await audit(tx, actor, channel, updated, 'receiving_submitted', `Submitted receiving ${row.documentNumber}.`, { commandExecutionId: execution.id, commandType, idempotencyKey: key, expectedVersion: expected, ...channel.metadata(input) })
      await changeFeed(tx, actor, channel, updated, key)
      return { result, entityId: row.id }
    })
  }

  // Cancels a receipt that was never posted: a draft or one ready for posting.
  // It keeps its lines for the record, holds no quantity and can no longer be
  // revised, submitted or posted, so the PO can be cancelled or closed.
  async function cancelDraft(id, input = {}, context, channel = RECEIVING_DRAFT_CHANNELS.desktop) {
    const actor = await authorizedActor(prisma, context, channel)
    const expected = expectedVersionOf(input.expectedVersion)
    const key = text(input.idempotencyKey)
    if (!key) fail('IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.', 422)
    const reason = text(input.reason)
    if (!reason) fail('RECEIVING_CANCEL_REASON_REQUIRED', 'Give a reason for cancelling the receipt.', 422, [{ field: 'reason' }])
    const commandType = `${channel.commandPrefix}.cancel`
    return idempotent({ tenantId: actor.tenantId, commandType, key, requestHash: digest({ id: text(id), expectedVersion: expected, reason }), entityId: text(id) }, async (tx, execution) => {
      const row = await lockDraft(tx, actor, id)
      assertWarehouseAccess(actor, [...new Set([row.warehouseId, ...row.lines.map((line) => line.warehouseId)].filter(Boolean))], 'operate')
      if (row.version !== expected) fail('SYNC_VERSION_CONFLICT', 'Receiving draft changed concurrently.', 409, { entityId: row.id, expectedVersion: expected, currentVersion: row.version, conflictFields: ['workflowStatus'], availableActions: ['reload'], serverTime: serial(now()) })
      if (row.postingStatus !== RECEIVING_POSTING_STATUS.UNPOSTED || ![RECEIVING_WORKFLOW_STATUS.DRAFT, RECEIVING_WORKFLOW_STATUS.READY_FOR_RECEIVING].includes(row.workflowStatus)) fail('RECEIVING_WORKFLOW_CONFLICT', 'Only a receipt that was never posted may be cancelled. Reverse a posted receipt instead.', 409)
      const updated = await tx.receivingDocument.update({ where: { id: row.id }, data: { workflowStatus: RECEIVING_WORKFLOW_STATUS.CANCELLED, version: { increment: 1 }, metadata: { ...(row.metadata || {}), cancelledAt: serial(now()), cancelledById: actor.user.id, cancelReason: reason } } })
      const result = { entityId: row.id, receivingDocument: documentSummary(updated), pendingSync: false }
      await audit(tx, actor, channel, updated, 'receiving_cancelled', `Cancelled receipt ${row.documentNumber}.`, { commandExecutionId: execution.id, commandType, idempotencyKey: key, expectedVersion: expected, reason, previousWorkflowStatus: row.workflowStatus })
      await changeFeed(tx, actor, channel, updated, key)
      return { result, entityId: row.id }
    })
  }

  // Open receivable POs with their remaining quantities and the warehouses the
  // actor may receive into.
  async function listReceivablePurchaseOrders({ search = '', purchaseOrderId = '' } = {}, context, channel = RECEIVING_DRAFT_CHANNELS.desktop) {
    const actor = await resolveProvisionedActor(prisma, context?.identity || context)
    assertAuthorized({ actor, permission: 'receiving.read', tenantId: actor.tenantId })
    const value = escapeLikePattern(text(search)), id = text(purchaseOrderId)
    const rows = await prisma.purchaseOrder.findMany({
      // A search matches the order's number (PO-202611-0001) or its id.
      where: { tenantId: actor.tenantId, ...(id ? { id } : { status: { in: [...RECEIVABLE_PURCHASE_ORDER_INPUTS] } }), ...(value ? { OR: [{ id: { contains: value, mode: 'insensitive' } }, { number: { contains: value, mode: 'insensitive' } }] } : {}) },
      include: { lines: true }, take: 50, orderBy: { updatedAt: 'desc' },
    })
    const warehouses = await prisma.warehouse.findMany({
      where: actor.allWarehouses ? { tenantId: actor.tenantId, status: 'active' } : { tenantId: actor.tenantId, status: 'active', id: { in: [...(actor.operateWarehouseIds || [])] } },
      orderBy: { code: 'asc' }, select: { id: true, code: true, name: true },
    })
    const { stockBySku, locationsByWarehouse } = await receivingLocations(actor.tenantId, rows, warehouses)
    const showSupplier = actor.permissionCodes.has('finance.partner_snapshot.read') || channel === RECEIVING_DRAFT_CHANNELS.desktop
    const items = rows.map((po) => ({
      id: po.id, number: procurementDocumentNumber(po), status: po.status, version: po.version, receivable: isPurchaseOrderReceivable(po.status),
      supplierName: showSupplier ? po.supplierName : null, currency: po.currency, defaultWarehouseId: text(po.metadata?.targetWarehouseId) || null,
      lines: po.lines.map((line) => ({ ...receivableLine(line), stockLocations: stockBySku.get(text(line.sku)) || [] })),
    }))
    return { items, total: items.length, warehouses: warehouses.map((row) => ({ ...row, locations: locationsByWarehouse.get(row.id) || [] })) }
  }

  // The orders a person who prepares receipts may receive now, for the New
  // receipt page (GET /api/procurement/receivable-orders). Read with
  // receiving.prepare rather than the purchase order read model, which the
  // default Operations Specialist role cannot use (product review
  // 2026-11-20). Issued or partially received orders with quantity still to
  // receive, into a warehouse the reader may operate (or none set yet), with
  // only what the page shows: no price, amount or currency. notIssued counts
  // the approved orders for those warehouses, which are received only once
  // issued, by the status rule the purchase order list's Approved filter uses.
  async function listOrdersToReceive(context) {
    const actor = await resolveProvisionedActor(prisma, context?.identity || context)
    assertAuthorized({ actor, permission: 'receiving.prepare', tenantId: actor.tenantId })
    // First every order in a receivable status, with only what decides scope
    // and order, so the reader's warehouses are applied before any cap: past
    // the cap, orders in other warehouses never hide the reader's own.
    const candidates = await prisma.purchaseOrder.findMany({
      where: { tenantId: actor.tenantId, status: { in: [...RECEIVABLE_PURCHASE_ORDER_INPUTS, ...LEGACY_RECEIVABLE_STATUSES] } },
      select: { id: true, status: true, metadata: true, expectedDate: true },
      orderBy: [{ expectedDate: 'asc' }, { id: 'asc' }], take: RECEIVABLE_CANDIDATE_LIMIT + 1,
    })
    const inScope = (po) => { const warehouseId = text(po.metadata?.targetWarehouseId); return !warehouseId || hasWarehouseAccess(actor, [warehouseId], 'operate') }
    const scoped = candidates.slice(0, RECEIVABLE_CANDIDATE_LIMIT).filter(inScope).map((po) => ({ id: po.id, status: receivableStatusOf(po.status) }))
    const notIssued = scoped.filter(({ status }) => status === PURCHASE_ORDER_STATUS.APPROVED).length
    const toReceive = scoped.filter(({ status }) => [PURCHASE_ORDER_STATUS.ISSUED, PURCHASE_ORDER_STATUS.PARTIALLY_RECEIVED].includes(status))
    const shown = toReceive.slice(0, ORDERS_TO_RECEIVE_LIMIT)
    // Then the lines of the orders shown, in the same order.
    const rows = shown.length ? await prisma.purchaseOrder.findMany({
      where: { tenantId: actor.tenantId, id: { in: shown.map((row) => row.id) } },
      select: { id: true, number: true, metadata: true, supplierName: true, expectedDate: true, lines: { select: { sku: true, itemName: true, unit: true, orderedQuantity: true, receivedQuantity: true, metadata: true } } },
    }) : []
    const byId = new Map(rows.map((po) => [po.id, po]))
    const open = (line) => isPurchaseOrderLineClosed(line) ? 0n : receivingDecimalUnits(line.orderedQuantity || 0) - receivingDecimalUnits(line.receivedQuantity || 0)
    const orders = shown.map(({ id, status }) => ({ po: byId.get(id), status })).filter(({ po }) => po && po.lines.some((line) => open(line) > 0n))
      .map(({ po, status }) => ({
        id: po.id, number: procurementDocumentNumber(po), status, supplierName: po.supplierName || null,
        expectedDate: po.expectedDate ? new Date(po.expectedDate).toISOString().slice(0, 10) : null,
        lines: po.lines.map((line) => ({ sku: line.sku || null, itemName: line.itemName || null, unit: line.unit || null, orderedQuantity: text(line.orderedQuantity) || '0', receivedQuantity: text(line.receivedQuantity) || '0', closedAt: line.metadata?.closedAt || null })),
      }))
    // Cut: more of the reader's orders to receive than are shown (no total
    // beyond the reader's scope is given).
    return { orders, notIssued, truncated: toReceive.length > ORDERS_TO_RECEIVE_LIMIT || candidates.length > RECEIVABLE_CANDIDATE_LIMIT }
  }

  // Where each item already sits in the warehouses the actor may receive
  // into, most stock first, and every location those warehouses know (their
  // bins and the locations stock is recorded at). The receiving form offers
  // them so a receipt adds to the item's existing stock record instead of
  // starting a new one without a location.
  async function receivingLocations(tenantId, orders, warehouses) {
    const warehouseIds = warehouses.map((row) => row.id)
    const skus = [...new Set(orders.flatMap((po) => po.lines.map((line) => text(line.sku))).filter(Boolean))]
    if (!warehouseIds.length) return { stockBySku: new Map(), locationsByWarehouse: new Map() }
    const located = { tenantId, warehouseKey: { in: warehouseIds }, NOT: { locationKey: '' } }
    const [stock, recorded, bins] = await Promise.all([
      skus.length ? prisma.inventoryBalance.findMany({ where: { ...located, sku: { in: skus } }, select: { sku: true, warehouseKey: true, location: true, onHandQuantity: true } }) : [],
      prisma.inventoryBalance.findMany({ where: located, distinct: ['warehouseKey', 'locationKey'], select: { warehouseKey: true, location: true } }),
      prisma.warehouseLocation.findMany({ where: { tenantId, warehouseId: { in: warehouseIds }, status: 'active' }, select: { warehouseId: true, code: true } }),
    ])
    const stockBySku = new Map()
    for (const row of stock) {
      if (!text(row.location)) continue
      const list = stockBySku.get(row.sku) || []
      list.push({ warehouseId: row.warehouseKey, location: text(row.location), onHandQuantity: decimal(row.onHandQuantity) })
      stockBySku.set(row.sku, list)
    }
    for (const list of stockBySku.values()) {
      list.sort((a, b) => {
        const diff = receivingDecimalUnits(b.onHandQuantity) - receivingDecimalUnits(a.onHandQuantity)
        return diff > 0n ? 1 : diff < 0n ? -1 : a.location.localeCompare(b.location)
      })
    }
    const locationsByWarehouse = new Map()
    for (const [warehouseId, code] of [...bins.map((row) => [row.warehouseId, row.code]), ...recorded.map((row) => [row.warehouseKey, row.location])]) {
      if (!text(code)) continue
      const known = locationsByWarehouse.get(warehouseId) || new Map()
      if (!known.has(text(code).toLowerCase())) known.set(text(code).toLowerCase(), text(code))
      locationsByWarehouse.set(warehouseId, known)
    }
    return {
      stockBySku,
      locationsByWarehouse: new Map([...locationsByWarehouse].map(([id, known]) => [id, [...known.values()].sort((a, b) => a.localeCompare(b))])),
    }
  }

  // Every receipt of the workspace the actor may read, newest first. The
  // list page counts, filters and pages them in the browser, so `total` is
  // the true number and older receipts stay reachable (it used to stop at the
  // newest 200 and call that the total). A line is read only for its
  // warehouse, its quantities and its item: each receipt lists the SKUs on it
  // and `itemNames` names each SKU once, so the search box can find a receipt
  // by what came in without the lines themselves.
  async function listReceivingDocuments({ purchaseOrderId = '' } = {}, context) {
    const actor = await resolveProvisionedActor(prisma, context?.identity || context)
    assertAuthorized({ actor, permission: 'receiving.read', tenantId: actor.tenantId })
    const rows = await prisma.receivingDocument.findMany({
      where: { tenantId: actor.tenantId, ...(text(purchaseOrderId) ? { poId: text(purchaseOrderId) } : {}) },
      include: { lines: { select: { warehouseId: true, acceptedQty: true, rejectedQty: true, sku: true, itemName: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    const visible = rows.filter((row) => hasWarehouseAccess(actor, [row.warehouseId, ...row.lines.map((line) => line.warehouseId)].filter(Boolean), 'read'))
    const warehouseIds = [...new Set(visible.map((row) => row.warehouseId).filter(Boolean))]
    const warehouses = new Map((warehouseIds.length ? await prisma.warehouse.findMany({ where: { tenantId: actor.tenantId, id: { in: warehouseIds } }, select: { id: true, code: true, name: true } }) : []).map((row) => [row.id, row]))
    // Each receipt names its purchase order by the number the order shows.
    const poIds = [...new Set(visible.map((row) => row.poId).filter(Boolean))]
    const poNumbers = new Map((poIds.length ? await prisma.purchaseOrder.findMany({ where: { tenantId: actor.tenantId, id: { in: poIds } }, select: { id: true, number: true, metadata: true } }) : []).map((row) => [row.id, procurementDocumentNumber(row)]))
    const sum = (lines, field) => receivingDecimalString(lines.reduce((total, line) => total + receivingDecimalUnits(line[field] || 0), 0n))
    const items = visible.map((row) => ({
      ...documentSummary(row), ...(poNumbers.get(row.poId) ? { poNumber: poNumbers.get(row.poId) } : {}), supplierName: row.supplierName, receiver: row.receiver, currency: row.currency,
      warehouse: warehouses.get(row.warehouseId) || (row.warehouseId ? { id: row.warehouseId, code: row.warehouseId, name: row.warehouseId } : null),
      arrivedAt: serial(row.arrivedAt), postedAt: serial(row.postedAt), createdAt: serial(row.createdAt), updatedAt: serial(row.updatedAt),
      lineCount: row.lines.length, acceptedQuantity: sum(row.lines, 'acceptedQty'), rejectedQuantity: sum(row.lines, 'rejectedQty'),
      skus: [...new Set(row.lines.map((line) => text(line.sku)).filter(Boolean))],
    }))
    const itemNames = Object.fromEntries(visible.flatMap((row) => row.lines).filter((line) => text(line.sku) && text(line.itemName)).map((line) => [text(line.sku), text(line.itemName)]))
    return { items, itemNames, total: items.length }
  }

  return { createDraft, reviseDraft, submitDraft, cancelDraft, listReceivablePurchaseOrders, listOrdersToReceive, listReceivingDocuments }
}
