import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(path, 'utf8')

// Every document with item lines, and how it names the item.
const DOCUMENTS = [
  'src/modules/purchasing/Page.tsx',
  'src/modules/purchase-requests/CanonicalProcurementPanel.tsx',
  'src/modules/procurement/CanonicalRfqDetailPage.tsx',
  'src/modules/receiving/ReceivingPostingWorkbench.tsx',
  'src/modules/sales/OutboundWorkbench.tsx',
  'src/modules/finance/OperationalFinanceO2cWorkbench.tsx',
  'src/modules/finance/SupplierInvoiceScreens.tsx',
  'src/modules/finance/CreditScreens.tsx',
  'src/modules/inventory/InventoryOperationsWorkbench.tsx',
  'src/modules/inventory/returns/returnsKit.tsx',
]

test('an item reads the same on the lines of every document: its name, then its SKU', () => {
  for (const path of DOCUMENTS) assert.match(read(path), /<ItemCell [^>]*sku=\{/, path)
  const cell = read('src/components/business/ItemCell.tsx')
  assert.match(cell, /<EntityLink kind="item"/)
  // A form shows the name as text, so a click cannot lose what was typed.
  assert.match(read('src/modules/finance/OperationalFinanceO2cWorkbench.tsx'), /<ItemCell sku=\{line\.sku\} name=\{line\.itemName\} link=\{false\} \/>/)
  assert.match(read('src/modules/inventory/InventoryOperationsWorkbench.tsx'), /link=\{!\(kind === "count" && actions\.canEdit\)\}/)
})

test('an order line says only what is its own', () => {
  const page = read('src/modules/purchasing/Page.tsx')
  const lines = page.slice(page.indexOf('function PurchaseOrderLineCards'), page.indexOf('function safeText'))
  // A state every line shares is on the step line; a source every line shares is in the header.
  assert.match(lines, /oneState \? null : statusChip\(line\.status\)/)
  assert.match(lines, /oneSource \? "" : source\(line\)/)
  assert.doesNotMatch(lines, /lineName\(/)
  // The last price only when it moved.
  assert.match(page, /priceHistory=\{\(line\) => [^\n]*<PriceChange /)
  const change = read('src/modules/procurement/PriceHistoryFacts.tsx')
  assert.match(change, /comparison\.status === "compared" && Number\(comparison\.percent\) === 0\)\) return null/)
  // What can be done to one line is behind its dots.
  assert.match(read('src/modules/purchasing/components/PurchaseOrderLineClose.tsx'), /<RowMenu [\s\S]{0,300}po-line-close-/)
  // "Receive" is the blue button; the sentence under it said the same, and the
  // step line says how much is still to come.
  assert.match(page, /const buttonSaysIt = \(next\.kind === "receive" && \(next\.started \|\| receivable\)\)/)
  assert.match(page, /helper: toCome \? toComeText\(toCome, words\) : receipt/)
})

test('the records behind a document are the lines of one kind of list', () => {
  const sales = read('src/modules/sales/OutboundWorkbench.tsx')
  assert.match(sales, /<FoldList data-testid="outbound-records">/)
  assert.doesNotMatch(sales, /OpenRow/)
  assert.match(read('src/modules/procurement/CanonicalRfqDetailPage.tsx'), /<FoldList><RecordNotes /)
  assert.match(read('src/components/business/CustomerRelatedRecords.tsx'), /<FoldList><RecordNotes /)
})
