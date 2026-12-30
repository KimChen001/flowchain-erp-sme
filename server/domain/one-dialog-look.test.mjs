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

test('a dialog that is filled in asks before a slip drops it, in its own footer and not in a second dialog', () => {
  const ui = read('src/components/ui/index.tsx')
  const modal = between(ui, 'export function Modal({', '\n}\n')
  // Nothing typed, or a dialog that is only read: it closes at once.
  assert.match(modal, /if \(!form \|\| !typed\) \{ onClose\(\); return; \}/)
  // Escape, a click outside and × all go through the question; Escape again keeps the form.
  assert.match(modal, /useDialogFocus\(open, dialog, \(\) => \(asking \? keep\(\) : dismiss\(\)\)\)/)
  assert.equal(modal.match(/onClick=\{dismiss\}/g).length, 2)
  // Back or a link asks there too: the page's own question stays away while a dialog can ask.
  assert.match(modal, /unsaved\.register\(\{ key, label: "", askHere: /)
  const guard = read('src/components/navigation/UnsavedChangesProvider.tsx')
  assert.match(guard, /const open = \(blocker\.state === "blocked" && dirty && !dialog\) \|\| Boolean\(asking\);/)
  assert.match(guard, /if \(!live\.current\.size\) \{ answer\("proceed"\); return; \}/)
  // Answered once: the router throws on a second answer to the same page change.
  assert.match(guard, /answered\.current === blocker\) return;/)
  assert.doesNotMatch(guard, /blocker\.(proceed|reset)/)
  // The buttons step aside for it, so what they hold is kept.
  assert.match(modal, /<div ref=\{setSlot\} hidden=\{asking\}/)
  assert.match(modal, /role="alertdialog"[^>]*data-testid="dialog-leave-question"/)
  assert.doesNotMatch(modal.slice(modal.indexOf('dialog-leave-question')), /fixed inset-0/)
  // Every dialog with fields to fill in says so, and none while it saves.
  const forms = {
    'src/modules/contracts/ContractDetailPage.tsx': 2, 'src/modules/inventory/ReorderListPage.tsx': 1, 'src/modules/procurement/NewRfqDialog.tsx': 1,
    'src/modules/procurement/RfqSupplierResponseDialog.tsx': 1, 'src/modules/purchasing/components/PurchaseOrderChange.tsx': 1,
    'src/modules/purchasing/components/PurchaseOrderDraftEdit.tsx': 1, 'src/modules/sales/SalesOrderChangePanel.tsx': 1, 'src/modules/reports/ReportBuilder.tsx': 1,
  }
  for (const [file, times] of Object.entries(forms)) assert.equal(read(file).match(/\bform=\{(showForm && )?!(busy|saving|submitting)\}/g)?.length, times, file)
  for (const file of ['src/modules/sales/OutboundWorkbench.tsx', 'src/modules/receiving/ReceivingPostingWorkbench.tsx']) assert.match(read(file), /<Modal open form onClose/, file)
  // The library goes back to its list and keeps what was written, so there is
  // nothing to ask.
  const library = read('src/modules/ai-assistant/KnowledgeLibrary.tsx')
  assert.match(library, /<Modal open onClose=\{close\}/)
  assert.match(library, /const close = \(\) => \(view\.at === 'import' && typed \? go\(\{ at: 'list' \}\) : onClose\(\)\);/)
})
