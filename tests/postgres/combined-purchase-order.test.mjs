import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'

// Combined purchase order (sourcing step 6), through the real HTTP server and
// the endpoints the purchase request list calls:
//   - POST /api/procurement/requests/combined-order-preview shows the order
//     two or more approved requests for one supplier make, or why not;
//   - POST /api/procurement/requests/combined-order makes it: one order per
//     delivery place, lines kept apart with their request, every request
//     converted and linked to the orders that carry its lines;
//   - cancelling the order gives every request on it back as approved.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/combined-purchase-order.test.mjs

const tenantA = 'tenant-combined-order-a'
const tenantB = 'tenant-combined-order-b'
const managerA = { id: 'combined-manager-a', email: 'manager-a@combined-order.invalid', name: 'Avery Manager', role: 'manager' }
const managerB = { id: 'combined-manager-b', email: 'manager-b@combined-order.invalid', name: 'Casey Other', role: 'manager' }
const warehouseA = 'combined-wh-a'
const warehouseB = 'combined-wh-b'
const acme = { id: 'combined-acme', code: 'SUP-C-ACME', name: 'Acme Supply' }
const bolt = { id: 'combined-bolt', code: 'SUP-C-BOLT', name: 'Bolt Parts' }
const wrap = { id: 'combined-item-wrap', sku: 'COMB-WRAP', name: 'Pallet wrap' }
const tape = { id: 'combined-item-tape', sku: 'COMB-TAPE', name: 'Carton tape' }
const glue = { id: 'combined-item-glue', sku: 'COMB-GLUE', name: 'Hot glue' }
const needBy = '2026-10-20'

let prisma
let server
let base
const tokens = {}

async function api(token, method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  let payload
  try { payload = text ? JSON.parse(text) : null } catch { payload = text }
  return { status: response.status, body: payload }
}
const describe = (result) => `${result.status} ${result.body?.code || ''} ${result.body?.message || ''}`.trim()

async function login(user, tenantId) {
  const previous = process.env.FLOWCHAIN_DEFAULT_TENANT_ID
  process.env.FLOWCHAIN_DEFAULT_TENANT_ID = tenantId
  try {
    const result = await api(null, 'POST', '/api/auth/login', { email: user.email, name: user.name, company: 'Combined Order' })
    assert.equal(result.status, 200, describe(result))
    return result.body.token
  } finally {
    process.env.FLOWCHAIN_DEFAULT_TENANT_ID = previous
  }
}

// One line, as the purchase request panel submits it; each item's preferred
// supplier, so no reason is asked.
const prLine = (item, supplierId, overrides = {}) => ({
  lineId: `line-${randomUUID()}`, sourceType: 'catalog_item', lineBasis: 'quantity',
  itemId: item.id, sku: item.sku, itemNameSnapshot: item.name, unitSnapshot: 'EA',
  supplierId, quantity: 10, estimatedUnitPrice: 2.5, estimatedAmount: 25,
  currency: 'USD', targetWarehouseId: warehouseA, needByDate: needBy, ...overrides,
})

// A request saved, submitted and approved; returns its id.
async function approvedRequest(lines, { approve = true } = {}) {
  const created = await api(tokens.managerA, 'POST', '/api/procurement/requests', { departmentId: 'operations', defaultCurrency: 'USD', defaultNeedByDate: needBy, lines })
  assert.equal(created.status, 201, describe(created))
  const id = created.body.id
  for (const [action, expectedVersion] of approve ? [['submit', 1], ['approve', 2]] : []) {
    const result = await api(tokens.managerA, 'POST', `/api/procurement/requests/${id}/${action}`, { expectedVersion })
    assert.equal(result.status, 200, `${action}: ${describe(result)}`)
  }
  return id
}
const requestRow = (id) => prisma.purchaseRequest.findFirst({ where: { tenantId: tenantA, id } })
const preview = (requestIds, token = tokens.managerA) => api(token, 'POST', '/api/procurement/requests/combined-order-preview', { requestIds })
const versionsOf = (body) => Object.fromEntries(body.requests.map((entry) => [entry.id, entry.version]))

