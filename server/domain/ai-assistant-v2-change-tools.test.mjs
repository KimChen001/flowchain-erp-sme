import assert from 'node:assert/strict'
import test from 'node:test'
import { AI_SKILL_OTHER_TENANT, aiSkillScenario } from './test-fixtures/ai-skill-scenario.mjs'
import { loadAiSkillContext } from './ai-skill-context.mjs'
import { readAiSkillFacts } from './ai-skill-readers.mjs'
import { aiReadToolRefs, aiReadToolsFor, runAiReadTool } from './ai-read-tool-runner.mjs'
import { presentAssistantV2Answer } from './ai-assistant-v2-answer.mjs'

// The fixture's day is 2026-09-29. These tests write their own orders and
// invoices: September against August.
const line = (sku, quantity, unitPrice, extra = {}) => ({ sku, itemId: `ITEM-${sku.slice(-3)}`, itemName: sku, orderedQuantity: String(quantity), receivedQuantity: '0', unit: 'pcs', unitPrice: String(unitPrice), amount: String(quantity * unitPrice), ...extra })
const order = (id, day, lines, extra = {}) => ({
  id, orderNumber: id, supplierId: 'SUP-001', supplierSnapshot: { id: 'SUP-001', supplierName: 'Acme Components' }, currency: 'USD', status: 'issued',
  totalAmount: String(lines.reduce((sum, row) => sum + Number(row.amount), 0)), createdAt: `${day}T15:00:00.000Z`, updatedAt: `${day}T15:00:00.000Z`, metadata: {},
  lines: lines.map((row, index) => ({ id: `${id}-L${index + 1}`, ...row })), ...extra,
})
const summit = { supplierId: 'SUP-002', supplierSnapshot: { id: 'SUP-002', supplierName: 'Summit Packaging' } }
const invoice = (id, day, customer, lines, extra = {}) => ({
  id, customerNameSnapshot: customer, invoiceDate: new Date(`${day}T00:00:00Z`), currency: 'USD', status: 'approved',
  subtotalAmount: String(lines.reduce((sum, row) => sum + row.quantity * row.price, 0)),
  lines: lines.map((row) => ({ itemId: `ITEM-${row.sku.slice(-3)}`, sku: row.sku, itemName: row.sku, unit: 'pcs', quantity: String(row.quantity), lineAmount: String(row.quantity * row.price) })), ...extra,
})

async function workspace({ change = () => {} } = {}) {
  const scenario = aiSkillScenario({ roleKey: 'workspace-administrator' })
  // The stand-in repositories hold this array: it is refilled, not replaced.
  const { purchaseOrders } = scenario.data
  scenario.data.purchaseOrders = []
  scenario.data.customerInvoices = []
  change(scenario.data)
  purchaseOrders.splice(0, purchaseOrders.length, ...scenario.data.purchaseOrders)
  const context = await loadAiSkillContext(scenario.ctx)
  const facts = await readAiSkillFacts(context, { openPurchaseRequests: true })
  const run = (args) => runAiReadTool('explain_change', args, { facts, context })
  return { scenario, context, facts, run }
}
const SEPTEMBER = { from: '2026-09-01', to: '2026-09-30' }
const parts = (result) => Object.fromEntries(result.parts.map((row) => [row.part, row.amountChange]))

