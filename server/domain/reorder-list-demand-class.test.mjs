import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ABC_CLASSES, chosenClass, demandClasses, rowsOfClass } from '../../src/modules/inventory/reorderDemandClass.ts'

// The reorder list shows each item's A/B/C class and demand type beside its
// SKU, from the Demand & forecast overview (GET /api/inventory/demand), and
// offers a class filter, as planning tools do so a buyer can work through the
// A items first. The ranking stays by order-by day; nothing is ordered.

const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const page = source('src/modules/inventory/ReorderListPage.tsx')
const copy = source('src/modules/inventory/reorderListCopy.ts')

const overview = {
  status: 'ok',
  weeks: 52,
  abc: { status: 'ok', currency: 'GBP', a: 1, b: 1, c: 1 },
  rows: [
    { itemId: 'i-a', abc: 'A', pattern: 'smooth' },
    { itemId: 'i-b', abc: 'B', pattern: 'lumpy' },
    { itemId: 'i-c', abc: 'C', pattern: 'new' },
  ],
}

test('the classes come from the overview by item, with the weeks it covers', () => {
  const classes = demandClasses(overview)
  assert.equal(classes.weeks, 52)
  assert.equal(classes.classed, true)
  assert.equal(classes.noClassReason, null)
  assert.deepEqual(classes.byItem.get('i-a'), { abc: 'A', pattern: 'smooth' })
  assert.deepEqual(classes.byItem.get('i-c'), { abc: 'C', pattern: 'new' })
  assert.equal(classes.byItem.get('i-none'), undefined)
  assert.deepEqual(ABC_CLASSES, ['A', 'B', 'C'])
})

test('without A/B/C classes the rows keep their demand type and the reason is kept', () => {
  const classes = demandClasses({ ...overview, abc: { status: 'unavailable', reason: 'mixed_currency' }, rows: overview.rows.map((row) => ({ ...row, abc: null })) })
  assert.equal(classes.classed, false)
  assert.equal(classes.noClassReason, 'mixed_currency')
  assert.deepEqual(classes.byItem.get('i-b'), { abc: null, pattern: 'lumpy' })
  // A class in the address does not apply then.
  assert.equal(chosenClass('A', classes), '')
})

test('an overview with nothing to give leaves the list without classes', () => {
  assert.equal(demandClasses(null), null)
  assert.equal(demandClasses({ status: 'unavailable', reason: 'warehouse_scope', weeks: 52, rows: [] }), null)
  assert.equal(demandClasses({ status: 'unavailable', reason: 'history_truncated', weeks: 52, rows: [] }), null)
  assert.equal(demandClasses({ ...overview, rows: [] }), null)
})

test('a class filter keeps the rows of that class in their order; anything else keeps every row', () => {
  const classes = demandClasses(overview)
  const rows = [{ itemId: 'i-c' }, { itemId: 'i-x' }, { itemId: 'i-a' }, { itemId: 'i-b' }]
  assert.equal(chosenClass('B', classes), 'B')
  assert.equal(chosenClass('b', classes), '')
  assert.equal(chosenClass('D', classes), '')
  assert.equal(chosenClass(null, classes), '')
  assert.equal(chosenClass('A', null), '')
  assert.deepEqual(rowsOfClass(rows, 'A', classes), [{ itemId: 'i-a' }])
  assert.deepEqual(rowsOfClass(rows, 'C', classes), [{ itemId: 'i-c' }])
  assert.equal(rowsOfClass(rows, '', classes), rows)
  assert.equal(rowsOfClass(rows, 'A', null), rows)
})

test('the page reads the classes beside the list and shows them by the SKU', () => {
  assert.match(page, /apiJson<DemandOverviewReply>\("\/api\/inventory\/demand"\)\.then\(\(reply\) => setClasses\(demandClasses\(reply\)\)\)\.catch\(\(\) => setClasses\(null\)\);/)
  assert.match(page, /const classFilter = chosenClass\(searchParams\.get\("class"\), classes\);/)
  assert.match(page, /const byClass = rowsOfClass\(bySupplier, classFilter, classes\);/)
  assert.match(page, /\}, \[list, supplierFilter, query, classFilter, classes\]\);/)
  assert.match(page, /usePagedRows\(rows, PAGE_SIZE, `\$\{supplierFilter\}\|\$\{query\}\|\$\{classFilter\}`\)/)
  assert.match(page, /<span className="font-semibold">\{row\.sku\}<\/span>\s*\{classText\(row\.itemId\) && <span className=\{`\$\{small\} whitespace-nowrap`\} style=\{\{ color: A\.sub \}\} data-testid=\{`reorder-class-\$\{row\.sku\}`\}>\{classText\(row\.itemId\)\}<\/span>\}/)
  // The filter only where items have classes, with each class's row count.
  assert.match(page, /\{classes\?\.classed && \(\s*<label className="flex items-center gap-2 text-xs">\s*<span className="font-semibold">\{t\("classFilter"\)\}<\/span>/)
  assert.match(page, /data-testid="reorder-list-class-filter"[\s\S]*?onChange=\{\(event\) => setParam\("class", event\.target\.value\)\}[\s\S]*?className="rounded-md border px-2 py-1 max-sm:h-9"/)
  assert.match(page, /\{ABC_CLASSES\.map\(\(abc\) => <option key=\{abc\} value=\{abc\}>\{t\("classOption", \{ abc, n: classCounts\(abc\) \}\)\}<\/option>\)\}/)
  // The method says where the classes come from, or why there are none.
  assert.match(page, /data-testid="reorder-list-class-rule"/)
  assert.match(page, /NO_CLASS_KEYS: Record<string, ItemDemandCopyKey> = \{ missing_price: "abcMissingPrice", mixed_currency: "abcMixedCurrency" \}/)
  // The export carries the class and demand type the rows show.
  assert.match(page, /\.\.\.\(classes\?\.classed \? \{ \[t\("exportClass"\)\]: classes\.byItem\.get\(row\.itemId\)\?\.abc \?\? "" \} : \{\}\),/)
  assert.match(page, /\.\.\.\(classes \? \{ \[t\("exportPattern"\)\]: patternText\(row\.itemId\) \} : \{\}\),/)
})

test('the new reorder list words are in English and Chinese', () => {
  const [en, zh] = copy.split('"zh-CN": {')
  for (const key of ['classFilter', 'allClasses', 'classTag', 'classOption', 'classRule', 'patternRule', 'exportClass', 'exportPattern']) {
    assert.match(en, new RegExp(`\\n    ${key}: "`), `en ${key}`)
    assert.match(zh, new RegExp(`\\n    ${key}: "`), `zh ${key}`)
  }
  assert.match(en, /classTag: "Class \{abc\}"/)
  assert.match(zh, /classTag: "\{abc\} 类"/)
  assert.match(zh, /classOption: "\{abc\} 类（\{n\}）"/)
  // The A/B/C shares match the overview's (item-demand-overview.mjs ABC_SHARES).
  assert.match(en, /first 80% of sales value, B the next 15%, C the rest/)
  assert.match(zh, /A 类是占销售额前 80% 的物料，B 类是其后 15%，C 类是其余/)
})
