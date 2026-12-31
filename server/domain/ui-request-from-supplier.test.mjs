import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// A purchase request can start from its supplier (2026-12-31): the supplier
// list was empty until an item was chosen, and nothing said so, so someone who
// knew only the supplier left the form to look up item codes.

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const form = read('src/modules/purchase-requests/CanonicalProcurementPanel.tsx')

test('with no item yet, any supplier can be chosen, and the item list follows it', () => {
  assert.match(form, /line\.sourceType === "non_catalog_item" \|\| !line\.itemId\s*\? suppliers/)
  assert.match(form, /options=\{itemChoice\(line\)\.options\}/)
  assert.match(form, /Only items from \{supplier\}/)
  assert.match(form, /只列出 \{supplier\} 供应的物料/)
  // Only approved links count, as the server accepts them.
  assert.match(form, /relationships\.filter\(\(row\) => row\.active && row\.approved\)/)
})

test('the supplier chosen first stays when the item is chosen, and on the next line', () => {
  assert.match(form, /const chosen = result\.suppliers\.find\(\(s\) => s\.id === kept\)/)
  assert.match(form, /onClick=\{addLine\}/)
  // An item chosen first still brings its own preferred supplier.
  assert.match(form, /chosen \|\| \(preferredSources\.length === 1 \? preferredSources\[0\] : undefined\)/)
})

test("a supplier's page starts a request for it, for someone who may make one", () => {
  const page = read('src/modules/srm/Page.tsx')
  assert.match(page, /has\("procurement\.purchase_request\.create"\)/)
  assert.match(page, /mode: "create", supplierId: selected\.id/)
  assert.match(form, /searchParams\.get\("supplierId"\)/)
})
