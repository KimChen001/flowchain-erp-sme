import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// A list on its way shows grey rows where its records will stand, never a
// line of text in an empty card.
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

test('a list, in a table or not, loads as grey rows that a screen reader hears as words', () => {
  const layout = read('src/components/ui/listLayout.tsx')
  assert.match(layout, /if \(content\.state === "loading"\) return <tr data-testid=\{testId\}><td colSpan=\{colSpan\} className="!p-0"><LoadingRows rows=\{rows\} \/><\/td><\/tr>;/)
  assert.match(layout, /if \(content\.state === "loading"\) return <div data-testid=\{testId\}><LoadingRows rows=\{rows\} \/><\/div>;/)
  assert.match(layout, /export \{ LoadingRows \};/)
  const loading = read('src/components/ui/loading.tsx')
  assert.match(loading, /<div role="status" className=\{`\$\{fade\} \$\{className\}`\} data-testid=\{testId\}>\s+<span className="sr-only">\{label \|\| \(language === "en-US" \? "Loading…" : "加载中…"\)\}<\/span>/)
  assert.match(loading, /key=\{index\} aria-hidden="true"/)
  // One that takes over from another is there at once: a second fade would blink.
  assert.match(loading, /return steady \? "" : "fc-loading-rows";/)
})

test('they wait a moment before they show, and stand still for someone who asked for less motion', () => {
  const css = read('src/styles/theme.css')
  assert.match(css, /\.fc-loading-rows \{ animation: fc-loading-rows-in 0\.25s ease-out 0\.15s both; \}/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+\.fc-overlay-enter, \.fc-dialog-enter, \.fc-drawer-enter, \.fc-skeleton\b[^{]*\{ animation: none !important; \}/)
})

test('a record page loads in the shape of a record, with the way back above it', () => {
  const loading = read('src/components/ui/loading.tsx')
  assert.match(loading, /<div className="space-y-3">\s+\{back\}\s+<Status /)
  for (const [path, back] of [
    ['src/modules/purchasing/Page.tsx', 'list="orders"'],
    ['src/modules/purchase-requests/CanonicalProcurementPanel.tsx', 'list="requests"'],
    ['src/modules/procurement/CanonicalRfqDetailPage.tsx', 'list="rfq"'],
    ['src/modules/procurement/ProcurementDocumentDetailPage.tsx', 'list={isInvoice ? "bills" : "match"}'],
    ['src/modules/receiving/ReceivingPostingWorkbench.tsx', 'list="receiving"'],
    ['src/modules/sales/OutboundWorkbench.tsx', 'list="sales-orders"'],
    ['src/modules/sales/OutboundWorkbench.tsx', 'list="shipments"'],
    ['src/modules/finance/SupplierInvoiceScreens.tsx', 'list="bills"'],
    ['src/modules/finance/OperationalFinanceO2cWorkbench.tsx', 'list="customer-invoices"'],
  ]) assert.ok(read(path).includes(`<LoadingRecord back={<BackToListLink ${back} />}`), `${path} ${back}`)
  for (const path of ['src/modules/finance/CreditScreens.tsx', 'src/modules/finance/OperationalFinanceO2cWorkbench.tsx', 'src/modules/finance/OperationalFinanceP2pWorkbench.tsx', 'src/modules/finance/SupplierInvoiceScreens.tsx'])
    assert.doesNotMatch(read(path), /<Card[^>]*>\{t\("common\.loading"\)\}<\/Card>/, path)
})

test("a request's or a supplier's own address waits for it instead of drawing the list first", () => {
  assert.match(read('src/modules/purchase-requests/CanonicalProcurementPanel.tsx'), /if \(focusKey && !loaded && !selected && !formOpen\) return <LoadingRecord /)
  const suppliers = read('src/modules/srm/Page.tsx')
  assert.match(suppliers, /const \[opening, setOpening\] = useState\(\(\) => \/\^\\\/app\\\/master-data\\\/suppliers\\\/\[\^\/\]\+\$\/\.test\(pathname\)\);/)
  assert.match(suppliers, /if \(opening && !selected\) return <LoadingRecord back=\{back\} \/>;/)
  // Read or refused, the wait ends.
  assert.equal((suppliers.match(/setOpening\(false\);/g) || []).length, 2)
})

test('the shell shows the same shapes while it checks access and fetches the page', () => {
  const shell = read('src/app/FlowChainApp.tsx')
  assert.equal((shell.match(/<PageSkeleton record=\{activeRoute\.path\.includes\(":"\)\}/g) || []).length, 2)
})

test('Today and the reorder list load the same way', () => {
  // Its two cards from the start: the kinds of work, with the chosen one's rows beside them where it is wide, and the recent documents.
  const today = read('src/modules/overview/Page.tsx')
  assert.equal((today.match(/<LoadingRows rows=\{\d\}/g) || []).length, 3)
  assert.match(today, /\{wide \? <div className="col-span-2 border-l pl-3"[^>]*><LoadingRows rows=\{5\} \/><\/div> : null\}/)
  assert.match(read('src/modules/inventory/ReorderListPage.tsx'), /state === "loading" && <Card className="p-1\.5"><LoadingRows label=\{t\("loading"\)\} \/><\/Card>/)
})
