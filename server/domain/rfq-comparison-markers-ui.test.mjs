import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Sourcing step 4: the RFQ comparison marks the lowest unit price and the
// earliest delivery on each line, names each invited supplier without a quote
// under the table, and the award panel says when the chosen quote is not the
// lowest total and what it saves against the last price paid. Facts only:
// the order is still not by price, nothing is scored or recommended. In
// English and Chinese.

const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const page = source('src/modules/procurement/CanonicalRfqComparisonPage.tsx')

test('line markers come from the shared helper and the page says once that suppliers are not ordered by price', () => {
  assert.match(page, /from "\.\.\/\.\.\/\.\.\/shared\/rfq-line-markers\.mjs"/)
  assert.match(page, /const markers = rfqLineMarkers\(comparison\)/)
  assert.match(page, /tr\("最低单价", "Lowest price"\)/)
  assert.match(page, /tr\("最早交期", "Earliest delivery"\)/)
  // One plain line on the order, no disclaimers (owner, 2026-12-22).
  assert.equal(page.match(/The order is not a ranking\./g).length, 1)
  assert.doesNotMatch(page, /rank or recommend suppliers|not a recommendation|不推荐供应商|Read-only comparison/)
})

test('a dearer quote says by how much, and a delivery how it stands to the day needed; only a late one is in color', () => {
  assert.match(page, /const gaps = rfqPriceGaps\(comparison\)/)
  assert.match(page, /days > 0 \? A\.danger : A\.sub/)
  assert.match(page, /\$\{count\} days before needed/)
  // One line's total is its price over again, so only several lines say it twice.
  assert.match(page, /\{severalLines && <OverLowest gap=\{gaps\.totals/)
})

test('the quotes are one table, and each invited supplier without a quote is named under it', () => {
  assert.equal(page.match(/<table /g).length, 1)
  assert.match(page, /const noQuote = comparison\.nonResponseParticipants/)
  assert.match(page, /data-testid=\{`rfq-comparison-non-response-\$\{participant\.supplierId\}`\}/)
  assert.match(page, /tr\("尚无报价", "No quote yet"\)/)
  assert.match(page, /declined: \["不报价", "Will not quote"\]/)
})

test('a quote is chosen in its own column, and nothing is chosen for the buyer', () => {
  assert.match(page, /const \[chosenId, setChosenId\] = useState\(""\)/)
  assert.match(page, /aria-pressed=\{chosenId === response\.supplierId\}/)
  assert.match(page, /\{!award && <Reveal open=\{choosing\}>\{awardSection\}<\/Reveal>\}/)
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
  assert.match(page, /<QuoteTable comparison=\{comparison\} priceHistory=\{priceHistory\} canAsk=/)
})