test.before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run through scripts/run-postgres-test-files.mjs against its disposable server.')
  Object.assign(process.env, {
    FLOWCHAIN_DEFAULT_TENANT_ID: tenantA,
    FLOWCHAIN_LOCAL_SESSION_SECRET: `combined-order-${randomUUID()}`,
    FLOWCHAIN_ALLOW_LOCAL_ACTOR_BOOTSTRAP: 'false',
    FLOWCHAIN_COMMIT_SHA: 'combined-order',
    FLOWCHAIN_BRANCH: 'test/combined-order',
  })
  prisma = await createPrismaClient(process.env)
  await prisma.tenant.create({ data: { id: tenantA, name: 'Combined Order A', timezone: 'America/New_York' } })
  await prisma.tenant.create({ data: { id: tenantB, name: 'Combined Order B' } })
  await prisma.user.create({ data: { ...managerA, tenantId: tenantA } })
  await prisma.user.create({ data: { ...managerB, tenantId: tenantB } })
  await backfillTenantAuthorization(prisma, tenantA, { actorId: managerA.id })
  await backfillTenantAuthorization(prisma, tenantB, { actorId: managerB.id })
  for (const [id, code] of [[warehouseA, 'COMB-A'], [warehouseB, 'COMB-B']]) {
    await prisma.warehouse.create({ data: { id, tenantId: tenantA, code, name: `Combined ${code}`, status: 'active' } })
    await prisma.userWarehouseScope.create({ data: { id: randomUUID(), tenantId: tenantA, userId: managerA.id, warehouseId: id, accessLevel: 'operate' } })
  }
  for (const supplier of [acme, bolt]) await prisma.supplier.create({ data: { ...supplier, tenantId: tenantA, status: 'active' } })
  for (const item of [wrap, tape, glue]) await prisma.item.create({ data: { ...item, tenantId: tenantA, unit: 'EA', metadata: { defaultWarehouseId: warehouseA, purchasable: true } } })

  const { createScmServer } = await import('../../server/scm-api.mjs')
  server = createScmServer({ errorLogger: { error: () => {} } })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
  tokens.managerA = await login(managerA, tenantA)
  tokens.managerB = await login(managerB, tenantB)

  for (const [item, supplierId] of [[wrap, bolt.id], [tape, bolt.id], [glue, acme.id]]) {
    const link = await api(tokens.managerA, 'POST', `/api/master-data/items/${item.id}/suppliers`, { supplierId, preferred: true, currency: 'USD' })
    assert.ok([200, 201].includes(link.status), describe(link))
  }
})

test.after(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await prisma?.$disconnect()
})

test('the preview says why requests cannot be combined, and creating refuses the same and makes nothing', async () => {
  const wrapRequest = await approvedRequest([prLine(wrap, bolt.id)])
  const glueRequest = await approvedRequest([prLine(glue, acme.id)])
  const draft = await approvedRequest([prLine(tape, bolt.id)], { approve: false })
  const ordersBefore = await prisma.purchaseOrder.count({ where: { tenantId: tenantA } })

  const one = await preview([wrapRequest])
  assert.equal(one.status, 200, describe(one))
  assert.deepEqual(one.body.issues.map((issue) => issue.code), ['COMBINED_ORDER_REQUEST_COUNT'])

  const mixed = await preview([wrapRequest, glueRequest])
  assert.equal(mixed.status, 200, describe(mixed))
  assert.deepEqual(mixed.body.issues.map((issue) => issue.code), ['COMBINED_ORDER_MIXED_SUPPLIERS'])

  const notApproved = await preview([wrapRequest, draft])
  assert.deepEqual(notApproved.body.issues.map((issue) => [issue.code, issue.details[0].requestId]), [['INVALID_STATE_TRANSITION', draft]])

  const refused = await api(tokens.managerA, 'POST', '/api/procurement/requests/combined-order', { requestIds: [wrapRequest, glueRequest], expectedVersions: versionsOf(mixed.body) })
  assert.equal(refused.status, 422, describe(refused))
  assert.equal(refused.body.code, 'COMBINED_ORDER_MIXED_SUPPLIERS')
  assert.equal(await prisma.purchaseOrder.count({ where: { tenantId: tenantA } }), ordersBefore)
  assert.equal((await requestRow(wrapRequest)).status, 'approved')

  // Another workspace cannot see these requests.
  const other = await preview([wrapRequest, glueRequest], tokens.managerB)
  assert.equal(other.status, 200, describe(other))
  assert.equal(other.body.issues[0].code, 'ENTITY_NOT_FOUND')
})

