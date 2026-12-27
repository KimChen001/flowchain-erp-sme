import test from 'node:test'
import assert from 'node:assert/strict'
import { DATABASE_CONFIG_ERROR } from '../persistence/persistence-config.mjs'
import {
  DIRECT_PROCUREMENT_DOCUMENT_TYPES,
  createDbProcurementReadRepository,
} from '../repositories/db-procurement-read-repository.mjs'

const env = {
  FLOWCHAIN_PERSISTENCE_MODE: 'database',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/flowchain',
}

const tenantId = 'tenant-a'

function selectFields(record, select = {}) {
  if (!select || !Object.keys(select).length) return record
  return Object.fromEntries(Object.entries(select).filter(([, enabled]) => enabled).map(([key]) => [key, record[key]]))
}

function matchesWhere(record, where = {}) {
  return Object.entries(where).every(([key, expected]) => {
    if (key === 'OR') return expected.some((branch) => matchesWhere(record, branch))
    const actual = record[key]
    if (expected && typeof expected === 'object' && Array.isArray(expected.in)) return expected.in.includes(actual)
    if (expected && typeof expected === 'object' && 'equals' in expected) {
      return expected.mode === 'insensitive'
        ? String(actual ?? '').toLowerCase() === String(expected.equals ?? '').toLowerCase()
        : actual === expected.equals
    }
    return actual === expected
  })
}

function createModel(name, records = []) {
  const calls = []
  return {
    calls,
    findFirst: async (query = {}) => {
      calls.push({ method: 'findFirst', query })
      return records.find((record) => matchesWhere(record, query.where)) || null
    },
    findMany: async (query = {}) => {
      calls.push({ method: 'findMany', query })
      if (!query.where) throw new Error(`unexpected broad procurement query: ${name}.findMany`)
      return records.filter((record) => matchesWhere(record, query.where)).map((record) => selectFields(record, query.select))
    },
  }
}

