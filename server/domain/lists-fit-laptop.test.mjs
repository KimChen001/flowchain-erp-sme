// Lists fit a 1366 px laptop screen (UI check 12/23): the list card is
// 1,092 px wide there, so no list may ask for more, or its last columns slide
// under the Actions column.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const read = (path) => readFileSync(join(import.meta.dirname, '..', '..', path), 'utf8')
const CARD = 1092

test('the purchase order columns add up to a laptop list card', () => {
  const page = read('src/modules/purchasing/Page.tsx')
  const start = page.indexOf('min-w-[1090px] table-fixed')
  assert.ok(start > 0)
  const head = page.slice(start, page.indexOf('</thead>', start))
  const widths = [...head.matchAll(/ w-\[(\d+)px\]/g)].map((match) => Number(match[1]))
  assert.equal(widths.length, 8)
  assert.ok(widths.reduce((sum, width) => sum + width, 0) <= CARD)
})

test('no list table asks for more than the card, and laptops get tighter cells', () => {
  for (const [path, anchor] of [
    ['src/modules/procurement/ProcurementWorkbench.tsx', 'procurement-work-queue'],
    ['src/modules/srm/Page.tsx', 'const SHORT_HEADERS'],
    ['src/modules/inventory/ReorderListPage.tsx', 'const cell = '],
  ]) {
    const page = read(path)
    const minimum = page.slice(page.indexOf(anchor)).match(/<table className=(?:\{`|")w-full min-w-\[(\d+)px\]/)
    assert.ok(minimum && Number(minimum[1]) <= CARD, path)
  }
  assert.match(read('src/styles/theme.css'), /@media \(min-width: 640px\) and \(max-width: 1439px\) \{\s+table :is\(th, td\)\.px-4 \{ padding-inline: 12px; \}/)
})
