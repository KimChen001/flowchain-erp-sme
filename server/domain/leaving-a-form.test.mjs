import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

// A half-filled form is not dropped without a word (borrowed from Shopify and
// SAP Fiori): the question is in the bar every form shares, not in each form.
test('the shared form bar asks before Cancel, a link or Back drops what was typed', () => {
  const bar = read('src/components/ui/formLayout.tsx')
  const guard = read('src/components/navigation/UnsavedChangesProvider.tsx')
  assert.match(bar, /const mayLeave = useFormGuard\(/)
  assert.match(bar, /mayLeave\(\)\.then\(\(leave\) => \{ if \(leave\) onCancel\(\); \}\)/)
  // A form with an address of its own (?new=1) is left by Back on the same path.
  assert.match(guard, /currentLocation\.search !== nextLocation\.search && Array\.from\(live\.current\.values\(\)\)\.some\(\(entry\) => entry\.form\)/)
  // A save lets go of the form; a refused one holds it again.
  assert.match(guard, /if \(failed\) setTyped\(true\)/)
  assert.match(guard, /formTitle: \["Leave without saving\?", "不保存就离开？"\]/)
})
