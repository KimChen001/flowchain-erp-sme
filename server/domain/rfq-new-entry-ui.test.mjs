import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PURCHASE_REQUEST_PERMISSIONS } from '../services/procurement-request-command-service.mjs'
import { CREATE_RFQ_PERMISSION, defaultRfqDueDate, openRfqFor, requestsWaitingForQuotes, suggestedSuppliers } from '../../src/modules/procurement/newRfq.ts'

// Sourcing step 3: a clear way to start an RFQ. The RFQ list has "New RFQ"
// and an approved request's page has "Request quotes", for those the server
// lets create an RFQ. Both open one dialog: an approved request with no open
// RFQ, its lines, the suppliers to invite (those on its lines and each item's
// preferred supplier ticked, others addable, at least one), a due date and an
// optional title. Confirm posts to the request's RFQ command and opens the
// new RFQ. In English and Chinese.

const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const api = source('src/modules/procurement/procurementApi.ts')
const dialog = source('src/modules/procurement/NewRfqDialog.tsx')
const rules = source('src/modules/procurement/newRfq.ts')
const list = source('src/modules/procurement/RfqListPage.tsx')
const requests = source('src/modules/purchase-requests/CanonicalProcurementPanel.tsx')

test('the RFQ list offers New RFQ only with the permission the server checks to create an RFQ', () => {
  assert.equal(CREATE_RFQ_PERMISSION, PURCHASE_REQUEST_PERMISSIONS.createRfq)
  assert.match(rules, /export const CREATE_RFQ_PERMISSION = "procurement\.purchase_order\.revise";/)
  assert.match(list, /const canCreateRfq = Boolean\(usePermissionSet\(\)\?\.has\(CREATE_RFQ_PERMISSION\)\);/)
  assert.match(list, /\{canCreateRfq && <PrimaryButton onClick=\{\(\) => setNewRfqOpen\(true\)\} testId="rfq-new">\{tr\("newRfq"\)\}<\/PrimaryButton>\}/)
  assert.match(list, /newRfq: \["New RFQ", "新建询价单"\]/)
  assert.match(list, /\{newRfqOpen && <NewRfqDialog onClose=\{\(\) => setNewRfqOpen\(false\)\} \/>\}/)
  // The empty list points to New RFQ, and says where an RFQ starts to those who cannot make one.
  assert.match(list, /emptyDetail: \["Choose New RFQ to ask suppliers for quotes on an approved purchase request\.", "选择“新建询价单”，为已批准的采购申请向供应商询价。"\]/)
  assert.match(list, /tr\(canCreateRfq \? "emptyDetail" : "emptyDetailReadOnly"\)/)
  assert.match(list, /testId="rfq-list-empty">\n\s+\{canCreateRfq && <PrimaryButton onClick=\{\(\) => setNewRfqOpen\(true\)\} testId="rfq-new">/)
})

test('the dialog posts to the request\'s RFQ command and opens the new RFQ', () => {
  assert.match(api, /`\/api\/procurement\/requests\/\$\{encodeURIComponent\(requestId\)\}\/rfqs`,\s*\{\s*method: "POST",\s*headers: \{ "Idempotency-Key": input\.idempotencyKey \}/)
  // The body the command reads: expectedVersion, invitedSupplierIds, dueDate, title.
  assert.match(dialog, /const input = \{ expectedVersion: chosen\.version \?\? 0, invitedSupplierIds: invitedIds, dueDate, title: title\.trim\(\) \};/)
  assert.match(dialog, /procurementApi\.createRfqFromRequest\(chosen\.id, \{ \.\.\.input, idempotencyKey: idempotencyKeyFor\(/)
  // Nothing is created until Confirm: the POST is made in one place only.
  assert.equal((dialog.match(/createRfqFromRequest\(/g) || []).length, 1)
  assert.match(dialog, /navigate\(`\/app\/procurement\/rfq\/\$\{encodeURIComponent\(result\.rfq\.id\)\}`\)/)
  // A refusal is said inline, in the reader's language.
  assert.match(dialog, /data-testid="new-rfq-create-error"/)
  assert.match(dialog, /procurementErrorText\(failure\.reason, language, CREATE_FAILED, CREATE_CODES\)/)
})

test('the dialog lists approved requests with no open RFQ, and the empty case links to purchase requests', () => {
  assert.match(rules, /requests\.filter\(\(request\) => request\.status === "approved" && !openRfqFor\(request, rfqs\)\)/)
  assert.match(dialog, /const waiting = value \? requestsWaitingForQuotes\(value\.requests, value\.rfqs\) : \[\];/)
  assert.match(dialog, /noneTitle: \["No approved purchase request is waiting for quotes", "没有等待询价的已批准采购申请"\]/)
  assert.match(dialog, /<Link to="\/app\/procurement\/requests\?status=approved"/)

  const rfqs = [
    { id: 'RFQ-1', status: 'draft', linkedPr: 'PR-2' },
    { id: 'RFQ-2', status: 'cancelled', linkedPr: 'PR-3' },
    { id: 'RFQ-3', status: 'closed', linkedPr: 'PR-4' },
    { id: 'RFQ-4', status: 'collecting_quotes', linkedPr: 'PR-5' },
  ]
  const rows = [
    { id: 'PR-1', status: 'approved', lines: [] },
    { id: 'PR-2', status: 'approved', linkedRfq: 'RFQ-1', lines: [] },
    // Its RFQ was cancelled: the link stays, the request can be quoted again.
    { id: 'PR-3', status: 'approved', linkedRfq: 'RFQ-2', lines: [] },
    { id: 'PR-4', status: 'converted', linkedRfq: 'RFQ-3', lines: [] },
    { id: 'PR-5', status: 'approved', linkedRfq: 'RFQ-4', lines: [] },
    { id: 'PR-6', status: 'submitted', lines: [] },
  ]
  assert.deepEqual(requestsWaitingForQuotes(rows, rfqs).map((row) => row.id), ['PR-1', 'PR-3'])
  assert.equal(openRfqFor(rows[1], rfqs)?.id, 'RFQ-1')
  // Without the RFQ list, the request's own link decides.
  assert.deepEqual(requestsWaitingForQuotes(rows, null).map((row) => row.id), ['PR-1'])
})

test('at least one supplier is needed; the request\'s and the preferred suppliers start ticked', () => {
  assert.match(dialog, /const ready = Boolean\(chosen\) && !blocked && invitedIds\.length > 0 && !dueError;/)
  const confirmButton = dialog.split('\n').find((line) => line.includes('data-testid="new-rfq-confirm"')) || ''
  assert.match(confirmButton, /disabled=\{busy \|\| !ready\}/)
  assert.match(dialog, /if \(!ready \|\| busy \|\| !chosen\) return;/)
  assert.match(dialog, /supplierRequired: \["Tick at least one supplier to invite\.", "请至少勾选一家要邀请的供应商。"\]/)
  assert.match(dialog, /\{invitedIds\.length === 0 && <p [^>]*data-testid="new-rfq-supplier-required">/)
  // Other active suppliers of the workspace can be added.
  assert.match(dialog, /apiJson<\{ suppliers: SupplierRow\[\] \}>\("\/api\/master-data\/suppliers\/select"\)/)
  assert.match(dialog, /const addable = activeSuppliers\.filter\(\(supplier\) => !listed\.includes\(supplier\.id\)\)/)

  const request = {
    id: 'PR-1', status: 'approved', lines: [
      { itemId: 'ITEM-A', sku: 'SKU-A', supplierId: 'SUP-1' },
      { itemId: 'ITEM-B', sku: 'SKU-B', supplierId: 'SUP-OLD' },
      { itemId: 'ITEM-C', sku: 'SKU-C', supplierId: 'SUP-1' },
    ],
  }
  const preferred = new Map([['ITEM-A', 'SUP-1'], ['ITEM-B', 'SUP-2'], ['ITEM-C', 'SUP-3']])
  // SUP-OLD and SUP-3 are inactive: the server would refuse them.
  const found = suggestedSuppliers(request, preferred, new Set(['SUP-1', 'SUP-2']))
  assert.deepEqual([...found.keys()], ['SUP-1', 'SUP-2'])
  assert.deepEqual(found.get('SUP-1'), { onRequest: true, preferred: true, preferredFor: ['SKU-A'], orderedFor: [], lastOrder: null })
  assert.deepEqual(found.get('SUP-2'), { onRequest: false, preferred: true, preferredFor: ['SKU-B'], orderedFor: [], lastOrder: null })
})

test('the due date starts 7 days from the workspace today, or at an earlier need-by date', () => {
  assert.match(dialog, /const dueDate = dueInput \?\? defaultRfqDueDate\(today, chosen\);/)
  assert.match(dialog, /const today = workspaceToday;/)
  const request = (needBy, defaultNeedBy = '') => ({ id: 'PR-1', status: 'approved', defaultNeedByDate: defaultNeedBy, lines: needBy.map((day) => ({ needByDate: day })) })
  assert.equal(defaultRfqDueDate('2026-12-20', request([])), '2026-12-27')
  assert.equal(defaultRfqDueDate('2026-12-20', request(['2027-01-15'])), '2026-12-27')
  // The earliest line's need-by date, when it comes first.
  assert.equal(defaultRfqDueDate('2026-12-20', request(['2027-01-15', '2026-12-23'])), '2026-12-23')
  assert.equal(defaultRfqDueDate('2026-12-20', request([], '2026-12-22')), '2026-12-22')
  // Never before today.
  assert.equal(defaultRfqDueDate('2026-12-20', request(['2026-12-10'])), '2026-12-20')
  // Until the workspace's today is known, no date.
  assert.equal(defaultRfqDueDate('', request([])), '')
})

test('an approved request\'s page offers Request quotes with the same dialog', () => {
  assert.match(requests, /import \{ CREATE_RFQ_PERMISSION, NewRfqDialog \} from "\.\.\/procurement\/NewRfqDialog";/)
  assert.match(requests, /const canRequestQuotes = selected\.status === "approved" && !outForQuotes\(selected\) && Boolean\(permissions\?\.has\(CREATE_RFQ_PERMISSION\)\);/)
  assert.match(requests, /data-testid="pr-detail-request-quotes"/)
  assert.match(requests, /requestQuotes: \["Request quotes", "发起询价"\]/)
  assert.match(requests, /\{canRequestQuotes && quotesFor === selected\.id && <NewRfqDialog request=\{selected\} onClose=\{\(\) => setQuotesFor\(""\)\} \/>\}/)
  // With an RFQ open, the server takes no order and no cancellation for the
  // request: its page, its row and the bulk steps offer the RFQ instead.
  assert.match(requests, /\(outForQuotes\(pr\) \? \[\] : REQUEST_ACTIONS_BY_STATUS\[pr\.status\] \|\| \[\]\)/)
  assert.match(requests, /pr\.status === "approved" && !outForQuotes\(pr\) && Boolean\(/)
  assert.match(requests, /data-testid="pr-detail-open-rfq" className=\{listButtonClass\.primary\}/)
  assert.match(requests, /data-testid="pr-row-open-rfq"/)
  assert.match(requests, /openRfq: \["Open \{number\}", "打开询价单 \{number\}"\]/)
  // The dialog from the RFQ list says when a request already has one, and links it.
  assert.match(dialog, /data-testid="new-rfq-open-rfq-link"/)
})

// Borrowed from Fairmarkit: suggest the suppliers the items were bought from
// before, from the workspace's own issued purchase orders
// (GET /api/procurement/item-supplier-orders, one read per item), ticked
// after the request's and preferred suppliers; the buyer unticks any.
test('the suppliers each item was last ordered from are suggested after the others', () => {
  const request = { id: 'PR-2', status: 'approved', lines: [{ itemId: 'ITEM-A', sku: 'SKU-A', supplierId: 'SUP-1' }, { itemId: 'ITEM-B', sku: 'SKU-B' }] }
  const past = new Map([
    ['ITEM-A', [
      { supplierId: 'SUP-1', orderNumber: 'PO-9', day: '2026-11-02' },
      { supplierId: 'SUP-4', orderNumber: 'PO-7', day: '2026-10-01' },
      { supplierId: 'SUP-5', orderNumber: 'PO-3', day: '2026-06-01' },
      { supplierId: 'SUP-6', orderNumber: 'PO-5', day: '2026-08-01' },
      { supplierId: 'SUP-OLD', orderNumber: 'PO-8', day: '2026-10-20' },
    ]],
    ['ITEM-B', [{ supplierId: 'SUP-4', orderNumber: null, day: '2026-11-10' }]],
  ])
  const found = suggestedSuppliers(request, new Map(), new Set(['SUP-1', 'SUP-4', 'SUP-5', 'SUP-6']), past)
  // SUP-OLD is inactive; of ITEM-A's other suppliers the latest three are kept (SUP-5 is the oldest).
  assert.deepEqual([...found.keys()], ['SUP-1', 'SUP-4', 'SUP-6'])
  assert.deepEqual(found.get('SUP-1'), { onRequest: true, preferred: false, preferredFor: [], orderedFor: ['SKU-A'], lastOrder: { supplierId: 'SUP-1', orderNumber: 'PO-9', day: '2026-11-02' } })
  assert.deepEqual(found.get('SUP-4').orderedFor, ['SKU-A', 'SKU-B'])
  assert.equal(found.get('SUP-4').lastOrder.day, '2026-11-10')
  // Without past orders the suggestions are as before.
  assert.deepEqual([...suggestedSuppliers(request, new Map(), new Set(['SUP-1', 'SUP-4'])).keys()], ['SUP-1'])
})

test('the dialog reads each item\'s past orders and adds those suppliers ticked', () => {
  assert.match(dialog, /apiJson<\{ lastOrders\?: PastOrder\[\] \}>\(`\/api\/procurement\/item-supplier-orders\?itemId=\$\{encodeURIComponent\(itemId\)\}`\)/)
  assert.match(dialog, /setTicked\(\(current\) => new Set\(\[\.\.\.current, \.\.\.added\]\)\);/)
  assert.match(dialog, /orderedBefore: \["Ordered before for \{items\} \(last \{number\}, \{date\}\)", "曾为 \{items\} 下单（最近 \{number\}，\{date\}）"\]/)
  assert.match(dialog, /data-testid="new-rfq-past-orders-loading">\{tr\("pastOrdersLoading"\)\}/)
})
