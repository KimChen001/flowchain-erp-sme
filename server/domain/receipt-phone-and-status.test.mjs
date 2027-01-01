import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { receiptPromisedDay } from './receiving-workbench-query-service.mjs'

// The receipt form and the receipt page on a phone, and what a posted
// receipt says about itself. The browser specs check the rendered pages.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const form = read('src/modules/procurement/ReceivingForm.tsx')
const page = read('src/modules/receiving/ReceivingPostingWorkbench.tsx')

test('below 768 px the receipt form draws each line as a card, the table above', () => {
  assert.match(form, /const phone = useMediaQuery\("\(max-width: 767\.98px\)"\)/)
  assert.match(form, /\{phone \? \(/)
  assert.match(form, /data-testid="receiving-form-cards"/)
  assert.match(form, /<FormLineCard key=\{view\.line\.id\}/)
  // The box has a tap target of at least 24 px on both.
  assert.match(form, /min-h-11 cursor-pointer items-center gap-3/)
  assert.match(form, /inline-flex h-7 w-7 cursor-pointer items-center justify-center/)
  // One set of controls, so each keeps its one name and its message.
  for (const name of ['tr("include")} ${line.sku}', 'tr("accepted")} ${line.sku}', 'tr("rejected")} ${line.sku}', 'tr("rejectionReason")} ${line.sku}', 'tr("location")} ${line.sku}']) {
    assert.equal(form.split(name).length - 1, 1, name)
  }
  assert.match(form, /invalidProps\(errorId\("reason"\), issue\.reason\)/)
})

test('a receipt line asks for what it needs: the reason only once something is rejected, and nothing off-screen', () => {
  // The reason opens with a rejected quantity, on both layouts, and one that is off the screen is not saved.
  assert.equal(form.split('<Reveal open={view.rejectsSome}>').length - 1, 2)
  assert.match(form, /rejectionReason: rejectsSome\(lines\[line\.id\]\) \? lines\[line\.id\]\.reason\.trim\(\) : ""/)
  // The table fits half a laptop screen, so Location is not cut off behind a sideways scroll.
  assert.match(form, /min-w-\[660px\]/)
  assert.doesNotMatch(form, /min-w-\[960px\]|overflow-x-auto rounded-lg border/)
  // Rejected goods come off the accepted ones until the person types their own.
  assert.match(form, /units\(accepted\) \+ units\(before\) === open && left >= 0n/)
  // A line with nothing open says so in place of its fields.
  assert.match(form, /nothingLeft: \["Nothing left to receive", "已无待收数量"\]/)
  // One box takes or leaves every line; the line's own box can always be cleared.
  assert.match(form, /aria-label=\{tr\("includeAll"\)\}/)
  assert.doesNotMatch(form, /disabled=\{!open\}/)
  // No line repeats where its quantity or its usual location came from.
  assert.doesNotMatch(form, /acceptedHint|locationStocked/)
})

test('the form says Save and submit: submitting does not post; whoever may post saves and posts', () => {
  assert.match(form, /saveSubmit: \["Save and submit", "保存并提交"\]/)
  assert.match(form, /savePost: \["Save and post", "保存并过账"\]/)
  assert.match(form, /submit=\{mayPost\s*\? \{ label: tr\("savePost"\)[^\n]*\n\s*: \{ label: tr\("saveSubmit"\)/)
  assert.doesNotMatch(form, /Save and submit for posting|保存并提交过账/)
})

test('a posted or reversed receipt shows one status, and its creation reads Recorded', () => {
  assert.match(page, /const settled = grn\.postingStatus === "posted" \|\| grn\.postingStatus === "reversed"/)
  // Since design audit U-17 that one status sits beside the number.
  assert.match(page, /const headerStatus = settled \? grn\.postingStatus : grn\.workflowStatus;/)
  assert.match(page, /testId="receipt-status"/)
  assert.match(page, /event\.postedFact && event\.event !== "receiving_created" \? say\("Posted", "已过账"\) : say\("Recorded", "已记录"\)/)
})

test('the receipt page shows the rejection reason, turns its lines into cards on a phone and puts Post first', () => {
  assert.match(page, /data-testid="receiving-line-rejection-reason"/)
  assert.match(page, /ref=\{listTableCardsRef\} data-testid="receiving-lines"/)
  // The item and its SKU are the first column, so they title the card; a column that is nothing on every line is left out.
  assert.match(page, /const showRejected = detail\.lines\.some\(\(line\) => some\(line\.rejectedQuantity\)\);/)
  assert.match(page, /const showBefore = detail\.lines\.some\(\(line\) => some\(line\.previouslyReceivedQuantity\)\);/)
  // The next step comes before Print: Submit for a draft, Post once submitted.
  const actions = page.slice(page.indexOf('The next step first'))
  const at = (marker) => actions.indexOf(marker)
  assert.ok(at('receiving-submit-draft') < at('receiving-print-sheet'))
  assert.ok(at('{operation === "post" && actionButton}') < at('receiving-print-sheet'))
  assert.match(page, /data-testid="receiving-ready-note"/)
})

test('a receipt is held against the earliest promised day of the order lines on it', () => {
  const po = {
    expectedDate: new Date('2026-12-20T12:00:00Z'),
    lines: [
      { id: 'a', metadata: { promisedDate: '2026-12-18' } },
      { id: 'b', metadata: null },
      { id: 'c', metadata: { promisedDate: '2026-12-01' } },
    ],
  }
  const receipt = (...ids) => ({ lines: ids.map((id) => ({ purchaseOrderLineId: id })) })
  assert.equal(receiptPromisedDay(receipt('a', 'b'), po), '2026-12-18')
  // A line without its own day has the order's; one not on the receipt does not count.
  assert.equal(receiptPromisedDay(receipt('b'), po), '2026-12-20')
  assert.equal(receiptPromisedDay(receipt('b'), { ...po, expectedDate: null }), null)
})
