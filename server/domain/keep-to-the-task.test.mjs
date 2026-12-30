// A page holds what its task needs and nothing else (owner's design notes,
// 12/29, point 5). These read the page sources.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const between = (source, from, to) => {
  const start = source.indexOf(from)
  assert.ok(start >= 0, `${from} is not there`)
  return source.slice(start, source.indexOf(to, start + from.length))
}

test('shipment risks are the orders at risk, without the sales totals', () => {
  const page = read('src/modules/sales/Page.tsx')
  const view = page.slice(page.indexOf('function RiskView()'))
  assert.doesNotMatch(view, /MetricCard/)
  assert.doesNotMatch(view, /sales-demand\/summary/)
  assert.match(view, /<ListCard title="" total=/)
  assert.match(view, /<NothingYet /)
})

test('system readiness is one list, each thing named once', () => {
  const settings = read('src/modules/settings/WorkspaceSettings.tsx')
  const view = between(settings, 'if (view === "readiness") {', 'if (view === "warehouse-access") {')
  assert.equal(view.match(/<LinkList /g).length, 1)
  assert.doesNotMatch(settings, /SupplierReplyExport/)
})

test('the supplier reply export is a dialog of the report library, for those the server lets export', () => {
  const library = read('src/modules/reports/ReportLibraryV2.tsx')
  const route = read('server/services/supplier-reply-export.mjs')
  for (const code of ['settings.export.read', 'procurement.purchase_order.read']) {
    assert.ok(library.includes(`has("${code}")`), `${code} is not asked for`)
    assert.ok(route.includes(code), `the server does not ask for ${code}`)
  }
  assert.match(library, /canExportReplies && params\.get\("export"\)/)
  assert.match(read('src/modules/reports/SupplierReplyExport.tsx'), /<Modal open /)
})
