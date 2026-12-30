// Every dialog reads alike: its buttons in the bottom bar, Cancel outlined,
// a blue star on what is required, and red only for what cannot be undone
// (owner's design notes, 12/29, points 4 and 6). These read the page sources.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../../', import.meta.url)
const read = (path) => readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n')
const between = (source, from, to) => {
  const start = source.indexOf(from)
  assert.ok(start >= 0, `${from} is not there`)
  return source.slice(start, source.indexOf(to, start + from.length))
}

test('the sales dialogs put their buttons in the dialog\'s bar', () => {
  const ui = read('src/components/ui/index.tsx')
  assert.match(ui, /export function ModalFooter\(/)
  assert.match(ui, /empty:hidden/)
  const sales = read('src/modules/sales/OutboundWorkbench.tsx')
  assert.equal(sales.match(/<ModalFooter>/g).length, 5)
  assert.doesNotMatch(sales, /mt-4 flex flex-wrap justify-end gap-2/)
  assert.match(read('src/modules/sales/SalesOrderClosePanel.tsx'), /<ModalFooter>/)
})

test('a step that can be taken back is not red', () => {
  const requests = read('src/modules/purchase-requests/CanonicalProcurementPanel.tsx')
  assert.doesNotMatch(between(requests, 'title: tr("withdrawTitle")', 'testId: "withdraw-request-dialog"'), /danger/)
  const sales = read('src/modules/sales/OutboundWorkbench.tsx')
  assert.doesNotMatch(between(sales, 'async function holdOrder()', 'testId: "hold-order-dialog"'), /danger/)
  const revisions = read('src/modules/purchasing/components/PurchaseOrderRevisions.tsx')
  assert.doesNotMatch(between(revisions, 'title: tr("withdrawTitle")', '})'), /danger/)
  // Reversing an invoice's approval is a secondary step; cancelling it is not.
  assert.match(read('src/modules/finance/SupplierInvoiceScreens.tsx'), /tone: tone === "danger" \? "danger" : "primary",/)
})

test('the star is blue, and a row\'s remove button turns red only under the pointer', () => {
  assert.match(read('src/components/ui/ConfirmDialog.tsx'), /required && <span aria-hidden="true" className="text-blue-600">/)
  const files = readdirSync(new URL('src/modules/', root), { recursive: true }).map(String).filter((file) => file.endsWith('.tsx'))
  const red = files.filter((file) => /rounded-md text-red-600 hover:bg-red-50/.test(read(`src/modules/${file.replaceAll('\\', '/')}`)))
  assert.deepEqual(red, [])
})

test('the quote dialog has no box in the box and no notes on where a default came from', () => {
  const quote = read('src/modules/procurement/RfqSupplierResponseDialog.tsx')
  assert.doesNotMatch(quote, /PrefillSourceChip|<Card/)
})
