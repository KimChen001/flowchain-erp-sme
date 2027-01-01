import test from 'node:test'
import assert from 'node:assert/strict'
import { readTodayWorkSources } from './today-work-read-service.mjs'
import { tenantCalendarDay } from './tenant-calendar-day.mjs'
import { inMemoryModel } from './test-fixtures/in-memory-prisma.mjs'

// Design audit L6-01 (= L7-16): Today read overdue receivables with the
// workspace day turned into 00:00 UTC and handed to overdueReceivableWhere
// without a timezone. Read in the default New York timezone that instant is
// the day before, so the query asked for "due before yesterday" and every
// receivable that fell due yesterday was missing (Today said 30, the finance
// overview 52). The read now passes the instant and the workspace timezone,
// as the finance landing does. The rows go through a stand-in Prisma client
// that applies the where clause, so the test checks what the call site asks
// for, not only the helper.

const TENANT = 'tenant-today-receivables'
const day = (text) => new Date(`${text}T00:00:00.000Z`)
const receivable = (id, due, { status = 'open', outstanding = '10.0000' } = {}) => ({
  id, tenantId: TENANT, obligationNumber: `AR-${id}`, customerInvoiceId: `CI-${id}`, dueDate: day(due), outstandingAmount: outstanding,
  currency: 'GBP', status, disputeStatus: 'none', customerInvoice: { id: `CI-${id}`, invoiceNumber: `CI-${id}`, customerNameSnapshot: 'Customer' },
})
const rows = [
  receivable('DUE-1112', '2026-11-12'),
  receivable('DUE-1113', '2026-11-13'), // yesterday: overdue
  receivable('DUE-1114', '2026-11-14'), // today: not overdue yet
  receivable('DUE-1120', '2026-11-20'),
  receivable('PAID-1101', '2026-11-01', { status: 'settled', outstanding: '0.0000' }),
  receivable('DISPUTED-1105', '2026-11-05', { status: 'disputed' }),
  { ...receivable('OTHER-1101', '2026-11-01'), tenantId: 'another-tenant' },
]
const access = { home: { receivables: true }, collections: {}, amounts: true, partner: true }

async function overdueOn(now, timeZone) {
  const ctx = { identity: { tenantId: TENANT }, env: {}, homeOverviewPrisma: { receivableObligation: inMemoryModel(rows) } }
  const today = tenantCalendarDay(now, timeZone)
  const read = await readTodayWorkSources(ctx, { access, rawContext: {}, now, today, timeZone })
  return { today, ids: read.sources.receivables.map((row) => row.id) }
}

test('Today lists a receivable due yesterday as overdue in a New York workspace', async () => {
  // 23:30 on Nov 14 in New York is already Nov 15 in UTC.
  const { today, ids } = await overdueOn(new Date('2026-11-15T04:30:00.000Z'), 'America/New_York')
  assert.equal(today, '2026-11-14')
  assert.deepEqual(ids, ['DUE-1112', 'DUE-1113'])
})

test('Today lists a receivable due yesterday as overdue in a London workspace', async () => {
  // 00:30 on Nov 14 in London is still Nov 13 in New York, the default
  // timezone the old call read the day in.
  const { today, ids } = await overdueOn(new Date('2026-11-14T00:30:00.000Z'), 'Europe/London')
  assert.equal(today, '2026-11-14')
  assert.deepEqual(ids, ['DUE-1112', 'DUE-1113'])
})

// Design audit L7-12 = L7-18: Today read no payables at all. It reads those
// overdue by the payables list's rule (overduePayableWhere), on the instant
// and the workspace timezone, and only for a reader who may read payables.
test('Today reads the payables past their due date by the payables list rule, for a reader who may read them', async () => {
  const payable = (id, due, { status = 'approved', outstanding = '10.0000' } = {}) => ({
    id, tenantId: TENANT, obligationNumber: `AP-${id}`, supplierInvoiceId: `BILL-${id}`, dueDate: day(due), outstandingAmount: outstanding, currency: 'GBP', status,
    supplierInvoice: { id: `BILL-${id}`, invoiceNumber: `INV-${id}`, supplierName: 'Acme' },
  })
  const payables = [
    payable('DUE-1113', '2026-11-13'), // yesterday: overdue
    payable('HELD-1110', '2026-11-10', { status: 'held' }),
    payable('DUE-1114', '2026-11-14'), // today: not overdue yet
    payable('PAID-1101', '2026-11-01', { status: 'settled', outstanding: '0.0000' }),
    payable('VOID-1101', '2026-11-01', { status: 'cancelled' }),
    { ...payable('OTHER-1101', '2026-11-01'), tenantId: 'another-tenant' },
  ]
  const read = async (home, amounts = true) => readTodayWorkSources(
    { identity: { tenantId: TENANT }, env: {}, homeOverviewPrisma: { payableObligation: inMemoryModel(payables) } },
    { access: { home, collections: {}, amounts, partner: true }, rawContext: {}, now: new Date('2026-11-15T04:30:00.000Z'), today: '2026-11-14', timeZone: 'America/New_York' },
  )
  const { sources } = await read({ payables: true })
  assert.deepEqual(sources.payables.map((row) => row.id), ['HELD-1110', 'DUE-1113'])
  assert.deepEqual([sources.payables[0].supplierInvoiceNumber, sources.payables[0].supplierName, sources.payables[0].outstandingAmount, sources.payables[0].status], ['INV-HELD-1110', 'Acme', '10.0000', 'held'])
  assert.equal((await read({ payables: true }, false)).sources.payables[0].outstandingAmount, null)
  assert.equal((await read({})).sources.payables, undefined)
})

