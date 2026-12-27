import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createScmServer } from '../../server/bootstrap/scm-server.mjs'
import { createPrismaClient, disconnectPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbSalesOrderReadRepository } from '../../server/repositories/db-sales-order-read-repository.mjs'

// Reports read every purchase order, receipt and supplier invoice (HI7: they
// used to stop at the 500 changed last, so a year of imported history would
// have pushed the current orders out), the latest 500 sales orders with every
// older one still open, the same for purchase requests and RFQs, every
// supplier, and 200 items. A workspace just over a
// limit must be told that its totals are partial; one exactly at it must not.
const overTenant = 'tenant-report-truncation-over'
const exactTenant = 'tenant-report-truncation-exact'
const range = (count) => Array.from({ length: count }, (_, index) => String(index + 1).padStart(4, '0'))

async function seedTenant(prisma, tenantId, { documents, masterData }) {
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId } })
  await prisma.supplier.createMany({ data: range(masterData).map((n) => ({ id: `${tenantId}-SUP-${n}`, tenantId, code: `SUP-${n}`, name: `Supplier ${n}` })) })
  await prisma.item.createMany({ data: range(masterData).map((n) => ({ id: `${tenantId}-ITEM-${n}`, tenantId, sku: `SKU-${n}`, name: `Item ${n}`, unit: 'EA' })) })
  await prisma.purchaseOrder.createMany({ data: range(documents).map((n) => ({ id: `${tenantId}-PO-${n}`, tenantId, status: 'issued', currency: 'USD', amount: '10.0000' })) })
  await prisma.receivingDocument.createMany({ data: range(documents).map((n) => ({ id: `${tenantId}-GRN-${n}`, tenantId, documentNumber: `GRN-${n}`, currency: 'USD' })) })
  await prisma.supplierInvoice.createMany({ data: range(documents).map((n) => ({ id: `${tenantId}-INV-${n}`, tenantId, invoiceNumber: `INV-${n}`, amount: '10.0000', totalAmount: '10.0000', currency: 'USD' })) })
  await prisma.purchaseRequest.createMany({ data: range(documents).map((n) => ({ id: `${tenantId}-PR-${n}`, tenantId, status: 'submitted', currency: 'USD' })) })
  await prisma.rfq.createMany({ data: range(documents).map((n) => ({ id: `${tenantId}-RFQ-${n}`, tenantId, title: `RFQ ${n}`, currency: 'USD' })) })
  await prisma.salesOrder.createMany({ data: range(documents).map((n) => ({ id: `${tenantId}-SO-${n}`, tenantId, orderNumber: `SO-${n}`, customerName: 'Customer', workflowStatus: 'confirmed', currency: 'USD' })) })
  await prisma.salesOrderLine.createMany({ data: range(documents).map((n) => ({ id: `${tenantId}-SO-${n}-L1`, salesOrderId: `${tenantId}-SO-${n}`, itemId: `${tenantId}-ITEM-0001`, sku: 'SKU-0001', itemName: 'Item 0001', orderedQuantity: '1.0000', unit: 'EA' })) })
}

async function request(port, method, path, { headers = {}, body } = {}) {
  const raw = body === undefined ? '' : JSON.stringify(body)
  return await new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path, headers: raw ? { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : headers }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, payload: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
    })
    req.on('error', reject)
    req.end(raw)
  })
}

const bySubject = (entries = []) => [...entries].sort((a, b) => a.subject.localeCompare(b.subject))

