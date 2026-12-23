import test from 'node:test'
import assert from 'node:assert/strict'
import { handleReportsAnalyticsRoute } from './reports-analytics.routes.mjs'
import { reportReadAccessFor } from '../domain/report-read-access.mjs'
import { permissionCodes } from '../auth/permission-catalog.mjs'

// A reader who may see everything.
const fullReportAccess = reportReadAccessFor({ authenticated: true, complete: true, tenantId: 'tenant-any', permissionCodes: new Set(permissionCodes) })

// Every row goes only with a download: a page over thousands of orders would
// otherwise load several megabytes to show fifty of them.
test('a dashboard answer carries the rows it shows, and every row only for a download', async () => {
  const purchaseOrders = Array.from({ length: 60 }, (_, index) => ({ id: `PO-${index}`, status: 'issued', currency: 'USD', totalAmount: '10', createdAt: '2026-09-01T12:00:00Z', lines: [] }))
  const ask = async (method, path, body) => {
    let payload = null
    await handleReportsAnalyticsRoute({
      req: { method }, res: {}, url: new URL(path, 'http://localhost'), db: { purchaseOrders },
      readBody: async () => body, reportReadAccess: fullReportAccess,
      send(_res, status, value) { assert.equal(status, 200); payload = value },
    })
    return payload
  }
  const shown = [
    await ask('POST', '/api/reports/query', { subject: 'procurement', filters: {}, limit: 50 }),
    await ask('GET', '/api/reports/procurement?limit=50'),
    await ask('GET', '/api/reports-analytics'),
  ]
  for (const payload of shown) assert.ok(!('exportRows' in payload))
  assert.deepEqual([shown[0].details.length, shown[0].totalRecords], [50, 60])
  const downloads = [
    await ask('POST', '/api/reports/query', { subject: 'procurement', filters: {}, limit: 50, export: true }),
    await ask('GET', '/api/reports/procurement?export=true'),
  ]
  for (const payload of downloads) assert.deepEqual([payload.exportRows.length, payload.totalRecords], [60, 60])
  assert.ok(!('export' in downloads[1].query))
})

test('POST /api/reports/query returns the governed dashboard contract', async () => {
  let response = null
  const ctx = {
    req: { method: 'POST' }, res: {}, url: new URL('/api/reports/query', 'http://localhost'),
    db: { suppliers: [{ name: '深圳新元电气' }, { name: '华东精工机械' }], products: [], purchaseOrders: [], receivingDocs: [], rfqs: [] },
    async readBody() { return { subject: 'finance', filters: { currency: 'CNY' }, comparison: 'previous_period' } },
    reportReadAccess: fullReportAccess,
    send(_res, status, payload) { response = { status, payload } },
  }
  const handled = await handleReportsAnalyticsRoute(ctx)
  assert.equal(handled, true)
  assert.equal(response.status, 200)
  for (const key of ['kpis', 'charts', 'details', 'columnDefinitions', 'dataScope']) assert.ok(key in response.payload, `missing ${key}`)
  for (const key of ['currencyCode', 'currencyLabel', 'currencies', 'currencyAggregationStatus']) assert.ok(key in response.payload.dataScope, `missing dataScope.${key}`)
  assert.equal(response.payload.dataScope.currencyCode, 'CNY')
  assert.equal(response.payload.dataScope.currencyAggregationStatus, 'filtered_currency')
})
