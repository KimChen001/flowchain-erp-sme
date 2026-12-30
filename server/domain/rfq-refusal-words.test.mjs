// Every refusal of a quote or an award that a person can meet has its own
// words in both languages, instead of "could not be recorded" (12/27).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apiErrorText } from '../../src/lib/apiErrorText.ts'
import { RFQ_AWARD_CODES, RFQ_QUOTE_CODES } from '../../src/modules/procurement/rfqRefusals.ts'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const codesOf = (path) => [...new Set([...read(path).matchAll(/fail\(\s*"([A-Z_]+)"/g)].map((match) => match[1]))]

// Sent only to a request the pages cannot make, or as a test's fault.
const NEVER_MET = new Set([
  'RFQ_RESPONSE_PAYLOAD_INVALID', 'RFQ_RESPONSE_VERSION_INVALID', 'RFQ_RESPONSE_SUBMISSION_MODE_INVALID', 'RFQ_RESPONSE_LINES_REQUIRED',
  'RFQ_RESPONSE_LINE_ID_REQUIRED', 'RFQ_RESPONSE_LINE_DUPLICATE', 'RFQ_RESPONSE_LINE_NOT_IN_RFQ', 'RFQ_RESPONSE_FAULT_INJECTED',
  'RFQ_ID_REQUIRED', 'SUPPLIER_ID_REQUIRED', 'RFQ_AWARD_INPUT_INVALID', 'RFQ_AWARD_FAULT_INJECTED', 'IDEMPOTENCY_KEY_REQUIRED',
])

for (const [path, words] of [['server/domain/rfq-supplier-response-command-service.mjs', RFQ_QUOTE_CODES], ['server/domain/rfq-award-decision-service.mjs', RFQ_AWARD_CODES]]) {
  test(`${path.split('/').pop()}: each refusal has words in both languages`, () => {
    const codes = codesOf(path)
    assert.ok(codes.length > 8, 'the refusals are found')
    for (const code of codes) {
      // Every award is sent with a key of its own.
      if (NEVER_MET.has(code) || (words === RFQ_AWARD_CODES && code === 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD')) continue
      const pair = words[code]
      assert.ok(pair, `${code} needs words`)
      assert.match(pair[1], /[\u4e00-\u9fff]/, code)
      assert.doesNotMatch(pair[0], /[\u4e00-\u9fff]|Decimal|ISO|authoritative|aggregate|revision/, code)
    }
  })
}

test('the page says the reason, never the server\'s sentence', () => {
  const refused = Object.assign(new Error('Supplier responses cannot be changed after a reviewed Award Decision exists.'), { code: 'RFQ_RESPONSE_AWARD_EXISTS', status: 409 })
  assert.equal(apiErrorText(refused, 'en-US', ['x', 'y'], RFQ_QUOTE_CODES), 'This RFQ has been awarded, so its quotes can no longer be changed.')
  assert.equal(apiErrorText(refused, 'zh-CN', ['x', 'y'], RFQ_QUOTE_CODES), '该询价单已授标，报价不能再更改。')
})

test('the award asks for its reason under the field, and offers a refresh when something changed', () => {
  const page = read('src/modules/procurement/CanonicalRfqComparisonPage.tsx')
  assert.match(page, /required error=\{reasonProblem\}/)
  assert.match(page, /data-testid="record-rfq-award" disabled=\{busy\}/)
  assert.match(page, /refusal\.changed && <button/)
  assert.match(page, /RFQ_AWARD_CODES\)/)
  assert.doesNotMatch(page, /bg-teal-50 p-4/)
  assert.match(read('src/modules/ai-assistant/v2/parts/RfqActionsCard.tsx'), /RFQ_AWARD_CODES\)/)
})
