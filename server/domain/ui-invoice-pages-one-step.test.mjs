import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(path, 'utf8')
const customer = read('src/modules/finance/OperationalFinanceO2cWorkbench.tsx')
const supplier = read('src/modules/finance/SupplierInvoiceScreens.tsx')
const between = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))

test('an invoice\'s next step is in the header row, and what corrects or undoes it is in the menu', () => {
  const customerRow = between(customer, 'data-testid="customer-invoice-actions"', 'testId="customer-invoice-more"')
  for (const id of ['customer-invoice-submit', 'customer-invoice-approve', 'customer-invoice-issue', 'customer-invoice-pay', 'customer-invoice-remind']) assert.ok(customerRow.includes(id), id)
  // The document takes the place of the next step once there is none.
  assert.match(customerRow, /canOpenDocument && !hasStep && documentLink\(listButtonClass\.secondary\)/)
  const customerMenu = between(customer, 'testId="customer-invoice-more"', '</RowMenu>')
  for (const part of ['canOpenDocument && hasStep && documentLink(rowMenuItemClass)', '<CreateInvoiceCredit kind="customer"', 'customer-invoice-cancel']) assert.ok(customerMenu.includes(part), part)

  const supplierRow = between(supplier, 'data-testid="supplier-invoice-actions"', 'testId="supplier-invoice-more"')
  for (const id of ['invoice-submit', 'invoice-match', 'invoice-approve', 'supplier-invoice-pay']) assert.ok(supplierRow.includes(id), id)
  const supplierMenu = between(supplier, 'testId="supplier-invoice-more"', '</RowMenu>')
  for (const part of ['<CreateInvoiceCredit kind="supplier"', 'invoice-reverse-approval', 'invoice-cancel']) assert.ok(supplierMenu.includes(part), part)
  // The menu closes on a choice, so a refusal is said on the page, not in it.
  assert.equal((supplierMenu.match(/onError=\{setActionError\}/g) || []).length, 2)
  assert.match(supplier, /\{actionError && <div className="mt-3"><Notice>\{actionError\}<\/Notice><\/div>\}/)
})

test('payments, credit notes and history are lines of one card, with one Record payment button', () => {
  for (const [source, id] of [[customer, 'customer-invoice-records'], [supplier, 'supplier-invoice-records']]) {
    const list = between(source, `<FoldList data-testid="${id}">`, '</FoldList>')
    assert.ok(list.includes('<PaymentRecords') && list.includes('<InvoiceCredits'), id)
  }
  assert.doesNotMatch(read('src/modules/finance/PaymentRecords.tsx'), /data-testid="payment-record"/)
})

test('an invoice past its due day says so on its page, by the rule of its list, and how late', () => {
  assert.match(supplier, /const pastDue = !fullyCredited\(payable\) && \(shownStatus === "to_pay" \|\| shownStatus === "partially_settled"\) && isPastDue\(data\.dueDate, workspaceToday\)/)
  assert.match(supplier, /pastDueReads\(shownStatus, pastDue\)/)
  assert.match(supplier, /<DaysLate dueDate=\{data\.dueDate\} today=\{workspaceToday\} testId="supplier-invoice-days-late" \/>/)
  assert.match(customer, /<DaysLate dueDate=\{data\.dueDate\} today=\{today\} testId="customer-invoice-days-late" \/>/)
})
