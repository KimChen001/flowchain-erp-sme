import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8')

// Faults a scan of every page found (24 December).
test('the finance lists say what they hold in the search card, not in a warning box', async () => {
  const [o2c, p2p, i18n] = await Promise.all([read('src/modules/finance/OperationalFinanceO2cWorkbench.tsx'), read('src/modules/finance/OperationalFinanceP2pWorkbench.tsx'), read('src/i18n/I18n.tsx')])
  for (const key of ['finance.noCollection', 'finance.notPaid', 'finance.noRefund']) for (const source of [o2c, p2p, i18n]) assert.ok(!source.includes(key), key)
  assert.doesNotMatch(p2p, /supplierCreditNoRefund/)
  // A credit note is not a refund, in both languages.
  assert.match(o2c, /A credit note is not a refund\.", "[^"]*贷项通知单不等于退款。"/)
  assert.match(p2p, /A credit note is not a refund received\.", "[^"]*贷项通知单不等于已收到退款。"/)
})

test('an empty choice says what to choose, short enough for its field', async () => {
  const [invoice, transfer] = await Promise.all([read('src/modules/finance/SupplierInvoiceScreens.tsx'), read('src/modules/inventory/InventoryOperationsWorkbench.tsx')])
  assert.match(invoice, /empty=\{t\("ai\.v2\.form\.pickSupplier"\)\}\s*value=\{supplierId\}\s*options=\{entry\.suppliers\.map/)
  assert.match(transfer, /say\("Warehouse and item first", "先选仓库和物料"\)/)
})

test('the audit log is one list of rows, each opened by a button that says whether it is open', async () => {
  const list = await read('src/modules/settings/AuditEntryList.tsx')
  assert.match(list, /data-testid="audit-entries"/)
  assert.match(list, /aria-expanded=\{Boolean\(open\[entry\.id\]\)\}/)
})
