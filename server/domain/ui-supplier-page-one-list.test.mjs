import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(path, 'utf8')
const page = read('src/modules/srm/Page.tsx')
const between = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))

test('a supplier\'s header holds its name, Edit, the menu and the tabs', () => {
  const header = between(page, 'data-testid="supplier-detail-header"', '</Card>')
  assert.match(header, /role="tablist" aria-label=\{selected\.supplierName\}/)
  assert.ok(between(header, 'testId="supplier-more"', '</RowMenu>').includes('data-testid="supplier-toggle-active"'))
  // In use is the usual case, so it has no chip; the tier is the first line under the header, said once.
  assert.match(header, /\{selected\.status !== "active" && <StatusChip/)
  assert.doesNotMatch(header, /<TierChip/)
})

test('facts, tier, owner and risks are one list; the tables fill their cards', () => {
  const activity = read('src/modules/srm/supplierActivity.tsx')
  assert.equal((activity.match(/<FoldList data-testid="supplier-facts">\{lead\}/g) || []).length, 2)
  assert.match(activity, /toggleTestId="supplier-risks-toggle"/)
  assert.match(between(page, 'lead={<>', '</>}'), /recordedFacts[\s\S]*<SupplierTierPanel/)
  assert.match(read('src/modules/srm/SupplierTier.tsx'), /<FoldCard data-testid="supplier-tier-panel" toggleTestId="supplier-tier-toggle"/)
  assert.doesNotMatch(activity, /mt-3 \$\{tableScrollClass\}/)
})
