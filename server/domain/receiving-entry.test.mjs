import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Product review 2026-11-20: the top-level Receiving page (the Receipts list)
// had no way to start a receipt, and the page of orders waiting to be received
// left approved orders out without a word. The orders themselves are read
// with receiving permissions (receiving-orders-to-receive.test.mjs); these
// check the pages, from the source, as the other list-page checks do.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

test('the Receipts list offers New receipt only to people who prepare receipts and can open the page', () => {
  const page = read('src/modules/procurement/ReceivingListPage.tsx')
  assert.match(page, /const canPrepareReceipt = Boolean\(usePermissionSet\(\)\?\.has\("receiving\.prepare"\)\) && canOpenRoute\("procurement:receiving:new"\);/)
  assert.match(page, /const newReceipt = canPrepareReceipt \? <Link to="\/app\/procurement\/receiving\/new"[^>]*data-testid="receiving-new"/)
  assert.match(page, /tr\("新建收货单", "New receipt"\)/)
  // The subtitle names New receipt only when the button is there.
  assert.match(page, /subtitle=\{canPrepareReceipt\s*\? tr\("[^"]*新建收货单[^"]*", "[^"]*use New receipt and choose its purchase order[^"]*"\)\s*: tr\("收货单及其过账状态。", "Receipts and their posting status\."\)\}/)
})

test('the orders to receive come from the receiving read, and links go only where the reader may go', () => {
  const chooser = read('src/modules/procurement/ReceivablePurchaseOrderChooser.tsx')
  assert.match(chooser, /apiJson<OrdersToReceive>\("\/api\/procurement\/receivable-orders"\)/)
  assert.doesNotMatch(chooser, /apiJson<[^>]*>\("\/api\/procurement\/orders"\)/)
  assert.match(chooser, /setNotIssued\(Number\(answer\?\.notIssued\) \|\| 0\)/)
  // Each row maps through a wrapper, so map's index never reaches receivableOf.
  assert.match(chooser, /\.map\(\(row\) => receivableOf\(row\)\)/)
  // The link: to the approved orders only for those who may open the list;
  // "mark them issued" only for those who may issue.
  assert.match(chooser, /const canOpenOrders = canOpenRoute\("procurement:orders"\);/)
  assert.match(chooser, /\{canOpenOrders\s*\? <Link to="\/app\/procurement\/orders\?status=approved" className=\{`\$\{tableLinkClass\} max-sm:inline-flex max-sm:min-h-9 max-sm:items-center`\}>\{tr\("notIssuedSee"\)\}<\/Link>\s*: tr\("notIssuedAsk"\)\}/)
  // Receiving is all a row does here: the number starts the receipt, a click
  // on the row follows it, and there is no column of buttons.
  assert.match(chooser, /<Link to=\{`\/app\/procurement\/receiving\/new\?po=\$\{encodeURIComponent\(row\.id\)\}`\} aria-label=\{`\$\{tr\("receive"\)\} \$\{row\.number\}`\} data-testid="receiving-po-chooser-receive"/)
  assert.doesNotMatch(chooser, /rowActionClass|tr\("action"\)/)
  // The cut-off note promises no search beyond the rows loaded.
  assert.doesNotMatch(chooser, /search to find another/i)
  // Receipts is the tab this page stands under, so no button in the search bar
  // leads back; one line says what to pick.
  assert.match(chooser, /intro: \["Choose the order the goods came in on\.", "请选择本次到货对应的采购订单。"\]/)
  assert.match(chooser, /<ListSearchCard title=\{tr\("title"\)\}>/)
  assert.doesNotMatch(chooser, /backToOrders|ArrowLeft/)
  for (const key of ['notIssuedOne', 'notIssuedMany', 'notIssuedSee', 'notIssuedAsk', 'truncated']) {
    const pair = chooser.match(new RegExp(`${key}: \\["([^"]+)", "([^"]+)"\\]`))
    assert.ok(pair, key)
    assert.match(pair[2], /[一-鿿]/, `${key} has its Chinese`)
  }
})