async function withServer(run) {
  const keys = ['FLOWCHAIN_DEFAULT_TENANT_ID', 'FLOWCHAIN_ALLOW_TEST_IDENTITY_HEADERS']
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  process.env.FLOWCHAIN_ALLOW_TEST_IDENTITY_HEADERS = 'true'
  const server = createScmServer()
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    // The test identity takes the configured workspace at request time.
    const asTenant = async (tenantId, method, path, body) => {
      process.env.FLOWCHAIN_DEFAULT_TENANT_ID = tenantId
      return await request(server.address().port, method, path, { headers: { 'x-flowchain-user': 'report-reader', 'x-flowchain-role': 'manager' }, body })
    }
    return await run(asTenant)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test('reports say which subjects were cut off at the read limit', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run with scripts/run-postgres-test-files.mjs')
  const prisma = await createPrismaClient(process.env)
  try {
    await seedTenant(prisma, overTenant, { documents: 501, masterData: 201 })
    await seedTenant(prisma, exactTenant, { documents: 500, masterData: 200 })
    const expected = bySubject([
      { subject: 'purchase_requests', limit: 500, openComplete: true },
      { subject: 'rfqs', limit: 500, openComplete: true },
      { subject: 'sales_orders', limit: 500, openDemandComplete: true },
      { subject: 'items', limit: 200 },
    ])

    await withServer(async (asTenant) => {
      const context = await asTenant(overTenant, 'GET', '/api/business/read-context')
      assert.equal(context.status, 200)
      assert.deepEqual(bySubject(context.payload.truncatedSubjects), expected)
      assert.equal(context.payload.purchaseOrders.length, 501)
      assert.equal(context.payload.receipts.length, 501)
      assert.equal(context.payload.supplierInvoices.length, 501)
      // The request and the RFQ past the latest 500 are still open, so they
      // are read as well.
      assert.equal(new Set(context.payload.purchaseRequests.map((row) => row.id)).size, 501)
      assert.equal(new Set(context.payload.rfqs.map((row) => row.id)).size, 501)
      // The sales order past it is still open, so it is read as well.
      assert.equal(context.payload.salesOrders.length, 501)
      assert.equal(new Set(context.payload.salesOrders.map((row) => row.id)).size, 501)
      assert.equal(context.payload.suppliers.length, 201)
      // A row past a limit is not returned.
      assert.equal(context.payload.items.length, 200)

      // Each dashboard names only the cut subjects its figures read. Every
      // sales order still open was read, so the overview's unfulfilled orders
      // card counts them all: it names nothing. Nor does the sales
      // dashboard: its figures count every order from the database's totals,
      // and its table and download read their own orders. Stock figures come
      // from the allocation's reads over every record, which were not cut, as
      // the reorder list says: the inventory dashboard names nothing, and the
      // overview does not name items.
      const named = {
        overview: [],
        procurement: [],
        sales: [],
        finance: [],
        suppliers: [],
        inventory: [],
      }
      for (const [subject, subjects] of Object.entries(named)) {
        const report = await asTenant(overTenant, 'POST', '/api/reports/query', { subject, filters: {} })
        assert.equal(report.status, 200, subject)
        assert.deepEqual(bySubject(report.payload.truncatedSubjects), bySubject(subjects), subject)
      }
      const dashboard = await asTenant(overTenant, 'GET', '/api/reports/procurement')
      assert.deepEqual(bySubject(dashboard.payload.truncatedSubjects), bySubject(named.procurement))
      assert.equal(dashboard.payload.totalRecords, 501)
      assert.equal(dashboard.payload.kpis.find((item) => item.id === 'open_po_count').currentValue, 501)
      const download = await asTenant(overTenant, 'GET', '/api/reports/procurement?export=true')
      assert.equal(new Set(download.payload.exportRows.map((row) => row.id)).size, 501)

      // The sales figures count all 501 orders, by month too, and the
      // download lists them all.
      const sales = await asTenant(overTenant, 'POST', '/api/reports/query', { subject: 'sales', filters: {}, export: true })
      assert.equal(sales.payload.kpis.find((item) => item.id === 'sales_order_count').currentValue, 501)
      assert.equal(sales.payload.totalRecords, 501)
      assert.equal(sales.payload.charts.find((item) => item.id === 'sales_order_trend').data.reduce((total, row) => total + row['Sales orders'], 0), 501)
      assert.equal(sales.payload.charts.find((item) => item.id === 'sales_order_status').data.reduce((total, row) => total + row.value, 0), 501)
      assert.equal(sales.payload.exportRows.length, 501)
      const overview = await asTenant(overTenant, 'POST', '/api/reports/query', { subject: 'overview', filters: {} })
      assert.equal(overview.payload.charts.find((item) => item.id === 'overview_activity').data.reduce((total, row) => total + row['Sales orders'], 0), 501)
      assert.equal(overview.payload.kpis.find((item) => item.id === 'sales_order_amount').currencyAmounts.reduce((total, row) => total + row.recordCount, 0), 501)

      assert.equal(overview.payload.attention.find((item) => item.id === 'unfulfilled_sales').count, 501)

      const exactContext = await asTenant(exactTenant, 'GET', '/api/business/read-context')
      assert.deepEqual(exactContext.payload.truncatedSubjects, [])
      assert.equal(exactContext.payload.purchaseOrders.length, 500)
      assert.equal(exactContext.payload.purchaseRequests.length, 500)
      assert.equal(exactContext.payload.rfqs.length, 500)
      assert.equal(exactContext.payload.suppliers.length, 200)
      const exactReport = await asTenant(exactTenant, 'POST', '/api/reports/query', { subject: 'overview', filters: {} })
      assert.deepEqual(exactReport.payload.truncatedSubjects, [])
    })
  } finally {
    await disconnectPrismaClient()
    await prisma.$disconnect()
  }
})

