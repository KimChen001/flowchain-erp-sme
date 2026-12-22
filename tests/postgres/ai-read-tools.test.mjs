import test from 'node:test'
import assert from 'node:assert/strict'

// The model-first read tools (docs/ai-model-first-design.md §4) on the seeded
// walkthrough in a real database: every tool answers for an administrator,
// the service tools read their services, and each role gets only what it may
// read. Nothing is written.

const tenantId = 'tenant-ai-read-tools'
process.env.FLOWCHAIN_DEFAULT_TENANT_ID = tenantId
const { createPrismaClient } = await import('../../server/persistence/prisma-client.mjs')
const { backfillTenantAuthorization } = await import('../../server/auth/authorization-backfill.mjs')
const { createDatabaseRepositoryRegistry } = await import('../../server/repositories/adapter-registry.mjs')
const { loadAiSkillContext } = await import('../../server/domain/ai-skill-context.mjs')
const { readAiSkillFacts } = await import('../../server/domain/ai-skill-readers.mjs')
const { aiReadToolsFor, aiReadToolRefs, runAiReadTool } = await import('../../server/domain/ai-read-tool-runner.mjs')
const { AI_READ_TOOLS } = await import('../../server/domain/ai-read-tools.mjs')
// The read tools; the assistant's own tools (ai-assistant-v2-data-tools.mjs)
// need their arguments and the open requests, and have their own tests.
const READ_TOOL_NAMES = new Set(AI_READ_TOOLS.map((tool) => tool.name))
const { seedLocalDemo } = await import('../fixtures/workspace/master-data.mjs')
const { seedLocalScenario } = await import('../fixtures/workspace/scenario.mjs')
const { createKnowledgeService } = await import('../../server/domain/ai-knowledge-service.mjs')
const { parseKnowledgeFile } = await import('../../server/domain/ai-knowledge-file-parser.mjs')
const { readFileSync } = await import('node:fs')

const AS_OF = '2026-09-29'
const NOW = new Date(`${AS_OF}T16:00:00Z`)
const env = { ...process.env, FLOWCHAIN_DEFAULT_TENANT_ID: tenantId, FLOWCHAIN_ENABLE_CONTRACTS: 'true' }
// Each user's stored role (the legacy role the authorization backfill maps).
const users = { admin: 'admin', viewer: 'viewer', finance: 'finance-specialist' }
const counted = ['purchaseOrder', 'purchaseOrderLine', 'purchaseRequest', 'rfq', 'receivingDocument', 'supplierInvoice', 'inventoryBalance', 'item', 'supplier', 'salesOrder', 'contract', 'actionDraft']

// The arguments each tool is asked with: the walkthrough's records.
const ARGS = {
  get_purchase_order: { order: 'PO-020' },
  stock_projection: { sku: 'TST-001', weeks: 4 },
  late_order_impact: { orders: ['PO-020'] },
  calculate: { operation: 'days_between', dates: ['2026-09-29', '2026-10-13'] },
  search_records: { query: 'Acme' },
  price_history: { sku: 'TST-001' },
  search_documents: { query: 'escalation of a late supplier' },
}
// The assistant evaluation's three fictional documents (tests/ai-eval/knowledge).
const DOCUMENTS = ['product-guide.md', 'purchasing-policy.md', 'invoice-policy.md']
const cents = (value) => Math.round(value * 100)
const adds = (rows, rest) => cents(rows.reduce((sum, row) => sum + row.amountChange, 0) + (rest?.amountChange || 0))

