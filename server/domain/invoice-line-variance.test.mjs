import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { purchaseOrderLinesProjection } from './purchase-order-lines-projection.mjs'

// Order lines said "Review required 271" on the UCI workspace: one invoice
// £1.42 over put its whole difference on each of its order's 31 lines, and
// approved differences and cancelled invoices counted too.
let vite
let page
let story
let invoiceLineVariance

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' })
  page = await vite.ssrLoadModule('/src/modules/procurement/OrderFulfillmentLinesPage.tsx')
  story = await vite.ssrLoadModule('/src/modules/purchasing/components/purchaseOrderStory.ts')
  ;({ invoiceLineVariance } = await vite.ssrLoadModule('/src/domain/invoices/lineVariance.ts'))
})
after(async () => { await vite?.close() })

const line = (poLine, quantity, unitPrice, extra = {}) => ({ poLine, quantity, unitPrice, lineSubtotal: Math.round(quantity * unitPrice * 100) / 100, varianceAmount: null, ...extra })
const invoice = (extra = {}) => ({
  id: 'INV-1', supplierInvoiceNumber: 'S-1', relatedPo: 'PO-1', workflowStatus: 'exception', matchStatus: 'exception', varianceAmount: 1.42,
  matchExceptions: { count: 1, open: 1, approved: 0, rejected: 0 },
  lines: [line('L1', 79, 0.21), line('L2', 71, 0.17), line('L3', 10, 2)],
  ...extra,
})
const payload = (...supplierInvoices) => purchaseOrderLinesProjection({
  purchaseOrders: [{
    id: 'PO-1', po: 'PO-1', supplier: 'Supplier A', status: 'closed', currency: 'GBP',
    lines: [
      { poLineId: 'L1', sku: 'A', quantityOrdered: 79, quantityReceived: 79, unitPrice: 0.21 },
      { poLineId: 'L2', sku: 'B', quantityOrdered: 71, quantityReceived: 71, unitPrice: 0.15 },
      { poLineId: 'L3', sku: 'C', quantityOrdered: 10, quantityReceived: 10, unitPrice: 2 },
    ],
  }],
  receivingDocs: [{ grn: 'GRN-1', lines: [{ poLineId: 'L1', receivedQty: 79, acceptedQty: 79 }, { poLineId: 'L2', receivedQty: 71, acceptedQty: 71 }, { poLineId: 'L3', receivedQty: 10, acceptedQty: 10 }] }],
  supplierInvoices,
})
const rowsOf = (...invoices) => page.buildOrderFulfillmentLines(payload(...invoices)).map((row) => [row.id, row.varianceAmount, row.varianceOpen])

test('only the line that differs carries the difference', () => {
  assert.deepEqual(rowsOf(invoice()), [['L1', 0, false], ['L2', 1.42, true], ['L3', 0, false]])
  const rows = page.buildOrderFulfillmentLines(payload(invoice()))
  assert.deepEqual(rows.map((row) => row.status === '发票差异'), [false, true, false])
})

test('an approved difference stays shown and waits for no review', () => {
  const approved = invoice({ workflowStatus: 'approved', matchStatus: 'variance_approved', matchExceptions: { count: 1, open: 0, approved: 1, rejected: 0 } })
  assert.deepEqual(rowsOf(approved)[1], ['L2', 1.42, false])
  const rejected = invoice({ matchExceptions: { count: 1, open: 0, approved: 0, rejected: 1 } })
  assert.deepEqual(rowsOf(rejected)[1], ['L2', 1.42, true])
})

test('a difference within the tolerance is matched, not waiting for review', () => {
  const matched = { workflowStatus: 'matched', matchExceptions: { count: 0, open: 0, approved: 0, rejected: 0 } }
  for (const matchStatus of ['matched', '自动匹配']) {
    assert.deepEqual(rowsOf(invoice({ ...matched, matchStatus }))[1], ['L2', 1.42, false])
    assert.equal(story.invoiceVarianceState({ hasVariance: true, ...matched, matchStatus }), 'none')
  }
  assert.equal(story.invoiceVarianceState({ hasVariance: true, matchStatus: 'matched', matchExceptions: { count: 1, open: 1, approved: 0, rejected: 0 } }), 'open')
})

test('a line invoiced beyond what was received waits for review until its invoice is approved', () => {
  const over = { varianceAmount: 0, lines: [line('L1', 90, 0.21)] }
  const statusOf = (extra) => page.buildOrderFulfillmentLines(payload(invoice({ ...over, ...extra })))[0].status
  assert.equal(statusOf({}), '数量待复核')
  assert.equal(statusOf({ workflowStatus: 'draft', matchStatus: '未匹配', matchExceptions: null }), '数量待复核')
  assert.equal(statusOf({ workflowStatus: 'approved', matchStatus: 'variance_approved', matchExceptions: { count: 1, open: 0, approved: 1, rejected: 0 } }), '已完成')
})

test('a cancelled invoice bills nothing on its lines', () => {
  const [first] = page.buildOrderFulfillmentLines(payload(invoice({ workflowStatus: 'cancelled' })))
  assert.equal(first.invoicedQuantity, 0)
  assert.equal(first.invoiceEvidence.length, 0)
  assert.deepEqual(rowsOf(invoice({ workflowStatus: 'cancelled' })).map(([, amount]) => amount), [0, 0, 0])
})

test('a line variance: recorded on the line, else its net amount less the order price', () => {
  assert.equal(invoiceLineVariance({ varianceAmount: 200 }, line('L1', 100, 12, { varianceAmount: 200 }), 10), 200)
  assert.equal(invoiceLineVariance({ varianceAmount: 200 }, line('L1', 100, 12), 10), 200)
  assert.equal(invoiceLineVariance({ varianceAmount: 50 }, line('L1', 100, 9.5), 10), -50)
  // The invoice matched: a price changed on the order later is not its difference.
  assert.equal(invoiceLineVariance({ varianceAmount: 0 }, line('L1', 100, 12), 10), 0)
  // A price missing, or hidden from the role: not known.
  assert.equal(invoiceLineVariance({ varianceAmount: null }, line('L1', 100, 12, { unitPrice: null, lineSubtotal: null }), 10), null)
  assert.equal(invoiceLineVariance({ varianceAmount: 200 }, line('L1', 100, 12), null), null)
})

test('the read gives a line its own recorded variance, never the invoice total', async () => {
  const source = await readFile(new URL('../repositories/db-procurement-read-repository.mjs', import.meta.url), 'utf8')
  assert.match(source, /const lineVarianceAmount = numberFrom\(lineMeta\.varianceAmount, null\)/)
})
