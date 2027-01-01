import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { STOCK_REFUSALS } from '../../src/modules/inventory/stockRefusals.ts'
import { RECEIVING_CODES } from '../../src/modules/procurement/receivingRefusals.ts'
import { apiErrorText } from '../../src/lib/apiErrorText.ts'

// A refused stock document, receipt, sales order or decision says why in the
// interface language. The codes are read from the server, so a new one needs
// its sentence here, or a word on why nobody meets it.
// Not found, changed by someone else and other codes every page meets.
const shared = (code) => apiErrorText({ code }, 'en-US', ['', ''])
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const codesIn = (pattern, ...files) => [...new Set(files.flatMap((file) => [...read(file).matchAll(pattern)].map((match) => match[1])))].sort()
const wordsMissing = (codes, words, neverMet = {}) => codes.filter((code) => !words(code) && !shared(code) && !neverMet[code])

function bothLanguages(words) {
  for (const [code, [english, chinese]] of Object.entries(words)) {
    assert.match(english, /^[A-Z][^一-鿿]+\.$/, code)
    assert.match(chinese, /[一-鿿].*。$/, code)
    assert.doesNotMatch(`${english}${chinese}`, /[A-Z]+_[A-Z]+/, code)
  }
}

test('every reason a transfer, count or adjustment is refused has a sentence', () => {
  bothLanguages(STOCK_REFUSALS)
  const codes = codesIn(/["']((?:TRANSFER|COUNT|ADJUSTMENT|INVENTORY|STOCK_COUNT)_[A-Z_]+)["']/g,
    'server/domain/inventory-operations-command-service.mjs', 'server/domain/inventory-operations-policy.mjs')
  assert.ok(codes.length > 20)
  assert.deepEqual(wordsMissing(codes, (code) => STOCK_REFUSALS[code]), [])
  // One table serves the plan and the refused command.
  const copy = read('src/modules/inventory/inventoryOperationsCopy.ts')
  assert.match(copy, /issueText: .*STOCK_REFUSALS\[code\]/)
  assert.match(copy, /apiErrorText\(reason, language, \[.*\], STOCK_REFUSALS\)/)
})

test('when someone else was first, the document is read again and typed counts stay', () => {
  const page = read('src/modules/inventory/InventoryOperationsWorkbench.tsx')
  assert.match(page, /if \(isConflict\(reasonValue\)\) await load\(\);\s*setError\(errorText\(reasonValue, "操作失败"\)\)/)
  assert.match(page, /isConflict\(reasonValue\)\s*\? await load\(Object\.fromEntries\(changedCounts\.map/)
})

test('every reason a receipt is refused has a sentence', () => {
  bothLanguages(RECEIVING_CODES)
  const codes = codesIn(/fail\('(RECEIVING_[A-Z_]+)'/g, 'server/domain/receiving-draft-command-service.mjs')
  assert.ok(codes.length > 10)
  assert.deepEqual(wordsMissing(codes, (code) => RECEIVING_CODES[code], { RECEIVING_VERSION_REQUIRED: 'the page always sends the version it read' }), [])
  assert.match(read('src/modules/procurement/procurementErrors.ts'), /\.\.\.RECEIVING_CODES,/)
  // What a posting preview explains, the refused posting explains too.
  assert.match(read('src/modules/receiving/ReceivingPostingWorkbench.tsx'), /ERROR_COPY\[error\.code \|\| ""\] \|\| ISSUE_COPY\[error\.code \|\| ""\]/)
})

test('every reason a sales order is refused has a sentence', () => {
  const page = read('src/modules/sales/OutboundWorkbench.tsx')
  const table = page.slice(page.indexOf('const codeMessages'), page.indexOf('const Section = '))
  const english = read('src/modules/sales/outboundCopy.ts')
  const own = new Map([...table.matchAll(/"([A-Z_]+)":\s*"([^"]+)"/g)].map((match) => [match[1], match[2]]))
  for (const [code, chinese] of own) assert.ok(english.includes(`"${chinese}":`), `${code} has no English`)
  const panel = read('src/modules/sales/orderChange.ts')
  const codes = codesIn(/['"](SALES_ORDER_[A-Z_]+)['"]/g,
    'server/domain/sales-order-revision.mjs', 'server/domain/sales-order-close.mjs', 'server/domain/sales-order-workbench-service.mjs')
  assert.ok(codes.length > 15)
  assert.deepEqual(wordsMissing(codes, (code) => own.has(code) || panel.includes(`${code}: [`), {
    SALES_ORDER_CLOSE_REASON_REQUIRED: 'the dialog asks for the reason before it sends',
    SALES_ORDER_CLOSE_NOTE_REQUIRED: 'the dialog asks for the note before it sends',
    SALES_ORDER_LINE_DUPLICATED: 'the form sends each line once',
  }), [])
})

test('an answer to a decision says what it still needs', () => {
  const page = read('src/modules/overview/DecisionCards.tsx')
  for (const code of ['DECISION_NOTE_REQUIRED', 'DECISION_NOTE_TOO_LONG', 'DECISION_REASON_INVALID', 'DECISION_RETURN_DAY_INVALID']) assert.match(page, new RegExp(`${code}: \\["[^"]+\\.", "[^"]+。"\\]`))
})
