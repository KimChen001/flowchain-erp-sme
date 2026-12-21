import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The RFQ comparison names each quoting supplier's delivery record beside its
// quote (sourcing backlog: price, delivery and on-time history; no total
// score). The figures are the supplier scorecard's, read as the supplier page
// reads them: the default 90 days, no grace days, 5 deliveries before a rate.

const page = readFileSync(new URL('../../src/modules/procurement/CanonicalRfqComparisonPage.tsx', import.meta.url), 'utf8')
const between = (start, end) => {
  const from = page.indexOf(start)
  assert.ok(from >= 0, `missing: ${start}`)
  return page.slice(from, page.indexOf(end, from + start.length))
}

test('the comparison reads the scorecard once, as the supplier page does', () => {
  assert.match(page, /import \{ useSupplierScorecard, type SupplierScorecardRow \} from "\.\.\/srm\/supplierPerformance";/)
  assert.equal(page.split('useSupplierScorecard(').length - 1, 1)
  assert.match(page, /useSupplierScorecard\(\{ from: "", to: "", graceDays: 0 \}\)/)
  // Only once it has loaded: a reader who cannot open it sees nothing.
  assert.match(page, /\{scorecard\.data && <SupplierRecord row=\{recordOf\(response\.supplierId\)\} tr=\{tr\} \/>\}/)
})

test('each supplier shows on time and OTIF, or why there is no rate, in both languages', () => {
  const record = between('function SupplierRecord(', '\n}\n')
  assert.match(record, /row\.sampleStatus === "no_obligations"/)
  assert.match(record, /row\.sampleStatus === "insufficient_sample"/)
  assert.match(record, /row\.metrics\.onTime\.rate/)
  assert.match(record, /row\.metrics\.otif\.rate/)
  assert.match(record, /Math\.round\(rate \* 100\)/)
  for (const [zh, en] of [['近 90 天无到期交货', 'No deliveries due in the last 90 days'], ['不足 5 次，不计比率', 'fewer than 5, no rate'], ['准时足量', 'OTIF']]) {
    assert.ok(record.includes(zh) && record.includes(en), `${en} in both languages`)
  }
  // Facts only: no combined score.
  assert.doesNotMatch(record.slice(record.indexOf("const text =")), /score|评分/i)
})
