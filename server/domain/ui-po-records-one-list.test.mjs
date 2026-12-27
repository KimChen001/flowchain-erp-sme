import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(path, 'utf8')
const page = read('src/modules/purchasing/Page.tsx')

test('the order\'s records are the lines of one card, which is gone with none of them', () => {
  const list = page.slice(page.indexOf('<FoldList data-testid="po-records">'), page.indexOf('</FoldList>'))
  for (const part of ['<PurchaseOrderPromiseDates', '<PurchaseOrderRevisionHistory', '<SupplierReplies', 'testId="po-receipt-lines"', 'testId="po-invoice-lines"', 'testId="po-match-lines"', '<DocumentHistoryPanel']) assert.ok(list.includes(part), part)
  assert.doesNotMatch(list, /<Card\b/)
  const ui = read('src/components/ui/index.tsx')
  assert.match(ui, /export function FoldList[\s\S]{0,400}empty:hidden/)
  // Anywhere else a fold is still a card of its own.
  assert.match(ui, /useContext\(FoldListContext\) \? <div \{\.\.\.props\}>\{children\}<\/div> : <Card \{\.\.\.props\}>/)
  assert.match(read('src/modules/purchasing/components/PurchaseOrderRevisions.tsx'), /toggleTestId="po-revisions-toggle"/)
})

test('the header links only to where the order came from, and one step stands out', () => {
  const links = page.slice(page.indexOf('const relatedLinks = ['), page.indexOf('const otherSteps = ['))
  assert.match(links, /key: "source-pr"/)
  assert.match(links, /key: "source-rfq"/)
  assert.doesNotMatch(links, /查看收货单|查看采购发票|查看三单匹配/)
  // The document is in the row while there is something to send (an approved
  // order, a change) and once nothing can be received; the invoice once it
  // comes next.
  assert.match(page, /testId: "record-bill"[^\n]*shown: !receivable && !approved, next: true/)
  assert.match(page, /testId: "po-open-document"[^\n]*shown: approved \|\| unsentRevision\(selectedPO\) \|\| !\(receivable \|\| notYetApproved\), next: false/)
  assert.match(page, /menu=\{orderChange\.item \|\| stepsInMenu\.length > 0 \?/)
  // The menu closes on a choice, so the change window stands outside it.
  assert.match(page, /\{orderChange\.dialog\}\s+<\/div>\}/)
  // What to do next is one line under the buttons, not a fact, and is gone
  // when the page says it already.
  assert.match(page, /\{nextAction && <p [^\n]*data-testid="po-next-action">\{nextAction\}<\/p>\}/)
  assert.doesNotMatch(page, /po-action-notes|copy\("当前下一步"\)/)
})