// Twenty everyday jobs (2026-12-31): a submitted return or customer invoice
// waited for an approval no list showed its approvers.
test('Today reads the submitted returns whose warehouses the reader sees, and the submitted customer invoices, with their authors', async () => {
  const goods = (id, warehouses, extra = {}) => ({
    id, tenantId: TENANT, requestNumber: `RR-${id}`, returnType: 'customer_return', partnerNameSnapshot: 'Bay Stores', workflowStatus: 'submitted', submittedAt: new Date('2026-11-10T15:00:00Z'),
    requestedById: 'U-RAISED', submittedById: 'U-SENT', lines: [{ sourceWarehouseIds: warehouses }], ...extra,
  })
  const returns = [goods('LATER', ['WH-1'], { submittedAt: new Date('2026-11-12T15:00:00Z') }), goods('FIRST', ['WH-1']), goods('TWO', ['WH-1', 'WH-2']), goods('DRAFT', ['WH-1'], { workflowStatus: 'draft' }), goods('OTHER', ['WH-1'], { tenantId: 'another-tenant' })]
  const invoice = (id, status) => ({ id, tenantId: TENANT, invoiceNumber: id, customerNameSnapshot: 'Bay Stores', invoiceDate: new Date('2026-11-01T00:00:00Z'), totalAmount: '40', currency: 'USD', status, submittedById: 'U-SENT', createdAt: new Date('2026-11-01T00:00:00Z'), updatedAt: new Date('2026-11-01T00:00:00Z'), receivableObligation: null })
  const invoices = ['draft', 'submitted', 'approved', 'issued'].map((status) => invoice(`CI-${status}`, status))
  const read = async ({ home = { returns: true, customerInvoices: true }, warehouseIds = null, env = { FLOWCHAIN_ENABLE_DB_RETURNS_QUARANTINE: 'true', DATABASE_URL: 'postgresql://unused' } } = {}) => (await readTodayWorkSources(
    { identity: { tenantId: TENANT }, env, homeOverviewPrisma: { returnRequest: inMemoryModel(returns), customerInvoice: inMemoryModel(invoices) } },
    { access: { home, warehouseIds, collections: {}, amounts: true, partner: true }, rawContext: {}, now: new Date('2026-11-14T15:00:00Z'), today: '2026-11-14', timeZone: 'America/New_York' },
  )).sources
  const everything = await read()
  assert.deepEqual(everything.returns.map((row) => row.id), ['FIRST', 'TWO', 'LATER'])
  assert.deepEqual(everything.returns[0], { id: 'FIRST', requestNumber: 'RR-FIRST', returnType: 'customer_return', partnerName: 'Bay Stores', status: 'submitted', submittedAt: '2026-11-10T15:00:00.000Z', approvalAuthorIds: ['U-RAISED', 'U-SENT'] })
  assert.deepEqual(everything.customerInvoices.map((row) => [row.id, row.approvalAuthorIds]), [['CI-approved', ['U-SENT']], ['CI-submitted', ['U-SENT']]])
  assert.deepEqual((await read({ warehouseIds: ['WH-1'] })).returns.map((row) => row.id), ['FIRST', 'LATER'])
  assert.equal((await read({ home: {} })).returns, undefined)
  assert.equal((await read({ env: {} })).returns, undefined, 'returns are switched off')
})

