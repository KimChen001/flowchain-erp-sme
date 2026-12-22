import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Sourcing step 4: the RFQ comparison marks the lowest unit price and the
// earliest delivery on each line, gives each invited supplier without a quote
// its own column, and the award panel says when the chosen quote is not the
// lowest total and what it saves against the last price paid. Facts only:
// suppliers are still listed by ID, nothing is scored or recommended. In
// English and Chinese.

const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const page = source('src/modules/procurement/CanonicalRfqComparisonPage.tsx')

test('line markers come from the shared helper and the page says once that suppliers are not ordered by price', () => {
  assert.match(page, /from "\.\.\/\.\.\/\.\.\/shared\/rfq-line-markers\.mjs"/)
  assert.match(page, /const markers = rfqLineMarkers\(comparison\)/)
  assert.match(page, /tr\("最低单价", "Lowest price"\)/)
  assert.match(page, /tr\("最早交期", "Earliest delivery"\)/)
  // One plain line on the order, no disclaimers (owner, 2026-12-22).
  assert.equal(page.match(/Suppliers are listed by supplier ID, not by price\./g).length, 1)
  assert.doesNotMatch(page, /rank or recommend suppliers|not a recommendation|不推荐供应商|Read-only comparison/)
})

test('each invited supplier without a quote has a column with a plain label', () => {
  assert.match(page, /const noQuote = comparison\.nonResponseParticipants/)
  assert.match(page, /rfq-comparison-no-quote-head-/)
  assert.match(page, /rfq-comparison-no-quote-\$\{line\.rfqLineId\}-\$\{participant\.supplierId\}/)
  assert.match(page, /tr\("未收到报价", "No quote received"\)/)
  assert.match(page, /tr\("已拒绝报价", "Declined to quote"\)/)
})

test('the award panel names a lower total and shows savings against the last price paid', () => {
  assert.match(page, /const lowestTotal = lowestQuotedTotal\(comparison\)/)
  assert.match(page, /data-testid="rfq-award-not-lowest"/)
  assert.match(page, /Say in the reason why you chose this quote/)
  assert.match(page, /savingsAgainstLastPaid\(/)
  assert.match(page, /data-testid="rfq-award-savings"/)
  assert.match(page, /against the last price paid/)
  // One price-history read serves the matrix and the award panel.
  assert.equal(page.match(/usePriceHistory\(/g).length, 1)
  assert.match(page, /<LineMatrix comparison=\{comparison\} priceHistory=\{priceHistory\} \/>/)
})