function createRecords() {
  return {
    purchaseRequests: [{
      id: 'PR-DB-1',
      tenantId,
      status: 'approved',
      requester: 'Buyer A',
      buyer: 'Buyer B',
      supplierId: 'SUP-1',
      supplierName: 'ABC Components',
      priority: 'high',
      requiredDate: new Date('2026-07-05T00:00:00.000Z'),
      amount: 1200,
      currency: 'CNY',
      reason: 'Low stock',
      source: 'mrp',
      linkedRfqId: 'RFQ-DB-1',
      linkedPoId: 'PO-DB-1',
      createdAt: new Date('2026-06-01T00:00:00.000Z'),
      updatedAt: new Date('2026-06-02T00:00:00.000Z'),
      metadata: {},
      lines: [{ id: 'PRL-DB-1', sku: 'A100', itemId: 'ITEM-A100', itemName: 'Motor A100', quantity: 10, unit: 'pcs', unitPrice: 120, amount: 1200 }],
    }],
    rfqs: [{
      id: 'RFQ-DB-1',
      tenantId,
      title: 'A100 RFQ',
      category: 'Motors',
      status: 'active',
      supplierCount: 3,
      respondedSupplierCount: 1,
      dueDate: new Date('2026-06-20T00:00:00.000Z'),
      bestPrice: 118,
      awardedSupplier: 'ABC Components',
      supplierId: 'SUP-1',
      sourceRequestId: 'PR-DB-1',
      linkedPoId: 'PO-DB-1',
      currency: 'CNY',
      createdAt: new Date('2026-06-03T00:00:00.000Z'),
      updatedAt: new Date('2026-06-04T00:00:00.000Z'),
      metadata: {},
      lines: [{ id: 'RFQL-DB-1', sku: 'A100', itemId: 'ITEM-A100', itemName: 'Motor A100', quantity: 10, unit: 'pcs' }],
    }],
    supplierQuotations: [{
      id: 'SQ-DB-1', tenantId, rfqId: 'RFQ-DB-1', supplierId: 'SUP-1', supplierName: 'ABC Components', status: 'received', quotedAmount: 1180, currency: 'CNY', submittedAt: new Date('2026-06-10T10:00:00.000Z'), metadata: {},
      lines: [{ id: 'SQL-DB-1', sku: 'A100', itemName: 'Motor A100', quantity: 10, unit: 'pcs', unitPrice: 118, amount: 1180 }],
      revisions: [
        { id: 'SQR-DB-1', revisionNumber: 1, status: 'received', quotedAmount: 1200, currency: 'CNY', submittedAt: new Date('2026-06-09T10:00:00.000Z'), source: 'legacy_backfill', createdAt: new Date('2026-06-09T10:00:00.000Z'), metadata: { deliveryDate: '2026-07-02', paymentTerms: 'NET15' }, lines: [{ id: 'SQRL-DB-1', sourceQuotationLineId: 'SQL-DB-1', skuSnapshot: 'A100', itemNameSnapshot: 'Motor A100', quantity: 10, unit: 'pcs', unitPrice: 120, amount: 1200 }] },
        { id: 'SQR-DB-2', revisionNumber: 2, status: 'submitted', quotedAmount: 1180, currency: 'CNY', submittedAt: new Date('2026-06-10T10:00:00.000Z'), deliveryDate: new Date('2026-06-30T00:00:00.000Z'), paymentTerms: 'NET30', source: 'internal_recording', createdAt: new Date('2026-06-10T10:00:00.000Z'), metadata: {}, lines: [{ id: 'SQRL-DB-2', rfqLineId: 'RFQL-DB-1', sourceQuotationLineId: 'SQL-DB-1', skuSnapshot: 'A100', itemNameSnapshot: 'Motor A100', quantity: 10, unit: 'pcs', unitPrice: 118, amount: 1180 }] },
      ],
    }],
    rfqSupplierParticipations: [
      { id: 'RFQSP-DB-1', tenantId, rfqId: 'RFQ-DB-1', supplierId: 'SUP-1', status: 'response_recorded', respondedAt: new Date('2026-06-10T10:00:00.000Z'), createdAt: new Date('2026-06-03T00:00:00.000Z'), supplier: { id: 'SUP-1', name: 'ABC Components' } },
      { id: 'RFQSP-DB-2', tenantId, rfqId: 'RFQ-DB-1', supplierId: 'SUP-2', status: 'invited_internal', invitedAt: new Date('2026-06-04T00:00:00.000Z'), createdAt: new Date('2026-06-04T00:00:00.000Z'), supplier: { id: 'SUP-2', name: 'No Response Components' } },
      { id: 'RFQSP-DB-3', tenantId, rfqId: 'RFQ-DB-1', supplierId: 'SUP-3', status: 'declined', invitedAt: new Date('2026-06-04T00:00:00.000Z'), createdAt: new Date('2026-06-04T00:00:00.000Z'), supplier: { id: 'SUP-3', name: 'Declined Components' } },
    ],
    purchaseOrders: [{
      id: 'PO-DB-1',
      tenantId,
      status: 'issued',
      supplierId: 'SUP-1',
      supplierName: 'ABC Components',
      sourceRequestId: 'PR-DB-1',
      sourceRfqId: 'RFQ-DB-1',
      expectedDate: new Date('2026-06-25T00:00:00.000Z'),
      amount: 1200,
      currency: 'CNY',
      owner: 'Buyer B',
      priority: 'high',
      createdAt: new Date('2026-06-05T00:00:00.000Z'),
      updatedAt: new Date('2026-06-06T00:00:00.000Z'),
      metadata: {},
      lines: [{ id: 'POL-DB-1', sku: 'A100', itemId: 'ITEM-A100', itemName: 'Motor A100', orderedQuantity: 10, receivedQuantity: 4, unit: 'pcs', amount: 1200 }],
    }],
    receivingDocuments: [{
      id: 'GRN-DB-1',
      tenantId,
      poId: 'PO-DB-1',
      supplierId: 'SUP-1',
      supplierName: 'ABC Components',
      status: 'inspecting',
      arrivedAt: new Date('2026-06-26T00:00:00.000Z'),
      receiver: 'Receiver A',
      warehouseId: 'WH-MAIN',
      currency: 'CNY',
      createdAt: new Date('2026-06-26T00:00:00.000Z'),
      updatedAt: new Date('2026-06-26T00:00:00.000Z'),
      metadata: {},
      lines: [{ id: 'GRNL-DB-1', sku: 'A100', itemId: 'ITEM-A100', itemName: 'Motor A100', acceptedQty: 4, rejectedQty: 1, unit: 'pcs' }],
    }],
    supplierInvoices: [{
      id: 'INV-DB-1',
      tenantId,
      supplierId: 'SUP-1',
      supplierName: 'ABC Components',
      relatedPoId: 'PO-DB-1',
      relatedGrnId: 'GRN-DB-1',
      invoiceDate: new Date('2026-06-27T00:00:00.000Z'),
      dueDate: new Date('2026-07-27T00:00:00.000Z'),
      amount: 1260,
      currency: 'CNY',
      status: 'pending',
      matchStatus: 'variance',
      varianceAmount: 60,
      createdAt: new Date('2026-06-27T00:00:00.000Z'),
      updatedAt: new Date('2026-06-27T00:00:00.000Z'),
      metadata: {},
      lines: [{ id: 'INVL-DB-1', sku: 'A100', itemId: 'ITEM-A100', itemName: 'Motor A100', quantity: 10, unit: 'pcs', amount: 1260 }],
    }],
    documentLinks: [{ id: 'LINK-1', tenantId, sourceType: 'pr', sourceId: 'PR-DB-1', targetType: 'po', targetId: 'PO-DB-1', relationship: 'converted_po', status: 'active', metadata: {} }],
    procurementFollowups: [{ id: 'FOLLOWUP-DB-1', tenantId, type: 'invoice_variance', severity: 'high', status: 'open', owner: 'Buyer B', title: 'Invoice variance', message: 'Variance requires review', dueDate: new Date('2026-07-01T00:00:00.000Z'), supplierId: 'SUP-1', supplierName: 'ABC Components', documentType: 'invoice', documentId: 'INV-DB-1' }],
  }
}

