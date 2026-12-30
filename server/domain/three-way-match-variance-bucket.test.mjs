import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildProcurementSummary, buildProcurementThreeWayMatches } from './procurement-read-model.mjs'
import { matchReason, matchResultOf } from '../../src/modules/procurement/threeWayMatchResult.ts'

// The three-way match list's Variances card and ?result=variance (a follow-up
// to design audit B2, 2026-11-18). On the UCI walkthrough data the cards read
// "Matched 325 / Variances 7": six auto-matched invoices with a variance inside
// the tolerance (£0.10 to £0.98) were counted with the one held exception.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

const invoice = (id, overrides) => ({
  id, invoiceNumber: id, supplier: 'Supplier', relatedPo: 'PO-1', relatedGrn: 'GRN-1',
  amount: 100, currency: 'GBP', varianceAmount: 0, workflowStatus: 'matched', ...overrides,
})
const data = {
  purchaseOrders: [{ po: 'PO-1', supplier: 'Supplier', amount: 100, currency: 'GBP' }],
  receivingDocs: [],
  supplierInvoices: [
    // Matched inside the tolerance: the database read says 自动匹配 for a stored "matched".
    invoice('INV-AUTO-1', { amount: 100.98, varianceAmount: 0.98, matchStatus: '自动匹配' }),
    invoice('INV-AUTO-2', { amount: 100.1, varianceAmount: 0.1, matchStatus: 'matched' }),
    invoice('INV-EXACT', { matchStatus: '自动匹配' }),
    // Every difference approved.
    invoice('INV-APPROVED', { amount: 104, varianceAmount: 4, matchStatus: 'variance_approved', workflowStatus: 'approved' }),
    // The held exception (INV-SUP-22-0049 on the UCI walkthrough).
    invoice('INV-HELD', { amount: 112.5, varianceAmount: 12.5, matchStatus: 'exception', workflowStatus: 'exception', matchExceptions: { count: 1, open: 1, approved: 0, rejected: 0 } }),
    // Not matched yet.
    invoice('INV-WAITING', { matchStatus: '未匹配', workflowStatus: 'submitted' }),
  ],
}

test('a match inside the tolerance counts under Matched, not Variances, and keeps its variance on the list', () => {
  const rows = buildProcurementThreeWayMatches(data)
  const result = Object.fromEntries(rows.map((row) => [row.invoiceId, matchResultOf(row)]))
  assert.deepEqual(result, {
    'INV-AUTO-1': 'matched', 'INV-AUTO-2': 'matched', 'INV-EXACT': 'matched', 'INV-APPROVED': 'matched',
    'INV-HELD': 'variance', 'INV-WAITING': 'pending',
  })
  // The cards and ?result=variance read the same rule: one held exception.
  const count = (name) => rows.filter((row) => matchResultOf(row) === name).length
  assert.deepEqual({ matched: count('matched'), pending: count('pending'), variance: count('variance') }, { matched: 4, pending: 1, variance: 1 })
  assert.deepEqual(rows.filter((row) => matchResultOf(row) === 'variance').map((row) => row.invoiceId), ['INV-HELD'])
  // The Variance column still shows the actual amount.
  assert.equal(rows.find((row) => row.invoiceId === 'INV-AUTO-1').varianceAmount, 0.98)
  assert.equal(rows.find((row) => row.invoiceId === 'INV-AUTO-2').varianceAmount, 0.1)
  // The summary the API and the assistant read counts the same one exception.
  assert.equal(buildProcurementSummary(data).threeWayMatchExceptionCount, 1)
})

test('the match list counts its cards and filters its rows with that one rule', () => {
  const page = read('src/modules/procurement/ThreeWayMatchListPage.tsx')
  assert.match(page, /import \{ matchReason, matchResultOf, type MatchReasonLine, type MatchResult \} from "\.\/threeWayMatchResult";/)
  assert.match(page, /\(!result \|\| matchResultOf\(row\) === result\)/)
  assert.match(page, /const count = \(name: MatchResult\) => rows\.filter\(\(row\) => matchResultOf\(row\) === name\)\.length;/)
  // The variance amount no longer decides the result.
  assert.doesNotMatch(page, /Number\(row\.varianceAmount \|\| 0\) !== 0\) return "variance"/)
})

// The list's Status cell once said "Purchase order and invoice amounts differ.
// Review the variance before proceeding." in nine short lines, beside a status
// and an amount that already said it, and never what differed.
test('a match that does not agree says what differs, from its own lines', () => {
  const words = (language) => ({ language, money: (value) => `£${value.toFixed(2)}`, quantity: String })
  const reason = (lines, language = 'en-US') => matchReason(lines, words(language))
  const agreed = { itemName: 'Birthday Card', status: 'matched', poUnitPrice: 0.21, invoiceUnitPrice: 0.21 }
  const dearer = { itemName: 'Glass T-Light', status: 'price_variance', poUnitPrice: 0.63, invoiceUnitPrice: 0.65 }
  const over = { itemName: 'Cake Cases', status: 'quantity_variance', quantityVariance: 12 }

  assert.equal(reason([agreed, dearer]), 'Billed at £0.65, ordered at £0.63 · Glass T-Light')
  assert.equal(reason([agreed, dearer], 'zh-CN'), '开票单价 £0.65，订单单价 £0.63 · Glass T-Light')
  assert.equal(reason([over]), 'Billed for 12 more than received · Cake Cases')
  assert.equal(reason([{ ...dearer, status: 'price_and_quantity_variance', quantityVariance: 3 }]), 'Billed at £0.65, ordered at £0.63 · Billed for 3 more than received · Glass T-Light')
  // Several lines are counted; no one item is named for them.
  assert.equal(reason([dearer, dearer, over]), '2 lines not at the order price · Billed for 12 more than received')
  assert.equal(reason([{ status: 'amount_variance', sku: 'A-1' }, { status: 'po_line_unavailable', sku: 'B-1' }]), "1 line's amount differs from the order · 1 line not on the order")
  // A role that cannot see prices, and prices that read the same once rounded.
  assert.equal(reason([{ ...dearer, poUnitPrice: null, invoiceUnitPrice: null }]), '1 line not at the order price · Glass T-Light')
  assert.equal(reason([{ ...dearer, poUnitPrice: 0.648 }]), '1 line not at the order price · Glass T-Light')
  assert.equal(reason([agreed]), '')
  assert.equal(reason(undefined), '')

  // Both pages say it, in grey: the status beside it carries the color.
  const page = read('src/modules/procurement/ThreeWayMatchListPage.tsx')
  assert.doesNotMatch(page, /blockingReason|text-amber/)
  assert.match(page, /style=\{\{ color: A\.sub \}\} title=\{reason\} data-testid="three-way-match-reason"/)
  const detail = read('src/modules/procurement/ProcurementDocumentDetailPage.tsx')
  assert.match(detail, /\? matchReason\(matchLines, /)
  // The lines that differ come first, under the numbers they have on the invoice.
  assert.match(detail, /Number\(a\.status === "matched"\) - Number\(b\.status === "matched"\)/)
})