test('two requests for one supplier become one order whose lines keep their request; a replay makes no second order', async () => {
  const first = await approvedRequest([prLine(wrap, bolt.id)])
  const second = await approvedRequest([prLine(tape, bolt.id, { quantity: 4, estimatedAmount: 10 })])
  const shown = await preview([second, first])
  assert.equal(shown.status, 200, describe(shown))
  assert.deepEqual(shown.body.issues, [])
  assert.equal(shown.body.orders.length, 1)
  assert.equal(shown.body.orders[0].supplierId, bolt.id)
  assert.equal(shown.body.orders[0].lineCount, 2)
  assert.deepEqual(shown.body.orders[0].lines.map((line) => line.purchaseRequestId), [first, second])

  const body = { requestIds: [first, second], expectedVersions: versionsOf(shown.body) }
  const made = await api(tokens.managerA, 'POST', '/api/procurement/requests/combined-order', body)
  assert.equal(made.status, 201, describe(made))
  assert.equal(made.body.createdPurchaseOrders.length, 1)
  const poId = made.body.createdPurchaseOrders[0].id
  const po = await prisma.purchaseOrder.findFirst({ where: { tenantId: tenantA, id: poId }, include: { lines: { orderBy: { sku: 'asc' } } } })
  assert.equal(po.supplierId, bolt.id)
  assert.equal(po.sourceRequestId, first)
  assert.equal(po.metadata.procurementPath, 'combined')
  assert.deepEqual(po.metadata.sourceRequestIds, [first, second])
  assert.deepEqual(po.lines.map((line) => [line.sku, line.metadata.sourcePurchaseRequestId]), [[tape.sku, second], [wrap.sku, first]])
  assert.equal(String(po.amount), '35')
  // The orders list the purchase order page reads names every request on
  // the order, and each line its own.
  const listed = await api(tokens.managerA, 'GET', '/api/procurement/orders')
  assert.equal(listed.status, 200, describe(listed))
  const read = listed.body.find((row) => (row.po || row.id) === poId)
  assert.deepEqual(read.sourceRequestIds, [first, second])
  assert.deepEqual(read.sourceRequestNumbers, [(await requestRow(first)).number, (await requestRow(second)).number])
  assert.deepEqual(read.lines.map((line) => [line.sku, line.sourcePurchaseRequestNumber]).sort(), [[tape.sku, (await requestRow(second)).number], [wrap.sku, (await requestRow(first)).number]])

  for (const id of [first, second]) {
    const row = await requestRow(id)
    assert.equal(row.status, 'converted')
    assert.equal(row.linkedPoId, poId)
    assert.deepEqual(row.metadata.linkedPurchaseOrderIds, [poId])
    assert.equal(await prisma.auditLog.count({ where: { tenantId: tenantA, entityId: id, action: 'purchase_request_combined_into_purchase_order' } }), 1)
  }

  const replay = await api(tokens.managerA, 'POST', '/api/procurement/requests/combined-order', body)
  assert.equal(replay.status, 201, describe(replay))
  assert.equal(replay.body.createdPurchaseOrders[0].id, poId)
  assert.equal(await prisma.purchaseOrder.count({ where: { tenantId: tenantA, sourceRequestId: first } }), 1)

  // Converted now: a second combine is refused.
  const again = await preview([first, second])
  assert.deepEqual(again.body.issues.map((issue) => issue.code), ['INVALID_STATE_TRANSITION', 'DOWNSTREAM_OBJECT_ALREADY_EXISTS', 'INVALID_STATE_TRANSITION', 'DOWNSTREAM_OBJECT_ALREADY_EXISTS'])
})

