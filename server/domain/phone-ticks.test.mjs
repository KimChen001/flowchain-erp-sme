// On a phone a row that cannot be ticked leaves no gap where the box would
// be (owner's design notes, 12/29: no blanks). This reads the page source.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('a row without a tick box keeps its place in the table only', () => {
  const bulk = readFileSync(new URL('../../src/components/bulk/useBulkSteps.tsx', import.meta.url), 'utf8')
  assert.match(bulk, /inline-flex w-6 shrink-0 items-center \$\{tickable\(row\) \? "" : "max-sm:hidden"\}/)
})
