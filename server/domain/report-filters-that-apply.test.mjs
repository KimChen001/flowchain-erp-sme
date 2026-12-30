import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildRuntimeGovernedReport } from './runtime-report-read-model.mjs'
import { narrowsReport } from '../../src/modules/reports/reportFilters.ts'

// Two of everything, so that every filter has something to leave out, and a
// record of each kind in a second currency.
const line = (sku, quantity, unitPrice) => ({ sku, itemName: sku, orderedQuantity: quantity, quantity, receivedQuantity: 0, unit: 'pcs', unitPrice, lineAmount: quantity * unitPrice })
const context = {
  purchaseRequests: [], rfqs: [], receipts: [], warehouses: [], bins: [], itemSupplierRelationships: [], dataLimitations: [],
  suppliers: [{ id: 'S1', supplierName: 'Acme', status: 'active' }, { id: 'S2', supplierName: 'Globex', status: 'active' }],
  customers: [{ id: 'C1', name: 'Fabrikam' }, { id: 'C2', name: 'Contoso' }],
  items: [{ id: 'I1', sku: 'A-1', itemName: 'Bolt', unit: 'pcs' }, { id: 'I2', sku: 'B-2', itemName: 'Nut', unit: 'pcs' }],
  inventoryItems: [{ sku: 'A-1', itemName: 'Bolt', unit: 'pcs', currentStock: 5, safetyStock: 2 }, { sku: 'B-2', itemName: 'Nut', unit: 'pcs', currentStock: 0, safetyStock: 4 }],
  purchaseOrders: [
    { id: 'PO-1', status: 'issued', totalAmount: 100, currency: 'USD', createdAt: '2026-08-02T12:00:00.000Z', supplierName: 'Acme', lines: [line('A-1', 10, 10)] },
    { id: 'PO-2', status: 'issued', totalAmount: 300, currency: 'USD', createdAt: '2026-09-02T12:00:00.000Z', supplierName: 'Globex', lines: [line('B-2', 30, 10)] },
    { id: 'PO-3', status: 'issued', totalAmount: 50, currency: 'EUR', createdAt: '2026-09-03T12:00:00.000Z', supplierName: 'Globex', lines: [line('B-2', 5, 10)] },
  ],
  salesOrders: [
    { id: 'SO-1', orderNumber: 'SO-1', totalAmount: 40, customerName: 'Fabrikam', status: 'confirmed', workflowStatus: 'confirmed', fulfillmentStatus: 'not_fulfilled', currency: 'USD', createdAt: '2026-08-05T12:00:00.000Z', lines: [line('A-1', 2, 20)] },
    { id: 'SO-2', orderNumber: 'SO-2', totalAmount: 60, customerName: 'Contoso', status: 'confirmed', workflowStatus: 'confirmed', fulfillmentStatus: 'not_fulfilled', currency: 'USD', createdAt: '2026-09-05T12:00:00.000Z', lines: [line('B-2', 3, 20)] },
    { id: 'SO-3', orderNumber: 'SO-3', totalAmount: 20, customerName: 'Contoso', status: 'confirmed', workflowStatus: 'confirmed', fulfillmentStatus: 'not_fulfilled', currency: 'EUR', createdAt: '2026-09-06T12:00:00.000Z', lines: [line('B-2', 1, 20)] },
  ],
  supplierInvoices: [
    { id: 'INV-1', status: 'submitted', totalAmount: 100, currency: 'USD', invoiceDate: '2026-08-10', supplierName: 'Acme' },
    { id: 'INV-2', status: 'submitted', totalAmount: 300, currency: 'USD', invoiceDate: '2026-09-10', supplierName: 'Globex' },
    { id: 'INV-3', status: 'submitted', totalAmount: 50, currency: 'EUR', invoiceDate: '2026-09-11', supplierName: 'Globex' },
  ],
}
const FILTERS = { from: '2026-09-01', to: '2026-08-31', supplier: 'Acme', customer: 'Fabrikam', currency: 'USD' }
const figures = (subject, filters = {}) => {
  const { kpis, charts, details } = buildRuntimeGovernedReport(context, { subject, filters })
  return JSON.stringify([kpis.map((item) => [item.id, item.currentValue]), charts.map((chart) => [chart.id, chart.data]), details])
}

test('a dashboard offers a filter when it changes a figure there, and only then', () => {
  for (const view of ['overview', 'procurement', 'sales', 'inventory', 'finance', 'suppliers']) {
    for (const [filter, value] of Object.entries(FILTERS)) {
      // Amounts in two currencies are not added up, so the others are tried in
      // one; the supplier dashboard takes the last 90 days when no dates are set.
      const others = { from: '2026-08-01', to: '2026-09-30', ...(filter === 'currency' ? {} : { currency: 'USD' }) }
      assert.equal(narrowsReport(view, filter), figures(view, { ...others, [filter]: value }) !== figures(view, others), `${filter} on ${view}`)
    }
  }
})

test('the dashboard asks it for its fields, its periods and its chips', () => {
  const page = readFileSync(new URL('../../src/modules/reports/BiDashboard.tsx', import.meta.url), 'utf8')
  assert.ok(page.match(/narrowsReport\(view, /g).length >= 3)
})

test('the open orders report asks for a currency only when there are several', () => {
  const page = readFileSync(new URL('../../src/modules/reports/OpenPurchaseOrdersPage.tsx', import.meta.url), 'utf8')
  assert.match(page, /const chooseCurrency = \(report\?\.currencies \|\| \[\]\)\.length > 1 \|\| Boolean\(params\.get\('currency'\)\)/)
  assert.match(page, /\{chooseCurrency && <Field /)
})
