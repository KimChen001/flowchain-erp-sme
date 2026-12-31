import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The Reorder list is a list of lines, as Today's is, not a table of eight
// columns (owner 12/26: no boxes in boxes, rows that open in place). A line
// says what to order, how far the stock position is from the reorder point and
// by when; every input behind it is one press away.

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const page = read('src/modules/inventory/ReorderListPage.tsx')
const copy = read('src/modules/inventory/reorderListCopy.ts')
const theme = read('src/styles/theme.css')
const between = (from, to) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)))

test('a row is one line in Today\'s list style, with no table to scroll sideways', () => {
  assert.doesNotMatch(page, /<table|overflow-x-auto|useMediaQuery/)
  assert.match(page, /<ul className="fc-task-list" data-testid="reorder-rows">/)
  assert.match(page, /className="fc-task-line fc-stock-line"/)
  // The lines size by the card, not the window.
  assert.match(page, /<Card className="@container p-1\.5">/)
  for (const width of ['540px', '820px']) assert.match(theme, new RegExp(`@container \\(min-width: ${width}\\) \\{\\s*\\.fc-task-line\\.fc-stock-line`))
})

test('what needs a person\'s eye stays on the closed line', () => {
  const line = between('className="fc-task-line fc-stock-line"', '<Reveal open={open}>')
  for (const id of ['reorder-flags', 'reorder-requested', 'reorder-order-by', '`reorder-create-request-', '`reorder-select-', '`reorder-open-']) assert.ok(line.includes(id), id)
  assert.match(line, /<PositionBar row=\{row\} t=\{t\} \/>/)
  // The whole line opens, but a press on its button, link or tick box does only that.
  assert.match(line, /closest\("a,button,input,label"\)/)
  assert.match(line, /aria-expanded=\{open\} aria-label=\{t\(open \? "closeRow" : "openRow", \{ sku: row\.sku \}\)\}/)
})

test('an opened row prints every input the date is worked out from', () => {
  const facts = between('<Reveal open={open}>', '</Reveal>')
  for (const id of ['reorder-stock', 'reorder-point', 'reorder-demand', 'reorder-supplier', 'reorder-quantity', '`reorder-class-', '`reorder-order-up-to-', '`reorder-order-minimum-']) assert.ok(facts.includes(id), id)
  assert.match(page, /\[\["colOnHand", row\.onHand\], \["colReserved", row\.reserved\], \["colIncoming", row\.incoming\], \["colRequested", row\.requested \?\? 0\], \["colBackorders", row\.backorders \?\? 0\], \["colPosition", row\.position\]\]/)
  assert.match(facts, /<SuggestedReorderPoint /)
  assert.match(facts, /key === "colIncoming" && nextDue && .*data-testid="reorder-next-due"/)
})

test('a line says how long the stock lasts and what is on hand and on order; an opened row how far the position is from the reorder point', () => {
  const words = between('function stockDaysText', 'function Fact')
  for (const key of ['stockDays', 'stockUnderOneDay', 'stockNone', 'stockDaysUnknown', 'onHandNow', 'onOrderNow', 'positionOfPoint', 'shortBy', 'aboveBy', 'atPoint']) {
    assert.ok(words.includes(`"${key}"`), key)
    assert.equal(copy.match(new RegExp(`\\b${key}: "`, 'g'))?.length, 2, key)
  }
  assert.match(between('<Reveal open={open}>', '</Reveal>'), /data-testid="reorder-from-point"[^>]*>\{fromPoint\(row, t\)\}/)
  // The drawing itself is left out for a screen reader.
  assert.match(between('function PositionBar', 'function Fact'), /aria-hidden="true"/)
})

test('orange marks what is due now and what was left out of the count, and nothing else on a line', () => {
  const bar = between('function PositionBar', 'function Fact')
  assert.equal(bar.match(/A\.orange/g).length, 1, 'the bar itself')
  const line = between('className="fc-task-line fc-stock-line"', '<Reveal open={open}>')
  assert.match(line, /COUNTED_FLAGS\.has\(flag\.code\) \? A\.sub : A\.orange/)
  assert.match(page, /COUNTED_FLAGS = new Set\(\["po_line_late", "po_line_no_due_day"\]\)/)
  // Fifty lines with the same step: words, a button once the line is pointed at.
  assert.match(theme, /\.fc-stock-line \.fc-task-act > a \{ background: transparent; \}/)
})

// The dialog once listed bare codes ("22151: 483 pcs → 67 pcs") in list order,
// all or nothing, and what failed could only be closed.
test('adopting suggestions names each item, puts the largest change first and lets a row be left out', () => {
  const dialog = page.slice(page.indexOf('function AdoptSuggestionsDialog('), page.indexOf('\n}\n', page.indexOf('function AdoptSuggestionsDialog(')))
  assert.match(dialog, /\.sort\(\(a, b\) => Math\.abs\(pointChange\(b\) \?\? 0\) - Math\.abs\(pointChange\(a\) \?\? 0\)\)/)
  assert.match(dialog, /\{row\.itemName \|\| row\.sku\}/)
  assert.match(dialog, /type="checkbox"/)
  assert.match(dialog, /disabled=\{running \|\| !chosen\.length\}/)
  // What could not be set stays in the list, with its reason beside it.
  assert.match(dialog, /setLeft\(left\.filter\(\(row\) => !saved\.includes\(row\)\)\)/)
  assert.match(dialog, /reorder-adopt-failure-/)
  // The rows say what changes; no paragraph explains it.
  assert.doesNotMatch(dialog, /<p[ >]|adoptIntro/)
})