function createPrisma(records = createRecords()) {
  return {
    purchaseRequest: createModel('purchaseRequest', records.purchaseRequests),
    rfq: createModel('rfq', records.rfqs),
    supplierQuotation: createModel('supplierQuotation', records.supplierQuotations),
    rfqSupplierParticipation: createModel('rfqSupplierParticipation', records.rfqSupplierParticipations),
    purchaseOrder: createModel('purchaseOrder', records.purchaseOrders),
    receivingDocument: createModel('receivingDocument', records.receivingDocuments),
    supplierInvoice: createModel('supplierInvoice', records.supplierInvoices),
    documentLink: createModel('documentLink', records.documentLinks),
    procurementFollowup: createModel('procurementFollowup', records.procurementFollowups),
  }
}

function allCalls(prisma) {
  return Object.entries(prisma).flatMap(([delegate, model]) => model.calls.map((call) => ({ delegate, ...call })))
}

function assertPrimaryPredicate(call, expectedId) {
  assert.equal(call.query.where.tenantId, tenantId)
  assert.deepEqual(call.query.where.id, { equals: expectedId, mode: 'insensitive' })
}

test('database procurement list and summary paths keep the bounded snapshot behavior', async () => {
  const repository = createDbProcurementReadRepository({ env, prisma: createPrisma() })
  const documents = await repository.listDocuments({ tenantId })
  const types = new Set(documents.map((item) => item.documentType))
  assert.deepEqual(types, new Set(['pr', 'rfq', 'po', 'grn', 'invoice', 'threeWayMatch']))
  assert.equal(documents.find((item) => item.documentType === 'po').receivingStatus, '部分收货')
  assert.equal(documents.find((item) => item.documentType === 'invoice').varianceAmount, 60)

  const links = await repository.listLinks({ tenantId })
  const followups = await repository.listFollowups({ tenantId })
  const summary = await repository.getSummary({ tenantId })
  assert.equal(links.some((link) => link.sourceType === 'pr' && link.targetType === 'po'), true)
  assert.equal(followups.some((item) => item.id === 'FOLLOWUP-DB-1' && item.documentType === 'invoice'), true)
  assert.equal(summary.threeWayMatchCount, 1)
})

