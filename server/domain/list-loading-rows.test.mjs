import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// A list on its way shows grey rows where its records will stand, never a
// line of text in an empty card.
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

test('a list, in a table or not, loads as grey rows that a screen reader hears as words', () => {
  const layout = read('src/components/ui/listLayout.tsx')
  assert.match(layout, /if \(content\.state === "loading"\) return <tr data-testid=\{testId\}><td colSpan=\{colSpan\} className="!p-0"><LoadingRows rows=\{rows\} \/><\/td><\/tr>;/)
  assert.match(layout, /if \(content\.state === "loading"\) return <div data-testid=\{testId\}><LoadingRows rows=\{rows\} \/><\/div>;/)
  assert.match(layout, /<div role="status" className=\{`fc-loading-rows \$\{className\}`\}/)
  assert.match(layout, /<span className="sr-only">\{label \|\| say\("loading"\)\}<\/span>/)
  assert.match(layout, /key=\{index\} aria-hidden="true"/)
})

test('they wait a moment before they show, and stand still for someone who asked for less motion', () => {
  const css = read('src/styles/theme.css')
  assert.match(css, /\.fc-loading-rows \{ animation: fc-loading-rows-in 0\.25s ease-out 0\.15s both; \}/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+\.fc-overlay-enter, \.fc-dialog-enter, \.fc-drawer-enter, \.fc-skeleton\b[^{]*\{ animation: none !important; \}/)
})

test('Today and the reorder list load the same way', () => {
  assert.equal((read('src/modules/overview/Page.tsx').match(/<LoadingRows rows=\{3\} label=\{t\("loading"\)\} \/>/g) || []).length, 2)
  assert.match(read('src/modules/inventory/ReorderListPage.tsx'), /state === "loading" && <Card className="p-1\.5"><LoadingRows label=\{t\("loading"\)\} \/><\/Card>/)
})