test('spend: price, quantity and items in one period only, by item and supplier, against the same days before', async () => {
  const { run } = await workspace({ change: (data) => {
    data.purchaseOrders = [
      order('PO-A', '2026-08-10', [line('LDM-001', 100, 10), line('LDM-002', 20, 5)]),
      order('PO-B', '2026-09-12', [line('LDM-001', 120, 11)], { totalAmount: '1370' }),
      order('PO-C', '2026-09-15', [line('LDM-003', 50, 4)], summit),
      order('PO-D', '2026-09-20', [line('LDM-001', 999, 10)], { status: 'draft' }),
      // The last day of August: outside 1 to 29 August.
      order('PO-E', '2026-08-30', [line('LDM-001', 7, 10)]),
    ]
  } })
  const { ok, result } = await run({ metric: 'purchase_spend', ...SEPTEMBER })
  assert.ok(ok)
  assert.deepEqual([result.period, result.comparedWith, result.periodEndsToday], [{ from: '2026-09-01', to: '2026-09-29', days: 29 }, { from: '2026-08-01', to: '2026-08-29', days: 29 }, true])
  assert.deepEqual([result.currency, result.amountNow, result.amountBefore, result.amountChange, result.changePercent], ['USD', 1570, 1100, 470, 42.7])
  assert.deepEqual(parts(result), { price: 120, quantity: 200, only_now: 200, only_before: -100, not_on_lines: 50 })
  assert.deepEqual([result.documents, result.documentsNow, result.documentsBefore], ['purchase orders', 2, 1])
  assert.deepEqual(result.items.map((row) => [row.sku, row.part, row.amountChange, row.suppliers]), [
    ['LDM-001', 'in_both', 320, ['Acme Components']], ['LDM-003', 'only_now', 200, ['Summit Packaging']], ['LDM-002', 'only_before', -100, ['Acme Components']],
  ])
  assert.deepEqual(result.parties.map((row) => [row.name, row.amountNow, row.amountBefore, row.amountChange, row.documentsNow]), [['Acme Components', 1370, 1100, 270, 1], ['Summit Packaging', 200, 0, 200, 1]])
  assert.deepEqual(aiReadToolRefs(result).map((ref) => `${ref.type}:${ref.id}`).sort(), ['item:ITEM-001', 'item:ITEM-002', 'item:ITEM-003', 'supplier:SUP-001', 'supplier:SUP-002'])
  assert.match(result.reading, /never caused by/)
})

test('spend is the reports\' committed spend for the same days, closed-short orders included', async () => {
  const { facts, run } = await workspace({ change: (data) => {
    data.purchaseOrders = [
      order('PO-A', '2026-08-10', [line('LDM-001', 100, 10)]),
      // Closed with 30 of 80 received: 30 count.
      order('PO-B', '2026-09-12', [line('LDM-001', 80, 12, { receivedQuantity: '30' })], { status: 'closed' }),
      order('PO-C', '2026-09-13', [line('LDM-002', 10, 9)]),
    ]
  } })
  const { result } = await run({ metric: 'purchase_spend', ...SEPTEMBER })
  const kpi = (range) => facts.procurementReport({ from: range.from, to: range.to }).kpis.find((row) => row.id === 'purchase_order_amount')?.value
  assert.deepEqual([result.amountNow, result.amountBefore], [450, 1000])
  assert.equal(kpi(result.period), 450)
  assert.deepEqual(parts(result), { price: 60, quantity: -700, only_now: 90 })
  const row = result.items.find((entry) => entry.sku === 'LDM-001')
  assert.deepEqual([row.quantityNow, row.quantityBefore, row.unitPriceNow, row.unitPriceBefore], [30, 100, 12, 10])
})

