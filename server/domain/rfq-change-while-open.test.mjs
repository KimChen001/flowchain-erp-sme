import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { rfqSupplierCounts } from '../repositories/db-procurement-read-repository.mjs'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

// Changing an RFQ that still takes quotes (the commands themselves:
// tests/postgres/rfq-change-while-open.test.mjs).
test('a supplier that will not quote is not waited for; one with a quote still counts', () => {
  const record = { id: 'RFQ-1', supplierCount: 4 }
  const row = (supplierId, status) => ({ rfqId: 'RFQ-1', supplierId, status })
  const invited = [row('A', 'response_recorded'), row('B', 'invited_internal'), row('C', 'declined'), row('D', 'withdrawn')]
  assert.deepEqual(rfqSupplierCounts(record, [], invited), { suppliers: 2, quoted: 1 })
  assert.deepEqual(rfqSupplierCounts(record, [{ rfqId: 'RFQ-1', supplierId: 'D' }], invited), { suppliers: 3, quoted: 2 })
})

test('the RFQ page changes the due date and the suppliers in place, until the award', async () => {
  const detail = await read('src/modules/procurement/CanonicalRfqDetailPage.tsx')
  assert.match(detail, /const canChange = canCancel && !award;/)
  assert.match(detail, /<RfqDueDate record=\{record\} overdue=\{overdue\} editable=\{canChange\} onChanged=\{onChanged\} \/>/)
  assert.match(detail, /\{canChange && <RfqInviteSupplier record=\{record\} onChanged=\{onChanged\} \/>\}/)
  // The page is read again behind the change, so it does not blank.
  assert.match(detail, /onChanged=\{async \(notice\) => \{ await load\(true\); setSuccessNotice\(notice\); \}\}/)
  const change = await read('src/modules/procurement/RfqChange.tsx')
  assert.match(change, /<Reveal open=\{open\}>/)
  assert.doesNotMatch(change, /<Modal/)
  const routes = await read('server/routes/procurement-workflow.routes.mjs')
  assert.match(routes, /rfqs\\\/\(\[\^\/\]\+\)\\\/change\$/)
  assert.match(routes, /\\\/\(decline\|reopen\)\$/)
})
