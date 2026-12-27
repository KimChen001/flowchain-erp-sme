import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Sourcing step 5: the RFQ detail page drafts notes for the buyer to send.
// A supplier that has not quoted yet gets "Copy invitation" while the RFQ is
// draft, open or collecting quotes and no award is recorded; once the award
// is recorded, each supplier that quoted and was not chosen gets "Copy
// decline note". FlowChain sends nothing. In English and Chinese.

const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const detail = source('src/modules/procurement/CanonicalRfqDetailPage.tsx')
const button = source('src/modules/procurement/RfqSupplierMessageButton.tsx')

test('the notes come from the shared helper', () => {
  assert.match(detail, /from "\.\.\/\.\.\/\.\.\/shared\/rfq-supplier-messages\.mjs"/)
  assert.match(detail, /rfqInvitationText\(\{ language, supplierName, rfqNumber,/)
  assert.match(detail, /rfqDeclineText\(\{ language, supplierName, rfqNumber,/)
})

test('an invitation only before any award, to a supplier without a quote that is still taking part', () => {
  assert.match(detail, /const invitationOpen = !award && \["draft", "open", "collecting_quotes"\]\.includes\(record\.status \|\| ""\)/)
  assert.match(detail, /=> invitationOpen && !quotationFor\(supplier\.supplierId\) && !\["declined", "withdrawn", "closed"\]\.includes\(supplier\.status \|\| ""\)/)
  assert.match(detail, /tr\("复制邀请邮件", "Copy invitation"\)/)
  // The page says who sends it, and only while there is one to send.
  assert.match(detail, /\{toInvite && <p [^>]*data-testid="rfq-invite-note">\{tr\("[^"]+", "FlowChain does not email suppliers\. Copy each invitation and send it yourself\."\)/)
})

test('a decline note only after the award, to a supplier that quoted and was not chosen', () => {
  assert.match(detail, /const declinableNow = \(supplier: [^)]+\) => Boolean\(award && quotationFor\(supplier\.supplierId\) && award\.supplierId !== supplier\.supplierId\)/)
  // The note is under the supplier's line, so the page says to open it.
  assert.match(detail, /data-testid="rfq-decline-note"/)
  assert.match(detail, /tr\("复制未中选通知", "Copy decline note"\)/)
})

test('a better price is asked for only before the award, and only about this supplier', () => {
  const comparison = source('src/modules/procurement/CanonicalRfqComparisonPage.tsx')
  const lines = source('src/modules/procurement/rfqBetterPrice.ts')
  const card = source('src/modules/ai-assistant/v2/parts/RfqActionsCard.tsx')
  assert.match(comparison, /const collecting = !award && comparison\.rfqStatus === "collecting_quotes";[\s\S]*canAsk=\{collecting\}/)
  assert.match(comparison, /\{canAsk && <AskBetterPrice /)
  // An order placed with somebody else is never told to this supplier.
  assert.match(lines, /\.find\(\(fact\) => fact && fact\.supplierId === response\.supplierId\)/)
  for (const page of [comparison, card]) assert.match(page, /rfqBetterPriceText\(\{ language/)
})

test('the button copies and sends nothing, and shows the text when it cannot copy', () => {
  assert.match(button, /navigator\.clipboard\.writeText\(text\)/)
  assert.match(button, /FlowChain sends nothing; send it to the supplier yourself\./)
  assert.match(button, /<textarea readOnly/)
  assert.doesNotMatch(button, /fetch\(|apiJson|procurementApi/)
})
