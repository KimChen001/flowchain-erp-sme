import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The New RFQ dialog on a phone (375 px): the request's lines fit the dialog
// without scrolling sideways, as the need-by day and the requested supplier
// fold under the item, and its two selects are 36 px high like the other
// phone controls. Wider screens keep the four-column table.

const dialog = readFileSync(new URL('../../src/modules/procurement/NewRfqDialog.tsx', import.meta.url), 'utf8')

test('the lines table is only held to 560 px from the sm breakpoint up', () => {
  assert.match(dialog, /<table className=\{`w-full text-left sm:min-w-\[560px\] \$\{tableBodyTextClass\}`\} data-testid="new-rfq-lines">/)
  assert.doesNotMatch(dialog, /className=\{`w-full min-w-\[560px\]/)
})

test('on a phone the need-by and supplier columns fold under the item', () => {
  assert.match(dialog, /const columns: Array<\[string, "right" \| undefined, boolean\]> = \[\[tr\("item"\), undefined, false\], \[tr\("quantity"\), "right", false\], \[tr\("needBy"\), undefined, true\], \[tr\("lineSupplier"\), undefined, true\]\];/)
  assert.match(dialog, /className=\{`\$\{align === "right" \? thRightClass : thClass\}\$\{phoneHidden \? " max-sm:hidden" : ""\}`\}/)
  assert.match(dialog, /<td className="whitespace-nowrap px-4 py-3 max-sm:hidden">\{needBy\}<\/td>/)
  assert.match(dialog, /<td className=\{`\$\{tdClass\} max-sm:hidden`\}>\{lineSupplier\}<\/td>/)
  // The same values, under the item, only below sm.
  assert.match(dialog, /<div className="text-\[11px\] sm:hidden" style=\{\{ color: A\.sub \}\} data-testid="new-rfq-line-phone-detail">\{`\$\{tr\("needBy"\)\} \$\{needBy\} · \$\{tr\("lineSupplier"\)\} \$\{lineSupplier\}`\}<\/div>/)
  assert.match(dialog, /needBy: \["Need by", "需求日期"\]/)
  assert.match(dialog, /lineSupplier: \["Supplier on the request", "申请中的供应商"\]/)
})

test('both selects are 36 px high on a phone', () => {
  assert.match(dialog, /style=\{inputStyle\} className="max-sm:min-h-9" data-testid="new-rfq-request">/)
  assert.match(dialog, /style=\{inputStyle\} className="max-sm:min-h-9" data-testid="new-rfq-add-supplier">/)
})
