import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

// A form in a dialog is drawn by one component, Modal (components/ui): one
// frame, one close button, the keyboard kept inside it. These draw a layer of
// their own because they are not such a form.
const OWN_LAYER = new Map([
  ['src/app/FlowChainApp.tsx', 'the menu on a phone'],
  ['src/components/navigation/UnsavedChangesProvider.tsx', 'the question before leaving a page'],
  ['src/components/search/SearchPanel.tsx', 'search over the page'],
  ['src/components/ui/ConfirmDialog.tsx', 'a yes or no question'],
  ['src/components/ui/index.tsx', 'Modal itself'],
  ['src/modules/ai-assistant/Panel.tsx', 'the assistant on a phone'],
  ['src/modules/reports/BiDashboard.tsx', 'the drawer that arranges a dashboard'],
  ['src/modules/reports/VisualCard.tsx', 'a chart at full size'],
])

test('no page draws a dialog frame by hand', () => {
  const root = new URL('../../', import.meta.url)
  const files = readdirSync(new URL('src/', root), { recursive: true }).map((path) => `src/${path.replaceAll('\\', '/')}`).filter((path) => path.endsWith('.tsx'))
  const drawn = files.filter((path) => /className=(?:"|\{`)[^"`]*\bfixed inset-0\b/.test(readFileSync(new URL(path, root), 'utf8')))
  assert.deepEqual(drawn.filter((path) => !OWN_LAYER.has(path)), [])
  // The list stays true: a file that no longer draws one leaves it.
  assert.deepEqual([...OWN_LAYER.keys()].filter((path) => !drawn.includes(path)), [])
})
