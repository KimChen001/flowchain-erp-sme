import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { MENU_MAX, chosenText, matchingOptions } from '../../src/components/ui/searchOptions.ts'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

// Records are searched when a form lists more of them than a menu can be
// read at a glance. That a return finds an old receipt is tested against
// PostgreSQL in tests/postgres/return-server-numbers.test.mjs.

const items = [
  { value: 'a', label: '22423', detail: 'Regency Cakestand 3 Tier · 146 pcs available', chosen: '22423 · Regency Cakestand 3 Tier' },
  { value: 'b', label: '22424', detail: 'Enamel Bread Bin Cream · 12 pcs available' },
]

test('every word typed is somewhere in the option, in any order and case', () => {
  const found = (text) => matchingOptions(items, text).map((row) => row.value)
  assert.deepEqual(found(''), ['a', 'b'])
  assert.deepEqual(found('  2242 '), ['a', 'b'])
  assert.deepEqual(found('tier REGENCY'), ['a'])
  assert.deepEqual(found('bread 22423'), [])
})

test('a chosen record reads short in its field', () => {
  assert.equal(chosenText(items[0]), '22423 · Regency Cakestand 3 Tier')
  assert.equal(chosenText(items[1]), '22424 · Enamel Bread Bin Cream · 12 pcs available')
})

test('a short list stays a menu; a long one is typed into', async () => {
  const field = await read('src/components/ui/SearchSelect.tsx')
  assert.equal(MENU_MAX, 12)
  assert.match(field, /if \(options && options\.length <= MENU_MAX\) \{[\s\S]*?<select/)
  assert.match(field, /role="combobox"/)
  // A required field that is emptied shows its choice again.
  assert.match(field, /if \(!required && query !== null && !query\.trim\(\) && value\) onChange\(null\)/)
})

test('a return finds its receipt or shipment on the server and reads its lines once it is chosen', async () => {
  const form = await read('src/modules/inventory/returns/ReturnCreate.tsx')
  assert.match(form, /new URLSearchParams\(\{ type: returnType, \.\.\.\(text \? \{ q: text \} : \{\}\) \}\)/)
  assert.match(form, /readSource\(returnType, option\.value\)/)
  // Cancel is the one way back, also when the page was opened by its address.
  assert.doesNotMatch(form, /<BackLink/)
  assert.match(form, /window\.history\.state\?\.idx > 0 \? navigate\(-1\) : navigate\("\/app\/inventory\/returns\/requests"\)/)
})

test('a transfer asks from and to first, then what and how many', async () => {
  const form = await read('src/modules/inventory/InventoryOperationsWorkbench.tsx')
  const at = ['来源仓库', '目标仓库', '物料', '数量', '来源库位', '目标库位'].map((label) => form.indexOf(`label={copy("${label}")}`, form.indexOf('data-testid="transfer-create"')))
  assert.ok(at.every((place) => place > 0), String(at))
  assert.deepEqual(at, [...at].sort((a, b) => a - b))
})
