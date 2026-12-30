import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { countsAfterRead } from '../../src/modules/inventory/countEntry.ts'

test('a quantity typed while the count is being saved is still there after it', () => {
  const before = { a: '8', b: '' }
  // Line a was corrected and line b counted while the save was under way.
  assert.deepEqual(countsAfterRead({ a: '8', b: '' }, { a: '11', b: '4' }, before), { a: '11', b: '4' })
  // Untouched boxes take what the server has, someone else's count included.
  assert.deepEqual(countsAfterRead({ a: '8', b: '6' }, { a: '8', b: '' }, before), { a: '8', b: '6' })
  // Emptied on purpose stays empty.
  assert.deepEqual(countsAfterRead({ a: '8' }, { a: '' }, { a: '8' }), { a: '' })
  // The first read has nothing typed to keep.
  assert.deepEqual(countsAfterRead({ a: '8' }, {}, {}), { a: '8' })
})

test('the count page reads the count again with that rule', () => {
  const page = readFileSync(new URL('../../src/modules/inventory/InventoryOperationsWorkbench.tsx', import.meta.url), 'utf8')
  assert.match(page, /setCounts\(\(now\) => countsAfterRead\(/)
  assert.match(page, /const before = counts;/)
})
