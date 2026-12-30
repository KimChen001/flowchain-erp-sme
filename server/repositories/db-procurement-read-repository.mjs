import { purchaseOrderDueDay } from '../domain/open-purchase-orders-report.mjs'
import { approvalAuthorIds } from '../domain/self-approval.mjs'
import { linesOnPurchaseOrder } from '../domain/open-purchase-order.mjs'
import { priceInForceAt } from '../domain/purchase-order-revision.mjs'
import { maskProcurementDocuments, maskProcurementSummary, readableProcurementRows, readableProcurementSnapshot } from '../domain/procurement-read-access.mjs'
import {
  buildProcurementDocumentLinks,
  buildProcurementDocuments,
  buildProcurementFollowups,
  buildProcurementPurchaseOrders,
  buildProcurementPurchaseRequests,
  buildProcurementReceivingDocs,
  buildProcurementRfqs,
  buildProcurementSummary,
  buildProcurementSupplierInvoices,
  buildProcurementThreeWayMatches,
  filterProcurementRows,
  isProcurementDocumentType,
  normalizeProcurementDocumentType,
} from '../domain/procurement-read-model.mjs'
import { normalizeProcurementAuthorityStatus } from '../domain/procurement-status-authority.mjs'
import { instantCalendarDay } from '../domain/tenant-calendar-day.mjs'
import { readClientTimezone } from '../domain/tenant-timezone.mjs'
import { exactRfqDecimalString } from '../domain/rfq-commercial-decimal.mjs'
import { escapeLikePattern } from '../persistence/like-pattern.mjs'
import { getPrismaClient } from '../persistence/prisma-client.mjs'
import { validateDatabasePersistenceConfig } from '../persistence/persistence-config.mjs'
import { requireTenantId } from './repository-read-scope.mjs'
import { procurementDocumentNumber } from '../../shared/document-numbering.mjs'
import { PROCUREMENT_DOCUMENT_READ_LIMIT } from './procurement-document-reads.mjs'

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

function nullableNumber(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value?.toNumber === 'function') return value.toNumber()
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

// isoDate is for a date-only field (a required, promised, due or invoice
// date, stored at 00:00 or 12:00 UTC). A creation, change, arrival or posting
// time is an instant: its day is the workspace's (instantCalendarDay), so an
// order made at 8 PM in New York does not show tomorrow's date. The mappers
// take { timeZone }, and use the default timezone without it.
function isoDate(value) {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? text(value) : date.toISOString().slice(0, 10)
}

function isoDateTime(value) {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? text(value) : date.toISOString()
}

function canonicalStatus(domain, value) {
  const raw = text(value)
  if (!raw) return null
  try {
    return normalizeProcurementAuthorityStatus(domain, raw)
  } catch {
    return null
  }
}

function metadata(record = {}) {
  return record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
    ? record.metadata
    : {}
}

function firstLine(record = {}) {
  return asArray(record.lines)[0] || {}
}

function lineQuantity(lines = [], key, fallback = 0) {
  const total = asArray(lines).reduce((sum, line) => sum + numberFrom(line?.[key], 0), 0)
  return total || fallback
}

function tenantWhere(filters = {}) {
  return { tenantId: requireTenantId(filters) }
}

// The lists read every document, up to the bound the reports read them with.
// They stopped at the 500 created last and did not say so: with a longer
// past, or imported history, orders still open were not on the page.
function safeLimit(value) {
  return Math.min(PROCUREMENT_DOCUMENT_READ_LIMIT, Math.max(1, Number(value || PROCUREMENT_DOCUMENT_READ_LIMIT)))
}

function decodeDocumentId(value) {
  const encoded = text(value)
  if (!encoded) return ''
  try {
    return decodeURIComponent(encoded)
  } catch {
    return ''
  }
}

// Case-insensitive equals is an ILIKE in PostgreSQL, so an unescaped "%" in the
// id would open whichever document came first.
function documentWhere(tenantId, id) {
  return {
    tenantId,
    id: {
      equals: escapeLikePattern(id),
      mode: 'insensitive',
    },
  }
}

// A purchase request, RFQ or purchase order opens by its id or by the number
// it shows (PR-202611-0001); the id is tried first.
// A purchase order's lines in the one order every page shows them, so "Line 1"
// stays the same line after an edit.
const ORDER_LINES = { lines: { orderBy: { id: 'asc' } } }

async function findNumberedDocument(model, tenantId, id, include) {
  const byId = await model.findFirst({ where: documentWhere(tenantId, id), include })
  if (byId) return byId
  return model.findFirst({ where: { tenantId, number: { equals: escapeLikePattern(id), mode: 'insensitive' } }, include })
}

// The numbers the loaded requests, RFQs and orders show, by id, so a
// reference to one of them can carry its number without another query.
function numbersById(rows = []) {
  return new Map(rows.map((row) => [row.id, procurementDocumentNumber(row)]))
}
const withNumber = (field, numbers, id) => {
  const value = numbers.get(text(id))
  return value ? { [field]: value } : {}
}

// The numbers of the requests, RFQs or orders these ids name: from the rows
// already loaded, and one query in the workspace for the ones that are not.
async function numbersFor(model, tenantId, loaded = [], ids = []) {
  const numbers = numbersById(loaded)
  const missing = [...new Set(ids.map((id) => text(id)).filter((id) => id && !numbers.has(id)))]
  if (missing.length) {
    const rows = await model.findMany({ where: { tenantId, id: { in: missing } }, select: { id: true, number: true } })
    for (const row of rows) numbers.set(row.id, procurementDocumentNumber(row))
  }
  return numbers
}

// The GRN number of each receipt the invoices name (GRN-202611-0009), by id:
// from the receipts already loaded, and one query in the workspace for the
// ones that are not. A receipt recorded without a number is left out.
async function receiptNumbersFor(client, tenantId, invoices = [], loaded = []) {
  const numbers = new Map(loaded.filter((row) => text(row.documentNumber)).map((row) => [row.id, text(row.documentNumber)]))
  const loadedIds = new Set(loaded.map((row) => row.id))
  const missing = [...new Set(invoices.map((row) => text(row.relatedGrnId)).filter((id) => id && !loadedIds.has(id)))]
  if (missing.length) {
    const rows = await client.receivingDocument.findMany({ where: { tenantId, id: { in: missing } }, select: { id: true, documentNumber: true } })
    for (const row of rows) if (text(row.documentNumber)) numbers.set(row.id, text(row.documentNumber))
  }
  return numbers
}

// The request with its requester's name, when the user is known.
function withRequesterName(request, names) {
  const name = names.get(request.requesterId)
  return name ? { ...request, requesterName: name } : request
}

// Every order a request or RFQ became; the row itself names only the first.
const linkedOrderIds = (ids, first) => (asArray(ids).length ? asArray(ids) : [text(first)].filter(Boolean))