test('one item, one supplier, one currency', async () => {
  const { run } = await workspace({ change: (data) => {
    data.purchaseOrders = [
      order('PO-A', '2026-08-10', [line('LDM-001', 10, 10), line('LDM-002', 1, 700)]),
      order('PO-B', '2026-09-12', [line('LDM-001', 10, 12), line('LDM-002', 1, 900)], { totalAmount: '1100' }),
      order('PO-C', '2026-09-13', [line('LDM-001', 5, 14)], summit),
      order('PO-D', '2026-09-14', [line('LDM-002', 3, 100)], { currency: 'EUR' }),
      order('PO-E', '2026-09-14', [line('LDM-002', 3, 100)], { totalAmount: null }),
    ]
  } })
  // One item: its lines only, never the order's other lines or charges.
  const item = (await run({ metric: 'purchase_spend', ...SEPTEMBER, sku: 'ldm-001' })).result
  assert.deepEqual([item.sku, item.amountNow, item.amountBefore, item.documentsNow], ['LDM-001', 190, 100, 2])
  assert.deepEqual(parts(item), { price: 40, quantity: 50 })
  assert.deepEqual(item.parties.map((row) => [row.name, row.amountChange]), [['Summit Packaging', 70], ['Acme Components', 20]])
  const supplier = (await run({ metric: 'purchase_spend', ...SEPTEMBER, party: 'Summit' })).result
  assert.deepEqual([supplier.supplier, supplier.amountNow, supplier.amountBefore, supplier.changePercent], ['Summit Packaging', 70, 0, null])
  assert.match(supplier.nothingBefore, /nothing to compare with/)
  // Amounts are never added across currencies; an order without one is left out and said.
  const all = (await run({ metric: 'purchase_spend', ...SEPTEMBER })).result
  assert.deepEqual([all.currency, all.otherCurrencies, all.ordersWithoutAmountLeftOut], ['USD', [{ currency: 'EUR', amountNow: 300, amountBefore: 0 }], 1])
  assert.equal((await run({ metric: 'purchase_spend', ...SEPTEMBER, currency: 'EUR' })).result.amountNow, 300)
})

test('sales: from customer invoices, by item and customer', async () => {
  const { run } = await workspace({ change: (data) => {
    data.customerInvoices = [
      invoice('CI-1', '2026-08-05', 'Harbor Supply Co', [{ sku: 'LDM-001', quantity: 10, price: 20 }]),
      invoice('CI-2', '2026-08-31', 'Harbor Supply Co', [{ sku: 'LDM-001', quantity: 99, price: 20 }]),
      invoice('CI-3', '2026-09-01', 'Harbor Supply Co', [{ sku: 'LDM-001', quantity: 6, price: 25 }]),
      invoice('CI-4', '2026-09-29', 'Redwood Retail', [{ sku: 'LDM-001', quantity: 6, price: 25 }, { sku: 'LDM-002', quantity: 1, price: 40 }]),
      invoice('CI-5', '2026-09-20', 'Redwood Retail', [{ sku: 'LDM-002', quantity: 9, price: 40 }], { status: 'draft' }),
    ]
  } })
  const { result } = await run({ metric: 'sales', ...SEPTEMBER })
  assert.deepEqual([result.amountNow, result.amountBefore, result.documents, result.documentsNow, result.documentsBefore], [340, 200, 'customer invoices', 2, 1])
  assert.deepEqual(parts(result), { price: 60, quantity: 40, only_now: 40 })
  assert.deepEqual(result.parties.map((row) => [row.name, row.amountChange]), [['Redwood Retail', 190], ['Harbor Supply Co', -50]])
  assert.match(result.basis, /Customer invoices/)
  const item = (await run({ metric: 'sales', ...SEPTEMBER, sku: 'LDM-001', party: 'redwood' })).result
  assert.deepEqual([item.sku, item.customer, item.amountNow, item.amountBefore], ['LDM-001', 'redwood', 150, 0])
  // A period given is compared as given.
  const given = (await run({ metric: 'sales', ...SEPTEMBER, compareFrom: '2026-08-01', compareTo: '2026-08-31' })).result
  assert.deepEqual([given.amountBefore, given.comparedAs], [2180, 'the period asked for'])
})

