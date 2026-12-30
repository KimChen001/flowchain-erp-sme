import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const read = (path) => readFileSync(path, 'utf8')
const sources = (folder) => readdirSync(folder).flatMap((name) => {
  const path = join(folder, name)
  return statSync(path).isDirectory() ? sources(path) : path.endsWith('.tsx') ? [path.replaceAll('\\', '/')] : []
})

// A page, a panel or a dialog on its way shows grey bars where its words will
// be (components/ui/loading.tsx), never the word "Loading" in their place.
// Left out: short notes beside something already shown, and the frozen module.
const NOTES = new Set([
  'src/modules/finance/InternalSettlementWorkbench.tsx',
  'src/modules/inventory/ItemDemandPage.tsx', // the forecast, over the history already drawn
  'src/modules/overview/DecisionCards.tsx',
  'src/modules/print-layout/PrintLayoutEditor.tsx',
  'src/modules/procurement/NewRfqDialog.tsx', // the past orders of a form already open
  'src/modules/procurement/PriceHistoryFacts.tsx',
  'src/modules/reports/OpenPurchaseOrdersPage.tsx',
])

test('no page says "Loading" in words where its content will be', () => {
  const words = /<(p|div|Card)\b[^>\n]*>\{(?:t|tr|say|copy)\((["'])(?:[a-zA-Z.]*[lL]oading|Loading[^"'\n]*|正在(?:加载|读取)[^"'\n]*)\2[^\n]*?\}<\/\1>/
  const found = sources('src/modules').filter((path) => !NOTES.has(path) && words.test(read(path)))
  assert.deepEqual(found, [])
})

test('dialogs and panels use the short grey lines, and the module check the list\'s', () => {
  for (const path of [
    'src/modules/procurement/NewRfqDialog.tsx',
    'src/modules/procurement/RfqPurchaseOrderAction.tsx',
    'src/modules/purchasing/components/PurchaseOrderChange.tsx',
    'src/modules/sales/OutboundWorkbench.tsx',
    'src/modules/sales/SalesOrderClosePanel.tsx',
    'src/modules/settings/WorkspaceSettings.tsx',
  ]) assert.match(read(path), /<LoadingLines /, path)
  assert.match(read('src/app/FlowChainApp.tsx'), /<LoadingList figures=\{0\} label=\{t\("capability\.loading"\)\} testId="capability-route-loading" \/>/)
  // The way back stands above a document from the start.
  for (const name of ['PurchaseOrder', 'CustomerInvoice']) assert.match(read(`src/modules/business-documents/${name}DocumentPage.tsx`), /if \(state === "loading"\) return <LoadingRecord back=\{back\}/)
})
