import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Sourcing step 5: the RFQ detail page drafts notes for the buyer to send.
// A supplier that has not quoted yet gets "Copy invitation" while the RFQ is
// draft, open or collecting quotes and no award is recorded, or "Copy
// reminder" from the day before the reply date; once the award
// is recorded, each supplier that quoted and was not chosen gets "Copy
// decline note". FlowChain sends nothing. In English and Chinese.

const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const detail = source('src/modules/procurement/CanonicalRfqDetailPage.tsx')
const button = source('src/modules/procurement/RfqSupplierMessageButton.tsx')

test('the notes come from the shared helper', () => {
  assert.match(detail, /from "\.\.\/\.\.\/\.\.\/shared\/rfq-supplier-messages\.mjs"/)
  assert.match(detail, /rfqRequestNote\(\{\s*language, supplierName: supplier\.supplierName \|\| "", rfqNumber,/)
  assert.match(detail, /askedDay: instantDayInTimeZone\(supplier\.invitedAt, timezone\), today: workspaceToday/)
  assert.match(detail, /rfqDeclineText\(\{ language, supplierName, rfqNumber,/)
})

test('an invitation only before any award, to a supplier without a quote that is still taking part', () => {
  assert.match(detail, /const invitationOpen = !award && \["draft", "open", "collecting_quotes"\]\.includes\(record\.status \|\| ""\)/)
  assert.match(detail, /=> invitationOpen && !quotationFor\(supplier\.supplierId\) && !\["declined", "withdrawn", "closed"\]\.includes\(supplier\.status \|\| ""\)/)
  assert.match(detail, /const request = invitableNow\(supplier\) \? requestNoteFor\(supplier\) : null/)
  assert.match(detail, /request\.kind === "reminder" \? tr\("复制催报价邮件", "Copy reminder"\) : tr\("复制邀请邮件", "Copy invitation"\)/)
})

test('a decline note only after the award, to a supplier that quoted and was not chosen', () => {
  assert.match(detail, /const declinableNow = \(supplier: [^)]+\) => Boolean\(award && quotationFor\(supplier\.supplierId\) && award\.supplierId !== supplier\.supplierId\)/)
  assert.match(detail, /tr\("复制未中选通知", "Copy decline note"\)/)
})

test('a better price is asked for only before the award, and only about this supplier', () => {
  const comparison = source('src/modules/procurement/CanonicalRfqComparisonPage.tsx')
  const lines = source('src/modules/procurement/rfqBetterPrice.ts')
  const card = source('src/modules/ai-assistant/v2/parts/RfqActionsCard.tsx')
  assert.match(comparison, /const collecting = !award && comparison\.rfqStatus === "collecting_quotes";[\s\S]*canAsk=\{collecting\}/)
  assert.match(comparison, /\{canAsk && <AskSupplier kind="better-price" /)
  // An order placed with somebody else is never told to this supplier.
  assert.match(lines, /\.find\(\(fact\) => fact && fact\.supplierId === response\.supplierId\)/)
  assert.match(comparison, /rfqBetterPriceText\(about\)/)
  assert.match(card, /rfqBetterPriceText\(\{ language/)
})

test('an expired quote is marked by the workspace day, can still be awarded, and comes with a note to its supplier', () => {
  const comparison = source('src/modules/procurement/CanonicalRfqComparisonPage.tsx')
  const card = source('src/modules/ai-assistant/v2/parts/RfqActionsCard.tsx')
  assert.match(comparison, /quoteExpired\(response\?\.latestRevision\?\.validUntil, workspaceToday\)/)
  assert.match(card, /quoteExpired\(response\.latestRevision\?\.validUntil, copy\.workspaceToday\)/)
  assert.match(detail, /\["open", "collecting_quotes"\]\.includes\(rfqStatus \|\| ""\) && quoteExpired\(quotation\.validity, workspaceToday\)/)
  // Said, never refused: the date plays no part in whether it can be awarded.
  assert.match(comparison, /data-testid="record-rfq-award" disabled=\{busy/)
  assert.doesNotMatch(comparison, /disabled=\{[^}]*expired/)
  assert.match(comparison, /rfqStillValidText\(\{ \.\.\.about,/)
  assert.match(card, /rfqStillValidText\(\{ language/)
})

test('the chosen supplier is marked on the RFQ page, and the page carries no standing notes', () => {
  assert.match(detail, /awarded=\{award\?\.supplierId === supplier\.supplierId\}/)
  assert.match(detail, /"Awarded" : "已授标"/)
  assert.doesNotMatch(detail, /rfq-invite-note|rfq-decline-note|takes no more supplier quotes/)
  // The currency is named only when no target price shows it.
  assert.ok(detail.includes('record.lines.every((line) => !line.targetUnitPrice) ? [[tr("币种", "Currency"), record.currency]] : []'))
})

test('the button copies and sends nothing, and shows the text when it cannot copy', () => {
  assert.match(button, /navigator\.clipboard\.writeText\(text\)/)
  assert.match(button, /FlowChain sends nothing; send it to the supplier yourself\./)
  assert.match(button, /<textarea readOnly/)
  assert.doesNotMatch(button, /fetch\(|apiJson|procurementApi/)
})
