import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const form = read('src/modules/master-data/ItemForm.tsx')
const page = read('src/modules/master-data/ItemMasterWorkbench.tsx')
const list = (name) => [...form.match(new RegExp(`const ${name} = \\[([^\\]]+)\\]`))[1].matchAll(/"(\w+)"/g)].map((row) => row[1])

test('every field of an item is on its form, once', () => {
  const fields = [...read('src/modules/master-data/itemFields.ts').matchAll(/^ {2}\["(\w+)", "[^"]+"\],$/gm)].map((row) => row[1])
  const shown = ['BASIC', 'STOCK', 'PURCHASING', 'MORE'].flatMap(list)
  assert.equal(fields.length, 20)
  assert.deepEqual([...shown].sort(), [...fields].sort())
})

test('every reason the server refuses an item for has its words on the form, in both languages', () => {
  const server = read('server/domain/master-data-commands.mjs')
  const rules = server.slice(server.indexOf('function numberField('), server.indexOf('// ---------------------------------------------------------------- customers'))
  const codes = new Set([...rules.matchAll(/'([A-Z][A-Z_]+_[A-Z_]+)'/g)].map((row) => row[1]))
  // Not reachable from the form: the SKU is never sent on an edit, the status
  // is a list, the supplier is set on its own page, and a version or a missing
  // item is about the save as a whole (apiErrorText).
  for (const code of ['SKU_LOCKED', 'STATUS_INVALID', 'SUPPLIER_NOT_FOUND', 'SUPPLIER_INACTIVE', 'VERSION_CONFLICT', 'NOT_FOUND', 'VALIDATION_ERROR']) codes.delete(code)
  assert.ok(codes.size >= 12, [...codes].join())
  const shared = read('src/lib/apiErrorText.ts')
  for (const code of codes) {
    assert.ok(new RegExp(`^ {2}${code}: \\["[^"]+", "[^"]*[\\u4e00-\\u9fff][^"]*"\\]`, 'm').test(form) || new RegExp(`^ {2}${code}: \\["`, 'm').test(shared), code)
  }
})

test('the item form follows the form standard, and its page keeps the field a refusal names', () => {
  for (const part of [/<FormHeader title=/, /<FormSection title=/, /<FormActionBar onCancel=/, /focusFirstInvalid\(formRef\.current\)/, /className=\{formGridClass\}/]) assert.match(form, part)
  // Save is never disabled to hide a missing field.
  assert.doesNotMatch(form, /disabled: /)
  assert.match(page, /cause instanceof ApiError \? \(cause\.details as ItemProblem\[\]\)\.filter\(\(row\) => row\.field\)/)
  // A saved item whose list could not be reread is not called unsaved.
  const save = page.slice(page.indexOf('const save = async () =>'), page.indexOf('if (editing)\n') > 0 ? page.indexOf('if (editing)\n') : page.indexOf('<ItemForm'))
  assert.doesNotMatch(save, /await load\(\)/)
})