test('the request list names each requester by name; a user it cannot find keeps the id', async () => {
  const records = createRecords()
  records.purchaseRequests = [
    { ...records.purchaseRequests[0], id: 'PR-DB-1', metadata: { requesterId: 'USR-1' } },
    { ...records.purchaseRequests[0], id: 'PR-DB-2', requester: 'USR-GONE', metadata: {} },
  ]
  const prisma = createPrisma(records)
  const userReads = []
  prisma.user = { findMany: async (query) => { userReads.push(query); return [{ id: 'USR-1', name: 'Avery Buyer' }].filter((row) => query.where.tenantId === tenantId && query.where.id.in.includes(row.id)) } }
  const snapshot = await createDbProcurementReadRepository({ env, prisma }).snapshot({ tenantId })
  const byId = Object.fromEntries(snapshot.purchaseRequests.map((row) => [row.id, row]))
  assert.deepEqual([byId['PR-DB-1'].requesterId, byId['PR-DB-1'].requesterName], ['USR-1', 'Avery Buyer'])
  assert.deepEqual([byId['PR-DB-2'].requesterId, byId['PR-DB-2'].requesterName], ['USR-GONE', undefined])
  // One read, in the asking workspace only.
  assert.deepEqual(userReads.map((query) => query.where), [{ tenantId, id: { in: ['USR-1', 'USR-GONE'] } }])
})