test('the read tools answer from the seeded workspace, each role reading only what it may', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(env)
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: 'AI Read Tools', countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York', defaultLanguage: 'en-US' } })
    await prisma.user.createMany({ data: Object.entries(users).map(([key, role]) => ({ id: `${tenantId}-${key}`, tenantId, email: `read-tools-${key}@example.com`, name: `Read Tools ${key}`, role })) })
    await backfillTenantAuthorization(prisma, tenantId, { actorId: `${tenantId}-admin` })
    await seedLocalDemo(prisma, env)
    await seedLocalScenario(prisma, env, { asOf: AS_OF })
    const knowledge = createKnowledgeService(prisma, { env })
    const knowledgeAdmin = { tenantId, userId: `${tenantId}-admin`, permissionCodes: new Set(['settings.workspace.manage']) }
    for (const file of DOCUMENTS) {
      const extracted = await parseKnowledgeFile({ fileName: file, contentBase64: readFileSync(new URL(`../ai-eval/knowledge/documents/${file}`, import.meta.url)).toString('base64') })
      await knowledge.add(knowledgeAdmin, { title: extracted.title, content: extracted.content })
    }
    const repositories = createDatabaseRepositoryRegistry({ env, prisma })
    const contextFor = async (key) => {
      const ctx = { repositories, identity: { authenticated: true, tenantId, userId: `${tenantId}-${key}`, role: users[key], source: 'local_session' }, dataMode: 'user', env, db: {}, aiSkillPrisma: prisma, aiSkillNow: NOW }
      const context = await loadAiSkillContext(ctx)
      return { context, facts: await readAiSkillFacts(context) }
    }
    const state = async () => Object.fromEntries(await Promise.all(counted.map(async (model) => [model, await prisma[model].count()])))
    const before = await state()

    // The administrator: every tool, every one answers.
    const admin = await contextFor('admin')
    const offered = aiReadToolsFor(admin.facts, admin.context).map((tool) => tool.name).filter((name) => READ_TOOL_NAMES.has(name))
    for (const name of ['search_records', 'reorder_list', 'list_receivables', 'list_contracts', 'price_history', 'stock_projection', 'supplier_risks', 'search_documents']) assert.ok(offered.includes(name), `${name} is offered`)
    const results = {}
    for (const name of offered) {
      const output = await runAiReadTool(name, ARGS[name] || {}, admin)
      assert.equal(output.ok, true, `${name}: ${output.error || ''} ${JSON.stringify(output.details || '')}`)
      results[name] = output.result
    }
    assert.equal(results.get_purchase_order.order.orderNumber.endsWith('PO-020'), true)
    // "PO-20", as typed, is the walkthrough's zero-padded PO-020.
    assert.equal((await runAiReadTool('get_purchase_order', { order: 'PO-20' }, admin)).result?.order.orderNumber.endsWith('PO-020'), true)
    assert.ok(results.search_records.rows.some((row) => row.type === 'supplier' && /Acme/.test(row.name)))
    assert.ok(results.list_contracts.rows.length >= 1, 'the walkthrough has contracts')
    // A contract's title, dates and terms (the walkthrough's record no value);
    // its terms are held by code and read from the workspace's terms.
    assert.equal(results.list_contracts.pricesHidden, false)
    assert.ok(results.list_contracts.rows.every((row) => row.title && row.startDate && 'totalValue' in row && row.ref.type === 'contract'))
    const termed = results.list_contracts.rows.filter((row) => row.paymentTerms)
    assert.ok(termed.length >= 1 && termed.every((row) => row.paymentTerms.name === 'Net 30' && row.paymentTerms.days === 30), JSON.stringify(termed.map((row) => row.paymentTerms)))
    // The Supplier risks page's issues, counted per supplier: PO-020 is late.
    assert.equal(results.supplier_risks.suppliers.reduce((sum, row) => sum + row.issues, 0), results.supplier_risks.total)
    const precision = await runAiReadTool('supplier_risks', { supplier: 'Precision Fastener Works', type: 'po_overdue' }, admin)
    assert.ok(precision.result.rows.some((row) => /PO-020$/.test(row.record) && row.ref.type === 'purchase_order'), JSON.stringify(precision))
    assert.ok(results.price_history.latest?.unitPrice, 'an administrator sees the latest price')
    assert.ok(results.reorder_list.rows.every((row) => row.sku && row.ref.type === 'item'))
    assert.ok(results.reorder_list.summary, 'the reorder list summary is read')
    assert.ok((await runAiReadTool('list_contracts', { state: 'notice_due' }, admin)).result.rows.every((row) => row.state === 'notice_due'))
    assert.equal(results.stock_projection.weeks.length, 4)
    assert.deepEqual(results.calculate, { result: 14, unit: 'days' })
    // The purchasing policy's escalation section, found in English; a Chinese
    // search over English documents is sent back to search in English.
    assert.ok(results.search_documents.documents >= DOCUMENTS.length, 'the walkthrough has its own documents too')
    assert.deepEqual(results.search_documents.documentLanguages, ['en-US'])
    assert.ok(results.search_documents.passages.some((row) => /purchasing/i.test(row.document) && /escalation/i.test(row.section) && row.ref.type === 'document'), JSON.stringify(results.search_documents.passages.map((row) => [row.document, row.section])))
    const chinese = await runAiReadTool('search_documents', { query: '紧急采购怎么规定' }, admin)
    assert.equal(chinese.error, 'query_language')
    assert.match(chinese.details[0], /en-US/)
    // PO-020 buys TST-004, which no open sales order needs.
    assert.ok(results.late_order_impact.skus.every((row) => row.sku !== 'TST-001'))
    assert.ok(aiReadToolRefs(results.list_purchase_orders).length > 0)
    // Tier 1 suppliers' overdue orders, counted by the tool: the eval's
    // tier_overdue_po:1, which the model otherwise counts by picking rows.
    const tierOneNames = (await runAiReadTool('list_suppliers', { tier: 1, limit: 50 }, admin)).result.rows.map((row) => row.name)
    assert.ok(tierOneNames.length > 0, 'the walkthrough has Tier 1 suppliers')
    const allOverdue = (await runAiReadTool('list_purchase_orders', { status: 'overdue', limit: 50 }, admin)).result.rows
    const tierOne = (await runAiReadTool('list_purchase_orders', { status: 'overdue', tier: 1, limit: 50 }, admin)).result
    const expected = allOverdue.filter((row) => tierOneNames.includes(row.supplier)).map((row) => row.orderNumber)
    assert.ok(expected.length > 0 && expected.length < allOverdue.length, `${expected.length} of ${allOverdue.length} overdue orders are Tier 1`)
    assert.equal(tierOne.total, expected.length)
    assert.deepEqual(tierOne.rows.map((row) => row.orderNumber), expected)
    assert.equal(tierOne.bySupplier.reduce((sum, row) => sum + row.orders, 0), expected.length)
    assert.ok(tierOne.bySupplier.every((row) => tierOneNames.includes(row.supplier)))

    // explain_change: spend is the procurement report's committed spend for the
    // same days, and the parts add up to the change.
    const days = { from: '2026-09-01', to: '2026-09-29' }
    const earlier = { from: '2026-08-01', to: '2026-08-29' }
    const change = (args, who = admin) => runAiReadTool('explain_change', args, who)
    const spend = (await change({ metric: 'purchase_spend', ...days })).result
    for (const [range, amount] of [[days, spend.amountNow], [earlier, spend.amountBefore]]) {
      const report = admin.facts.procurementReport({ from: range.from, to: range.to, currency: spend.currency })
      assert.equal(cents(amount), cents(report.kpis.find((row) => row.id === 'purchase_order_amount')?.value ?? 0), JSON.stringify(range))
    }
    assert.ok(spend.amountNow > 0 && spend.parts.length > 0)
    assert.equal(adds(spend.parts), cents(spend.amountChange))
    assert.equal(adds(spend.items, spend.moreItems) + cents(spend.parts.find((row) => row.part === 'not_on_lines')?.amountChange || 0), cents(spend.amountChange))
    // Late deliveries, from the real scorecard: each supplier's share of the change.
    const late = await change({ metric: 'late_deliveries', ...days })
    assert.equal(late.ok, true, JSON.stringify(late))
    assert.equal(late.result.suppliers.reduce((sum, row) => sum + row.lateNow, 0), late.result.lateNow)
    // A viewer sees no amounts, so no spend is explained.
    assert.equal((await change({ metric: 'purchase_spend', ...days }, await contextFor('viewer'))).error, 'not_allowed')

    // A viewer reads the same records without prices or amounts.
    const viewer = await contextFor('viewer')
    const viewerPrices = await runAiReadTool('price_history', ARGS.price_history, viewer)
    assert.equal(viewerPrices.ok, true)
    assert.equal(viewerPrices.result.pricesHidden, true)
    assert.equal(viewerPrices.result.latest?.unitPrice ?? null, null)
    const viewerOrders = await runAiReadTool('list_purchase_orders', { status: 'all' }, viewer)
    assert.ok(viewerOrders.result.rows.every((row) => row.amount === null))
    const viewerContracts = await runAiReadTool('list_contracts', {}, viewer)
    assert.equal(viewerContracts.result.pricesHidden, true)
    assert.ok(viewerContracts.result.rows.every((row) => row.totalValue === null))

    // Finance reads invoices and receivables, not purchase orders or stock.
    const finance = await contextFor('finance')
    const financeTools = aiReadToolsFor(finance.facts, finance.context).map((tool) => tool.name).filter((name) => READ_TOOL_NAMES.has(name))
    for (const name of ['list_purchase_orders', 'price_history', 'reorder_list', 'stock_projection', 'late_order_impact']) assert.ok(!financeTools.includes(name), `finance is not offered ${name}`)
    assert.ok(financeTools.includes('list_receivables'))
    const financeOutputs = []
    for (const name of financeTools) financeOutputs.push(await runAiReadTool(name, ARGS[name] || {}, finance))
    assert.ok(financeOutputs.every((output) => output.ok), JSON.stringify(financeOutputs.filter((output) => !output.ok)))
    assert.doesNotMatch(JSON.stringify(financeOutputs), /LOCAL-[A-Z]+-PO-\d+/, 'no purchase order number reaches finance')

    // No tool returns a contact's email address, and nothing was written.
    for (const output of [results, viewerPrices, viewerOrders, viewerContracts, financeOutputs]) assert.doesNotMatch(JSON.stringify(output), /@/)
    assert.deepEqual(await state(), before)

    // record_history (design audit L5-04) on the real audit log: a purchase
    // order's entries under both spellings, newest first, with who; the
    // values before and after for a reader with audit.read_sensitive only;
    // nothing for a reader who may not read purchase orders.
    const { AI_ASSISTANT_V2_HISTORY_TOOLS } = await import('../../server/domain/ai-assistant-v2-history-tools.mjs')
    const history = AI_ASSISTANT_V2_HISTORY_TOOLS.find((tool) => tool.name === 'record_history')
    const po20 = admin.facts.purchaseOrders.index.find((row) => String(row.orderNumber).endsWith('PO-020'))
    await prisma.auditLog.createMany({ data: [
      { id: `${tenantId}-history-1`, tenantId, source: 'test', module: 'procurement', action: 'create', entityType: 'purchase_order', entityId: po20.id, actorId: `${tenantId}-admin`, summary: 'Purchase order created', createdAt: new Date('2030-01-01T10:00:00Z'), metadata: {} },
      { id: `${tenantId}-history-2`, tenantId, source: 'test', module: 'procurement', action: 'update', entityType: 'PurchaseOrder', entityId: po20.id, actorId: `${tenantId}-admin`, summary: 'Promised date moved', createdAt: new Date('2030-01-02T10:00:00Z'), metadata: { before: { promisedDate: '2026-09-26' }, after: { promisedDate: '2026-10-02' } } },
    ] })
    const adminHistory = await history.run({ record: 'PO-020' }, admin)
    assert.equal(adminHistory.kind, 'purchase_order')
    assert.deepEqual(adminHistory.rows.slice(0, 2).map((row) => [row.at, row.summary, row.by]), [['2030-01-02T10:00', 'Promised date moved', 'Read Tools admin'], ['2030-01-01T10:00', 'Purchase order created', 'Read Tools admin']])
    assert.deepEqual(adminHistory.rows[0].after, { promisedDate: '2026-10-02' })
    assert.equal(history.available(viewer.facts, viewer.context), true)
    const viewerHistory = await history.run({ record: 'PO-020' }, viewer)
    assert.equal(viewerHistory.rows[0].summary, 'Promised date moved')
    assert.equal('after' in viewerHistory.rows[0], false, 'a viewer has no audit.read_sensitive')
    assert.deepEqual(await history.run({ record: 'PO-020' }, finance), { error: 'not_found' })
  } finally {
    await prisma.$disconnect()
  }
})

