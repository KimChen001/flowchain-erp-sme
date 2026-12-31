import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildProcurementRfqs } from './procurement-read-model.mjs'
import { mapRfq } from '../repositories/db-procurement-read-repository.mjs'

// The RFQ list named an RFQ's first line only: its quantity read as the whole
// RFQ's, and a search for any other item on it found nothing.

const rfq = (lines) => ({ id: 'RFQ-1', number: 'RFQ-202612-0001', title: 'Office supplies', status: 'active', currency: 'USD', lines })
const row = (lines) => buildProcurementRfqs({ rfqs: [mapRfq(rfq(lines))] })[0]
const paper = { id: '1', sku: 'PAPER', itemName: 'Copy paper', quantity: '40', unit: 'box' }
const toner = { id: '2', sku: 'TONER', itemName: 'Black toner', quantity: '6', unit: 'pcs' }

test('an RFQ for more than one item names every item', () => {
  assert.deepEqual(row([paper, toner]).items, [{ sku: 'PAPER', itemName: 'Copy paper' }, { sku: 'TONER', itemName: 'Black toner' }])
  // One line is that item with its quantity, as before.
  const single = row([paper])
  assert.equal('items' in single, false)
  assert.deepEqual([single.itemName, single.quantity, single.unit], ['Copy paper', 40, 'box'])
})

test('the list searches every item, and gives no single quantity for several', () => {
  const page = readFileSync(new URL('../../src/modules/procurement/RfqListPage.tsx', import.meta.url), 'utf8')
  assert.match(page, /\.\.\.\(row\.items \|\| \[\]\)\.flatMap\(\(item\) => \[item\.sku, item\.itemName\]\)/)
  assert.match(page, /under=\{row\.items \? \[tr\("severalItems"\)/)
  assert.match(page, /\[tr\("quantity"\)\]: row\.items \? "" : /)
})

test("an open RFQ that closes within the week says how many days are left, a passed one how late it is", () => {
  const list = readFileSync(new URL("../../src/modules/procurement/RfqListPage.tsx", import.meta.url), "utf8");
  assert.match(list, /if \(!dueSoon\(row\)\) return "";/);
  assert.match(list, /daysBetween\(today, String\(row\.dueDate\)\.slice\(0, 10\)\)/);
  assert.match(list, /data-testid="rfq-days-left"/);
});
