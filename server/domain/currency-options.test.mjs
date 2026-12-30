import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { orderedCurrencyCodes } from '../../src/lib/currencyOptions.ts'

test('currency dropdowns offer the workspace currency first, then common currencies', () => {
  // The purchase request catalog lists CNY first; a USD workspace must not.
  assert.deepEqual(orderedCurrencyCodes('USD', ['CNY', 'USD', 'EUR']), ['USD', 'EUR', 'CNY'])
  assert.deepEqual(orderedCurrencyCodes('eur', ['CNY', 'USD', 'EUR']), ['EUR', 'USD', 'CNY'])
  assert.deepEqual(orderedCurrencyCodes('', ['CNY', 'USD', 'EUR']), ['USD', 'EUR', 'CNY'])
  // A stored currency outside the list is kept, never dropped.
  assert.deepEqual(orderedCurrencyCodes('USD', ['USD', 'EUR'], 'CHF'), ['USD', 'EUR', 'CHF'])
  const open = orderedCurrencyCodes('CAD')
  assert.deepEqual(open.slice(0, 3), ['CAD', 'USD', 'EUR'])
  assert.equal(new Set(open).size, open.length)
})

test('purchase request, supplier and outbound currency lists use the shared ordering', async () => {
  for (const file of ['src/modules/purchase-requests/CanonicalProcurementPanel.tsx', 'src/modules/srm/SupplierForm.tsx', 'src/modules/sales/OutboundWorkbench.tsx']) {
    const source = await readFile(new URL(`../../${file}`, import.meta.url), 'utf8')
    assert.match(source, /orderedCurrencyCodes\(/, file)
  }
})

// A quote and the assistant's two forms took a typed code, which could be one that does not exist.
test('a currency is chosen from the list, never typed', async () => {
  for (const path of ['src/modules/procurement/RfqSupplierResponseDialog.tsx', 'src/modules/ai-assistant/v2/parts/PurchaseRequestFormPart.tsx', 'src/modules/ai-assistant/v2/parts/SetupRecordsPart.tsx']) {
    const source = await readFile(new URL(`../../${path}`, import.meta.url), 'utf8')
    assert.match(source, /orderedCurrencyCodes\(/, path)
    assert.doesNotMatch(source, /<input[^>]*maxLength=\{3\}/, path)
  }
})
