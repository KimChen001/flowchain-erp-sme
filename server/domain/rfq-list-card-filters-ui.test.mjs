import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Found in the 12/20 sourcing UI pass: "Open RFQs" (1) opened the whole list,
// "All quotes in" (1) also listed a closed RFQ, and "Collecting quotes" linked
// to status=open, which hides the RFQs that already have a quote (they move to
// collecting_quotes on the first one). Each card now opens what it counts.

const list = readFileSync(new URL('../../src/modules/procurement/RfqListPage.tsx', import.meta.url), 'utf8')

test('the status filter understands the two card groups', () => {
  assert.ok(list.includes('active: OPEN_STATUSES,'))
  assert.ok(list.includes('taking_quotes: ["open", "collecting_quotes"],'))
  assert.ok(list.includes('(!status || (RFQ_STATUS_GROUPS[status] ? RFQ_STATUS_GROUPS[status].includes(String(row.status || "")) : row.status === status))'))
  assert.ok(list.includes('<option value="active">{tr("open")}</option>'))
  assert.ok(list.includes('<option value="taking_quotes">{tr("takingQuotes")}</option>'))
  assert.ok(list.includes('takingQuotes: ["Open or collecting quotes", "未结或收集报价中"],'))
})

test('each metric card links to the RFQs it counts', () => {
  assert.ok(list.includes('description={tr("openNote")} to="/app/procurement/rfq?status=active"'))
  assert.ok(list.includes('to="/app/procurement/rfq?status=taking_quotes" icon={Inbox}'))
  assert.ok(list.includes('to="/app/procurement/rfq?status=active&quotes=complete" icon={MessageSquareQuote}'))
  assert.ok(!list.includes('to="/app/procurement/rfq?status=open"'))
  assert.ok(!list.includes('to="/app/procurement/rfq?quotes=complete"'))
})
