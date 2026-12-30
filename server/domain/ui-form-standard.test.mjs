import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The entry form standard (src/components/ui/formLayout.tsx) and the three
// forms that follow it. The browser specs check the rendered forms.
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const FORMS = [
  'src/modules/purchase-requests/CanonicalProcurementPanel.tsx',
  'src/modules/sales/OutboundWorkbench.tsx',
  'src/modules/procurement/ReceivingForm.tsx',
  'src/modules/finance/SupplierInvoiceScreens.tsx',
  'src/modules/srm/SupplierForm.tsx',
  'src/modules/master-data/ItemForm.tsx',
  'src/modules/master-data/CustomerForm.tsx',
]

test('the form standard sits beside the shared UI and covers sections, fields, required marks, messages and actions', () => {
  const layout = read('src/components/ui/formLayout.tsx')
  for (const topic of [/1\. Sections\./, /2\. Fields\./, /3\. Required fields\./, /4\. Validation\./, /5\. Actions\./]) assert.match(layout, topic)
  for (const name of ['FormHeader', 'FormSection', 'FormLineCard', 'FormActionBar', 'RequiredNote', 'RequiredMark', 'FieldError', 'focusFirstInvalid', 'formGridClass']) {
    assert.match(layout, new RegExp(`export (function|const) ${name}\\b`), name)
  }
  assert.match(layout, /required: \["Required", "必填"\]/)
  assert.match(layout, /formGridClass = "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"/)
  // Cancel · Save draft · Submit, the primary action last.
  const bar = layout.slice(layout.indexOf('export function FormActionBar'))
  const order = ['say("cancel")', '{draft && button(draft, false)}', '{button(submit, true)}'].map((part) => bar.indexOf(part))
  assert.ok(order.every((at) => at > 0), 'the bar renders Cancel, the draft action and the submit action')
  assert.deepEqual([...order].sort((a, b) => a - b), order)
  // Stuck to the bottom of main, whose own bottom padding clears the
  // assistant button; an offset here would count that room twice.
  assert.match(bar, /sticky bottom-0 /)
  // The form does not show again in the strip under a stuck bar.
  assert.match(bar, /form-action-bar sticky/)
  const css = read('src/styles/forms.css')
  // On its own, not through index.css: Tailwind's build step drops the query.
  assert.match(read('src/main.tsx'), /import ["'][^"']*styles\/forms\.css["']/)
  assert.doesNotMatch(read('src/styles/index.css'), /forms\.css/)
  assert.match(css, /@container scroll-state\(stuck: bottom\) \{\s+\.form-action-bar::after/)
  assert.match(css, /\[role="dialog"\] \.form-action-bar::after \{\s+display: none;/)
  const app = read('src/app/FlowChainApp.tsx')
  assert.match(app, /<main\s+className="[^"]*pb-20 sm:p-6 sm:pb-24"/)
  // The strip is as tall as that padding, and a field reached with Tab stops clear of both.
  assert.match(css, /height: 5rem;/)
  assert.match(css, /@media \(min-width: 640px\) \{\s+\.form-action-bar::after \{\s+height: 6rem;/)
  assert.match(css, /main:has\(\.form-action-bar\) \{\s+scroll-padding-bottom: 11rem;/)
  // The top bar's menus open over a table's sticky header (z 31).
  assert.match(app, /<header\s+className="relative z-\[35\] /)
  for (const file of FORMS) assert.doesNotMatch(read(file), /ref=\{formRef\} className="[^"]*\bpb-/, `${file} adds no bottom padding of its own`)
})

test('Field marks a required control and ties a message to it', () => {
  const ui = read('src/components/ui/index.tsx')
  assert.match(ui, /required = false, error/)
  assert.match(ui, /"aria-required": true/)
  assert.match(ui, /"aria-invalid": true, "aria-describedby"/)
  // The "*" is outside the label, so the label still names the control alone.
  assert.match(ui, /\{labelElement\}<span aria-hidden="true" className="[^"]*text-blue-600">\*<\/span>/)
})

test('the supplier invoice form marks what the server refuses a bill without and checks on Save', () => {
  const invoice = read(FORMS[3])
  // buildSupplierInvoicePlan: supplier, invoice number, invoice date and due date.
  for (const key of ['supplier', 'number', 'invoiceDate', 'dueDate']) {
    assert.match(invoice, new RegExp(`required\\s+error=\\{problems\\.header\\.${key}\\}`), key)
  }
  // One action: Save runs the server's plan, then creates the draft. A
  // missing field never disables it; only a workspace without finance does.
  assert.doesNotMatch(invoice, /supplier-invoice-preview/)
  assert.match(invoice, /testId: "supplier-invoice-create"/)
  assert.match(invoice, /disabled: !enabled, testId: "supplier-invoice-create"/)
  assert.match(invoice, /"\/api\/finance\/supplier-invoices\/preview"[\s\S]{0,400}if \(!plan\.allowed\)/)
  // An empty unit price is asked for, not sent as 0.
  assert.doesNotMatch(invoice, /linePrice\(line\.id, line\.purchaseOrderLineId\) \|\| "0"/)
  // The plan's refusals land under the line they name.
  assert.match(invoice, /SUPPLIER_INVOICE_QUANTITY_EXCEEDS_RECEIVED" && details\.receivingLineId/)
})

test('the supplier form stars what save needs and keeps its messages beside the fields', () => {
  const form = read(FORMS[4])
  assert.match(form, /const REQUIRED = \['supplierCode', 'supplierName', 'defaultCurrency'\]/)
  const page = read('src/modules/srm/Page.tsx')
  for (const key of ['supplierCode', 'supplierName', 'defaultCurrency']) assert.match(page, new RegExp(`field: '${key}'`), key)
  // The old bar sat 80 px up and the page also padded for the assistant button.
  assert.doesNotMatch(form, /sticky bottom-20/)
  assert.doesNotMatch(form, /max-w-5xl/)
  assert.match(form, /label: t\('Save supplier'\)/)
})

test('the purchase request, sales order, receipt, supplier invoice, supplier, item and customer forms use the standard', () => {
  for (const file of FORMS) {
    const source = read(file)
    // The master data forms share that focus rule (formProblems.ts).
    assert.ok(source.includes('focusFirstInvalid(formRef.current)') || source.includes('useRefusalFocus(formRef, problems)'), `${file} moves focus to the first message`)
    for (const part of ['<FormSection', '<FormActionBar', '<FocusFirstField />', 'formGridClass']) {
      assert.ok(source.includes(part), `${file} uses ${part}`)
    }
  }
  // Save is never disabled to hide a missing field.
  assert.doesNotMatch(read(FORMS[1]), /disabled=\{saving \|\| !customerId/)
  // The purchase request form marks what the server refuses a line without.
  const requests = read(FORMS[0])
  for (const name of ['supplierId', 'quantity', 'estimatedUnitPrice', 'estimatedAmount', 'needByDate']) {
    assert.match(requests, new RegExp(`required error=\\{lineError\\(index, "${name}"\\)\\}`), name)
  }
  // A field path never reaches the person: errors without a message fall back to a sentence.
  assert.doesNotMatch(requests, /copy\(e\.message \|\| e\.field\)/)
})

test('a form starts with its fields: nothing above them explains the save or the number', () => {
  const layout = read('src/components/ui/formLayout.tsx')
  const header = layout.slice(layout.indexOf('export function FormHeader('), layout.indexOf('export function FormSection('))
  assert.match(header, /if \(!children\) return <div className="px-1"/)
  assert.doesNotMatch(header, /intro|number|RequiredNote/)
  // "* Required" stands in the action bar, where a message about the form goes.
  assert.match(layout.slice(layout.indexOf('export function FormActionBar')), /\{!message && !inCard && <RequiredNote /)
  const create = ['src/modules/inventory/InventoryOperationsWorkbench.tsx', 'src/modules/sales/OutboundWorkbench.tsx', 'src/modules/finance/OperationalFinanceO2cWorkbench.tsx', 'src/modules/finance/SupplierInvoiceScreens.tsx', 'src/modules/procurement/ReceivingForm.tsx', 'src/modules/contracts/ContractForm.tsx', 'src/modules/inventory/returns/ReturnCreate.tsx']
  for (const file of create) assert.doesNotMatch(read(file), /assigned when you save|保存时自动生成|Saved as a draft\.|"保存为草稿[。，]/, file)
  // The first group is named by the page, so its title is for screen readers.
  for (const [file, times] of Object.entries({ [create[0]]: 3, [create[1]]: 1, [create[2]]: 1, [create[3]]: 1, [create[4]]: 1, 'src/modules/purchase-requests/CanonicalProcurementPanel.tsx': 1, 'src/modules/master-data/CustomerForm.tsx': 1, 'src/modules/master-data/ItemForm.tsx': 1, 'src/modules/srm/SupplierForm.tsx': 1, 'src/modules/contracts/ContractForm.tsx': 1 }))
    assert.equal(read(file).match(/<FormSection title=[^\n]*? quiet>/g)?.length, times, file)
})

test('what needs a choice first comes in with it, not as an empty card', () => {
  assert.match(read('src/modules/finance/OperationalFinanceO2cWorkbench.tsx'), /<FormPart open=\{Boolean\(shipment\)\}>/)
  assert.match(read('src/modules/finance/SupplierInvoiceScreens.tsx'), /<FormPart open=\{Boolean\(poId \|\| receiptId\)\}>/)
  assert.match(read('src/modules/inventory/InventoryOperationsWorkbench.tsx'), /<FormPart open=\{Boolean\(warehouseId\)\}>/)
  assert.match(read('src/modules/inventory/returns/ReturnCreate.tsx'), /<FormPart open=\{Boolean\(source \|\| fixedSource\)\}>/)
  // A form with one line does not number it.
  for (const file of ['src/modules/inventory/InventoryOperationsWorkbench.tsx', 'src/modules/sales/OutboundWorkbench.tsx', 'src/modules/purchase-requests/CanonicalProcurementPanel.tsx']) assert.match(read(file), /only=\{lines\.length (< 2|=== 1)\}/, file)
})

// Half a laptop screen is about 730 px: a form there stands in two columns,
// and a field meant to be wide goes wide at the same width as its grid.
test('a form goes to two columns from 640 px, its wide fields with it', () => {
  for (const file of ['src/modules/inventory/InventoryOperationsWorkbench.tsx', 'src/modules/srm/SupplierForm.tsx', 'src/modules/contracts/ContractForm.tsx', 'src/modules/procurement/ReceivingForm.tsx', 'src/modules/finance/OperationalFinanceO2cWorkbench.tsx', 'src/modules/sales/OutboundWorkbench.tsx', 'src/modules/purchase-requests/CanonicalProcurementPanel.tsx', 'src/modules/master-data/ItemForm.tsx', 'src/modules/settings/CustomFieldsSettings.tsx']) {
    assert.doesNotMatch(read(file), /md:col-(span|start)-|gap-(x-5 gap-y-4|3|4) md:grid-cols-/, file)
  }
})
