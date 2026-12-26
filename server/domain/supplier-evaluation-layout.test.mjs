import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The Supplier evaluation table fits its card from about 750 px up (owner
// 12/26): the supplier's name, code and owner share one column and the tier is
// its own button, so there is no Actions column to cover the last figures.
const page = readFileSync(new URL('../../src/modules/srm/SupplierEvaluationPage.tsx', import.meta.url), 'utf8')
const lines = page.split('\n')
const px = (line, prefix) => Number((line.match(new RegExp(`${prefix}-\\[(\\d+)px\\]`)) || [])[1])

test('the table fits the card of a 750 px window', () => {
  const table = lines.find((line) => line.includes('data-testid="supplier-evaluation-table"') && line.includes('<table'))
  assert.ok(table, 'table not found')
  assert.ok(px(table, 'min-w') <= 690, `table min width ${px(table, 'min-w')}`)
  assert.doesNotMatch(page, /sticky right-0/)
  assert.doesNotMatch(page, /t\("Actions"\)/)
})

test('the supplier column holds the name over the code and the owner, and narrows on a small window', () => {
  const cell = lines.find((line) => line.includes('row.supplierName, under') && line.includes('<td'))
  assert.ok(cell, 'supplier cell not found')
  assert.match(cell, /max-w-\[160px\] min-\[900px\]:max-w-\[280px\]/)
  assert.match(page, /const under = \[row\.supplierCode, row\.businessOwner\?\.name\]/)
})

test('between a phone and a tablet the header lets go of the right edge with its column', () => {
  const css = readFileSync(new URL('../../src/styles/theme.css', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const rule = css.slice(css.indexOf('/* Phones and small tablets: a sticky right column'))
  assert.match(rule.slice(0, 900), /td\.sticky\.right-0 \{\n    position: static;\n    right: auto;/)
})

test('the six figure columns use tighter padding and a 72 px floor', () => {
  const header = lines.find((line) => line.includes('METRIC_HEADERS.map'))
  assert.match(header, /!px-3/)
  assert.ok(px(header, 'min-w') <= 72)
  const figureCells = lines.filter((line) => line.includes('tdNumericRightClass') && line.includes('<td'))
  assert.equal(figureCells.length, 6)
  for (const cell of figureCells) assert.match(cell, /!px-3/)
})