test('cancelling the combined order gives every request back as approved, and they can be combined again', async () => {
  const first = await approvedRequest([prLine(wrap, bolt.id)])
  const second = await approvedRequest([prLine(tape, bolt.id)])
  const shown = await preview([first, second])
  const made = await api(tokens.managerA, 'POST', '/api/procurement/requests/combined-order', { requestIds: [first, second], expectedVersions: versionsOf(shown.body) })
  assert.equal(made.status, 201, describe(made))
  const poId = made.body.createdPurchaseOrders[0].id

  const cancelled = await api(tokens.managerA, 'POST', `/api/procurement/orders/${poId}/cancel`, { expectedVersion: 0, reason: 'Supplier closed for the month' })
  assert.equal(cancelled.status, 200, describe(cancelled))
  for (const id of [first, second]) {
    const row = await requestRow(id)
    assert.equal(row.status, 'approved')
    assert.equal(row.metadata.timeline.at(-1).action, 'demand_restored')
    assert.equal(await prisma.auditLog.count({ where: { tenantId: tenantA, entityId: id, action: 'purchase_request_demand_restored' } }), 1)
  }
  const audit = await prisma.auditLog.findFirst({ where: { tenantId: tenantA, entityId: poId, action: 'purchase_order_cancel' } })
  assert.deepEqual([...audit.metadata.restoredPurchaseRequestIds].sort(), [first, second].sort())

  const again = await preview([first, second])
  assert.deepEqual(again.body.issues, [])
})

test('requests for two delivery places make one order each, and cancelling one gives back only its requests', async () => {
  const atA = await approvedRequest([prLine(wrap, bolt.id)])
  const atB = await approvedRequest([prLine(tape, bolt.id, { targetWarehouseId: warehouseB })])
  const shown = await preview([atA, atB])
  assert.deepEqual(shown.body.issues, [])
  assert.deepEqual(shown.body.orders.map((order) => order.warehouseId).sort(), [warehouseA, warehouseB])
  const made = await api(tokens.managerA, 'POST', '/api/procurement/requests/combined-order', { requestIds: [atA, atB], expectedVersions: versionsOf(shown.body) })
  assert.equal(made.status, 201, describe(made))
  assert.equal(made.body.createdPurchaseOrders.length, 2)
  const orders = await prisma.purchaseOrder.findMany({ where: { tenantId: tenantA, id: { in: made.body.createdPurchaseOrders.map((po) => po.id) } } })
  const orderAt = (warehouseId) => orders.find((po) => po.metadata.targetWarehouseId === warehouseId)
  // Each order names only the request whose lines it carries.
  assert.equal(orderAt(warehouseA).sourceRequestId, atA)
  assert.deepEqual(orderAt(warehouseA).metadata.sourceRequestIds, [atA])
  assert.equal(orderAt(warehouseB).sourceRequestId, atB)
  assert.deepEqual((await requestRow(atB)).metadata.linkedPurchaseOrderIds, [orderAt(warehouseB).id])

  const cancelled = await api(tokens.managerA, 'POST', `/api/procurement/orders/${orderAt(warehouseB).id}/cancel`, { expectedVersion: 0, reason: 'Second site not ready' })
  assert.equal(cancelled.status, 200, describe(cancelled))
  assert.equal((await requestRow(atB)).status, 'approved')
  assert.equal((await requestRow(atA)).status, 'converted')
})

test('a stale version is refused and nothing is made', async () => {
  const first = await approvedRequest([prLine(wrap, bolt.id)])
  const second = await approvedRequest([prLine(tape, bolt.id)])
  const shown = await preview([first, second])
  const stale = { ...versionsOf(shown.body), [second]: versionsOf(shown.body)[second] - 1 }
  const refused = await api(tokens.managerA, 'POST', '/api/procurement/requests/combined-order', { requestIds: [first, second], expectedVersions: stale })
  assert.equal(refused.status, 409, describe(refused))
  assert.equal((await requestRow(first)).status, 'approved')
  assert.equal(await prisma.purchaseOrder.count({ where: { tenantId: tenantA, sourceRequestId: first } }), 0)
})
