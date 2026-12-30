import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildRuntimeGovernedReport, getRuntimeReportCatalog } from './runtime-report-read-model.mjs'
import { REPORT_SUBJECTS } from '../../src/modules/reports/reportSubjects.ts'

// The report builder listed all eight catalog columns for every subject, so a
// purchase order report could be asked for its customer and a stock report for
// its supplier: boxes that changed nothing. It now offers the columns the
// subject's own report has.

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const line = { sku: 'A', quantity: 4, orderedQuantity: 4, unitPrice: 2, unit: 'pcs' }
const context = {
  items: [{ sku: 'A', itemName: 'Valve', unit: 'pcs' }],
  inventoryItems: [{ sku: 'A', onHandQuantity: 4, reservedQuantity: 0, unit: 'pcs' }],
  purchaseOrders: [{ id: 'PO-1', supplierName: 'Acme', status: 'issued', orderDate: '2026-12-01', currency: 'GBP', totalAmount: 8, lines: [line] }],
  salesOrders: [{ id: 'SO-1', customerName: 'Birch', status: 'confirmed', orderDate: '2026-12-01', currency: 'GBP', totalAmount: 8, lines: [line] }],
  supplierInvoices: [{ id: 'B-1', invoiceNumber: 'B-1', status: 'approved', supplierName: 'Acme', currency: 'GBP', totalAmount: 8, invoiceDate: '2026-12-02' }],
  suppliers: [{ id: 'S-1', code: 'S-1', name: 'Acme', status: 'active' }],
}

test('the builder offers exactly the catalog columns the subject\'s report has', () => {
  const catalog = getRuntimeReportCatalog()
  for (const [subject, { route, columns }] of Object.entries(REPORT_SUBJECTS)) {
    const report = buildRuntimeGovernedReport(context, { subject: route.split('/').at(-1) }, { now: new Date('2026-12-10T00:00:00Z') })
    const shown = report.columnDefinitions.map((column) => column.key)
    const offered = catalog.fields[subject].map((field) => field.key).filter((key) => shown.includes(key))
    assert.deepEqual([...columns].sort(), offered.sort(), subject)
  }
})

test('a saved report is one line that opens it, and what else can be done is in its menu', () => {
  const list = read('src/modules/reports/SavedReportList.tsx')
  assert.match(list, /<Link to=\{savedReportAddress\(view\)\}/)
  assert.equal(list.match(/<RowMenu /g).length, 1)
  // Neither a version number nor a coloured label for who may read it.
  assert.doesNotMatch(list, /view\.version\}<|<Chip|StatusChip|min-w-\[980px\]/)
})