test('late deliveries come from one scorecard read over both periods, by supplier', async () => {
  const asked = []
  const { facts: read, context } = await workspace()
  const facts = Object.create(read, { supplierScorecard: { value: async (query) => {
    asked.push(query)
    const delivery = (originalPromisedDate, daysLate = 0) => ({ originalPromisedDate, onTime: !daysLate, daysLate })
    return { suppliers: [
      { supplierId: 'SUP-001', supplierName: 'Acme Components', withheldCount: 1, obligations: [delivery('2026-08-03'), delivery('2026-09-03', 5), delivery('2026-09-04', 3)] },
      { supplierId: 'SUP-002', supplierName: 'Summit Packaging', withheldCount: 0, obligations: [delivery('2026-08-04', 2), delivery('2026-09-05')] },
    ] }
  } } })
  const run = (args) => runAiReadTool('explain_change', args, { facts, context })
  const { result } = await run({ metric: 'late_deliveries', ...SEPTEMBER })
  assert.deepEqual(asked, [{ from: '2026-08-01', to: '2026-09-29' }])
  assert.deepEqual([result.lateNow, result.lateBefore, result.lateChange, result.deliveriesNow, result.averageDelayNowDays, result.onTimeNowPercent], [2, 1, 1, 3, 4, null])
  assert.deepEqual(result.suppliers.map((row) => [row.name, row.lateChange]), [['Acme Components', 2], ['Summit Packaging', -1]])
  assert.equal(result.deliveriesToOtherWarehousesLeftOut, 1)
  // Too far apart for one read of the scorecard: one read each.
  asked.length = 0
  await run({ metric: 'late_deliveries', ...SEPTEMBER, compareFrom: '2024-01-01', compareTo: '2024-01-31', party: 'Acme' })
  assert.deepEqual(asked, [{ from: '2024-01-01', to: '2024-01-31', supplierId: 'SUP-001' }, { from: '2026-09-01', to: '2026-09-29', supplierId: 'SUP-001' }])
  assert.equal((await run({ metric: 'late_deliveries', ...SEPTEMBER, sku: 'LDM-001' })).error, 'sku_not_supported')
})

test('only what the reader may see, and a clear error for what cannot be compared', async () => {
  const { run } = await workspace()
  assert.equal((await run({ metric: 'purchase_spend', from: '2026-09-30', to: '2026-09-01' })).error, 'invalid_period')
  assert.equal((await run({ metric: 'purchase_spend', from: '2020-01-05', to: '2026-09-01' })).error, 'period_too_long')
  assert.equal((await run({ metric: 'purchase_spend', ...SEPTEMBER, party: 'Nobody Ltd' })).error, 'supplier_not_found')
  assert.equal((await run({ metric: 'margin', ...SEPTEMBER })).error, 'invalid_arguments')
  // Without the amounts there is no spend to explain; without customer
  // invoices, no sales.
  const { context, facts } = await workspace({ change: (data) => { data.purchaseOrders = [order('PO-A', '2026-09-10', [line('LDM-001', 1, 10)])] } })
  context.actor.permissionCodes.delete('procurement.prices.read')
  context.actor.permissionCodes.delete('finance.customer_invoice.read')
  const hidden = await readAiSkillFacts(context, { openPurchaseRequests: true })
  assert.equal(typeof facts.committedPurchases, 'function')
  assert.equal(hidden.committedPurchases, undefined)
  for (const metric of ['purchase_spend', 'sales']) assert.equal((await runAiReadTool('explain_change', { metric, ...SEPTEMBER }, { facts: hidden, context })).error, 'not_allowed', metric)
  // Another tenant's reader gets none of this one's sales.
  const other = { ...context, tenantId: AI_SKILL_OTHER_TENANT, actor: { ...context.actor, permissionCodes: new Set(['finance.customer_invoice.read']) } }
  assert.equal((await runAiReadTool('explain_change', { metric: 'sales', ...SEPTEMBER }, { facts: hidden, context: other })).result.documentsNow, 0)
  assert.ok(!Object.keys(facts).includes('committedPurchases'), 'never read as a fact')
  assert.ok(aiReadToolsFor(facts, context).some((tool) => tool.name === 'explain_change'))
})

test('the answer names what the figure was read from', () => {
  const sources = (metric) => presentAssistantV2Answer({ calls: [{ tool: 'explain_change', status: 'ok' }], results: [{ metric }], language: 'en-US' }).basis.sources
  assert.deepEqual([sources('purchase_spend').length, sources('sales').length, sources('late_deliveries').length], [1, 1, 1])
  assert.equal(new Set([...sources('purchase_spend'), ...sources('sales'), ...sources('late_deliveries')]).size, 3)
})
