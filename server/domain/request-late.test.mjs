import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { requestDaysLate, requestNeedBy } from '../../shared/request-late.mjs'
import { buildTodayWork } from './today-work.mjs'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const request = (status, needBy, extra = {}) => ({ id: 'PR-1', number: 'PR-202612-0001', status, defaultNeedByDate: needBy, lines: [], ...extra })

test('a request is needed on the earliest day of its lines, else on its own day', () => {
  assert.equal(requestNeedBy(request('approved', '2026-12-20', { lines: [{ needByDate: '2026-12-18' }, { needByDate: '2026-12-10' }, {}] })), '2026-12-10')
  assert.equal(requestNeedBy(request('approved', '2026-12-20T00:00:00.000Z')), '2026-12-20')
  assert.equal(requestNeedBy(request('approved', '')), '')
  assert.equal(requestNeedBy(null), '')
})

test('it is late while it waits for approval or an order, from the day after', () => {
  const today = '2026-12-30'
  assert.equal(requestDaysLate(request('submitted', '2026-12-29'), today), 1)
  assert.equal(requestDaysLate(request('approved', '2026-12-27'), today), 3)
  assert.equal(requestDaysLate(request('approved', '2026-12-30'), today), 0)
  assert.equal(requestDaysLate(request('approved', '2027-01-02'), today), 0)
  // Not asked for yet, or nothing left to order.
  for (const status of ['draft', 'converted', 'rejected', 'withdrawn', 'cancelled']) assert.equal(requestDaysLate(request(status, '2026-12-01'), today), 0, status)
  // Nothing is said before the workspace's day is known, or without a day.
  assert.equal(requestDaysLate(request('approved', '2026-12-01'), ''), 0)
  assert.equal(requestDaysLate(request('approved', ''), today), 0)
})

test('Today calls the same requests late, also while one is out for quotes', () => {
  const now = new Date('2026-12-30T17:00:00Z')
  const work = (sources) => buildTodayWork({ purchaseOrders: [], purchaseRequests: [], supplierInvoices: [], salesOrders: [], allocationRows: [], reorder: null, customerInvoices: [], receivables: [], ...sources }, { now, timeZone: 'America/New_York' })
  const late = work({ purchaseRequests: [request('submitted', '2026-12-28'), request('approved', '2027-01-05', { id: 'PR-2', number: 'PR-2' })] })
  assert.deepEqual(late.items.map((row) => [row.label, row.date, row.overdueDays]).sort(), [['PR-2', '2027-01-05', 0], ['PR-202612-0001', '2026-12-28', 2]])
  assert.equal(late.overdue, 1)
  const quoted = work({
    purchaseRequests: [request('approved', '2026-12-28')],
    rfqs: [{ id: 'RFQ-1', number: 'RFQ-1', status: 'collecting_quotes', linkedPr: 'PR-1', suppliers: 1, quoted: 1, due: '2026-12-29' }],
    rfqAwards: new Map(),
  })
  assert.deepEqual(quoted.items.map((row) => [row.kind, row.label, row.date, row.overdueDays]), [['rfq_to_award', 'RFQ-1', '2026-12-28', 2]])
})

test('the list, the page and the workbench read the one rule', () => {
  const panel = read('src/modules/purchase-requests/CanonicalProcurementPanel.tsx')
  assert.match(panel, /requestDaysLate\(pr, workspaceToday\)/)
  assert.match(panel, /lateText\(selected, "pr-detail-late"\)/)
  assert.match(panel, /lateText\(pr, `pr-row-late-\$\{pr\.id\}`\)/)
  assert.match(read('src/modules/procurement/ProcurementWorkbench.tsx'), /requestDaysLate\(row, today\)/)
  assert.match(read('src/modules/overview/todayCopy.ts'), /item\.dateKind === "required"\) return item\.overdueDays > 0 \? todayCount\(language, "lateDays", item\.overdueDays\)/)
})