// explain_change has the database add up the sales; sales_summary adds up the
// invoices themselves. Both must give the same totals, by the same rules, and
// neither may count another workspace's invoices.
const salesTenant = 'tenant-explain-change'
const otherSalesTenant = 'tenant-explain-change-other'
const INVOICES = [
  // August: 10 at 20 for Harbor, and 3 at 7.3333 for Redwood.
  { n: 1, day: '2026-08-01', customer: 'Harbor Supply Co', lines: [['CHG-1', 10, '20'], ['CHG-2', 3, '7.3333']] },
  { n: 2, day: '2026-08-29', customer: 'Redwood Retail', lines: [['CHG-1', 4, '20']] },
  { n: 3, day: '2026-08-30', customer: 'Redwood Retail', lines: [['CHG-1', 50, '20']] },
  // September, one with an amount no line holds, and what does not count.
  { n: 4, day: '2026-09-01', customer: 'Harbor Supply Co', lines: [['CHG-1', 12, '21.5']], extra: 15 },
  { n: 5, day: '2026-09-29', customer: 'harbor supply co', lines: [['CHG-3', 2, '40']] },
  { n: 6, day: '2026-09-10', customer: 'Harbor Supply Co', lines: [['CHG-1', 9, '20']], status: 'draft' },
  { n: 7, day: '2026-09-11', customer: 'Harbor Supply Co', lines: [['CHG-1', 9, '20']], status: 'cancelled' },
  { n: 8, day: '2026-09-12', customer: 'Harbor Supply Co', lines: [['CHG-1', 1, '30']], currency: 'EUR' },
]

