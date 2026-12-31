import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { matchStatusAfterReview, MATCH_VARIANCE_APPROVED } from './operational-finance-command-service.mjs'
import { THREE_WAY_MATCH_RULE } from './operational-finance-policy.mjs'

// Round 7 of the UI review, finance: a match whose every difference is
// approved stops reading as an open variance; one decision closes a price
// difference and the amount difference it causes; the review, payment and
// invoice forms follow the form standard; a bill opened from an order with
// several receipts starts on the right one.

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
let loaded

async function load(entry) {
  loaded ||= (async () => {
    // Inside the checkout, so the externals resolve from its node_modules.
    await mkdir(path.resolve('node_modules/.cache'), { recursive: true })
    const dir = await mkdtemp(path.resolve('node_modules/.cache/flowchain-finance-review-'))
    const modules = {}
    for (const [name, file] of Object.entries({
      screens: 'src/modules/finance/SupplierInvoiceScreens.tsx',
      payments: 'src/modules/finance/PaymentRecords.tsx',
      controls: 'src/modules/finance/FinanceControls.tsx',
      variance: 'src/domain/procurement/variance-types.ts',
    })) {
      const outfile = path.join(dir, `${name}.mjs`)
      await build({
        entryPoints: [file], outfile, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', logLevel: 'silent',
        external: ['react', 'react-dom', 'react-router', 'lucide-react'],
      })
      modules[name] = await import(pathToFileURL(outfile).href)
    }
    return { modules, cleanup: () => rm(dir, { recursive: true, force: true }) }
  })()
  return (await loaded).modules[entry]
}

test.after(async () => {
  if (loaded) await (await loaded).cleanup()
})

test('a match is variance_approved once every exception on it is approved, and not before', () => {
  assert.equal(MATCH_VARIANCE_APPROVED, 'variance_approved')
  assert.equal(matchStatusAfterReview(['approved', 'approved']), 'variance_approved')
  assert.equal(matchStatusAfterReview(['approved']), 'variance_approved')
  assert.equal(matchStatusAfterReview(['approved', 'open']), null)
  assert.equal(matchStatusAfterReview(['approved', 'rejected']), null)
  assert.equal(matchStatusAfterReview([]), null)
  assert.equal(matchStatusAfterReview(undefined), null)
})

