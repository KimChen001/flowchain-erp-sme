import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Sourcing step 6, the purchase request list: approved requests can be ticked
// and combined into one purchase order. The server's plan is shown first;
// creating sends the versions that plan was read at. The behaviour behind it
// is in tests/postgres/combined-purchase-order.test.mjs.

const panel = readFileSync(new URL('../../src/modules/purchase-requests/CanonicalProcurementPanel.tsx', import.meta.url), 'utf8')
const between = (start, end) => {
  const from = panel.indexOf(start)
  assert.ok(from >= 0, `missing: ${start}`)
  const to = panel.indexOf(end, from + start.length)
  assert.ok(to > from, `missing after ${start}: ${end}`)
  return panel.slice(from, to)
}

test('only approved requests, for someone who may create purchase orders, get a checkbox', () => {
  const rule = between('const combinable = (pr: PR) =>', ';\n')
  assert.match(rule, /pr\.status === "approved"/)
  assert.match(rule, /permissions\?\.has\(REQUEST_ACTION_PERMISSION\["generate-purchase-orders"\]\)/)
  const cell = between('{combinable(pr) && (', '<EntityLink kind="purchase_request" id={pr.id} number={numberOf(pr)}')
  assert.match(cell, /type="checkbox"/)
  assert.match(cell, /aria-label=\{tr\("combineSelect"\)/)
  // A ticked request that is no longer approved after a reload drops out.
  assert.match(panel, /const selectedIds = rows\.filter\(\(pr\) => combineIds\.includes\(pr\.id\) && combinable\(pr\)\)/)
})

test('combining needs two or more requests, previews first and sends the previewed versions', () => {
  assert.match(panel, /\{selectedIds\.length > 1 && \(\s+<button type="button" className=\{listButtonClass\.primary\} disabled=\{combining\} onClick=\{\(\) => void combineSelected\(selectedIds\)\}/)
  const flow = between('const combineSelected = async', 'const act = async')
  const previewAt = flow.indexOf('"/api/procurement/requests/combined-order-preview"')
  const confirmAt = flow.indexOf('confirmDialog.confirm(')
  const createAt = flow.indexOf('"/api/procurement/requests/combined-order", "POST"')
  assert.ok(previewAt >= 0 && confirmAt > previewAt && createAt > confirmAt, 'preview, then confirm, then create')
  assert.match(flow, /if \(preview\.issues\.length\) \{\s*toast\.error\(combineIssueText\(preview\.issues\[0\]\)\);\s*return;/)
  assert.match(flow, /if \(!ok\) return;/)
  assert.match(flow, /expectedVersions: Object\.fromEntries\(preview\.requests\.map\(\(entry\) => \[entry\.id, entry\.version\]\)\)/)
  // Each line shows the request it came from.
  assert.match(flow, /line\.purchaseRequestNumber/)
  // Changed elsewhere: the list is read again.
  assert.match(flow, /e instanceof ApiError && e\.status === 409\) await load\(\)/)
})

test('a combined order page names every request, and each line its own', () => {
  const page = readFileSync(new URL('../../src/modules/purchasing/Page.tsx', import.meta.url), 'utf8')
  assert.match(page, /sourcePrLine: line\.sourcePurchaseRequestNumber \|\| \(po\.sourceRequest \?/)
  assert.match(page, /\.\.\.\(combinedRequests\.length > 1 \? combinedRequests\.map\(\(entry\) => \(\{\s*key: `source-pr-\$\{entry\.id\}`/)
  // The links above the facts are where the requests stand; no fact repeats them.
  assert.doesNotMatch(page, /Source PRs \(combined\)/)
  // The orders export lists them too.
  assert.match(page, /\(order\.sourceRequestIds\?\.length \?\? 0\) > 1 \? \(order\.sourceRequestIds \|\| \[\]\)\.map\(\(id, index\) => order\.sourceRequestNumbers\?\.\[index\] \|\| id\)\.join\(", "\)/)
  const repository = readFileSync(new URL('../repositories/db-procurement-read-repository.mjs', import.meta.url), 'utf8')
  assert.match(repository, /sourceRequestIds: meta\.procurementPath === 'combined' \? asArray\(meta\.sourceRequestIds\)/)
})

test('the combine copy has English and Chinese, and each refusal names its request', () => {
  for (const key of ['combineSelect', 'combineSelected', 'combineOneMore', 'combineHint', 'combineAction', 'combineClear', 'combineTitleOne', 'combineTitleMany', 'combineBody', 'combineApproved', 'combinedOne', 'combinedMany']) {
    const entry = panel.match(new RegExp(`\\n  ${key}: \\["([^"]+)", "([^"]+)"\\]`))
    assert.ok(entry, `copy for ${key}`)
    assert.match(entry[1], /^[\x20-\x7e]+$/, `${key} English`)
    assert.match(entry[2], /[\u4e00-\u9fff]/, `${key} Chinese`)
  }
  for (const code of ['COMBINED_ORDER_REQUEST_COUNT', 'COMBINED_ORDER_MIXED_SUPPLIERS', 'COMBINED_ORDER_MIXED_CURRENCIES']) {
    assert.match(between('const COMBINE_CODES', '};'), new RegExp(`${code}: \\["[^"]+", "[^"]*[\\u4e00-\\u9fff][^"]*"\\]`))
  }
  assert.match(between('const combineIssueText', '};'), /\$\{numberOf\(row\)\}: \$\{message\}/)
})