// Design audit 2026-11-15 (V-C-03): past 100 held invoices the newest were
// read, so the oldest cards Today shows first had no prepared step, and
// nothing said so.
test('past 100 held invoices, the oldest get the prepared step and Today says the rest have none', async () => {
  const held = Array.from({ length: 103 }, (_, index) => ({ id: `INV-${String(index).padStart(3, '0')}`, status: 'exception', matchStatus: 'variance', invoiceDate: `2026-${String(1 + Math.floor(index / 28)).padStart(2, '0')}-${String(1 + (index % 28)).padStart(2, '0')}` }))
  // The snapshot lists them newest first.
  const rawContext = { supplierInvoices: [...held].reverse() }
  const invoices = held.map((row) => ({ id: row.id, tenantId: TENANT, invoiceNumber: row.id, supplierId: 'SUP-1', supplierName: 'Acme', relatedPoId: null, currency: 'GBP' }))
  const ctx = { identity: { tenantId: TENANT }, env: {}, homeOverviewPrisma: { supplierInvoice: inMemoryModel(invoices), financeMatchException: inMemoryModel([]) } }
  const read = await readTodayWorkSources(ctx, { access: { home: {}, collections: { supplierInvoices: true }, amounts: true, partner: true }, rawContext, now: new Date('2026-11-15T12:00:00Z'), today: '2026-11-15', timeZone: 'Europe/London' })
  const drafted = read.sources.invoiceExceptions.invoices.map((row) => row.id).sort()
  assert.equal(drafted.length, 100)
  assert.deepEqual(drafted, held.slice(0, 100).map((row) => row.id))
  assert.ok(read.limitations.includes('truncated:invoice_exceptions'))
})

// Design audit B2 (L2-04, L11-08): a held invoice carries its order's status
// and date, so the drafted step knows a closed order will not deliver the
// rest; and only the lines of orders the business committed to (approved,
// issued or received), newest first, are read as evidence of a price.
test('a held invoice carries its order status and date, and price evidence comes from committed orders only', async () => {
  const rawContext = { supplierInvoices: [{ id: 'INV-1', status: 'exception', matchStatus: 'exception', invoiceDate: '2026-10-05' }] }
  const order = (id, status, created) => ({ id, tenantId: TENANT, number: id, status, supplierId: 'SUP-1', metadata: {}, createdAt: new Date(created) })
  const orders = [order('PO-A', 'closed', '2026-10-01T09:00:00Z'), order('PO-DRAFT', 'cancelled', '2026-10-10T09:00:00Z'), order('PO-NEW', 'issued', '2026-10-20T09:00:00Z'), order('PO-NEWER', 'approved', '2026-10-25T09:00:00Z')]
  const orderLine = (id, orderId, price) => ({ id, sku: 'SKU-1', unitPrice: price, purchaseOrder: orders.find((row) => row.id === orderId) })
  const ctx = { identity: { tenantId: TENANT }, env: {}, homeOverviewPrisma: {
    supplierInvoice: inMemoryModel([{ id: 'INV-1', tenantId: TENANT, invoiceNumber: 'BILL-1', supplierId: 'SUP-1', supplierName: 'Acme', relatedPoId: 'PO-A', currency: 'GBP' }]),
    financeMatchException: inMemoryModel([{ id: 'EX-1', tenantId: TENANT, supplierInvoiceId: 'INV-1', matchLineId: 'ML-1', exceptionType: 'price', status: 'open', expectedValue: '1.27', actualValue: '1.32', varianceValue: '0.05', createdAt: new Date('2026-10-05T10:00:00Z') }]),
    threeWayMatchLine: inMemoryModel([{ id: 'ML-1', sku: 'SKU-1', unit: 'pcs', orderedQuantity: '10', receivedQuantity: '10', previouslyInvoicedQuantity: '0', invoiceQuantity: '10', poUnitPrice: '1.27', invoiceUnitPrice: '1.32' }]),
    purchaseOrder: inMemoryModel(orders),
    purchaseOrderLine: inMemoryModel([orderLine('L-A', 'PO-A', '1.27'), orderLine('L-DRAFT', 'PO-DRAFT', '1.32'), orderLine('L-NEW', 'PO-NEW', '1.32'), orderLine('L-NEWER', 'PO-NEWER', '1.33')]),
  } }
  const read = await readTodayWorkSources(ctx, { access: { home: {}, collections: { supplierInvoices: true }, amounts: true, partner: true }, rawContext, now: new Date('2026-11-15T12:00:00Z'), today: '2026-11-15', timeZone: 'Europe/London' })
  const held = read.sources.invoiceExceptions
  assert.deepEqual([held.invoices[0].orderStatus, held.invoices[0].orderDate], ['closed', '2026-10-01T09:00:00.000Z'])
  assert.deepEqual(held.orderPrices.map((row) => row.orderId), ['PO-NEWER', 'PO-NEW', 'PO-A'])
  assert.equal(held.orderPrices[1].orderDate, '2026-10-20T09:00:00.000Z')
})