test('the open orders left out of a list are read without the shipped, draft and cancelled ones', async () => {
  const prisma = await createPrismaClient(process.env)
  const tenantId = 'tenant-older-open-orders'
  try {
    await prisma.tenant.createMany({ data: [{ id: tenantId, name: tenantId }, { id: `${tenantId}-other`, name: 'Other' }] })
    const order = (n, workflowStatus, fulfillmentStatus, day, tenant = tenantId) => ({ id: `${tenant}-SO-${n}`, tenantId: tenant, orderNumber: `SO-${n}`, customerName: 'Customer', workflowStatus, fulfillmentStatus, currency: 'USD', updatedAt: new Date(`2026-0${day}-01T00:00:00Z`) })
    await prisma.salesOrder.createMany({ data: [
      order(1, 'confirmed', 'not_fulfilled', 9), order(2, 'confirmed', 'fully_fulfilled', 8), order(3, 'confirmed', 'partially_fulfilled', 7), order(4, 'draft', 'not_fulfilled', 6),
      order(5, 'cancelled', 'not_fulfilled', 5), order(6, 'on_hold', 'not_fulfilled', 4), order(7, 'confirmed', 'not_fulfilled', 3), order(1, 'confirmed', 'not_fulfilled', 9, `${tenantId}-other`),
    ] })
    const repository = createDbSalesOrderReadRepository({ prisma, env: process.env })
    const numbers = (rows) => rows.map((row) => row.orderNumber)
    assert.equal(await repository.countOrdersWithOpenDemand({ tenantId }), 4)
    assert.deepEqual(numbers(await repository.listOrdersWithOpenDemand({ tenantId })), ['SO-1', 'SO-3', 'SO-6', 'SO-7'])
    const cut = []
    const read = await repository.listOrdersWithOpenDemand({ tenantId, exceptIds: [`${tenantId}-SO-1`], limit: 2, onTruncated: (entry) => cut.push(entry) })
    assert.deepEqual([numbers(read), cut], [['SO-3', 'SO-6'], [{ subject: 'sales_orders', limit: 2 }]])
    await assert.rejects(() => repository.listOrdersWithOpenDemand({}), { code: 'TENANT_CONTEXT_REQUIRED' })
  } finally {
    await disconnectPrismaClient()
    await prisma.$disconnect()
  }
})

test('the sales table and download find orders older than the latest 500', async () => {
  const prisma = await createPrismaClient(process.env)
  const tenantId = 'tenant-older-sales'
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId } })
    await prisma.item.create({ data: { id: `${tenantId}-ITEM-1`, tenantId, sku: 'SKU-1', name: 'Item 1', unit: 'EA' } })
    const at = (day) => new Date(`${day}T12:00:00Z`)
    const order = (n, customerName, day, changed = day) => ({ id: `${tenantId}-SO-${n}`, tenantId, orderNumber: `SO-${n}`, customerName, workflowStatus: 'confirmed', fulfillmentStatus: 'fully_fulfilled', currency: 'USD', createdAt: at(day), updatedAt: at(changed) })
    // 500 old orders changed last, one newer order changed before them, and
    // one customer's orders among the oldest changes.
    const rows = [...range(500).map((n) => order(n, 'Bulk customer', '2025-03-10', '2026-06-01')), order('NEW', 'Bulk customer', '2026-05-20'), order('EARLY-1', 'Early customer', '2025-01-05'), order('EARLY-2', 'Early customer', '2025-02-05')]
    await prisma.salesOrder.createMany({ data: rows })
    await prisma.salesOrderLine.createMany({ data: rows.map((row) => ({ id: `${row.id}-L1`, salesOrderId: row.id, itemId: `${tenantId}-ITEM-1`, sku: 'SKU-1', itemName: 'Item 1', orderedQuantity: '2.0000', fulfilledQuantity: '2.0000', amount: '5.0000', unit: 'EA' })) })
    await withServer(async (asTenant) => {
      const sales = async (filters, extra = {}) => (await asTenant(tenantId, 'POST', '/api/reports/query', { subject: 'sales', filters, ...extra })).payload
      const all = await sales({})
      assert.deepEqual([all.totalRecords, all.details.length, all.details[0].number, all.truncatedSubjects], [503, 50, 'SO-NEW', []])
      const early = await sales({ customer: 'Early customer' })
      assert.equal(early.totalRecords, 2)
      assert.deepEqual(early.details.map((row) => [row.number, row.date, row.customer, row.quantity, row.fulfilled, row.amount, row.status]), [['SO-EARLY-2', '2025-02-05', 'Early customer', 2, 2, 5, 'fulfilled'], ['SO-EARLY-1', '2025-01-05', 'Early customer', 2, 2, 5, 'fulfilled']])
      const january = await sales({ from: '2025-01-01', to: '2025-01-31' })
      assert.deepEqual([january.totalRecords, january.details.map((row) => row.number)], [1, ['SO-EARLY-1']])
      const download = await sales({}, { export: true })
      assert.equal(new Set(download.exportRows.map((row) => row.id)).size, 503)
      const page = await asTenant(tenantId, 'GET', '/api/reports/sales?customer=Early%20customer&export=true')
      assert.deepEqual(page.payload.exportRows.map((row) => row.number), ['SO-EARLY-2', 'SO-EARLY-1'])
    })
  } finally {
    await disconnectPrismaClient()
    await prisma.$disconnect()
  }
})
