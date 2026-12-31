import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const between = (source, from, to) => { const start = source.indexOf(from); assert.ok(start >= 0, from); return source.slice(start, source.indexOf(to, start)) }

test('both invoice lists start at the newest invoice date, not the last one entered', () => {
  const order = 'orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }, { invoiceNumber: "desc" }, { id: "asc" }]'
  assert.ok(between(read('server/domain/operational-finance-o2c-read-service.mjs'), 'prisma.customerInvoice.findMany({', 'take:').includes(order))
  assert.ok(between(read('server/domain/operational-finance-read-service.mjs'), 'prisma.supplierInvoice.findMany({\n        where,', 'take:').includes(order))
})

test('an invoice says its payment state once, and a tax column only with tax', () => {
  const customer = read('src/modules/finance/OperationalFinanceO2cWorkbench.tsx'), supplier = read('src/modules/finance/SupplierInvoiceScreens.tsx'), credit = read('src/modules/finance/CreditScreens.tsx')
  assert.match(customer, /headerStatuses\.includes\(receivableChip\(receivable, today\)\) \? null/)
  assert.match(supplier, /payableStatus === headerStatus \? null/)
  for (const source of [customer, supplier, credit]) {
    assert.match(source, /const taxed = [^\n]*some\(\(line[^\n]*enteredTaxAmount \|\| 0\) !== 0\)/)
    assert.match(source, /\{taxed && <th /)
    assert.match(source, /\{taxed && <td /)
  }
  // The totals under the lines only with tax: without it the header has the total.
  assert.match(customer, /\{\(taxed \|\| Number\(data\.enteredTaxAmount \|\| 0\) !== 0\) && <dl [^\n]*data-testid="customer-invoice-totals"/)
  assert.match(customer, /data-testid="customer-invoice-tax"/)
})

test('a shipment line has one quantity unless what was posted or invoiced differs', () => {
  const page = read('src/modules/sales/OutboundWorkbench.tsx')
  assert.match(page, /\.\.\.\(postedDiffers \? \[copy\("已过账"\)\] : \[\]\), \.\.\.\(invoicedDiffers \? \[say\("Invoiced", "已开票"\)\] : \[\]\)/)
  // Why there is no Reverse stands in the menu, where Reverse would be.
  assert.match(between(page, 'testId="shipment-more"', '</RowMenu>'), /data-testid="shipment-reverse-blocked"/)
  assert.equal(page.split('shipment-reverse-blocked').length, 2)
})

test('a supplied item reads like an item on a document, and a price paid again says nothing', () => {
  const page = read('src/modules/srm/Page.tsx'), facts = read('src/modules/procurement/PriceHistoryFacts.tsx')
  assert.match(page, /<ItemCell sku=\{r\.item\?\.sku \|\| r\.itemId\} name=\{r\.item\?\.itemName\} itemId=\{r\.itemId\}/)
  assert.match(page, /beside=\{r\.referencePrice\}/)
  assert.match(facts, /Number\(history\.latest\.unitPrice\) === Number\(beside\)/)
})

test('a customer\'s invoices have a Still owed column only when one is owed', () => {
  assert.match(read('src/components/business/CustomerRelatedRecords.tsx'), /const showBalance = owed\.state === "ready" && invoices\.rows/)
})
