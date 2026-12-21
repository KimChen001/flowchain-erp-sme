import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The RFQ comparison shows each supplier's minimum order quantity from its
// price list under a quoted line, and marks a quote for less (sourcing
// backlog: compare price, lead time, MOQ and on-time history; no score).

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const page = read('src/modules/procurement/CanonicalRfqComparisonPage.tsx')
const hook = read('src/modules/procurement/rfqRecordedMinimums.ts')

test('the MOQ is read from the price list, one read per item, and failures add nothing', () => {
  assert.ok(hook.includes('/api/master-data/item-suppliers?${new URLSearchParams({ itemId, limit: "200" })}'))
  assert.ok(hook.includes('.catch(() => null)'))
  assert.ok(hook.includes('minimum > 0'))
})

test('each quoted cell shows the MOQ and marks a quote below it, in the same unit only', () => {
  assert.ok(page.includes('<RecordedMinimum minimum={minimums.get(recordedMinimumKey(quotedLine.itemId || line.itemId || "", response.supplierId))}'))
  assert.ok(page.includes('sameUnit={!quotedLine.unit || !line.unit || quotedLine.unit === line.unit}'))
  assert.ok(page.includes('const below = sameUnit && belowRecordedMinimum(quotedQuantity, minimum);'))
  assert.ok(page.includes('tr("价目表最小起订量", "MOQ in price list")'))
  assert.ok(page.includes('tr("低于起订量", "Below MOQ")'))
})

test('the MOQ does not rank, score or hide a quote', () => {
  const component = page.slice(page.indexOf('function RecordedMinimum('), page.indexOf('function LineMatrix('))
  assert.ok(component.length > 0)
  assert.doesNotMatch(component, /score|rank|recommend|disabled/i)
})
