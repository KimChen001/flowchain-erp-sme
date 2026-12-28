import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

let modulePromise

async function loadFilterModule() {
  if (modulePromise) return modulePromise
  modulePromise = (async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'po-workbench-filter-'))
    const outfile = path.join(dir, 'filters.mjs')
    await build({
      entryPoints: ['src/modules/purchasing/filters.ts'],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
    })
    const mod = await import(pathToFileURL(outfile).href)
    return { mod, cleanup: () => rm(dir, { recursive: true, force: true }) }
  })()
  return modulePromise
}

test.after(async () => {
  if (!modulePromise) return
  const loaded = await modulePromise
  await loaded.cleanup()
})

const orders = [
  {
    po: 'PO-1001',
    supplier: 'ABC Components',
    created: '2026-06-01',
    eta: '2026-06-15',
    owner: 'Buyer A',
    amount: 12000,
    items: 2,
    received: 0,
    status: '已发出',
    priority: '高',
    paid: false,
    source: 'forecast',
    sourceSku: 'A100',
    sourceName: 'Motor A100',
    lines: [
      {
        poLineId: 'PO-1001-L1',
        sku: 'A100',
        itemName: 'Motor A100',
        quantityOrdered: 10,
        quantityReceived: 0,
        quantityAccepted: 0,
        quantityRejected: 0,
        unit: 'pcs',
        unitPrice: 1200,
        currency: 'USD',
      },
    ],
  },
  {
    po: 'PO-1002',
    supplier: 'Delta Plastics',
    created: '2026-06-02',
    eta: '6月20日',
    owner: 'Buyer B',
    amount: 8000,
    items: 1,
    received: 1,
    status: '已完成',
    priority: '中',
    paid: true,
    source: 'manual',
    sourceSku: 'D200',
    sourceName: 'Delta Resin',
  },
]

async function filterWith(filters) {
  const { mod } = await loadFilterModule()
  return mod.filterPurchaseOrdersForWorkbench(orders, {
    ...mod.defaultPurchaseOrderWorkbenchFilters,
    ...filters,
  })
}

test('default filters return all orders', async () => {
  assert.equal((await filterWith({})).length, 2)
})

test('one search box finds an order by its number, supplier, item or buyer', async () => {
  const found = async (search) => (await filterWith({ search })).map((order) => order.po)
  assert.deepEqual(await found('1001'), ['PO-1001'])
  // Part of the supplier's name is enough.
  assert.deepEqual(await found('abc'), ['PO-1001'])
  assert.deepEqual(await found('resin'), ['PO-1002'])
  assert.deepEqual(await found('A100'), ['PO-1001'])
  assert.deepEqual(await found('buyer'), ['PO-1001', 'PO-1002'])
  // Every word counts, each wherever it is found.
  assert.deepEqual(await found('  delta 1002 '), ['PO-1002'])
  assert.deepEqual(await found('delta motor'), [])
})

test('filters by supplier', async () => {
  assert.deepEqual((await filterWith({ supplier: 'delta' })).map((order) => order.po), ['PO-1002'])
})

test('filters by status', async () => {
  assert.deepEqual((await filterWith({ status: '已完成' })).map((order) => order.po), ['PO-1002'])
})

test('filters by source', async () => {
  assert.deepEqual((await filterWith({ source: 'forecast' })).map((order) => order.po), ['PO-1001'])
})

test('filters by owner', async () => {
  assert.deepEqual((await filterWith({ owner: 'buyer b' })).map((order) => order.po), ['PO-1002'])
})

test('filters by ETA date range', async () => {
  assert.deepEqual((await filterWith({ etaFrom: '2026-06-16', etaTo: '2026-06-25' })).map((order) => order.po), ['PO-1002'])
})

test('invalid date does not crash', async () => {
  assert.equal((await filterWith({ etaFrom: 'not-a-date' })).length, 2)
})

test('filters by source SKU, source name, and line item fields', async () => {
  assert.deepEqual((await filterWith({ skuOrItem: 'A100' })).map((order) => order.po), ['PO-1001'])
  assert.deepEqual((await filterWith({ skuOrItem: 'resin' })).map((order) => order.po), ['PO-1002'])
})

test('empty fields do not filter', async () => {
  assert.equal((await filterWith({
    search: '',
    supplier: '',
    skuOrItem: '',
    owner: '',
    etaFrom: '',
    etaTo: '',
  })).length, 2)
})

// The Status filter offers status codes; orders stored with the legacy
// Chinese value still match their code, and the code matches the code.
test('filters by status code, matching legacy Chinese statuses', async () => {
  assert.deepEqual((await filterWith({ status: 'issued' })).map((order) => order.po), ['PO-1001'])
  assert.deepEqual((await filterWith({ status: 'fully_received' })).map((order) => order.po), ['PO-1002'])
  const { mod } = await loadFilterModule()
  const coded = [{ ...orders[0], status: 'issued' }, { ...orders[1], status: 'pending_approval' }]
  const byCode = (status) => mod.filterPurchaseOrdersForWorkbench(coded, { ...mod.defaultPurchaseOrderWorkbenchFilters, status }).map((order) => order.po)
  assert.deepEqual(byCode('issued'), ['PO-1001'])
  assert.deepEqual(byCode('已发出'), ['PO-1001'])
  assert.deepEqual(byCode('pending_approval'), ['PO-1002'])
  assert.equal(mod.purchaseOrderStatusFilterOptions[1], 'open')
})

// "open" is the report definition (committed, still to receive): the orders
// the server's summary lists, not a stored status.
test('the open status lists the summary\'s open orders', async () => {
  const { mod } = await loadFilterModule()
  const filters = { ...mod.defaultPurchaseOrderWorkbenchFilters, status: 'open' }
  assert.deepEqual(mod.filterPurchaseOrdersForWorkbench(orders, filters, new Set(['PO-1002'])).map((order) => order.po), ['PO-1002'])
  assert.deepEqual(mod.filterPurchaseOrdersForWorkbench(orders, filters, new Set()).map((order) => order.po), [])
  // Before the summary is read, nothing is hidden.
  assert.equal(mod.filterPurchaseOrdersForWorkbench(orders, filters).length, 2)
})
