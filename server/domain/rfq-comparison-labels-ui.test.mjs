import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The RFQ comparison shows people names and revision numbers, not internal
// record ids, and counts lines in plain English.

const page = readFileSync(new URL('../../src/modules/procurement/CanonicalRfqComparisonPage.tsx', import.meta.url), 'utf8')

test('the response summary shows the quote revision, not the quotation record id', () => {
  assert.ok(!page.includes('>{response.quotationId}<'), 'the quotation record id is not rendered as text')
  assert.ok(page.includes('tr("报价修订", "Quote revision")'), 'the column is named for the revision')
  assert.ok(page.includes('data-testid={`rfq-comparison-revision-${response.supplierId}`}'))
})

test('the savings count says "line has" for one line and "lines have" otherwise', () => {
  assert.ok(page.includes('${lines === 1 ? "line has" : "lines have"} an earlier PO price'))
  assert.ok(!page.includes('of ${lines} lines have an earlier PO price'))
})
