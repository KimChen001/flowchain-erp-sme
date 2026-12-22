import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// UI self-check 12/20: on a 1024 px window the Reorder list page scrolled
// sideways by 31 px. The screen-reader-only "Below suggestion" labels in the
// table are absolutely positioned; with no positioned box around the table's
// scroll area they were placed against the page, past the window's edge. The
// scroll area is now the positioned box, so it clips them.

const page = readFileSync(new URL('../../src/modules/inventory/ReorderListPage.tsx', import.meta.url), 'utf8')

test('the reorder table scroll area is the positioned box for its screen-reader labels', () => {
  assert.match(page, /className="sr-only" data-testid="reorder-below-suggestion"/)
  assert.match(page, /<div className="relative overflow-x-auto">\s*<table className="w-full min-w-\[1080px\] text-xs">/)
  // No other horizontal scroll area on the page leaves the labels loose.
  assert.equal(page.match(/className="overflow-x-auto"/g), null)
})

// UI self-check 12/22: the page content is at most 1320 px wide (1137 px
// beside the sidebar in a 1440 px window), but six stock columns and "Order
// now" beside the day made the table about 1400 px, so "Create purchase
// request" sat out of view at every window width. The six quantities are now
// one Stock block (label over value, three columns; on a phone card label
// beside value, two columns), "Order now" sits under the day, and the action
// column stays in view as the table's other Actions columns do.
test('the reorder table fits the page: one Stock block, Order now under the day', () => {
  assert.match(page, /const columns: \(ReorderListCopyKey \| typeof STOCK_BLOCK\)\[\] = \["colOrderBy", "colItem", STOCK_BLOCK, "colReorderPoint", "colDemand", "colShortfall", "colSupplier", "colAction"\];/)
  assert.doesNotMatch(page, /STOCK_COLUMNS|stockCell/)
  assert.match(page, /key === STOCK_BLOCK \? \(phone \? null : t\("colStock"\)\) : t\(key\)/)
  assert.match(page, /<td className=\{cell\} data-testid="reorder-stock">/)
  assert.match(page, /<dl className=\{phone \? "grid grid-cols-2 gap-x-3 gap-y-0\.5" : "grid min-w-\[12\.5rem\] grid-cols-\[repeat\(3,minmax\(max-content,1fr\)\)\] gap-x-2 gap-y-0\.5"\}>/)
  assert.match(page, /<dd className=\{`whitespace-nowrap\$\{phone \? "" : " leading-4"\}\$\{key === "colPosition" \? " font-semibold" : ""\}`\}>/)
  assert.match(page, /<span className="mt-0\.5 block max-sm:mt-0"><Chip label=\{t\("orderNow"\)\}/)
  const copy = readFileSync(new URL('../../src/modules/inventory/reorderListCopy.ts', import.meta.url), 'utf8')
  assert.match(copy, /colStock: "Stock",/)
  assert.match(copy, /colStock: "库存",/)
})

test('the reorder table keeps its action column in view, like the other Actions columns', () => {
  assert.match(page, /index === columns\.length - 1 \? `\$\{lastCell\} sticky right-0 z-20 bg-white` : cell/)
  assert.match(page, /<td className=\{`\$\{lastCell\} sticky right-0 z-10 bg-white`\}>/)
  // theme.css marks such a column off and lets it scroll with the row below 768 px.
  const theme = readFileSync(new URL('../../src/styles/theme.css', import.meta.url), 'utf8')
  assert.match(theme, /\.fc-module-content table td\.sticky\.right-0 \{/)
})
