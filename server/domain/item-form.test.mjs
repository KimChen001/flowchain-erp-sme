import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const form = read('src/modules/master-data/ItemForm.tsx')
const page = read('src/modules/master-data/ItemMasterWorkbench.tsx')
const customer = read('src/modules/master-data/CustomerForm.tsx')
const list = (name) => [...form.match(new RegExp(`const ${name} = \\[([^\\]]+)\\]`))[1].matchAll(/"(\w+)"/g)].map((row) => row[1])

test('every field of an item is on its form, once', () => {
  const fields = [...read('src/modules/master-data/itemFields.ts').matchAll(/^ {2}\["(\w+)", "[^"]+"\],$/gm)].map((row) => row[1])
  const shown = ['BASIC', 'STOCK', 'PURCHASING', 'MORE'].flatMap(list)
  assert.equal(fields.length, 20)
  assert.deepEqual([...shown].sort(), [...fields].sort())
})

test('every reason the server refuses a customer for has its words on the form, in both languages', () => {
  const server = read('server/domain/master-data-commands.mjs')
  const start = server.indexOf('export function customerInputIssues(')
  const rules = server.slice(start, server.indexOf('// ------', start))
  const codes = new Set([...rules.matchAll(/'([A-Z]+_[A-Z_]+)'/g)].map((row) => row[1]))
  // Not reachable from the form: the code is never sent on an edit, status,
  // currency and credit are lists, and the rest is about the whole save.
  for (const code of ['CODE_LOCKED', 'STATUS_INVALID', 'CREDIT_STATUS_INVALID', 'CURRENCY_INVALID', 'VERSION_CONFLICT', 'NOT_FOUND']) codes.delete(code)
  assert.deepEqual([...codes].sort(), ['CODE_REQUIRED', 'CODE_TOO_LONG', 'DUPLICATE_CODE', 'EMAIL_INVALID', 'NAME_REQUIRED'])
  for (const code of codes) assert.match(customer, new RegExp(`^ {2}${code}: \\["[^"]+", "[^"]*[\\u4e00-\\u9fff][^"]*"\\]`, 'm'), code)
})

// The page of a customer opens the same form, which returns to it.
test('a customer is edited from its own page as well as from the list', () => {
  assert.match(read('src/components/business/CustomerRelatedRecords.tsx'), /`\/app\/master-data\/customers\?\$\{new URLSearchParams\(\{ edit: customer\.code, returnTo: here,/)
  const list = read('src/modules/master-data/Page.tsx')
  assert.match(list, /const editingCode = tab === "customers" && canEditCustomers \? params\.get\("edit"\) \|\| "" : "";/)
  assert.match(list, /cameFrom \? navigate\(cameFrom\.to, \{ replace: true \}\) : setParams\(\{\}, \{ replace: true \}\)/)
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

test('the item and customer forms follow the form standard and keep the field a refusal names', () => {
  for (const source of [form, customer]) {
    for (const part of [/<FormHeader title=/, /<FormSection title=/, /<FormActionBar onCancel=/, /useRefusalFocus\(formRef, problems\)/, /className=\{formGridClass\}/]) assert.match(source, part)
    // Save is never disabled to hide a missing field.
    assert.doesNotMatch(source, /disabled: /)
  }
  for (const source of [page, customer]) assert.match(source, /setProblems\(problemsOf\(cause, /)
  // A saved item whose list could not be reread is not called unsaved.
  const save = page.slice(page.indexOf('const save = async () =>'), page.indexOf('if (editing)\n') > 0 ? page.indexOf('if (editing)\n') : page.indexOf('<ItemForm'))
  assert.doesNotMatch(save, /await load\(\)/)
})
