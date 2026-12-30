// Lists fit a 1366 px laptop screen (UI check 12/23): the list card is
// 1,092 px wide there, so no list may ask for more, or its last columns slide
// under the Actions column.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const read = (path) => readFileSync(join(import.meta.dirname, '..', '..', path), 'utf8')
const CARD = 1092

test('the purchasing lists fit a 750 px window: one column says what the record is, and none is a View button', () => {
  for (const [path, tables] of [
    ['src/modules/purchase-requests/CanonicalProcurementPanel.tsx', 2],
    ['src/modules/procurement/ProcurementWorkbench.tsx', 1],
    // The order list, and an order's own lines.
    ['src/modules/purchasing/Page.tsx', 2],
    ['src/modules/procurement/RfqListPage.tsx', 1],
    ['src/modules/procurement/ReceivingListPage.tsx', 1],
    ['src/modules/procurement/ThreeWayMatchListPage.tsx', 1],
    ['src/modules/finance/OperationalFinanceP2pWorkbench.tsx', 4],
  ]) {
    const page = read(path)
    assert.equal((page.match(/<table className=\{`w-full min-w-\[600px\]/g) || []).length, tables, path)
    // The record's column takes the room the others leave, and cuts its text short.
    assert.match(page, /w-(?:full|\[4[05]%\] min-w-\[(?:156|168)px\]) max-w-0`\}>\s+(?:<div className="flex items-center">\s+\{bulk\.tick\(order\)\}\s+)?<RecordCell/, path)
    assert.doesNotMatch(page, /rowActionClass\.primary/, path)
  }
})

test('the line tables of a request, a receipt, an RFQ, an item and a supplier fit it too', () => {
  for (const [path, tables] of [
    ['src/modules/receiving/ReceivingPostingWorkbench.tsx', 2],
    ['src/modules/procurement/CanonicalRfqDetailPage.tsx', 2],
    ['src/modules/master-data/ItemStockAndOrders.tsx', 1],
    ['src/components/business/RecentMovements.tsx', 1],
  ]) assert.equal((read(path).match(/<table className=\{`w-full min-w-\[600px\]/g) || []).length, tables, path)
  // An order's receipts, invoices and match: fixed columns that add up to less than the 700 px card.
  const order = read('src/modules/purchasing/Page.tsx')
  for (const name of ['grnColumns', 'invoiceColumns', 'matchColumns']) {
    const from = order.indexOf(`const ${name}: EvidenceColumn`)
    const widths = [...order.slice(from, order.indexOf('\n    ];', from)).matchAll(/ width: (\d+),/g)].map((match) => Number(match[1]))
    assert.ok(widths.length >= 5 && widths.reduce((sum, width) => sum + width, 0) <= 698, `${name} ${widths}`)
  }
  // Earlier prices are under the supplied item, not a column of their own.
  assert.match(read('src/modules/srm/Page.tsx'), /<ItemCell sku=\{r\.item[\s\S]{0,1200}testId=\{`supplied-item-price-history-\$\{r\.itemId\}`\}/)
})

test('the inventory, returns and sales invoice lists fit the same window, with no Details or View button', () => {
  for (const [path, tables] of [
    ['src/modules/inventory/Page.tsx', 5],
    ['src/modules/inventory/returns/ReturnLists.tsx', 2],
    ['src/modules/inventory/InventoryOperationsWorkbench.tsx', 1],
    // Sales invoices, receivables and customer credit notes.
    ['src/modules/finance/OperationalFinanceO2cWorkbench.tsx', 3],
  ]) {
    const page = read(path)
    assert.equal((page.match(/<table className=\{`w-full min-w-\[600px\]/g) || []).length, tables, path)
    assert.match(page, /(?:w-\[40%\] min-w-\[156px\]|\$\{RECORD_WIDTH\}) max-w-0`\}>\s+(?:\{\/\*[^\n]*\n\s+)?<RecordCell/, path)
    assert.doesNotMatch(page, /rowActionClass\.primary/, path)
  }
  // Two rows of one item differ by warehouse or bin, so that is never cut; where every row has the same one, it is left out.
  const inventory = read('src/modules/inventory/Page.tsx')
  assert.match(inventory, /const manyBins = new Set\(\(rows as Placed\[\]\)\.map\(binOf\)\)\.size > 1;/)
  assert.match(inventory, /tail=\{place\(item\)\}/)
  assert.match(read('src/components/ui/listLayout.tsx'), /<span className="shrink-0 whitespace-pre">/)
})

test('Today\'s recent documents fit it as well, and a credit note list with nothing in it is one card', () => {
  const today = read('src/modules/overview/Page.tsx')
  assert.match(today, /<table className=\{`w-full min-w-\[600px\][^\n]*data-testid="recent-documents"/)
  assert.match(today, /under=\{\[<span key="type" data-testid="recent-document-type">\{type\}<\/span>, row\.partner\]\}/)
  // A kind of work has two lines, so its dot stands at the first, where theme.css puts it.
  assert.match(today, /className="fc-task-dot shrink-0"/)
  for (const [path, to] of [['P2p', 'procurement'], ['O2c', 'sales']]) {
    const page = read(`src/modules/finance/OperationalFinance${path}Workbench.tsx`)
    assert.match(page, new RegExp(`<NoCreditsYet [^\\n]*to="/app/${to}/returns" action=\\{tr\\("openReturns"\\)\\} />`), path)
  }
  // A payable is named by its supplier invoice's number, and no row repeats the steps its invoice page has.
  const payables = read('src/modules/finance/OperationalFinanceP2pWorkbench.tsx')
  assert.match(payables, /String\(row\.supplierInvoiceNumber \|\| row\.obligationNumber \|\| id\)/)
  assert.equal(payables.match(/\{tr\("next"\)\}/g).length, 1)
})

test('supplier prices, orders to receive and print templates fit it, and a list with no record yet is one card', () => {
  for (const [path, tables] of [
    ['src/modules/master-data/ItemSupplierPricesPage.tsx', 1],
    ['src/modules/procurement/ReceivablePurchaseOrderChooser.tsx', 1],
    ['src/modules/procurement/OrderFulfillmentLinesPage.tsx', 1],
    ['src/modules/master-data/StandardMasterTables.tsx', 1],
  ]) assert.equal((read(path).match(/<table className=\{`w-full min-w-\[600px\]/g) || []).length, tables, path)
  // Only when nothing is recorded and nothing is filtered: a filter that finds nothing keeps its search.
  assert.match(read('src/modules/inventory/returns/ReturnLists.tsx'), /const nothingYet = Boolean\(data\) && !error && !filtered && !Number\(data\.total \|\| 0\) && !rows\.length;/)
  assert.match(read('src/modules/inventory/InventoryOperationsWorkbench.tsx'), /if \(state === "loaded" && !rows\.length\) return/)
  assert.match(read('src/modules/inventory/Page.tsx'), /if \(state === "ready" && rows\.length === 0 && !activeFilters\.length && !signalFilter && !\(view === "movements" && \(movementQuery \|\| movementType \|\| warehouse\)\)\)\s+return \(\s+<NothingYet/)
  assert.match(read('src/modules/finance/CreditScreens.tsx'), /<NothingYet title=\{title\} detail=\{detail\} testId="no-credits-yet">/)
})

test('sales orders, shipments and order evidence fit the same window, and evidence opens under its row', () => {
  const lists = read('src/modules/sales/OutboundWorkbench.tsx')
  // The two lists, an order's lines, and the tables of its and a shipment's records.
  assert.equal((lists.match(/<table className=\{`w-full min-w-\[600px\]/g) || []).length, 4)
  assert.equal((lists.match(/w-\[40%\] min-w-\[156px\] max-w-0`\}>\s+(?:<div className="flex items-center">\s+\{bulk\.tick\(row\)\}\s+)?<RecordCell/g) || []).length, 2)
  // A column with nothing in any row is left out of a record's table.
  assert.match(lists, /const kept = headers\.map\(\(_, j\) => j\)\.filter\(\(j\) => !\(quiet\.includes\(j\)/)
  const evidence = read('src/modules/sales/Page.tsx')
  assert.match(evidence, /<table className=\{`w-full min-w-\[600px\]/)
  assert.match(evidence, /<Reveal open=\{open\}><div className="px-4 pb-4 pt-1">\{panel\}<\/div><\/Reveal>/)
  assert.doesNotMatch(evidence, /rowActionClass\.primary/)
  // One list of records, with no box around each.
  assert.doesNotMatch(read('src/components/evidence/EvidenceGraphPanel.tsx'), /<Card|SectionHeader/)
})

test('a click anywhere on a list row opens its record, and leaves the row\'s own buttons and selected text alone', () => {
  const layout = read('src/components/ui/listLayout.tsx')
  assert.match(layout, /target\.closest\("a, button, input, select, textarea, label, summary, details"\)\) return;/)
  assert.match(layout, /if \(window\.getSelection\(\)\?\.toString\(\)\) return;/)
  assert.match(layout, /<div ref=\{listTableCardsRef\} className="fc-open-rows" onClick=\{openRow\}>/)
})

test('no list table asks for more than the card, and laptops get tighter cells', () => {
  for (const [path, anchor] of [
    ['src/modules/srm/Page.tsx', 'const SHORT_HEADERS'],
  ]) {
    const page = read(path)
    const minimum = page.slice(page.indexOf(anchor)).match(/<table className=(?:\{`|")w-full min-w-\[(\d+)px\]/)
    assert.ok(minimum && Number(minimum[1]) <= CARD, path)
  }
  assert.match(read('src/styles/theme.css'), /@media \(min-width: 640px\) and \(max-width: 1439px\) \{\s+table :is\(th, td\)\.px-4 \{ padding-inline: 12px; \}/)
})
