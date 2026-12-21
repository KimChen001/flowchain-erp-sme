import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The award card shows the savings record kept with the award (as it was on
// the day of the award), and falls back to today's figure only for awards
// recorded before the record was kept. The record itself is tested in
// tests/postgres/rfq-award-savings.test.mjs.

const page = readFileSync(new URL('../../src/modules/procurement/CanonicalRfqComparisonPage.tsx', import.meta.url), 'utf8')
const service = readFileSync(new URL('./rfq-award-decision-service.mjs', import.meta.url), 'utf8')

test('the award card prefers the recorded savings and labels them in both languages', () => {
  assert.match(page, /\{award\.savings \? recordedSavings\(award\.savings\) : savingsLine\(/)
  assert.match(page, /tr\("授标时记录：", "Recorded at award: "\)\}\{savingsText\(savings, savings\.currency\)\}/)
  assert.match(page, /data-testid="rfq-award-savings-recorded"/)
  // One sentence builder for the live figure and the record.
  assert.match(page, /data-testid="rfq-award-savings">\{savingsText\(savings, response\.latestRevision\.currency\)\}/)
})

test('the record is read before the award transaction and kept only for the awarded revision', () => {
  const readAt = service.indexOf('const savings = await awardSavingsRecord(client, initialActor.tenantId, payload);')
  const transactionAt = service.indexOf('return await client.$transaction(')
  assert.ok(readAt > 0 && transactionAt > readAt, 'read before the transaction')
  assert.match(service, /\.\.\.\(savings && savings\.revisionId === latest\.id \? \{ savings: savings\.record \} : \{\}\)/)
  assert.match(service, /savings: row\.metadata\?\.savings \|\| null/)
})