async function seedInvoices(prisma, tenant, rows) {
  const id = (name) => `${tenant}-${name}`
  const skus = ['CHG-1', 'CHG-2', 'CHG-3']
  await prisma.item.createMany({ data: skus.map((sku) => ({ id: id(sku), tenantId: tenant, sku, name: `Item ${sku}`, unit: 'pcs' })) })
  await prisma.salesOrder.create({ data: { id: id('SO'), tenantId: tenant, orderNumber: id('SO'), customerName: 'Harbor Supply Co', currency: 'USD', workflowStatus: 'closed', lines: { create: skus.map((sku) => ({ id: id(`SOL-${sku}`), itemId: id(sku), sku, itemName: `Item ${sku}`, orderedQuantity: '100', unit: 'pcs' })) } } })
  await prisma.shipmentDocument.create({ data: { id: id('SHIP'), tenantId: tenant, shipmentNumber: id('SHIP'), salesOrderId: id('SO'), lines: { create: skus.map((sku) => ({ id: id(`SHIPL-${sku}`), salesOrderLineId: id(`SOL-${sku}`), itemId: id(sku), sku, requestedQuantity: '100', unit: 'pcs' })) } } })
  for (const row of rows) {
    const lines = row.lines.map(([sku, quantity, unitPrice], index) => ({ id: id(`INVL-${row.n}-${index}`), lineNumber: index + 1, shipmentLineId: id(`SHIPL-${sku}`), salesOrderLineId: id(`SOL-${sku}`), itemId: id(sku), sku, itemName: `Item ${sku}`, quantity: String(quantity), unit: 'pcs', unitPrice, lineAmount: (quantity * Number(unitPrice)).toFixed(4), totalAmount: (quantity * Number(unitPrice)).toFixed(4) }))
    const subtotalAmount = (lines.reduce((sum, line) => sum + Number(line.lineAmount), 0) + (row.extra || 0)).toFixed(4)
    const invoiceDate = new Date(`${row.day}T00:00:00Z`)
    await prisma.customerInvoice.create({ data: { id: id(`INV-${row.n}`), tenantId: tenant, invoiceNumber: id(`INV-${row.n}`), salesOrderId: id('SO'), shipmentId: id('SHIP'), customerNameSnapshot: row.customer, invoiceDate, dueDate: invoiceDate, subtotalAmount, totalAmount: subtotalAmount, currency: row.currency || 'USD', status: row.status || 'approved', lines: { create: lines } } })
  }
}

