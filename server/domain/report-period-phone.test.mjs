// On a phone the reports' periods are one list on the line of the filters,
// not a box of buttons in two lines (owner's design notes, 12/29). This reads
// the page source.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('the periods are a list on a phone and buttons on a wider screen', () => {
  const bar = readFileSync(new URL('../../src/modules/reports/ReportFilterBar.tsx', import.meta.url), 'utf8')
  assert.match(bar, /<select aria-label=\{copy\("Date range"\)\} data-testid="report-period-select"[^\n]*sm:hidden/)
  assert.match(bar, /inline-flex flex-wrap rounded-lg p-0\.5 max-sm:hidden/)
  // Dates that are none of the periods are named in the list too.
  assert.match(bar, /\{!current && <option value="dates">/)
})
