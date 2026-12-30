import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = async (path) => (await readFile(new URL(`../../${path}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

// On a 728 px window the search row of purchase orders, sales orders, items
// and suppliers broke in two, and its second half was mostly empty.
test('Import folds to its icon beside Refresh and Export on a narrow window, and keeps its name', async () => {
  const link = await read('src/modules/master-data/DataImportLink.tsx')
  assert.match(link, /title=\{named \? undefined : name\}/)
  assert.match(link, /<span className=\{named \? undefined : "max-lg:sr-only"\}>\{name\}<\/span>/)
  // With no record yet there is room, and nothing beside it to read it by.
  for (const path of ['src/modules/purchasing/Page.tsx', 'src/modules/sales/OutboundWorkbench.tsx']) {
    const page = await read(path)
    assert.equal(page.match(/<DataImportLink named /g)?.length, 1, path)
    assert.match(page, /<ExportButton [^\n]*\n\s*<DataImportLink type=/, `${path}: Refresh, Export, Import`)
  }
})

test('a purchase order number is never cut off: its column leaves room for the box beside it', async () => {
  // 168 px: 24 of padding, 24 for the box, and a whole number beside them.
  assert.match(await read('src/modules/purchasing/Page.tsx'), /w-\[40%\] min-w-\[168px\] max-w-0`\}>\s+<div className="flex items-center">\s+\{bulk\.tick\(order\)\}/)
})

test("the suppliers' search is the shared one, and their order is kept on the way back", async () => {
  const page = await read('src/modules/srm/Page.tsx')
  assert.match(page, /<Field label=\{copy\("Search"\)\}>\s*<input aria-label=\{copy\("搜索供应商"\)\}/)
  assert.match(page, /\[sortBy, setSortBy\] = usePlaceState<[^>]*>\("sort", "name"\)/)
})

test("a customer's bar on the aging page is the split of what that customer owes", async () => {
  const page = await read('src/modules/finance/ReceivablesAgingPage.tsx')
  assert.doesNotMatch(page, /weight\(largest\)/)
  assert.match(page, /<span className="flex h-1\.5 w-full min-w-16 max-w-28 [^"]*" aria-hidden="true">\s*<Split buckets=\{row\.buckets\}/)
})