test('direct dispatch covers every canonical type with exact bounded Prisma queries', async (t) => {
  assert.deepEqual(new Set(DIRECT_PROCUREMENT_DOCUMENT_TYPES), new Set(['pr', 'rfq', 'po', 'grn', 'invoice', 'threeWayMatch']))
  const cases = [
    { type: 'pr', id: 'PR-DB-1', primary: 'purchaseRequest', support: [] },
    { type: 'rfq', id: 'RFQ-DB-1', primary: 'rfq', support: [
      ['supplierQuotation', 'findMany', { tenantId, rfqId: 'RFQ-DB-1' }],
      ['rfqSupplierParticipation', 'findMany', { tenantId, rfqId: 'RFQ-DB-1' }],
    ] },
    { type: 'po', id: 'PO-DB-1', primary: 'purchaseOrder', support: [['receivingDocument', 'findMany', { tenantId, poId: 'PO-DB-1' }]] },
    { type: 'grn', id: 'GRN-DB-1', primary: 'receivingDocument', support: [['supplierInvoice', 'findMany', { tenantId, relatedGrnId: 'GRN-DB-1' }]] },
    { type: 'invoice', id: 'INV-DB-1', primary: 'supplierInvoice', support: [] },
    { type: 'threeWayMatch', id: 'MATCH-INV-DB-1', primary: 'supplierInvoice', primaryId: 'INV-DB-1', support: [
      ['purchaseOrder', 'findFirst', { tenantId, id: { equals: 'PO-DB-1', mode: 'insensitive' } }],
      ['receivingDocument', 'findFirst', { tenantId, id: { equals: 'GRN-DB-1', mode: 'insensitive' } }],
    ] },
  ]

  for (const entry of cases) {
    await t.test(entry.type, async () => {
      const prisma = createPrisma()
      const repository = createDbProcurementReadRepository({ env, prisma })
      const document = await repository.getDocument(entry.type, entry.id, { tenantId })
      assert.equal(document.documentType, entry.type)
      const calls = allCalls(prisma)
      const primary = calls.find((call) => call.delegate === entry.primary && call.method === 'findFirst')
      assertPrimaryPredicate(primary, entry.primaryId || entry.id)
      const expectedCalls = new Set([
        `${entry.primary}.findFirst`,
        ...entry.support.map(([delegate, method]) => `${delegate}.${method}`),
      ])
      assert.equal(calls.length, expectedCalls.size)
      assert.deepEqual(new Set(calls.map((call) => `${call.delegate}.${call.method}`)), expectedCalls)
      for (const [delegate, method, where] of entry.support) {
        const supportingCall = calls.find((call) => call.delegate === delegate && call.method === method)
        assert.deepEqual(supportingCall.query.where, where)
        if (entry.type === 'rfq' && delegate === 'supplierQuotation') {
          assert.deepEqual(supportingCall.query.include, {
            lines: true,
            revisions: {
              include: { lines: true },
              orderBy: [{ revisionNumber: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
            },
          })
        }
        if (entry.type === 'rfq' && delegate === 'rfqSupplierParticipation') {
          assert.deepEqual(supportingCall.query.include, { supplier: true })
        }
      }
      assert.equal(calls.some((call) => call.query.take === 500), false)
      assert.equal(calls.every((call) => call.method === 'findFirst' || Boolean(call.query.where)), true)
    })
  }
})

test('direct documents preserve the former snapshot contract output', async () => {
  const snapshotRepository = createDbProcurementReadRepository({ env, prisma: createPrisma() })
  const snapshotDocuments = await snapshotRepository.listDocuments({ tenantId })
  const cases = [
    ['pr', 'PR-DB-1'],
    ['rfq', 'RFQ-DB-1'],
    ['po', 'PO-DB-1'],
    ['grn', 'GRN-DB-1'],
    ['invoice', 'INV-DB-1'],
    ['threeWayMatch', 'MATCH-INV-DB-1'],
  ]
  for (const [type, id] of cases) {
    const repository = createDbProcurementReadRepository({ env, prisma: createPrisma() })
    const direct = await repository.getDocument(type, id, { tenantId })
    const snapshot = snapshotDocuments.find((document) => document.documentType === type && document.id === id)
    assert.equal(direct.documentType, snapshot.documentType)
    assert.equal(direct.id, snapshot.id)
    assert.equal(direct.status, snapshot.status)
    assert.equal(direct.currency, snapshot.currency)
  }
})

test('RFQ direct detail returns authoritative participation and immutable revision history', async () => {
  const repository = createDbProcurementReadRepository({ env, prisma: createPrisma() })
  const document = await repository.getDocument('rfq', 'RFQ-DB-1', { tenantId })

  assert.equal(document.status, 'open')
  assert.equal(document.lines[0].id, 'RFQL-DB-1')
  assert.equal(document.quotations[0].id, 'SQ-DB-1')
  assert.equal(document.quotations[0].authorityState, 'revision_authoritative')
  assert.equal(document.quotations[0].status, 'submitted')
  assert.equal(document.quotations[0].lines[0].unitPrice, '118.0000')
  assert.equal(document.quotations[0].latestRevision.revisionNumber, 2)
  assert.equal(document.quotations[0].latestRevision.isLatest, true)
  assert.deepEqual(document.quotations[0].revisions.map((revision) => revision.revisionNumber), [2, 1])
  assert.deepEqual(document.quotations[0].historicalRevisions.map((revision) => revision.revisionNumber), [1])
  assert.equal(document.quotations[0].historicalRevisions[0].lines[0].unitPrice, '120.0000')
  assert.equal(document.suppliers.knownParticipants[0].supplierId, 'SUP-1')
  assert.equal(document.suppliers.knownParticipants[1].responseState, 'no_response')
  assert.equal(document.suppliers.knownParticipants[2].responseState, 'declined')
  assert.equal(document.suppliers.participationAuthority, 'authoritative')
  assert.equal(document.suppliers.invitationDeliveryAuthority, 'unavailable')
  assert.equal(document.suppliers.externalSupplierIdentityAuthority, 'unavailable')
  assert.equal(document.suppliers.responseRecordedCount, 1)
  assert.equal(document.suppliers.invitedInternalCount, 2)
  assert.equal(document.suppliers.noResponseCount, 1)
  assert.equal(document.relatedEvidence.some((item) => item.type === 'pr' && item.id === 'PR-DB-1'), true)
  assert.equal(document.revisionAuthority.available, true)
  assert.equal(document.revisionAuthority.latestRule, 'maximum_revision_number')
})

test('RFQ participants use authoritative supplier ids and preserve quotation-only response facts', async () => {
  const records = createRecords()
  records.supplierQuotations.push({
    id: 'SQ-DB-4', tenantId, rfqId: 'RFQ-DB-1', supplierId: 'SUP-4', supplierName: 'Quotation Only Supplier', status: 'submitted', lines: [],
    revisions: [{ id: 'SQR-DB-4', revisionNumber: 1, status: 'submitted', currency: 'CNY', quotedAmount: 1300, source: 'internal_recording', createdAt: new Date('2026-06-11T00:00:00.000Z'), lines: [] }],
  })
  const repository = createDbProcurementReadRepository({ env, prisma: createPrisma(records) })
  const document = await repository.getDocument('rfq', 'RFQ-DB-1', { tenantId })

  assert.equal(document.suppliers.knownParticipants.filter((participant) => participant.supplierId === 'SUP-1').length, 1)
  const quotationOnly = document.suppliers.knownParticipants.find((participant) => participant.supplierId === 'SUP-4')
  assert.equal(quotationOnly.authoritySource, 'quotation')
  assert.equal(quotationOnly.responseState, 'response_recorded')
  assert.ok(document.limitations.some((limitation) => limitation.includes('缺少 RFQ Supplier Participation')))
})

test('RFQ detail never presents unknown raw statuses as canonical values', async () => {
  const records = createRecords()
  records.rfqs[0].status = 'future_rfq_status'
  records.supplierQuotations[0].revisions[1].status = 'future_quote_status'
  const repository = createDbProcurementReadRepository({ env, prisma: createPrisma(records) })
  const document = await repository.getDocument('rfq', 'RFQ-DB-1', { tenantId })

  assert.equal(document.status, null)
  assert.equal(document.statusRaw, 'future_rfq_status')
  assert.equal(document.quotations[0].status, null)
  assert.equal(document.quotations[0].statusRaw, 'future_quote_status')
})

test('RFQ quotation without a revision exposes no authoritative commercial fields', async () => {
  const records = createRecords()
  records.supplierQuotations[0].revisions = []
  const repository = createDbProcurementReadRepository({ env, prisma: createPrisma(records) })
  const document = await repository.getDocument('rfq', 'RFQ-DB-1', { tenantId })
  const quotation = document.quotations[0]

  assert.equal(quotation.authorityState, 'revision_missing')
  assert.equal(quotation.status, null)
  assert.equal(quotation.statusRaw, null)
  assert.equal(quotation.quotedAmount, null)
  assert.equal(quotation.currency, null)
  assert.equal(quotation.submittedAt, '')
  assert.deepEqual(quotation.lines, [])
  assert.ok(document.limitations.some((limitation) => limitation.includes('没有 Revision')))
})

test('historical direct lookup is independent of bounded list windows and broad collections', async () => {
  const target = createRecords().purchaseRequests[0]
  const unexpected = (delegate, method) => async () => { throw new Error(`unexpected broad procurement query: ${delegate}.${method}`) }
  const purchaseRequest = {
    calls: [],
    findFirst: async (query) => {
      purchaseRequest.calls.push(query)
      return target
    },
    findMany: unexpected('purchaseRequest', 'findMany'),
  }
  const forbidden = new Proxy({}, { get: (_target, method) => unexpected('unrelated', String(method)) })
  const prisma = {
    purchaseRequest,
    rfq: forbidden,
    supplierQuotation: forbidden,
    rfqSupplierParticipation: forbidden,
    purchaseOrder: forbidden,
    receivingDocument: forbidden,
    supplierInvoice: forbidden,
    documentLink: forbidden,
    procurementFollowup: forbidden,
  }
  const repository = createDbProcurementReadRepository({ env, prisma })
  const document = await repository.getDocument('purchase-request', 'PR-DB-1', { tenantId })
  assert.equal(document.id, 'PR-DB-1')
  assert.equal(purchaseRequest.calls.length, 1)
  assertPrimaryPredicate({ query: purchaseRequest.calls[0] }, 'PR-DB-1')
})

test('direct lookup preserves aliases, case-insensitive IDs, one decode, and fail-closed behavior', async () => {
  const records = createRecords()
  records.supplierInvoices.push({ ...records.supplierInvoices[0], id: 'INV/ENCODED', relatedPoId: null, relatedGrnId: null })
  const prisma = createPrisma(records)
  const repository = createDbProcurementReadRepository({ env, prisma })

  assert.equal((await repository.getDocument('purchase-order', 'po-db-1', { tenantId })).id, 'PO-DB-1')
  assert.equal((await repository.getDocument('supplier-invoice', 'INV%2FENCODED', { tenantId })).id, 'INV/ENCODED')
  assert.equal(await repository.getDocument('invoice', 'UNKNOWN', { tenantId }), null)
  const callsBeforeUnsupported = allCalls(prisma).length
  assert.equal(await repository.getDocument('customer', 'CUST-1', { tenantId }), null)
  assert.equal(await repository.getDocument('threeWayMatch', 'MATCH-', { tenantId }), null)
  assert.equal(await repository.getDocument('threeWayMatch', '%E0%A4%A', { tenantId }), null)
  assert.equal(allCalls(prisma).length, callsBeforeUnsupported)
})

test('tenant-invisible records return null and tenant isolation is enforced in the query', async () => {
  const prisma = createPrisma()
  const repository = createDbProcurementReadRepository({ env, prisma })
  assert.equal(await repository.getDocument('invoice', 'INV-DB-1', { tenantId: 'tenant-b' }), null)
  assert.deepEqual(prisma.supplierInvoice.calls[0].query.where, {
    tenantId: 'tenant-b',
    id: { equals: 'INV-DB-1', mode: 'insensitive' },
  })
})

test('database procurement repository preserves type helpers and clean missing DB config error', async () => {
  const repository = createDbProcurementReadRepository({ env: { FLOWCHAIN_PERSISTENCE_MODE: 'database' } })
  assert.equal(repository.normalizeDocumentType('supplier-invoice'), 'invoice')
  assert.equal(repository.isDocumentType('unknown'), false)
  await assert.rejects(
    () => repository.listDocuments(),
    (error) => error.message === DATABASE_CONFIG_ERROR && error.code === DATABASE_CONFIG_ERROR
  )
})

test('supplier invoices without a stored variance type get stable codes, not Chinese values', async () => {
  const records = createRecords()
  records.supplierInvoices.push({ ...records.supplierInvoices[0], id: 'INV-DB-2', varianceAmount: 0, matchStatus: 'pending', lines: [{ ...records.supplierInvoices[0].lines[0], id: 'INVL-DB-2' }] })
  records.supplierInvoices.push({ ...records.supplierInvoices[0], id: 'INV-DB-3', metadata: { varianceType: 'price_variance' }, lines: [{ ...records.supplierInvoices[0].lines[0], id: 'INVL-DB-3', metadata: { varianceType: '价格差异' } }] })
  records.supplierInvoices.push({ ...records.supplierInvoices[0], id: 'INV-DB-4', lines: [{ ...records.supplierInvoices[0].lines[0], id: 'INVL-DB-4', metadata: { varianceAmount: 5 } }] })
  const snapshot = await createDbProcurementReadRepository({ env, prisma: createPrisma(records) }).snapshot({ tenantId })
  const invoice = (id) => snapshot.supplierInvoices.find((row) => row.id === id)
  assert.equal(invoice('INV-DB-1').varianceType, 'amount_variance')
  // A line has a difference only when it is recorded on the line: the invoice's
  // whole difference is not put on each of its lines.
  assert.deepEqual([invoice('INV-DB-1').lines[0].varianceType, invoice('INV-DB-1').lines[0].varianceAmount], ['none', null])
  assert.deepEqual([invoice('INV-DB-4').lines[0].varianceType, invoice('INV-DB-4').lines[0].varianceAmount], ['amount_variance', 5])
  assert.equal(invoice('INV-DB-2').varianceType, 'none')
  assert.equal(invoice('INV-DB-2').lines[0].varianceType, 'none')
  // A stored value, code or legacy, is returned as it was stored.
  assert.equal(invoice('INV-DB-3').varianceType, 'price_variance')
  assert.equal(invoice('INV-DB-3').lines[0].varianceType, '价格差异')
})

// UI review 7: the three-way match list and page showed the receipt and the
// invoice by their UUIDs. The list and the direct read carry the supplier's
// invoice number and the GRN number; the ids stay in grnId and invoiceId.
test('three-way matches carry the supplier invoice number and the GRN number, in the list and the direct read', async () => {
  const records = createRecords()
  records.receivingDocuments[0] = { ...records.receivingDocuments[0], documentNumber: 'GRN-202611-0009' }
  records.supplierInvoices[0] = { ...records.supplierInvoices[0], invoiceNumber: 'INV-UI7-B002' }
  const listed = (await createDbProcurementReadRepository({ env, prisma: createPrisma(records) }).listDocuments({ tenantId }))
    .find((row) => row.documentType === 'threeWayMatch')
  assert.deepEqual([listed.id, listed.invoiceId, listed.invoiceNumber, listed.grnId, listed.grnNumber], ['MATCH-INV-DB-1', 'INV-DB-1', 'INV-UI7-B002', 'GRN-DB-1', 'GRN-202611-0009'])

  const prisma = createPrisma(records)
  const direct = await createDbProcurementReadRepository({ env, prisma }).getDocument('threeWayMatch', 'MATCH-INV-DB-1', { tenantId })
  assert.deepEqual([direct.invoiceNumber, direct.grnNumber], ['INV-UI7-B002', 'GRN-202611-0009'])
  // No query beyond the invoice, its order and its receipt.
  assert.equal(allCalls(prisma).length, 3)
})

test('a receipt outside the loaded rows is named by one query in the workspace; one without a number keeps its id', async () => {
  const records = createRecords()
  records.receivingDocuments[0] = { ...records.receivingDocuments[0], documentNumber: 'GRN-202611-0009' }
  records.receivingDocuments.push({ ...records.receivingDocuments[0], id: 'GRN-OTHER-TENANT', tenantId: 'tenant-b', documentNumber: 'GRN-LEAK' })
  records.supplierInvoices.push({ ...records.supplierInvoices[0], id: 'INV-DB-2', relatedGrnId: 'GRN-OTHER-TENANT', lines: [] })
  const prisma = createPrisma(records)
  // The bounded snapshot read returns no receipts, as when they fall outside its window.
  const receipts = prisma.receivingDocument
  const findMany = receipts.findMany
  receipts.findMany = async (query) => (query.where?.id ? findMany(query) : (receipts.calls.push({ method: 'findMany', query }), []))
  const snapshot = await createDbProcurementReadRepository({ env, prisma }).snapshot({ tenantId })
  const invoice = (id) => snapshot.supplierInvoices.find((row) => row.id === id)
  assert.equal(invoice('INV-DB-1').grnNumber, 'GRN-202611-0009')
  // Another workspace's receipt is never named.
  assert.equal(invoice('INV-DB-2').grnNumber, undefined)
  const lookups = receipts.calls.filter((call) => call.query.where?.id)
  assert.deepEqual(lookups.map((call) => call.query.where), [{ tenantId, id: { in: ['GRN-DB-1', 'GRN-OTHER-TENANT'] } }])
  assert.deepEqual(lookups[0].query.select, { id: true, documentNumber: true })
})
