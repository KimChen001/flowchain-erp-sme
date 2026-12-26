import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Pages that only lead elsewhere are a short list, one line per place, not a
// large card per place (owner 12/26: no empty cards, no headings over nothing).

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

test('a line is one link as a whole, with nothing to press inside it', () => {
  const list = read('src/components/ui/LinkList.tsx')
  assert.match(list, /\{to \? <Link to=\{to\} className=\{`\$\{shape\} !no-underline`\}/)
  assert.doesNotMatch(list, /<button|onClick/)
  // The icon, the dot and the arrow are drawing only.
  assert.equal(list.match(/aria-hidden="true"/g)?.length, 3)
  const theme = read('src/styles/theme.css')
  assert.match(theme, /\.fc-link-line:hover \.fc-link-go \{ translate: 3px 0;/)
  // Nothing moves for a reader who asked for less motion.
  assert.match(theme, /@media \(prefers-reduced-motion: reduce\) \{\s*[^}]*\.fc-link-line, \.fc-link-go[^}]*\{ transition: none; \}/)
})

test('the pages that lead elsewhere use it', () => {
  for (const [path, id] of [
    ['src/modules/inventory/InventoryOperationsWorkbench.tsx', 'inventory-operations-links'],
    ['src/modules/reports/ReportLibraryV2.tsx', 'report-library-standard'],
    ['src/modules/overview/AiSuggestionsPage.tsx', 'ai-priorities-list'],
  ]) {
    const page = read(path)
    assert.match(page, new RegExp(`<LinkList testId="${id}"`), path)
    assert.doesNotMatch(page, /打开工作台 →"\)|t\("打开报表"\)/, path)
  }
})

test('Ending soon counts its three states in number cards, their meaning in the tooltip', () => {
  const page = read('src/modules/contracts/ContractsListPage.tsx')
  assert.match(page, /ENDING_STATES\.map\(\(value\) => <ActionableMetricCard key=\{value\} label=\{t\(STATE_LABEL\[value\]\)\}/)
  assert.match(page, /description=\{t\(STATE_EXPLANATION\[value\] \|\| ""\)\}/)
})
