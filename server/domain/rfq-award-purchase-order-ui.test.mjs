import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Sourcing step 1: an RFQ with a recorded award, still collecting quotes,
// offers "Create purchase order" on its detail and comparison pages. The
// dialog reads the server's preview first and creates nothing until Confirm;
// a preview with issues says the first one and Confirm stays disabled. A
// closed RFQ links its purchase order instead. In English and Chinese.

const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const api = source('src/modules/procurement/procurementApi.ts')
const action = source('src/modules/procurement/RfqPurchaseOrderAction.tsx')
const detail = source('src/modules/procurement/CanonicalRfqDetailPage.tsx')
const comparison = source('src/modules/procurement/CanonicalRfqComparisonPage.tsx')

test('the RFQ pages read the award order preview, then create the order with its own POST', () => {
  assert.match(api, /apiJson<RfqPurchaseOrderPreview>\(`\/api\/procurement\/rfqs\/\$\{encodeURIComponent\(rfqId\)\}\/purchase-order-preview`\)/)
  assert.match(api, /`\/api\/procurement\/rfqs\/\$\{encodeURIComponent\(rfqId\)\}\/purchase-order`,\s*\{\s*method: "POST"/)
  assert.match(action, /procurementApi\.previewRfqPurchaseOrder\(rfqId\)/)
  assert.match(action, /procurementApi\.createRfqPurchaseOrder\(rfqId, savePrices \? \{ idempotencyKey: `\$\{idempotencyKey\}:prices`, savePrices \} : \{ idempotencyKey \}\)/)
  // Then the first created order's page.
  assert.match(action, /navigate\(`\/app\/procurement\/orders\/\$\{encodeURIComponent\(first\.id\)\}`\)/)
  for (const [name, page] of [['detail', detail], ['comparison', comparison]]) {
    assert.match(page, /<RfqPurchaseOrderAction rfqId=/, name)
    // The award comes from the one award read both pages use.
    assert.match(page, /procurementApi\.getRfqAwardDecision\(/, name)
    assert.match(page, /awarded=\{Boolean\(award\)\}/, name)
    assert.match(page, /effectivePermissionCodes\.has\("procurement\.purchase_order\.revise"\)/, name)
  }
})

test('the button is offered only for an awarded RFQ collecting quotes; an RFQ with an order links it at any status', () => {
  assert.match(action, /canCreate && awarded && status === "collecting_quotes"/)
  assert.match(action, /\{orderIds\.map\(\(id\) => <OrderLink key=\{id\} id=\{id\}/)
  assert.match(action, /\{ready && <button type="button" [^\n]*data-testid="rfq-create-po-button"/)
  assert.match(action, /data-testid="rfq-purchase-order-link" to=\{`\/app\/procurement\/orders\/\$\{encodeURIComponent\(id\)\}\$\{returnQuery\(\)\}`\}/)
  assert.match(action, /tr\(`采购订单 \$\{orderNumber\}`, `Purchase order \$\{orderNumber\}`\)/)
  assert.match(action, /tr\("生成采购订单", "Create purchase order"\)/)
  assert.match(detail, /linkedPoId=\{record\.linkedPo\}/)
})

test("the supplier's price list changes only when the buyer ticks it, with each price shown", () => {
  assert.match(action, /const \[savePrices, setSavePrices\] = useState\(false\);/)
  assert.match(action, /const priceChanges = issues\.length \? \[\] : plan\?\.priceChanges \?\? \[\];/)
  assert.match(action, /priceChanges\.length > 0 && plan && <label [^\n]*data-testid="rfq-po-save-prices"/)
  assert.match(action, /Also update \$\{plan\.supplierName \|\| plan\.supplierId\}'s price list/)
})

test('Confirm stays disabled while the preview has issues, and the first issue is shown', () => {
  assert.match(action, /const ready = Boolean\(plan\) && issues\.length === 0 && lines\.length > 0;/)
  const confirmButton = action.split('\n').find((line) => line.includes('data-testid="rfq-po-confirm"')) || ''
  assert.match(confirmButton, /disabled=\{busy \|\| !ready\}/)
  assert.match(confirmButton, /onClick=\{\(\) => void confirm\(\)\}/)
  assert.match(action, /if \(!ready \|\| busy\) return;/)
  assert.match(action, /issueText\(issues\[0\], language\)/)
  // Nothing is created until Confirm: the POST is made in one place only.
  assert.equal((action.match(/createRfqPurchaseOrder\(/g) || []).length, 1)
  // A refused POST is said inline, in the reader's language.
  assert.match(action, /data-testid="rfq-po-create-error"/)
  // What the dialog shows before Confirm: the delivery date is the quote's, else the need-by date.
  assert.match(action, /day\(line\.promisedDate \|\| line\.needByDate\)/)
  assert.match(action, /plan\.status === "approved"/)
})