export function mapPurchaseRequest(record = {}, { timeZone } = {}) {
  const line = firstLine(record)
  const meta = metadata(record)
  const lines = asArray(record.lines).map((entry) => {
    const lineMeta = metadata(entry)
    return {
      lineId: entry.id,
      id: entry.id,
      sourceType: text(lineMeta.sourceType, entry.itemId ? 'catalog_item' : 'non_catalog_item'),
      lineBasis: text(lineMeta.lineBasis, 'quantity'),
      itemId: text(entry.itemId) || null,
      sku: text(entry.sku) || null,
      itemNameSnapshot: text(entry.itemName),
      itemName: text(entry.itemName),
      specificationSnapshot: text(lineMeta.specificationSnapshot),
      commodityId: text(lineMeta.commodityId),
      quantity: numberFrom(entry.quantity, 0),
      unitSnapshot: text(entry.unit) || null,
      unit: text(entry.unit),
      estimatedUnitPrice: numberFrom(entry.unitPrice, 0),
      unitPrice: numberFrom(entry.unitPrice, 0),
      estimatedAmount: numberFrom(entry.amount, 0),
      amount: numberFrom(entry.amount, 0),
      currency: text(lineMeta.currency, text(record.currency)),
      supplierId: text(lineMeta.supplierId) || null,
      supplierSnapshot: lineMeta.supplierSnapshot || null,
      targetWarehouseId: text(lineMeta.targetWarehouseId || lineMeta.warehouseId),
      needByDate: text(lineMeta.needByDate),
      serviceStartDate: text(lineMeta.serviceStartDate),
      serviceEndDate: text(lineMeta.serviceEndDate),
      internalLineComment: text(lineMeta.internalLineComment),
      // Why a supplier other than the item's preferred one was chosen, or null.
      supplierOverride: lineMeta.supplierOverride || null,
      metadata: lineMeta,
    }
  })
  return {
    id: record.id,
    pr: record.id,
    // The number people see; documents created before numbering show their id.
    number: procurementDocumentNumber(record),
    version: numberFrom(meta.version, 0),
    requesterId: text(meta.requesterId || record.requester),
    // Who raised or submitted it, as its approval command reads them; the
    // reads turn them into canApprove for the reader (design audit C4).
    approvalAuthorIds: approvalAuthorIds('purchase_request', record),
    departmentId: text(meta.departmentId),
    defaultCurrency: text(record.currency),
    defaultNeedByDate: isoDate(record.requiredDate),
    // A PR whose lines use different currencies has no single total.
    totalAmount: nullableNumber(record.amount),
    procurementPath: text(meta.procurementPath, 'undecided'),
    // Requests ordered through an RFQ before 12/27/2026 recorded only the first order.
    linkedPurchaseOrderIds: linkedOrderIds(meta.linkedPurchaseOrderIds, record.linkedPoId),
    lines,
    sourceSku: text(line.sku || meta.sku),
    sourceName: text(line.itemName || meta.itemName),
    itemId: text(line.itemId || meta.itemId),
    supplier: text(record.supplierName || meta.supplier),
    supplierId: text(record.supplierId),
    requester: text(record.requester),
    buyer: text(record.buyer),
    requiredDate: isoDate(record.requiredDate),
    quantity: numberFrom(line.quantity, numberFrom(meta.quantity, 0)),
    unit: text(line.unit || meta.unit),
    unitPrice: numberFrom(line.unitPrice, numberFrom(meta.unitPrice, 0)),
    amount: numberFrom(record.amount, numberFrom(line.amount, 0)),
    currency: text(record.currency),
    status: text(record.status, 'draft'),
    priority: text(record.priority),
    linkedRfq: text(record.linkedRfqId),
    linkedPo: text(record.linkedPoId),
    source: text(record.source),
    reason: text(record.reason || meta.reason),
    createdAt: instantCalendarDay(record.createdAt, timeZone),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

// An RFQ's invited suppliers and how many responded come from its
// participation records (a response recorded, or a quotation from that
// supplier), never from the header's supplierCount / respondedSupplierCount,
// which are written once at creation and not maintained (design audit
// L1-32 = L12-01). Without participation records: the quoting suppliers.
// A supplier that said it will not quote is no longer waited for, so it is not
// one of them; the RFQ's page still lists it.
export function rfqSupplierCounts(record = {}, quotations = [], participations = []) {
  // A quotation without a supplier (an older row) counts on its own.
  const quotedSuppliers = new Set(quotations.filter((quote) => quote.rfqId === record.id).map((quote, index) => text(quote.supplierId) || `quotation:${text(quote.id) || index}`))
  const invited = participations.filter((participation) => participation.rfqId === record.id)
  if (!invited.length) return { suppliers: numberFrom(record.supplierCount, quotedSuppliers.size), quoted: quotedSuppliers.size }
  const hasResponded = (participation) => text(participation.status) === 'response_recorded' || quotedSuppliers.has(text(participation.supplierId))
  const responded = invited.filter(hasResponded).length
  const out = invited.filter((participation) => ['declined', 'withdrawn'].includes(text(participation.status)) && !hasResponded(participation)).length
  return { suppliers: invited.length - out, quoted: responded }
}

export function mapRfq(record = {}, quotations = [], participations = [], { timeZone } = {}) {
  const line = firstLine(record)
  const meta = metadata(record)
  const counts = rfqSupplierCounts(record, quotations, participations)
  const lines = asArray(record.lines)
  return {
    id: record.id,
    number: procurementDocumentNumber(record),
    version: numberFrom(meta.version, 0),
    title: text(record.title, procurementDocumentNumber(record)),
    category: text(record.category),
    status: canonicalStatus('rfq', record.status) || text(record.status, 'active'),
    suppliers: counts.suppliers,
    quoted: counts.quoted,
    due: isoDate(record.dueDate),
    bestPrice: numberFrom(record.bestPrice, 0),
    bestSupplier: text(record.awardedSupplier),
    supplierId: text(record.supplierId),
    sourceRequest: text(record.sourceRequestId),
    sourcePrId: text(record.sourceRequestId),
    linkedPo: text(record.linkedPoId),
    sourceSku: text(line.sku || meta.sku),
    sourceName: text(line.itemName || meta.itemName),
    itemId: text(line.itemId || meta.itemId),
    quantity: numberFrom(line.quantity, numberFrom(meta.quantity, 0)),
    unit: text(line.unit || meta.unit),
    // The item and the quantity above are the first line's. An RFQ for more
    // than one item names them all, so a list neither gives one line's
    // quantity as the RFQ's nor hides the other items from a search.
    ...(lines.length > 1 ? { items: lines.map((entry) => ({ sku: text(entry.sku), itemName: text(entry.itemName) })) } : {}),
    currency: text(record.currency),
    createdAt: instantCalendarDay(record.createdAt, timeZone),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

function mapRfqDetail(record = {}, quotations = [], participations = [], { timeZone } = {}) {
  const base = buildProcurementRfqs({ rfqs: [mapRfq(record, quotations, participations, { timeZone })] })[0] || null
  if (!base) return null

  const recordMeta = metadata(record)
  const lines = asArray(record.lines).map((entry) => {
    const lineMeta = metadata(entry)
    return {
      id: entry.id,
      itemId: text(entry.itemId) || null,
      sku: text(entry.sku) || null,
      itemName: text(entry.itemName) || null,
      quantity: nullableNumber(entry.quantity),
      unit: text(entry.unit) || null,
      targetUnitPrice: nullableNumber(lineMeta.targetUnitPrice ?? lineMeta.referencePrice ?? lineMeta.targetPrice),
      requiredDate: isoDate(lineMeta.requiredDate ?? lineMeta.requiredByDate),
      deliveryLocation: text(lineMeta.deliveryLocation ?? lineMeta.warehouseId ?? lineMeta.warehouseReference) || null,
    }
  })

  const quotationDetails = asArray(quotations).map((quotation) => {
    const revisions = asArray(quotation.revisions)
      .map((revision) => {
        const revisionMeta = metadata(revision)
        return {
          id: revision.id,
          revisionNumber: numberFrom(revision.revisionNumber, 0),
          status: canonicalStatus('supplierQuotationRevision', revision.status),
          statusRaw: text(revision.status) || null,
          currency: text(revision.currency, text(record.currency)),
          quotedAmount: exactRfqDecimalString(revision.quotedAmount),
          submittedAt: isoDateTime(revision.submittedAt),
          deliveryDate: isoDate(revision.deliveryDate ?? revisionMeta.deliveryDate ?? revisionMeta.promisedDate),
          paymentTerms: text(revision.paymentTerms ?? revisionMeta.paymentTerms) || null,
          validity: isoDate(revision.validUntil) || text(revisionMeta.validity ?? revisionMeta.validUntil) || null,
          source: text(revision.source),
          createdByActorId: text(revision.createdByActorId) || null,
          createdAt: isoDateTime(revision.createdAt),
          lines: asArray(revision.lines).map((line) => ({
            id: line.id,
            rfqLineId: text(line.rfqLineId) || null,
            sourceQuotationLineId: text(line.sourceQuotationLineId) || null,
            itemId: text(line.itemId) || null,
            sku: text(line.skuSnapshot) || null,
            itemName: text(line.itemNameSnapshot) || null,
            quantity: exactRfqDecimalString(line.quantity),
            unit: text(line.unit) || null,
            unitPrice: exactRfqDecimalString(line.unitPrice),
            amount: exactRfqDecimalString(line.amount),
            deliveryDate: isoDate(line.deliveryDate),
          })),
          isLatest: false,
        }
      })
      .sort((left, right) => right.revisionNumber - left.revisionNumber
        || right.createdAt.localeCompare(left.createdAt)
        || right.id.localeCompare(left.id))
    const latestRevision = revisions[0] || null
    if (latestRevision) latestRevision.isLatest = true
    return {
      id: quotation.id,
      supplierId: text(quotation.supplierId) || null,
      supplierName: text(quotation.supplierName) || null,
      authorityState: latestRevision ? 'revision_authoritative' : 'revision_missing',
      status: latestRevision?.status ?? null,
      statusRaw: latestRevision?.statusRaw ?? null,
      quotedAmount: latestRevision?.quotedAmount ?? null,
      currency: latestRevision?.currency ?? null,
      submittedAt: latestRevision?.submittedAt ?? '',
      deliveryDate: latestRevision?.deliveryDate ?? '',
      paymentTerms: latestRevision?.paymentTerms ?? null,
      validity: latestRevision?.validity ?? null,
      revisionNumber: latestRevision?.revisionNumber ?? null,
      isLatest: latestRevision ? true : null,
      lines: latestRevision?.lines ?? [],
      latestRevision,
      revisions,
      historicalRevisions: revisions.slice(1),
    }
  })

  const participantsById = new Map()
  const quotationOnlySupplierIds = new Set()
  const quotationSupplierIds = new Set(quotationDetails.map((quotation) => quotation.supplierId).filter(Boolean))
  for (const participation of asArray(participations)) {
    const supplierId = text(participation.supplierId)
    if (!supplierId) continue
    const status = canonicalStatus('rfqSupplierParticipation', participation.status)
    const hasQuotation = quotationSupplierIds.has(supplierId)
    const responseState = status === 'declined'
      ? 'declined'
      : status === 'withdrawn'
        ? 'withdrawn'
        : status === 'response_recorded' || hasQuotation
          ? 'response_recorded'
          : 'no_response'
    participantsById.set(supplierId, {
      participationId: participation.id,
      supplierId,
      supplierName: text(participation.supplier?.name) || null,
      status,
      statusRaw: text(participation.status) || null,
      participationState: status || 'unknown',
      responseState,
      invitedAt: isoDateTime(participation.invitedAt),
      respondedAt: isoDateTime(participation.respondedAt),
      withdrawnAt: isoDateTime(participation.withdrawnAt),
      declineReason: status === 'declined' ? text(metadata(participation).declineReason) || null : null,
      authoritySource: 'participation',
      quotationIds: quotationDetails.filter((quotation) => quotation.supplierId === supplierId).map((quotation) => quotation.id),
    })
  }
  for (const quotation of quotationDetails) {
    if (!quotation.supplierId || participantsById.has(quotation.supplierId)) continue
    quotationOnlySupplierIds.add(quotation.supplierId)
    participantsById.set(quotation.supplierId, {
      participationId: null,
      supplierId: quotation.supplierId,
      supplierName: quotation.supplierName,
      status: null,
      statusRaw: null,
      participationState: 'quotation_recorded',
      responseState: 'response_recorded',
      invitedAt: '',
      respondedAt: quotation.submittedAt,
      withdrawnAt: '',
      authoritySource: 'quotation',
      quotationIds: [quotation.id],
    })
  }
  const knownParticipants = [...participantsById.values()]
  const invitedInternalCount = asArray(participations).filter((participation) => {
    const status = canonicalStatus('rfqSupplierParticipation', participation.status)
    return Boolean(isoDateTime(participation.invitedAt)) || status === 'invited_internal'
  }).length
  const responseRecordedCount = knownParticipants.filter((participant) => participant.responseState === 'response_recorded').length
  const noResponseCount = knownParticipants.filter((participant) => participant.responseState === 'no_response').length

  const relatedEvidence = [
    { type: 'rfq', id: record.id, number: procurementDocumentNumber(record), label: text(record.title, procurementDocumentNumber(record)), relation: 'canonical_record' },
    ...(record.sourceRequestId ? [{ type: 'pr', id: record.sourceRequestId, label: record.sourceRequestId, relation: 'source_request' }] : []),
    ...(record.linkedPoId ? [{ type: 'po', id: record.linkedPoId, label: record.linkedPoId, relation: 'linked_po' }] : []),
    ...quotationDetails.map((quotation) => ({ type: 'supplier_quotation', id: quotation.id, label: quotation.id, relation: 'quotation' })),
  ]

  const limitations = [
    'RFQ Supplier Participation 仅表达内部采购参与事实；invited_internal 不证明邮件送达、Supplier Portal 身份或外部登录。',
    '报价 latest authority 仅由最大 revisionNumber 决定；模型不维护 isLatest 标志或 current revision 指针。',
    'Supplier Response 与 Append Revision HTTP 写入仅可通过内部授权命令内核；当前 RFQ 页面仍保持只读。',
  ]
  if (recordMeta.requesterId || recordMeta.owner) limitations.push('当前读取 contract 没有 RFQ owner/requester 的独立权限字段。')
  if (!canonicalStatus('rfq', record.status)) limitations.push('RFQ 状态不是当前状态目录的 canonical 值，已按不可用状态返回。')
  if (quotationOnlySupplierIds.size > 0) limitations.push('存在报价但缺少 RFQ Supplier Participation 的兼容记录；参与事实仍需后续内部命令补齐。')
  if (quotationDetails.some((quotation) => quotation.authorityState === 'revision_missing')) limitations.push('存在没有 Revision 的兼容报价聚合；其旧表头商业字段不是当前报价权威，已按不可用返回。')

  return {
    ...base,
    status: canonicalStatus('rfq', record.status),
    statusRaw: text(record.status) || null,
    description: text(recordMeta.description) || null,
    linkedPurchaseOrderIds: linkedOrderIds(recordMeta.purchaseOrderIds, record.linkedPoId),
    lines,
    suppliers: {
      participantCount: knownParticipants.length,
      responseRecordedCount,
      noResponseCount,
      invitedInternalCount,
      knownParticipants,
      participationAuthority: 'authoritative',
      invitationDeliveryAuthority: 'unavailable',
      externalSupplierIdentityAuthority: 'unavailable',
    },
    quotations: quotationDetails,
    relatedEvidence,
    revisionAuthority: {
      available: true,
      immutable: true,
      latestRule: 'maximum_revision_number',
    },
    limitations,
  }
}

export function mapPurchaseOrder(stored = {}, { timeZone } = {}) {
  // A line a later change took off the order is not on it any more.
  const record = { ...stored, lines: linesOnPurchaseOrder(stored.lines) }
  const line = firstLine(record)
  const meta = metadata(record)
  const ordered = lineQuantity(record.lines, 'orderedQuantity', numberFrom(meta.orderedQuantity, 0))
  const received = lineQuantity(record.lines, 'receivedQuantity', numberFrom(meta.receivedQuantity, 0))
  const number = procurementDocumentNumber(record)
  return {
    id: record.id,
    po: record.id,
    number,
    orderNumber: number,
    version: numberFrom(record.version, 0),
    approvalAuthorIds: approvalAuthorIds('purchase_order', record),
    supplier: text(record.supplierName || meta.supplier),
    supplierId: text(record.supplierId),
    eta: isoDate(record.expectedDate),
    // The day it is due by the rule Today and the reports use: the earliest
    // promised day of a line still to receive (design audit V-B-02). The
    // header's expected date can sit on a line received long ago.
    dueDay: purchaseOrderDueDay(record) || null,
    expectedDeliveryDate: isoDate(record.expectedDate),
    owner: text(record.owner),
    amount: numberFrom(record.amount, lineQuantity(record.lines, 'amount', 0)),
    subtotal: numberFrom(meta.subtotal, numberFrom(record.amount, lineQuantity(record.lines, 'amount', 0))),
    taxAmount: numberFrom(meta.taxAmount, 0),
    totalAmount: numberFrom(meta.totalAmount, numberFrom(record.amount, lineQuantity(record.lines, 'amount', 0))),
    currency: text(record.currency),
    items: ordered,
    received,
    totalOrderedQty: ordered,
    totalReceivedQty: received,
    status: text(record.status, 'draft'),
    transmissionStatus: text(meta.transmissionStatus, record.status === 'draft' ? 'not_sent' : 'sent'),
    // Changes after approval (purchase-order-revision.mjs): the number of the
    // version in force (0: never changed), whether the supplier was sent it,
    // and who asked for a change that is waiting for approval.
    revisionNumber: numberFrom(meta.revisionNumber, 0),
    revisionSent: meta.revisionNumber ? meta.revisionSent === true : null,
    pendingChange: meta.pendingRevision ? { requestedAt: text(meta.pendingRevision.requestedAt) || null } : null,
    changeAuthorIds: meta.pendingRevision ? [text(meta.pendingRevision.requestedById)] : [],
    // The instant the PO was issued to the supplier; null when it was not
    // recorded. Pages show it as a workspace day.
    issuedAt: record.issuedAt ? isoDateTime(record.issuedAt) : null,
    // "approved" when the PO was received without being issued in FlowChain.
    receivingBaseStatus: text(record.receivingBaseStatus) || null,
    priority: text(record.priority),
    sourceRequest: text(record.sourceRequestId),
    // A combined order: every request whose lines it carries, by number
    // order; empty for an order made from one request.
    sourceRequestIds: meta.procurementPath === 'combined' ? asArray(meta.sourceRequestIds).map((id) => text(id)).filter(Boolean) : [],
    sourceRequestNumbers: meta.procurementPath === 'combined' ? asArray(meta.sourceRequestNumbers).map((number) => text(number)) : [],
    sourceRfq: text(record.sourceRfqId),
    sourceSku: text(line.sku || meta.sku),
    sourceName: text(line.itemName || meta.itemName),
    itemId: text(line.itemId || meta.itemId),
    lineCount: asArray(record.lines).length,
    warehouseId: text(meta.targetWarehouseId || meta.warehouseId),
    targetWarehouseId: text(meta.targetWarehouseId || meta.warehouseId),
    lines: asArray(record.lines).map((entry) => ({
      ...metadata(entry),
      poLineId: entry.id,
      id: entry.id,
      poId: record.id,
      itemId: text(entry.itemId),
      sku: text(entry.sku),
      itemName: text(entry.itemName),
      itemNameSnapshot: text(entry.itemName),
      specification: text(metadata(entry).specification),
      quantityOrdered: numberFrom(entry.orderedQuantity, 0),
      orderedQuantity: numberFrom(entry.orderedQuantity, 0),
      quantityReceived: numberFrom(entry.receivedQuantity, 0),
      receivedQuantity: numberFrom(entry.receivedQuantity, 0),
      unit: text(entry.unit),
      unitPrice: numberFrom(entry.unitPrice, 0),
      lineAmount: numberFrom(entry.amount, 0),
      amount: numberFrom(entry.amount, 0),
      currency: text(record.currency),
      warehouseId: text(metadata(entry).targetWarehouseId || metadata(entry).warehouseId),
      targetWarehouseId: text(metadata(entry).targetWarehouseId || metadata(entry).warehouseId),
      requiredDate: isoDate(metadata(entry).requestedDate || metadata(entry).requiredDate),
      requestedDate: isoDate(metadata(entry).requestedDate || metadata(entry).requiredDate),
      promisedDate: isoDate(metadata(entry).promisedDate || record.expectedDate),
      // Null when the original promise was not recorded (lines issued before it was kept).
      originalPromisedDate: entry.originalPromisedDate ? isoDate(entry.originalPromisedDate) : null,
      status: metadata(entry).closedAt ? 'closed' : numberFrom(entry.receivedQuantity, 0) >= numberFrom(entry.orderedQuantity, 0) ? 'received' : 'open',
    })),
    created: instantCalendarDay(record.createdAt, timeZone),
    // Only on an imported order: the day it was placed in the other system,
    // and its number there.
    orderDate: record.orderDate ? isoDate(record.orderDate) : null,
    source: text(record.source) || null,
    importedNumber: text(record.importedNumber) || null,
    createdAt: instantCalendarDay(record.createdAt, timeZone),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

function mapReceivingDocument(record = {}, { timeZone } = {}) {
  const meta = metadata(record)
  return {
    grn: record.id,
    documentNumber: text(record.documentNumber),
    po: text(record.poId),
    supplier: text(record.supplierName || meta.supplier),
    supplierId: text(record.supplierId),
    status: text(record.status, 'receiving'),
    workflowStatus: text(record.workflowStatus),
    postingStatus: text(record.postingStatus),
    arrived: instantCalendarDay(record.arrivedAt || record.createdAt, timeZone),
    receiver: text(record.receiver),
    warehouse: text(record.warehouseId || meta.warehouse),
    items: lineQuantity(record.lines, 'acceptedQty', 0) + lineQuantity(record.lines, 'rejectedQty', 0),
    passed: lineQuantity(record.lines, 'acceptedQty', 0),
    failed: lineQuantity(record.lines, 'rejectedQty', 0),
    currency: text(record.currency),
    lines: asArray(record.lines).map((entry) => ({
      ...metadata(entry),
      grnLineId: entry.id,
      id: entry.id,
      poLineId: text(entry.purchaseOrderLineId),
      poId: text(record.poId),
      sku: text(entry.sku),
      itemName: text(entry.itemName),
      receivedQty: numberFrom(entry.acceptedQty, 0) + numberFrom(entry.rejectedQty, 0),
      acceptedQty: numberFrom(entry.acceptedQty, 0),
      rejectedQty: numberFrom(entry.rejectedQty, 0),
      unit: text(entry.unit),
      lotNumber: text(entry.lotNumber),
      warehouseId: text(entry.warehouseId || record.warehouseId),
      location: text(entry.location),
      status: numberFrom(entry.rejectedQty, 0) > 0 ? 'exception' : 'received',
    })),
    postedAt: instantCalendarDay(record.postedAt, timeZone),
    postedBy: text(record.postedById),
    inventoryApplied: text(record.postingStatus) === 'posted' && meta.historical !== true,
    ...(meta.historical === true ? { importedHistory: true } : {}),
    createdAt: instantCalendarDay(record.createdAt, timeZone),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

function mapSupplierInvoice(record = {}, { timeZone } = {}) {
  const meta = metadata(record)
  const varianceAmount = numberFrom(record.varianceAmount, 0)
  // A stored variance type is returned as stored. Without one, return a stable
  // code (see INVOICE_VARIANCE_TYPES) that the client labels in either language.
  const varianceType = text(meta.varianceType, varianceAmount ? 'amount_variance' : 'none')
  const rawMatchStatus = text(record.matchStatus)
  const matchStatus = rawMatchStatus === 'variance'
    ? '差异待处理'
    : rawMatchStatus === 'matched'
      ? '自动匹配'
      : rawMatchStatus || (varianceAmount ? '差异待处理' : '未匹配')
  const rawStatus = text(record.status, 'draft')
  return {
    id: record.id,
    invoiceNumber: record.id,
    // The supplier's own invoice number as recorded (INV-UI7-B002), which
    // pages show; invoiceNumber above is the id the read model keys on.
    supplierInvoiceNumber: text(record.invoiceNumber),
    approvalAuthorIds: approvalAuthorIds('supplier_invoice', record),
    supplier: text(record.supplierName || meta.supplier),
    supplierId: text(record.supplierId),
    relatedPo: text(record.relatedPoId),
    relatedGrn: text(record.relatedGrnId),
    invoiceDate: isoDate(record.invoiceDate),
    dueDate: isoDate(record.dueDate),
    amount: numberFrom(record.amount, lineQuantity(record.lines, 'amount', 0)),
    subtotal: numberFrom(record.subtotalAmount, numberFrom(record.amount, lineQuantity(record.lines, 'amount', 0))),
    tax: numberFrom(record.enteredTaxAmount, 0),
    total: numberFrom(record.totalAmount, numberFrom(record.amount, lineQuantity(record.lines, 'amount', 0))),
    currency: text(record.currency),
    status: varianceAmount ? '存在差异' : rawStatus,
    matchStatus,
    varianceType,
    varianceAmount,
    receivedDate: instantCalendarDay(record.createdAt, timeZone),
    paymentTerms: text(meta.paymentTerms),
    owner: text(meta.owner),
    apOwner: text(meta.apOwner),
    source: text(meta.source, 'manual-entry'),
    postedToAp: Boolean(record.approvedAt),
    paid: Boolean(meta.paid),
    lines: asArray(record.lines).map((entry) => {
      const lineMeta = metadata(entry)
      const quantity = numberFrom(entry.quantity, 0)
      const unitPrice = numberFrom(entry.unitPrice, 0)
      const lineSubtotal = numberFrom(entry.lineAmount, numberFrom(entry.amount, quantity * unitPrice))
      const taxAmount = numberFrom(entry.enteredTaxAmount, 0)
      // The difference recorded on the line itself, or null: the invoice's whole
      // difference is not each line's (src/domain/invoices/lineVariance.ts).
      const lineVarianceAmount = numberFrom(lineMeta.varianceAmount, null)
      return {
        ...lineMeta,
        lineId: entry.id,
        sku: text(entry.sku),
        name: text(entry.itemName),
        description: text(entry.itemName),
        poLine: text(entry.purchaseOrderLineId),
        grnLine: text(entry.receivingLineId),
        quantity,
        unit: text(entry.unit),
        unitPrice,
        taxRate: numberFrom(lineMeta.taxRate, 0),
        taxAmount,
        lineSubtotal,
        lineTotal: lineSubtotal + taxAmount,
        varianceType: text(lineMeta.varianceType, lineVarianceAmount ? varianceType : 'none'),
        varianceAmount: lineVarianceAmount,
      }
    }),
    createdAt: instantCalendarDay(record.createdAt, timeZone),
    updatedAt: instantCalendarDay(record.updatedAt, timeZone),
  }
}

function mapDocumentLink(record = {}) {
  return {
    sourceType: normalizeProcurementDocumentType(record.sourceType),
    sourceId: text(record.sourceId),
    targetType: normalizeProcurementDocumentType(record.targetType),
    targetId: text(record.targetId),
    relationship: text(record.relationship),
    relation: text(record.relationship),
    label: text(metadata(record).label, `${text(record.sourceId)} -> ${text(record.targetId)}`),
    status: text(record.status),
  }
}

function mapFollowup(record = {}) {
  return {
    type: text(record.type),
    id: text(record.id),
    severity: text(record.severity, 'medium'),
    owner: text(record.owner),
    title: text(record.title),
    message: text(record.message),
    summary: text(record.message || record.title),
    status: text(record.status, 'open'),
    dueDate: isoDate(record.dueDate),
    supplierName: text(record.supplierName),
    supplierId: text(record.supplierId),
    documentType: normalizeProcurementDocumentType(record.documentType),
    documentId: text(record.documentId),
  }
}

async function readPurchaseRequestDocument(client, { id, tenantId, timeZone }) {
  const record = await findNumberedDocument(client.purchaseRequest, tenantId, id, { lines: true })
  if (!record) return null
  return buildProcurementPurchaseRequests({ purchaseRequests: [mapPurchaseRequest(record, { timeZone })] })[0] || null
}

async function readRfqDocument(client, { id, tenantId, timeZone }) {
  const record = await findNumberedDocument(client.rfq, tenantId, id, { lines: true })
  if (!record) return null
  const quotations = await client.supplierQuotation.findMany({
    where: { tenantId, rfqId: record.id },
    include: {
      lines: true,
      revisions: {
        include: { lines: true },
        orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  const participations = await client.rfqSupplierParticipation.findMany({
    where: { tenantId, rfqId: record.id },
    include: { supplier: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  return mapRfqDetail(record, quotations, participations, { timeZone })
}

async function readPurchaseOrderDocument(client, { id, tenantId, timeZone }) {
  const record = await findNumberedDocument(client.purchaseOrder, tenantId, id, ORDER_LINES)
  if (!record) return null
  const receivingDocuments = await client.receivingDocument.findMany({
    where: { tenantId, poId: record.id },
    select: { id: true, poId: true },
  })
  return buildProcurementPurchaseOrders({
    purchaseOrders: [mapPurchaseOrder(record, { timeZone })],
    receivingDocs: receivingDocuments.map((row) => ({ grn: row.id, po: row.poId })),
  })[0] || null
}

async function readReceivingDocument(client, { id, tenantId, timeZone }) {
  const record = await client.receivingDocument.findFirst({
    where: documentWhere(tenantId, id),
    include: { lines: true },
  })
  if (!record) return null
  const supplierInvoices = await client.supplierInvoice.findMany({
    where: { tenantId, relatedGrnId: record.id },
    select: { id: true, relatedGrnId: true },
  })
  return buildProcurementReceivingDocs({
    receivingDocs: [mapReceivingDocument(record, { timeZone })],
    supplierInvoices: supplierInvoices.map((row) => ({ invoiceNumber: row.id, relatedGrn: row.relatedGrnId })),
  })[0] || null
}

// A supplier invoice with what decides how its match reads (settledMatchStatus
// in procurement-read-model.mjs): its own workflow status and how its match
// exceptions were decided, as counts.
const INVOICE_DOCUMENT_INCLUDE = Object.freeze({ lines: true, matchExceptions: { select: { status: true } } })
function mapInvoiceWithDecisions(record = {}, options = {}) {
  return { ...mapSupplierInvoice(record, options), workflowStatus: text(record.status), matchExceptions: matchExceptionCounts(record) }
}

async function readSupplierInvoiceDocument(client, { id, tenantId, timeZone }) {
  const record = await client.supplierInvoice.findFirst({
    where: documentWhere(tenantId, id),
    include: INVOICE_DOCUMENT_INCLUDE,
  })
  if (!record) return null
  return buildProcurementSupplierInvoices({ supplierInvoices: [mapInvoiceWithDecisions(record, { timeZone })] })[0] || null
}

async function readThreeWayMatchDocument(client, { id, tenantId, timeZone }) {
  const matchId = id.match(/^MATCH-(.+)$/i)
  if (!matchId?.[1]) return null
  const invoice = await client.supplierInvoice.findFirst({
    where: documentWhere(tenantId, matchId[1]),
    include: INVOICE_DOCUMENT_INCLUDE,
  })
  if (!invoice) return null

  const [purchaseOrder, receivingDocument] = await Promise.all([
    invoice.relatedPoId
      ? client.purchaseOrder.findFirst({
        where: documentWhere(tenantId, invoice.relatedPoId),
        include: { lines: true },
      })
      : null,
    invoice.relatedGrnId
      ? client.receivingDocument.findFirst({
        where: documentWhere(tenantId, invoice.relatedGrnId),
        include: { lines: true },
      })
      : null,
  ])

  // The receipt read here gives the match its GRN number (documentNumber).
  return buildProcurementThreeWayMatches({
    supplierInvoices: [mapInvoiceWithDecisions(invoice, { timeZone })],
    purchaseOrders: purchaseOrder ? [mapPurchaseOrder(purchaseOrder, { timeZone })] : [],
    receivingDocs: receivingDocument ? [mapReceivingDocument(receivingDocument, { timeZone })] : [],
  })[0] || null
}

const directReaders = Object.freeze({
  pr: readPurchaseRequestDocument,
  rfq: readRfqDocument,
  po: readPurchaseOrderDocument,
  grn: readReceivingDocument,
  invoice: readSupplierInvoiceDocument,
  threeWayMatch: readThreeWayMatchDocument,
})

export const DIRECT_PROCUREMENT_DOCUMENT_TYPES = Object.freeze(Object.keys(directReaders))

export async function getDirectProcurementDocument(client, type, id, tenantId) {
  const canonicalType = normalizeProcurementDocumentType(type)
  const reader = directReaders[canonicalType]
  if (!reader) return null
  const requestedId = decodeDocumentId(id)
  if (!requestedId) return null
  return reader(client, { id: requestedId, tenantId, timeZone: await readClientTimezone(client, tenantId) })
}

// only: the collections the caller serves (purchaseRequests, rfqs,
// purchaseOrders, receivingDocs, supplierInvoices, documentLinks,
// procurementFollowups); the others come back empty and are not read. Without
// it every collection is read.
async function loadProcurementSnapshot(client, filters = {}) {
  const where = tenantWhere(filters)
  const take = safeLimit(filters.limit)
  const read = (collection, rows) => (!filters.only || filters.only.includes(collection) ? rows() : [])
  const [
    purchaseRequests,
    rfqs,
    supplierQuotations,
    purchaseOrders,
    receivingDocuments,
    supplierInvoices,
    documentLinks,
    procurementFollowups,
    timeZone,
  ] = await Promise.all([
    read('purchaseRequests', () => client.purchaseRequest.findMany({ where, include: { lines: true }, orderBy: [{ createdAt: 'desc' }], take })),
    read('rfqs', () => client.rfq.findMany({ where, include: { lines: true }, orderBy: [{ createdAt: 'desc' }], take })),
    read('rfqs', () => client.supplierQuotation.findMany({ where, orderBy: [{ createdAt: 'desc' }], take })),
    read('purchaseOrders', () => client.purchaseOrder.findMany({ where, include: ORDER_LINES, orderBy: [{ createdAt: 'desc' }], take })),
    read('receivingDocs', () => client.receivingDocument.findMany({ where, include: { lines: true }, orderBy: [{ createdAt: 'desc' }], take })),
    read('supplierInvoices', () => client.supplierInvoice.findMany({ where, include: INVOICE_DOCUMENT_INCLUDE, orderBy: [{ createdAt: 'desc' }], take })),
    read('documentLinks', () => client.documentLink.findMany({ where, orderBy: [{ createdAt: 'desc' }], take })),
    read('procurementFollowups', () => client.procurementFollowup.findMany({ where, orderBy: [{ createdAt: 'desc' }], take })),
    readClientTimezone(client, where.tenantId),
  ])

  // The requesters' names, so the request list shows a person, not a user id.
  const requesterIds = [...new Set(purchaseRequests.map((record) => text(metadata(record).requesterId || record.requester)).filter(Boolean))]
  const requesters = requesterIds.length && typeof client.user?.findMany === 'function'
    ? new Map((await client.user.findMany({ where: { ...where, id: { in: requesterIds } }, select: { id: true, name: true } })).map((user) => [user.id, text(user.name)]))
    : new Map()
  // References to a request, RFQ or order carry its number (prNumber,
  // rfqNumber, poNumber), whether or not that document was read here.
  // Who was invited to each listed RFQ and who responded (rfqSupplierCounts).
  const rfqParticipations = rfqs.length && typeof client.rfqSupplierParticipation?.findMany === 'function'
    ? await client.rfqSupplierParticipation.findMany({ where: { ...where, rfqId: { in: rfqs.map((rfq) => rfq.id) } }, select: { rfqId: true, supplierId: true, status: true } })
    : []
  const [prNumbers, rfqNumbers, poNumbers, grnNumbers] = await Promise.all([
    numbersFor(client.purchaseRequest, where.tenantId, purchaseRequests, [...rfqs, ...purchaseOrders].map((row) => row.sourceRequestId)),
    numbersFor(client.rfq, where.tenantId, rfqs, [...purchaseRequests.map((row) => row.linkedRfqId), ...purchaseOrders.map((row) => row.sourceRfqId)]),
    numbersFor(client.purchaseOrder, where.tenantId, purchaseOrders, [...[...purchaseRequests, ...rfqs].map((row) => row.linkedPoId), ...receivingDocuments.map((row) => row.poId), ...supplierInvoices.map((row) => row.relatedPoId)]),
    receiptNumbersFor(client, where.tenantId, supplierInvoices, receivingDocuments),
  ])
  return {
    purchaseRequests: purchaseRequests.map((record) => ({ ...withRequesterName(mapPurchaseRequest(record, { timeZone }), requesters), ...withNumber('rfqNumber', rfqNumbers, record.linkedRfqId), ...withNumber('poNumber', poNumbers, record.linkedPoId) })),
    rfqs: rfqs.map((rfq) => ({ ...mapRfq(rfq, supplierQuotations, rfqParticipations, { timeZone }), ...withNumber('prNumber', prNumbers, rfq.sourceRequestId), ...withNumber('poNumber', poNumbers, rfq.linkedPoId) })),
    purchaseOrders: purchaseOrders.map((record) => ({ ...mapPurchaseOrder(record, { timeZone }), ...withNumber('prNumber', prNumbers, record.sourceRequestId), ...withNumber('rfqNumber', rfqNumbers, record.sourceRfqId) })),
    receivingDocs: receivingDocuments.map((record) => ({ ...mapReceivingDocument(record, { timeZone }), ...withNumber('poNumber', poNumbers, record.poId) })),
    // workflowStatus and poLineQuantities: the invoice's own status and the
    // quantity it invoices on each PO line, which the PO list (whose read
    // leaves invoice lines out) uses to tell an approved invoice from an open
    // variance and a partly invoiced order from a fully invoiced one.
    // matchExceptions: how its match exceptions were decided, so a variance
    // already decided reads variance_approved (settledMatchStatus).
    supplierInvoices: supplierInvoices.map((record) => ({ ...mapInvoiceWithDecisions(record, { timeZone }), ...withNumber('poNumber', poNumbers, record.relatedPoId), ...withNumber('grnNumber', grnNumbers, record.relatedGrnId), poLineQuantities: invoicedQuantitiesByPoLine(record) })),
    documentLinks: documentLinks.map(mapDocumentLink).filter((link) => link.sourceType && link.sourceId && link.targetType && link.targetId),
    procurementFollowups: procurementFollowups.map(mapFollowup).filter((item) => item.id && item.documentType && item.documentId),
  }
}

// One purchase order, by its id or the number it shows, with what its detail
// page reads: the receipts and supplier invoices for it (also one that names
// it only on a line), the links and follow-ups that name it, and the numbers
// of its source request and RFQ. The same record shapes as the snapshot, so
// the detail page reads it as it read the snapshot. Null when the workspace
// has no such order; another workspace's order is never found.
const ORDER_DOCUMENTS_LIMIT = 500

// What the PO detail shows of a supplier invoice beyond the shared record, for
// display only: its own workflow status (the shared status reads 存在差异 while
// the invoice has a variance, even once approved), how its match exceptions
// were decided, and what is paid on it. The payment's money is in fields named
// amount and openAmount, so the masking that hides invoice amounts from a role
// without finance.amounts.read hides these too.
const roundMoney = (value) => Math.round(value * 10000) / 10000

// The quantity an invoice bills on each PO line it names, { poLineId: qty }.
function invoicedQuantitiesByPoLine(record = {}) {
  const quantities = {}
  for (const line of asArray(record.lines)) {
    const poLineId = text(line.purchaseOrderLineId)
    if (poLineId) quantities[poLineId] = roundMoney((quantities[poLineId] || 0) + numberFrom(line.quantity, 0))
  }
  return quantities
}

// How an invoice's match exceptions were decided, as counts.
function matchExceptionCounts(record = {}) {
  const exceptions = asArray(record.matchExceptions)
  const decided = (status) => exceptions.filter((entry) => text(entry.status) === status).length
  return { count: exceptions.length, open: decided('open'), approved: decided('approved'), rejected: decided('rejected') }
}

export function purchaseOrderInvoiceProgress(record = {}) {
  const payable = record.payableObligation
  return {
    workflowStatus: text(record.status),
    matchExceptions: matchExceptionCounts(record),
    payment: payable
      ? {
          status: text(payable.status),
          // What is owed after approved supplier credits, and what is still open.
          amount: roundMoney(numberFrom(payable.originalAmount, 0) - numberFrom(payable.approvedCreditAmount, 0)),
          openAmount: roundMoney(numberFrom(payable.outstandingAmount, 0)),
          currency: text(payable.currency),
        }
      : null,
  }
}

async function loadPurchaseOrderWorkbench(client, { tenantId, id } = {}) {
  const scoped = requireTenantId({ tenantId })
  const requestedId = text(id)
  if (!requestedId) return null
  const record = await findNumberedDocument(client.purchaseOrder, scoped, requestedId, ORDER_LINES)
  if (!record) return null
  const lineIds = asArray(record.lines).map((line) => text(line.id)).filter(Boolean)
  const forOrder = (field) => ({
    tenantId: scoped,
    OR: [{ [field]: record.id }, ...(lineIds.length ? [{ lines: { some: { purchaseOrderLineId: { in: lineIds } } } }] : [])],
  })
  const newest = [{ createdAt: 'desc' }]
  const [receivingDocuments, supplierInvoices, documentLinks, procurementFollowups, request, rfq, revisions, timeZone] = await Promise.all([
    client.receivingDocument.findMany({ where: forOrder('poId'), include: { lines: true }, orderBy: newest, take: ORDER_DOCUMENTS_LIMIT }),
    client.supplierInvoice.findMany({
      where: forOrder('relatedPoId'),
      include: {
        lines: true,
        matchExceptions: { select: { status: true } },
        payableObligation: { select: { status: true, originalAmount: true, approvedCreditAmount: true, outstandingAmount: true, currency: true } },
      },
      orderBy: newest,
      take: ORDER_DOCUMENTS_LIMIT,
    }),
    client.documentLink.findMany({ where: { tenantId: scoped, OR: [{ sourceId: record.id }, { targetId: record.id }] }, orderBy: newest, take: ORDER_DOCUMENTS_LIMIT }),
    client.procurementFollowup.findMany({ where: { tenantId: scoped, documentId: record.id }, orderBy: newest, take: ORDER_DOCUMENTS_LIMIT }),
    record.sourceRequestId ? client.purchaseRequest.findFirst({ where: { tenantId: scoped, id: record.sourceRequestId }, select: { id: true, number: true } }) : null,
    record.sourceRfqId ? client.rfq.findFirst({ where: { tenantId: scoped, id: record.sourceRfqId }, select: { id: true, number: true } }) : null,
    // A client without the table (a test's) has no revisions.
    client.purchaseOrderRevision?.findMany({ where: { tenantId: scoped, purchaseOrderId: record.id }, select: { status: true, effectiveAt: true, changes: true } }) ?? [],
    readClientTimezone(client, scoped),
  ])
  const poNumbers = numbersById([record])
  // The order's price when each receipt was posted: a price changed later
  // does not reprice goods already received (purchase-order-revision.mjs).
  const orderLines = new Map(asArray(record.lines).map((line) => [line.id, line]))
  const applied = revisions.filter((revision) => revision.status === 'applied')
  const withOrderPrices = (doc, mapped) => ({ ...mapped, lines: mapped.lines.map((line) => {
    const orderLine = orderLines.get(line.poLineId)
    return orderLine ? { ...line, orderUnitPrice: numberFrom(priceInForceAt(orderLine, applied, doc.postedAt), null) } : line
  }) })
  // The receipts loaded here are the order's own; an invoice naming another keeps its id.
  const grnNumbers = new Map(receivingDocuments.filter((doc) => text(doc.documentNumber)).map((doc) => [doc.id, text(doc.documentNumber)]))
  const isThisOrder = (type, documentId) => type === 'po' && documentId === record.id
  return {
    purchaseOrders: [{ ...mapPurchaseOrder(record, { timeZone }), revisionCount: revisions.length, ...withNumber('prNumber', numbersById(request ? [request] : []), record.sourceRequestId), ...withNumber('rfqNumber', numbersById(rfq ? [rfq] : []), record.sourceRfqId) }],
    receivingDocs: receivingDocuments.map((doc) => ({ ...withOrderPrices(doc, mapReceivingDocument(doc, { timeZone })), ...withNumber('poNumber', poNumbers, doc.poId) })),
    supplierInvoices: supplierInvoices.map((invoice) => ({ ...mapSupplierInvoice(invoice, { timeZone }), ...withNumber('poNumber', poNumbers, invoice.relatedPoId), ...withNumber('grnNumber', grnNumbers, invoice.relatedGrnId), ...purchaseOrderInvoiceProgress(invoice) })),
    documentLinks: documentLinks.map(mapDocumentLink)
      .filter((link) => link.sourceType && link.sourceId && link.targetType && link.targetId)
      .filter((link) => isThisOrder(link.sourceType, link.sourceId) || isThisOrder(link.targetType, link.targetId)),
    procurementFollowups: procurementFollowups.map(mapFollowup).filter((item) => item.id && isThisOrder(item.documentType, item.documentId)),
  }
}

// The number each named purchase order, purchase request and RFQ of the
// workspace shows, by id: { purchase_order: { id: number }, purchase_request:
// {...}, rfq: {...} }. An id the workspace does not have is left out. The
// caller decides which types the reader may see.
export const DOCUMENT_NUMBER_LOOKUP_LIMIT = 200
const NUMBER_LOOKUP_MODELS = Object.freeze({ purchase_order: 'purchaseOrder', purchase_request: 'purchaseRequest', rfq: 'rfq' })
export async function readProcurementDocumentNumbers(client, { tenantId, ids = {} } = {}) {
  const scoped = requireTenantId({ tenantId })
  const numbers = {}
  for (const [type, model] of Object.entries(NUMBER_LOOKUP_MODELS)) {
    const wanted = [...new Set(asArray(ids[type]).map((id) => text(id)).filter(Boolean))].slice(0, DOCUMENT_NUMBER_LOOKUP_LIMIT)
    const rows = wanted.length
      ? await client[model].findMany({ where: { tenantId: scoped, id: { in: wanted } }, select: { id: true, number: true, ...(type === 'purchase_order' ? { metadata: true } : {}) } })
      : []
    numbers[type] = Object.fromEntries(rows.map((row) => [row.id, procurementDocumentNumber(row)]))
  }
  return numbers
}

export function createDbProcurementReadRepository({ env = process.env, prisma } = {}) {
  return {
    mode: 'database',
    adapter: 'db-procurement-read-v1',
    snapshot: async (filters = {}) => {
      const client = await resolvePrisma({ env, prisma })
      return loadProcurementSnapshot(client, filters)
    },
    // One purchase order and its receipts, invoices, links and follow-ups,
    // in the snapshot's shape; null when the workspace has no such order.
    purchaseOrderWorkbench: async ({ tenantId, id } = {}) => loadPurchaseOrderWorkbench(await resolvePrisma({ env, prisma }), { tenantId, id }),
    // With `access` (procurement-read-access.mjs), documents the actor may
    // not read are left out and hidden amounts are masked before any search
    // filter runs, so a search can never match a hidden value.
    listDocuments: async (filters = {}, { access = null } = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const snapshot = await loadProcurementSnapshot(client, filters)
      if (!access) return filterProcurementRows(buildProcurementDocuments(snapshot), filters)
      return filterProcurementRows(maskProcurementDocuments(buildProcurementDocuments(readableProcurementSnapshot(snapshot, access)), access), filters)
    },
    getDocument: async (type, id, options = {}) => {
      const client = await resolvePrisma({ env, prisma })
      return getDirectProcurementDocument(client, type, id, tenantWhere(options).tenantId)
    },
    listLinks: async (filters = {}, { access = null } = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const loaded = await loadProcurementSnapshot(client, filters)
      const snapshot = access ? readableProcurementSnapshot(loaded, access) : loaded
      const rows = [...buildProcurementDocumentLinks(snapshot), ...snapshot.documentLinks]
      return filterProcurementRows(access ? readableProcurementRows(rows, access) : rows, filters)
    },
    listFollowups: async (filters = {}, { access = null, timeZone } = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const loaded = await loadProcurementSnapshot(client, filters)
      const snapshot = access ? readableProcurementSnapshot(loaded, access) : loaded
      const rows = [...buildProcurementFollowups(snapshot, { timeZone }), ...snapshot.procurementFollowups]
      return filterProcurementRows(access ? readableProcurementRows(rows, access) : rows, filters)
    },
    // Counts come from what the actor may read; the open amount is hidden
    // when any amount behind it is.
    getSummary: async (filters = {}, { access = null, timeZone } = {}) => {
      const client = await resolvePrisma({ env, prisma })
      const loaded = await loadProcurementSnapshot(client, filters)
      const snapshot = access ? readableProcurementSnapshot(loaded, access) : loaded
      const built = buildProcurementSummary(snapshot, { timeZone })
      const explicitFollowups = snapshot.procurementFollowups.length
      const summary = explicitFollowups ? { ...built, followupCount: built.followupCount + explicitFollowups } : built
      return access ? maskProcurementSummary(summary, access) : summary
    },
    documentNumbers: async ({ tenantId, ids } = {}) => readProcurementDocumentNumbers(await resolvePrisma({ env, prisma }), { tenantId, ids }),
    normalizeDocumentType: (type) => normalizeProcurementDocumentType(type),
    isDocumentType: (type) => isProcurementDocumentType(type),
  }
}