test('explain_change adds up sales in the database as sales_summary adds up the invoices', async () => {
  const prisma = await createPrismaClient(env)
  try {
    for (const tenant of [salesTenant, otherSalesTenant]) {
      await prisma.tenant.create({ data: { id: tenant, name: tenant, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York', defaultLanguage: 'en-US' } })
      await prisma.user.create({ data: { id: `${tenant}-admin`, tenantId: tenant, email: `${tenant}@example.com`, name: 'Admin', role: 'admin' } })
      await backfillTenantAuthorization(prisma, tenant, { actorId: `${tenant}-admin` })
    }
    await seedInvoices(prisma, salesTenant, INVOICES)
    await seedInvoices(prisma, otherSalesTenant, [{ n: 1, day: '2026-09-05', customer: 'Harbor Supply Co', lines: [['CHG-1', 77, '99']] }])
    const ctx = { repositories: createDatabaseRepositoryRegistry({ env, prisma }), identity: { authenticated: true, tenantId: salesTenant, userId: `${salesTenant}-admin`, role: 'admin', source: 'local_session' }, dataMode: 'user', env, db: {}, aiSkillPrisma: prisma, aiSkillNow: NOW }
    const context = await loadAiSkillContext(ctx)
    const reader = { context, facts: await readAiSkillFacts(context) }
    const run = async (name, args) => {
      const output = await runAiReadTool(name, args, reader)
      assert.equal(output.ok, true, `${name} ${JSON.stringify(args)}: ${JSON.stringify(output)}`)
      return output.result
    }
    const september = { from: '2026-09-01', to: '2026-09-30' }
    for (const filter of [{}, { party: 'HARBOR' }, { sku: 'chg-1' }, { sku: 'CHG-1', party: 'redwood' }, { currency: 'EUR' }]) {
      const result = await run('explain_change', { metric: 'sales', ...september, ...filter })
      for (const [range, amount, documents] of [[result.period, result.amountNow, result.documentsNow], [result.comparedWith, result.amountBefore, result.documentsBefore]]) {
        const summary = await run('sales_summary', { from: range.from, to: range.to, currency: result.currency, ...(filter.party ? { customer: filter.party } : {}), ...(filter.sku ? { sku: filter.sku } : {}) })
        assert.deepEqual([cents(amount), documents], [cents(summary.amount), summary.invoices], JSON.stringify({ filter, range }))
      }
      assert.equal(adds(result.parts), cents(result.amountChange), JSON.stringify(filter))
      assert.equal(adds(result.parties, result.moreParties), cents(result.amountChange), JSON.stringify(filter))
    }
    const whole = await run('explain_change', { metric: 'sales', ...september })
    assert.deepEqual([whole.currency, whole.amountNow, whole.amountBefore, whole.documentsNow, whole.documentsBefore], ['USD', 353, 301.9999, 2, 2])
    assert.deepEqual(Object.fromEntries(whole.parts.map((row) => [row.part, cents(row.amountChange)])), { price: 1800, quantity: -4000, only_now: 8000, only_before: -2200, not_on_lines: 1500 })
    assert.deepEqual(whole.otherCurrencies, [{ currency: 'EUR', amountNow: 30, amountBefore: 0 }])
  } finally {
    await prisma.$disconnect()
  }
})
