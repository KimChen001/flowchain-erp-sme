import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { inMemoryModel } from './test-fixtures/in-memory-prisma.mjs'
import { buildProcurementRfqs } from './procurement-read-model.mjs'
import { mapRfq } from '../repositories/db-procurement-read-repository.mjs'
import { rfqNextStep } from './rfq-next-step.mjs'
import { readTodayWorkSources } from './today-work-read-service.mjs'
import { TODAY_WORK_KINDS, buildTodayWork } from './today-work.mjs'

// A purchase request sent out for quotes left Today until its RFQ was
// cancelled or ordered, and nothing took its place: quotes waited to be
// compared, or a reply date passed with no quote, and Today did not say so.

const now = new Date('2026-12-28T15:00:00Z')
const today = '2026-12-28'

test('an RFQ waits for the buyer once every supplier has answered or the reply date has passed', () => {
  const step = (fields) => rfqNextStep({ status: 'collecting_quotes', waiting: 1, due: '2026-12-28', today, ...fields })
  // The reply date itself still belongs to the suppliers.
  assert.equal(step({}), null)
  assert.equal(step({ due: '2026-12-27' }), 'award')
  assert.equal(step({ waiting: 0 }), 'award')
  assert.equal(step({ waiting: 0, awarded: true }), 'order')
  // No reply date: it waits for as long as somebody has not answered.
  assert.equal(step({ due: '' }), null)
  assert.equal(step({ status: 'open' }), null)
  assert.equal(step({ status: 'open', due: '2026-12-27' }), 'no_quotes')
  assert.equal(step({ status: 'open', waiting: 0 }), 'no_quotes')
  assert.equal(step({ status: 'draft' }), 'open')
  for (const status of ['closed', 'cancelled', '']) assert.equal(step({ status, waiting: 0 }), null)
})

const requests = [1, 2, 3, 4, 5].map((n) => ({ id: `PR-${n}`, number: `PR-${n}`, status: 'approved', requiredDate: `2027-01-1${n}` }))
const record = (n, status, fields = {}) => ({ id: `RFQ-${n}`, number: `RFQ-${n}`, title: `Parts ${n}`, status, sourceRequestId: `PR-${n}`, dueDate: new Date('2026-12-26T00:00:00Z'), metadata: {}, ...fields })
const asked = (n, ...statuses) => statuses.map((status, index) => ({ rfqId: `RFQ-${n}`, supplierId: `SUP-${index}`, status }))
const participations = [
  ...asked(1, 'response_recorded', 'response_recorded', 'invited_internal'),
  ...asked(2, 'response_recorded'),
  ...asked(3, 'invited_internal', 'invited_internal', 'declined'),
  ...asked(4, 'planned'),
  ...asked(5, 'declined'),
]
const records = [record(1, 'collecting_quotes'), record(2, 'collecting_quotes'), record(3, 'open'), record(4, 'draft'), record(5, 'open', { dueDate: null })]
const rows = records.map((entry) => mapRfq(entry, [], participations, { timeZone: 'America/New_York' }))
const work = (rfqs, rfqAwards) => buildTodayWork({ purchaseRequests: requests, rfqs, rfqAwards }, { now, timeZone: 'America/New_York' }).all.filter((row) => row.entityType === 'rfq')

test('Today shows what each RFQ waits for, by the day its request is needed, and an RFQ without quotes by its reply date', () => {
  const found = work(rows, new Map([['RFQ-2', 'Acme Ltd']]))
  assert.deepEqual(found.map((row) => [row.label, row.kind, row.date, row.dateKind, row.overdueDays]), [
    ['RFQ-3', 'rfq_without_quotes', '2026-12-26', 'due', 2],
    ['RFQ-1', 'rfq_to_award', '2027-01-11', 'required', 0],
    ['RFQ-2', 'rfq_to_order', '2027-01-12', 'required', 0],
    ['RFQ-4', 'rfq_to_open', '2027-01-14', 'required', 0],
    ['RFQ-5', 'rfq_without_quotes', '2027-01-15', 'required', 0],
  ])
  const byLabel = Object.fromEntries(found.map((row) => [row.label, row]))
  // Quotes to compare open the comparison; every other row opens the RFQ.
  assert.equal(byLabel['RFQ-1'].href, '/app/procurement/rfq/RFQ-1/comparison')
  assert.equal(byLabel['RFQ-3'].href, '/app/procurement/rfq/RFQ-3')
  assert.deepEqual(byLabel['RFQ-1'].detail, { title: 'Parts 1', asked: 3, quoted: 2, waiting: 1 })
  // A supplier that said no is not waited for.
  assert.equal(byLabel['RFQ-3'].detail.waiting, 2)
  assert.deepEqual([byLabel['RFQ-5'].detail.asked, byLabel['RFQ-5'].detail.waiting], [0, 0])
  assert.equal(byLabel['RFQ-2'].name, 'Acme Ltd')
  // The same rows from the read model's names for these fields.
  assert.deepEqual(work(buildProcurementRfqs({ rfqs: rows }), new Map([['RFQ-2', 'Acme Ltd']])).map((row) => row.id), found.map((row) => row.id))
})

test('when the awards could not be read, nothing is said about an RFQ that has quotes', () => {
  assert.deepEqual(work(rows, undefined).map((row) => row.label), ['RFQ-3', 'RFQ-4', 'RFQ-5'])
})

test('the awards are read for RFQs collecting quotes, in this workspace, for a reader of RFQs', async () => {
  const awards = [{ tenantId: 'T-1', rfqId: 'RFQ-2', supplier: { name: 'Acme Ltd' } }, { tenantId: 'T-2', rfqId: 'RFQ-1', supplier: { name: 'Other' } }]
  const read = (collections) => readTodayWorkSources({ identity: { tenantId: 'T-1' }, env: {}, homeOverviewPrisma: { rfqAwardDecision: inMemoryModel(awards) } }, { access: { home: {}, collections }, rawContext: { rfqs: rows }, now, today, timeZone: 'America/New_York' })
  assert.deepEqual([...(await read({ rfqs: true })).sources.rfqAwards], [['RFQ-2', 'Acme Ltd']])
  assert.equal((await read({})).sources.rfqAwards, undefined)
})

test('every kind of Today work has its name in both languages and its list', () => {
  const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
  const copy = read('src/modules/overview/todayCopy.ts')
  const page = read('src/modules/overview/Page.tsx')
  const lists = page.slice(page.indexOf('const KIND_LISTS'), page.indexOf('type WorkItem'))
  for (const kind of TODAY_WORK_KINDS) {
    assert.equal(copy.split(`kind_${kind}:`).length, 3, kind)
    assert.match(lists, new RegExp(`\\b${kind}: "/app/`), kind)
    assert.match(page, new RegExp(`case "${kind}"`), kind)
  }
})
