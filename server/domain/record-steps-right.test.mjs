import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = async (path) => (await readFile(new URL(`../../${path}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

// Every record page stood its buttons on a line of their own under the name,
// with the rest of that line empty; only the request for quotation, supplier
// and contract pages had them at the right.
const RECORD_PAGES = {
  'src/components/document/DocumentShell.tsx': 1,
  'src/components/business/CustomerRelatedRecords.tsx': 1,
  'src/modules/finance/CreditScreens.tsx': 1,
  'src/modules/finance/OperationalFinanceO2cWorkbench.tsx': 1,
  'src/modules/finance/SupplierInvoiceScreens.tsx': 1,
  'src/modules/inventory/InventoryOperationsWorkbench.tsx': 1,
  'src/modules/inventory/returns/returnsKit.tsx': 1,
  'src/modules/master-data/ItemMasterWorkbench.tsx': 1,
  'src/modules/receiving/ReceivingPostingWorkbench.tsx': 1,
  'src/modules/sales/OutboundWorkbench.tsx': 2,
}

test('a record page has its steps at the right of its name', async () => {
  for (const [path, count] of Object.entries(RECORD_PAGES)) {
    const source = await read(path)
    assert.equal(source.match(/className="fc-record-actions /g)?.length, count, path)
    // The customer's buttons are drawn by a component inside the page's card.
    const card = path.endsWith('CustomerRelatedRecords.tsx') ? await read('src/components/business/BusinessEntityDetailPage.tsx') : source
    assert.equal(card.match(/\bfc-record-head\b/g)?.length, count, `${path}: the card around them`)
  }
})

test('the place of the steps is one rule, and a phone keeps them under the name', async () => {
  const theme = await read('src/styles/theme.css')
  const start = theme.indexOf('.fc-record-head {')
  assert.ok(start > 0)
  assert.equal(theme.lastIndexOf('@media', start), theme.lastIndexOf('@media (min-width: 700px)', start))
  assert.match(theme, /\.fc-record-head > \.fc-record-actions \{ grid-column: 2; [^}]*justify-content: flex-end;/)
  // A step that asks for a reason opens under the name, not in the narrow column.
  assert.match(theme, /\.fc-record-actions:has\(\.fc-step-panel\) \{ grid-column: 1 \/ -1;/)
  assert.match(await read('src/modules/finance/FinanceControls.tsx'), /className="fc-step-panel w-full /)
  // Nothing beside the name when there is no step: the line keeps its width.
  assert.match(theme, /:has\(~ \.fc-record-actions:not\(:empty\)\) \{ grid-column: 1; \}/)
})

test('seven facts fill their rows', async () => {
  assert.match(await read('src/components/document/DocumentShell.tsx'), /7: "sm:grid-cols-4 xl:grid-cols-7"/)
})