test('the review command records the resolved match on the match run and the invoice', () => {
  const source = read('server/domain/operational-finance-command-service.mjs')
  const review = source.slice(source.indexOf('async function reviewMatchException'), source.indexOf('async function previewReviewMatchException'))
  // The match row is locked, so two reviews of one match run in turn.
  assert.match(review, /lockTenantRow\(\s*tx,\s*"ThreeWayMatch"/)
  assert.match(review, /tx\.threeWayMatch\.update\(\{[\s\S]*?status: resolvedStatus/)
  // The invoice's match status changes; its own status and version do not.
  assert.match(review, /tx\.supplierInvoice\.updateMany\(\{[\s\S]*?matchStatus: "exception"[\s\S]*?data: \{ matchStatus: resolvedStatus \}/)
  assert.doesNotMatch(review, /supplierInvoice\.update(Many)?\(\{[\s\S]*?version: \{ increment/)
  // An empty resolution is refused with its own code and a sentence a person reads.
  assert.match(source, /MATCH_EXCEPTION_RESOLUTION_REQUIRED/)
  assert.doesNotMatch(source, /"resolution is required\."/)
})

test('match exception types read as differences in both languages', async () => {
  const { matchExceptionLabel } = await load('variance')
  assert.equal(matchExceptionLabel('price', 'en-US'), 'Price difference')
  assert.equal(matchExceptionLabel('quantity', 'en-US'), 'Quantity difference')
  assert.equal(matchExceptionLabel('amount', 'en-US'), 'Amount difference')
  assert.equal(matchExceptionLabel('price', 'zh-CN'), '价格差异')
  assert.equal(matchExceptionLabel('quantity', 'zh-CN'), '数量差异')
  assert.equal(matchExceptionLabel('amount', 'zh-CN'), '金额差异')
  // A variance code still reads as before; free text is shown as it is.
  assert.equal(matchExceptionLabel('price_variance', 'en-US'), 'Price variance')
  assert.equal(matchExceptionLabel('Freight surcharge', 'en-US'), 'Freight surcharge')
})

test('approving a price difference also approves the amount difference it alone causes', async () => {
  const { amountFollowingPrice, sortMatchExceptions, shownMatchStatus } = await load('screens')
  const lines = [{ id: 'L1', invoiceQuantity: '14.0000' }, { id: 'L2', invoiceQuantity: '5.0000' }]
  const price = { id: 'P1', matchLineId: 'L1', exceptionType: 'price', status: 'open', varianceValue: '0.1400', version: 0 }
  const amount = { id: 'A1', matchLineId: 'L1', exceptionType: 'amount', status: 'open', varianceValue: '1.9600', version: 0 }
  assert.equal(amountFollowingPrice(price, [amount, price], lines), amount)
  // An amount difference the price does not explain (a typed line total) stays its own decision.
  assert.equal(amountFollowingPrice(price, [{ ...amount, varianceValue: '2.5000' }, price], lines), null)
  // Another line's amount, an already reviewed one, or hidden figures: no link.
  assert.equal(amountFollowingPrice(price, [{ ...amount, matchLineId: 'L2' }, price], lines), null)
  assert.equal(amountFollowingPrice(price, [{ ...amount, status: 'approved' }, price], lines), null)
  assert.equal(amountFollowingPrice({ ...price, varianceValue: null }, [amount, price], lines), null)
  assert.equal(amountFollowingPrice({ ...price, status: 'rejected' }, [amount, price], lines), null)
  // Listed per line: quantity, price, then the amount it causes.
  const sorted = sortMatchExceptions([amount, { ...price }, { id: 'Q2', matchLineId: 'L2', exceptionType: 'quantity' }, { id: 'Q1', matchLineId: 'L1', exceptionType: 'quantity' }], ['L1', 'L2'])
  assert.deepEqual(sorted.map((entry) => entry.id), ['Q1', 'P1', 'A1', 'Q2'])
  // A match approved before the server recorded it still reads resolved.
  assert.equal(shownMatchStatus('exception', [{ status: 'approved' }, { status: 'approved' }]), 'variance_approved')
  assert.equal(shownMatchStatus('exception', [{ status: 'approved' }, { status: 'open' }]), 'exception')
  assert.equal(shownMatchStatus('exception', []), 'exception')
  assert.equal(shownMatchStatus('matched', []), 'matched')
})

test('a difference names its item, and the line it is on shows what was expected', async () => {
  const { expectedOnLine } = await load('screens')
  const match = {
    lines: [{ id: 'm1', supplierInvoiceLineId: 'l1' }, { id: 'm2', supplierInvoiceLineId: 'l2' }],
    exceptions: [
      { id: 'e1', matchLineId: 'm2', exceptionType: 'price', status: 'open', expectedValue: '0.6300' },
      { id: 'e2', matchLineId: 'm1', exceptionType: 'quantity', status: 'approved', expectedValue: '100' },
      { id: 'e3', matchLineId: null, exceptionType: 'price', status: 'open', expectedValue: '9' },
    ],
  }
  assert.equal(expectedOnLine(match, 'l2', 'price'), 0.63)
  assert.equal(expectedOnLine(match, 'l1', 'quantity'), 100)
  assert.equal(expectedOnLine(match, 'l1', 'price'), null)
  assert.equal(expectedOnLine(null, 'l1', 'price'), null)
  // A code alone sent the reader down the lines to find which item it was.
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  assert.match(screens, /const item = line\?\.itemName \|\| line\?\.sku;/)
  assert.match(screens, /\{expected\("price"\)\}<\/td>/)
})

test('a bill opened from an order with several receipts starts on the oldest one not yet invoiced', async () => {
  const { firstUnbilledReceipt } = await load('screens')
  // Entry data lists receipts newest first.
  const newer = { id: 'GRN-2', lines: [{ purchaseOrderLineId: 'POL-1', acceptedQuantity: '10.0000' }] }
  const older = { id: 'GRN-1', lines: [{ purchaseOrderLineId: 'POL-1', acceptedQuantity: '14.0000' }] }
  const order = (billed) => ({ lines: [{ id: 'POL-1', billedQuantity: billed }] })
  assert.equal(firstUnbilledReceipt(order('0'), [newer, older]), older)
  assert.equal(firstUnbilledReceipt(order('14.0000'), [newer, older]), newer)
  assert.equal(firstUnbilledReceipt(order('20.0000'), [newer, older]), newer)
  assert.equal(firstUnbilledReceipt(order('24.0000'), [newer, older]), null)
  // One receipt is chosen as before; none leaves the choice open.
  assert.equal(firstUnbilledReceipt(order('24.0000'), [older]), older)
  assert.equal(firstUnbilledReceipt(order('0'), []), null)
  assert.equal(firstUnbilledReceipt(null, [newer, older]), older)
  // A delivery rejected in full has nothing to bill (L1-14): never the start,
  // alone (the bill then opens before its receipt) or beside others.
  const rejected = { id: 'GRN-0', lines: [{ purchaseOrderLineId: 'POL-1', acceptedQuantity: '0.0000' }] }
  assert.equal(firstUnbilledReceipt(order('0'), [rejected]), null)
  assert.equal(firstUnbilledReceipt(order('0'), [newer, rejected]), newer)
  assert.equal(firstUnbilledReceipt(order('0'), [rejected, older]), older)
})

test('the new invoice form never says "No receipt to invoice" above listed receipts and hints at a price above the PO', () => {
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  assert.match(screens, /receipts\.length \? t\("finance\.chooseReceipt"\) : poId \? t\("finance\.noReceiptYet"\)/)
  assert.match(screens, /receipts\.length \? t\("finance\.billWithoutReceipt"\) : t\("finance\.billBeforeReceipt"\)/)
  assert.match(screens, /aboveOrderPrice: \["\+\{amount\} above the PO price", "比采购单价高 \{amount\}"\]/)
  // Both line tables turn into cards on a phone, titled by the item.
  assert.equal((screens.match(/ref=\{listTableCardsRef\}/g) || []).length, 2)
  assert.equal((screens.match(/data-card-title/g) || []).length, 2)
  // Units go through unitLabel, never as stored.
  assert.doesNotMatch(screens, /\{line\.unit \|\| ""\}/)
  // The server's English summary of the match is not shown.
  assert.doesNotMatch(screens, /\{data\.match\.blockingReason\}/)
})

test('the invoice page shows its dates, payment state and next step, and returns to payables', () => {
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  for (const testId of ['supplier-invoice-date', 'supplier-invoice-due-date', 'supplier-invoice-total-fact', 'supplier-invoice-pay', 'supplier-invoice-next', 'back-to-payables']) assert.match(screens, new RegExp(`data-testid="${testId}"`))
  assert.match(screens, /data\.paymentStatus \?\? \(payable && \["settled", "partially_settled"\]\.includes\(payable\.status\) \? payable\.status : null\)/)
  assert.match(screens, /const shownStatus = shownBillStatus\(\{ \.\.\.data, paymentStatus \}\)/)
  // One heading for the payments: the status, the payable's number and what is owed.
  assert.doesNotMatch(screens, /t\("finance\.payables"\)\} ·/)
  const list = read('src/modules/finance/OperationalFinanceP2pWorkbench.tsx')
  assert.match(list, /\?returnTo=\$\{encodeURIComponent\(`\$\{location\.pathname\}\$\{location\.search\}`\)\}/)
  // The receipt reads by its GRN number, else "Receipt", never its id.
  assert.match(list, /row\.relatedGrnNumber \|\| receiptNumbers\.get\(String\(row\.relatedGrnId\)\) \|\| tr\("receipt"\)/)
  assert.doesNotMatch(list, />\{row\.relatedGrnId\}</)
  // An invoice whose differences are all approved no longer reads
  // "Exception"; an approved one reads where its payment stands.
  assert.match(list, /const rawStatus = shownBillStatus\(row\)/)
  assert.match(list, /variance_approved: "finance\.status\.variance_approved"/)
  assert.match(list, /to_pay: "finance\.status\.to_pay"/)
  // A match exception in the finance list reads by its kind of difference.
  assert.match(list, /matchExceptionLabel\(row\.exceptionType, language\)/)
})

test('review and payment panels follow the form standard', () => {
  const controls = read('src/modules/finance/FinanceControls.tsx')
  // Confirm works before Preview and is disabled only after a refused preview.
  assert.match(controls, /data-testid=\{`\$\{testId\}-confirm`\}[^\n]*disabled=\{busy \|\| Boolean\(plan && !plan\.allowed\)\}/)
  assert.match(controls, /<RequiredMark \/>/)
  assert.match(controls, /<FieldError id=\{reasonErrorId\}/)
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  assert.match(screens, /reasonRequired=\{say\("Enter why you accept this difference\.", "请填写处理说明。"\)\}/)
  assert.match(screens, /"Approving the price difference also accepts the amount difference it causes\."/)
  const payments = read('src/modules/finance/PaymentRecords.tsx')
  for (const label of ['finance.paymentDate', 'finance.paymentMethod']) assert.match(payments, new RegExp(`<Field label=\\{t\\("${label.replace('.', '\\.')}"\\)\\} required`))
  assert.match(payments, /useState<string>\("wire"\)/)
  // Round 8b: one step, Cancel · Record payment on the right (the action
  // bar); Record payment checks the form and previews on the server itself.
  assert.match(payments, /submit=\{\{ label: t\(kind === "payable" \? "finance\.action\.record_payment" : "finance\.action\.record_receivable_payment"\), onClick: \(\) => void confirm\(\), busy, testId: "payment-confirm" \}\}/)
  assert.match(payments, /const current = plan\?\.allowed \? plan : await preview\(\);/)
})

test('payment amounts are offered as the currency writes them', async () => {
  const { paymentAmountText } = await load('payments')
  assert.equal(paymentAmountText('19.6000', 'USD'), '19.60')
  assert.equal(paymentAmountText('90', 'GBP'), '90.00')
  assert.equal(paymentAmountText('1200', 'JPY'), '1200')
  // More decimals than the currency uses: kept, never rounded past what is owed.
  assert.equal(paymentAmountText('19.6050', 'USD'), '19.605')
  assert.equal(paymentAmountText(null, 'USD'), '')
})

// Round 7b, the re-walk of the flow (2026-11-11).
test('an invoice shows where its payment stands, and an exception with every difference approved reads ready to approve', async () => {
  const { shownBillStatus, shownPayableStatus, financeStatusTone, isPastDue, pastDueReads } = await load('controls')
  // Past its due day an unpaid invoice has one status, Overdue; one partly
  // paid, held or paid keeps its own, and its due date is red.
  assert.equal(pastDueReads('to_pay', true), 'overdue')
  assert.equal(pastDueReads('to_be_paid', true), 'overdue')
  assert.equal(pastDueReads('to_pay', false), 'to_pay')
  for (const status of ['partially_settled', 'held', 'settled', 'credited', 'disputed']) assert.equal(pastDueReads(status, true), status)
  assert.equal(isPastDue('2026-12-28T00:00:00.000Z', '2026-12-29'), true)
  assert.equal(isPastDue('2026-12-29T00:00:00.000Z', '2026-12-29'), false, 'due today is not late')
  assert.equal(isPastDue(null, '2026-12-29'), false)
  // The payable under an invoice, and its row in the payables list, use the invoice's word.
  assert.equal(shownPayableStatus('approved'), 'to_pay')
  assert.equal(shownPayableStatus('held'), 'held')
  assert.equal(shownPayableStatus('partially_settled'), 'partially_settled')
  assert.equal(shownBillStatus({ status: 'approved', paymentStatus: 'settled' }), 'settled')
  assert.equal(shownBillStatus({ status: 'approved', paymentStatus: 'partially_settled' }), 'partially_settled')
  assert.equal(shownBillStatus({ status: 'approved', paymentStatus: 'to_pay' }), 'to_pay')
  // No payable (a seeded or imported invoice): as stored.
  assert.equal(shownBillStatus({ status: 'approved', paymentStatus: null }), 'approved')
  assert.equal(shownBillStatus({ status: 'exception', matchStatus: 'variance_approved' }), 'variance_approved')
  assert.equal(shownBillStatus({ status: 'exception', matchStatus: 'exception' }), 'exception')
  assert.equal(financeStatusTone('to_pay'), 'info')
  const list = read('src/modules/finance/OperationalFinanceP2pWorkbench.tsx')
  // To pay, Partly paid and Paid cards, each opening the list it counts.
  for (const [count, status] of [['to_pay', 'to_pay'], ['partially_settled', 'partially_settled'], ['settled', 'settled']])
    assert.match(list, new RegExp(`value=\\{count\\("${count}"\\)\\}[^\\n]*to="/app/procurement/bills\\?status=${status}"`))
  assert.doesNotMatch(list, /count\("approved"\)/)
  assert.match(list, /invoice: \["draft", "submitted", "matched", "exception", "approved", "to_pay", "partially_settled", "settled", "credited", "cancelled"\]/)
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  assert.match(screens, /readyToApprove\s*\? <ToneChip label=\{say\("Variance approved, ready to approve", "差异已批准，待批准"\)\} tone="warning"/)
  // Without the match to read, the invoice's own match status decides.
  assert.match(screens, /data\.status === "exception" && data\.matchStatus !== "variance_approved"/)
})

test('approving, the last difference approved and a recorded payment each say so in a toast', () => {
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  assert.match(screens, /import \{ toast \} from "sonner"/)
  assert.match(screens, /toast\.success\(say\(`Approved \$\{data\.invoiceNumber\}`, `已批准 \$\{data\.invoiceNumber\}`\)\); load\(\);/)
  // The last open difference approved: read from the reloaded invoice, with a way back up to Approve.
  assert.match(screens, /if \(reviewWasOpen\.current && !open && reviewed\.length > 0 && data\.status === "exception"\)/)
  assert.match(screens, /say\("Differences approved\. Next: approve the invoice", "差异已批准，下一步：批准发票"\)/)
  assert.match(screens, /action: \{ label: say\("Go to Approve", "前往批准"\), onClick: \(\) => goToApprove\(\) \}/)
  assert.match(screens, /id="supplier-invoice-actions"/)
  const payments = read('src/modules/finance/PaymentRecords.tsx')
  assert.match(payments, /recordedPaid: \["Payment of \{amount\} recorded", "已登记付款 \{amount\}"\]/)
  assert.match(payments, /toast\.success\(kind === "payable" \? say\("recordedPaid"/)
})

test('a payable opened from the payables list starts at the payment card, and phone links are 36 px tall', () => {
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  assert.match(screens, /if \(!fromPayables \|\| !data\?\.payable \|\| scrolledToPayable\.current\) return;/)
  assert.match(screens, /getElementById\("supplier-invoice-payable"\)\?\.scrollIntoView\(\{ block: "start" \}\)/)
  assert.match(screens, /const phoneTapClass = "max-sm:inline-flex max-sm:min-h-9 max-sm:items-center"/)
  assert.match(screens, /\$\{phoneTapClass\}`\} data-testid="supplier-invoice-next"/)
})

test('a difference to review stands above the lines, said once, with no coloured box', () => {
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  const page = screens.slice(screens.indexOf('data-testid="supplier-invoice-detail"'))
  assert.match(screens, /const matchFirst = data\.status === "exception";/)
  assert.ok(page.indexOf('{matchFirst && matchCard}') < page.indexOf('supplier-invoice-lines-table'))
  assert.ok(page.indexOf('{!matchFirst && matchCard}') > page.indexOf('supplier-invoice-lines-table'))
  assert.doesNotMatch(screens, /VarianceReason|border-amber-200 bg-amber-50 p-3 text-sm text-amber-900/)
  // "Paid" and "Credited" are the status; no sentence repeats them.
  for (const file of [screens, read('src/modules/finance/OperationalFinanceO2cWorkbench.tsx')]) assert.doesNotMatch(file, /Nothing else to do|invoice-no-actions/)
})

test('Chinese copy puts no space after a full-width colon', () => {
  const payments = read('src/modules/finance/PaymentRecords.tsx')
  // "状态：" then the chip, with no space between in Chinese.
  assert.match(payments, /\{language === "en-US" \? " " : ""\}<StatusChip status=\{after\.status\} \/>/)
  const dictionary = read('src/i18n/I18n.tsx')
  assert.match(dictionary, /"finance\.paymentAfter": "登记后未结 \{outstanding\}，状态："/)
  const screens = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  const list = read('src/modules/finance/OperationalFinanceP2pWorkbench.tsx')
  // Labels joined in JSX use the full-width colon in Chinese, never ": ".
  assert.doesNotMatch(screens, /\)\}: </)
  assert.doesNotMatch(list, /\{tr\("next"\)\}: /)
  assert.match(list, /const colon = language === "en-US" \? ": " : "："/)
  for (const source of [screens, list, payments, dictionary]) assert.doesNotMatch(source, /： /)
})

test('the finance dictionary has the approved-variance status and the Chinese wording the walk asked for', () => {
  const dictionary = read('src/i18n/I18n.tsx')
  assert.match(dictionary, /"finance\.status\.variance_approved": "差异已批准"/)
  assert.match(dictionary, /"finance\.status\.variance_approved": "Variance approved"/)
  assert.match(dictionary, /"finance\.chooseReceipt": "选择收货单"/)
  assert.match(dictionary, /"finance\.chooseReceipt": "Choose a receipt"/)
  assert.match(dictionary, /"ai\.v2\.column\.position": "库存位置（含在途）"/)
  assert.doesNotMatch(dictionary, /库存头寸/)
  assert.match(dictionary, /"finance\.method\.wire": "Bank transfer"/)
})

// Design audit B2. L2-17: the form showed quantity × price in floating point
// (2.5 × 1.0001 = 2.5002) where the server rounds to 2.5003, and the save was
// refused; it now works the amount out as the server does and sends none.
// L2-05: under the current match rule a quantity difference offers "Accept
// at received quantity" instead of "Approve difference".
test('the invoice form works out line amounts as the server does, and quantity differences follow the match rule', async () => {
  const screens = await load('screens')
  assert.equal(screens.invoiceLineAmount('2.5', '1.0001'), 2.5003)
  assert.equal(screens.invoiceLineAmount('1.5', '0.0003'), 0.0005)
  assert.equal(screens.invoiceLineAmount('3', '12.5'), 37.5)
  const source = read('src/modules/finance/SupplierInvoiceScreens.tsx')
  assert.doesNotMatch(source, /lineAmount: fixed\(/)
  assert.doesNotMatch(source, /totalAmount: fixed\(/)
  assert.equal(screens.RECEIVED_QUANTITY_RULE, THREE_WAY_MATCH_RULE)
  assert.equal(screens.quantityAcceptedAtReceived(THREE_WAY_MATCH_RULE, 'quantity'), true)
  assert.equal(screens.quantityAcceptedAtReceived(THREE_WAY_MATCH_RULE, 'price'), false)
  // A match made before the rule keeps approve on its quantity differences.
  assert.equal(screens.quantityAcceptedAtReceived(null, 'quantity'), false)
})
