// Found walking a new RFQ through the UCI workspace (2026-12-20): the quote
// dialog kept a priced line out until Include was ticked, said "saving a
// draft" when submitting, showed that error below the fold and named lines by
// their ids for screen readers; the RFQ page showed its source request by id;
// a draft RFQ said only that its status allowed no responses.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const dialog = read('src/modules/procurement/RfqSupplierResponseDialog.tsx')
const detail = read('src/modules/procurement/CanonicalRfqDetailPage.tsx')
const numbers = read('src/lib/documentNumbers.tsx')

test('a line is quoted once it has a unit price; what is wrong stands under its field, which gets the cursor', () => {
  assert.match(dialog, /const isQuoted = \(line: RfqResponseLineInput\) => line\.unitPrice\.trim\(\) !== "";/)
  assert.match(dialog, /lines: lines\.filter\(isQuoted\)\.map\(/)
  assert.match(dialog, /"Enter the unit price, or save a draft\."/)
  assert.match(dialog, /if \(Object\.keys\(found\)\.length\) \{ focusFirstInvalid\(editorRef\.current\); return; \}/)
  for (const field of ['price', 'quantity', 'arrival']) assert.match(dialog, new RegExp(`\\{\\.\\.\\.${field}\\.wire\\} />\\{${field}\\.note\\}`), field)
  for (const field of ['currency', 'validUntil', 'deliveryDate']) assert.match(dialog, new RegExp(`error=\\{problems\\.${field}\\}`), field)
  assert.doesNotMatch(dialog, /type="checkbox"|before saving a draft/)
  // Why the save as a whole failed comes into view, in no red box.
  assert.match(dialog, /failureRef\.current\?\.scrollIntoView\?\.\(\{ block: "nearest" \}\)/)
  assert.match(dialog, /<div ref=\{failureRef\} role="alert"/)
  assert.doesNotMatch(dialog, /bg-red-50/)
})

test('the line inputs are named by position, never by the line id', () => {
  assert.match(dialog, /const lineName = tr\(`第 \$\{index \+ 1\} 行`, `line \$\{index \+ 1\}`\);/)
  for (const [zh, en] of [['报价数量', 'Quoted quantity'], ['单价', 'Unit price'], ['行交期', 'Line delivery date']]) {
    assert.ok(dialog.includes(`aria-label={\`\${tr("${zh}", "${en}")} \${lineName}\`}`), en)
  }
  assert.doesNotMatch(dialog, /aria-label=\{`[^`]*\$\{line\.id\}`\}/)
})

test('the RFQ page lets its links look up the request and order numbers', () => {
  assert.match(detail, /entityId=\{record\.linkedPr\} number=\{record\.prNumber \|\| undefined\}/)
  assert.match(detail, /linkedPoId=\{record\.linkedPo\} linkedPoNumber=\{record\.poNumber\}/)
  assert.doesNotMatch(detail, /useDocumentNumber\(/)
  // A number that is only the id is not remembered as the number.
  assert.match(numbers, /return value && value !== key \? value : "";/)
  assert.match(numbers, /const value = numberOf\(key, number\);/)
  assert.match(numbers, /const given = numberOf\(key, number\);/)
  assert.match(numbers, /return numberOf\(key, number\) \|\| \(key \? known\[type\]\.get\(key\) \|\| key : ""\);/)
})

test('a quotation is named by its supplier, not its id, and nothing lists it a second time', () => {
  assert.ok(detail.includes('const name = supplier.supplierName || quotation?.supplierName || tr("未提供名称", "Name not provided");'))
  assert.doesNotMatch(detail, />\{quotation\.id\}</)
  // The request and the order open from the header, the quotations are in the suppliers' list.
  assert.doesNotMatch(detail, /relatedEvidence/)
  assert.match(detail, /entityType="purchase_request" entityId=\{record\.linkedPr\}/)
  assert.match(detail, /<RfqPurchaseOrderAction [^\n]*linkedPoId=\{record\.linkedPo\}/)
})

test('a draft RFQ says to open it before recording quotes', () => {
  assert.match(detail, /record\.status === "draft" \? tr\("打开询价单后才能录入供应商报价。", "Open the RFQ to record supplier quotes\."\)/)
})

test('a closed or cancelled RFQ says so in its status only, and a closed one still marks the chosen supplier', () => {
  assert.doesNotMatch(detail, /takes no more supplier quotes/)
  assert.ok(detail.includes('if (loaded.status === "collecting_quotes" || loaded.status === "closed") {'))
  assert.ok(detail.includes('awarded={award?.supplierId === supplier.supplierId}'))
  // It comes first in the list.
  assert.ok(detail.includes('.sort((a, b) => Number(b.supplierId === award?.supplierId) - Number(a.supplierId === award?.supplierId))'))
  assert.ok(detail.includes('{participants.map((supplier, index) => {'))
})
