import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { handleReturnsRoute } from '../../server/routes/returns.routes.mjs'

// Returns as the pages ask for them (#236 step 7, design §4.2): the workspace
// numbers the request, the authorization and the execution, and the page reads
// how much of a line can still go back instead of working it out.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/return-server-numbers.test.mjs

const tenantId = 'tenant-return-numbers'
const admin = { id: 'rn-admin', role: 'admin' }
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', FLOWCHAIN_ENABLE_DB_RETURNS_QUARANTINE: 'true', NODE_ENV: 'test' }
const identity = { authenticated: true, tenantId, userId: admin.id, role: admin.role }

let keys = 0
async function call(prisma, method, path, body = {}) {
  let sent
  const handled = await handleReturnsRoute({
    url: new URL(`http://local${path}`), req: { method, headers: {} }, res: {}, env, identity,
    returnGovernancePrisma: prisma,
    readBody: async () => body,
    reportError: (error) => { throw error },
    send: (_res, status, payload) => { sent = { status, body: payload } },
  })
  assert.equal(handled, true, path)
  return sent
}
const get = (prisma, path) => call(prisma, 'GET', path)
async function command(prisma, path, body, status) {
  const sent = await call(prisma, 'POST', path, { idempotencyKey: `return-numbers-${keys += 1}`, ...body })
  assert.equal(sent.status, status, `${path} ${JSON.stringify(sent.body)}`)
  return sent.body
}

async function seed(prisma) {
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
  await prisma.warehouse.create({ data: { id: 'RN-WH', tenantId, code: 'MAIN', name: 'Main' } })
  await prisma.user.create({ data: { ...admin, tenantId, email: `${admin.id}@return-numbers.invalid`, name: admin.id } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: admin.id })
  await prisma.item.create({ data: { id: 'RN-ITEM', tenantId, sku: 'RN-1', name: 'Bearing', unit: 'EA' } })
  const place = { tenantId, itemId: 'RN-ITEM', sku: 'RN-1', itemName: 'Bearing', warehouseId: 'RN-WH', warehouseKey: 'RN-WH', location: 'A-01', locationKey: 'a-01', unit: 'EA' }
  await prisma.inventoryBalance.create({ data: { ...place, id: 'RN-BAL', onHandQuantity: '20', reservedQuantity: '0', availableQuantity: '20', status: 'available' } })
  await prisma.purchaseOrder.create({ data: { id: 'RN-PO', tenantId, status: 'issued', supplierId: 'RN-SUP', supplierName: 'Harbor Supply', currency: 'USD', lines: { create: { id: 'RN-PO-L', itemId: 'RN-ITEM', sku: 'RN-1', itemName: 'Bearing', orderedQuantity: '10', receivedQuantity: '10', unit: 'EA' } } } })
  await prisma.receivingDocument.create({ data: {
    id: 'RN-GRN', tenantId, documentNumber: 'GRN-1', poId: 'RN-PO', supplierId: 'RN-SUP', supplierName: 'Harbor Supply', workflowStatus: 'approved', postingStatus: 'posted', postedAt: new Date('2026-01-05T15:00:00Z'), postedById: admin.id, warehouseId: 'RN-WH', currency: 'USD',
    lines: { create: { id: 'RN-GRN-L', purchaseOrderLineId: 'RN-PO-L', itemId: 'RN-ITEM', sku: 'RN-1', itemName: 'Bearing', acceptedQty: '10', rejectedQty: '0', unit: 'EA', warehouseId: 'RN-WH', location: 'A-01', locationKey: 'a-01' } },
  } })
  // A receipt of two lines, so one can go back before the other.
  const line = (id, quantity) => ({ id, itemId: 'RN-ITEM', sku: 'RN-1', itemName: 'Bearing', acceptedQty: quantity, rejectedQty: '0', unit: 'EA', warehouseId: 'RN-WH', location: 'A-01', locationKey: 'a-01' })
  await prisma.receivingDocument.create({ data: { id: 'RN-GRN2', tenantId, documentNumber: 'GRN-2', poId: 'RN-PO', supplierId: 'RN-SUP', supplierName: 'Harbor Supply', workflowStatus: 'approved', postingStatus: 'posted', postedAt: new Date('2026-01-05T15:00:00Z'), postedById: admin.id, warehouseId: 'RN-WH', currency: 'USD', lines: { create: [line('RN-GRN2-L1', '2'), line('RN-GRN2-L2', '3')] } } })
  // 200 newer receipts push RN-GRN out of the list the page opens with.
  const newer = Array.from({ length: 200 }, (_, index) => `RN-NEW-${String(index).padStart(3, '0')}`)
  await prisma.receivingDocument.createMany({ data: newer.map((id) => ({ id, tenantId, documentNumber: id, poId: 'RN-PO', supplierId: 'RN-SUP', supplierName: 'Harbor Supply', workflowStatus: 'approved', postingStatus: 'posted', postedAt: new Date('2026-02-05T15:00:00Z'), postedById: admin.id, warehouseId: 'RN-WH', currency: 'USD' })) })
  await prisma.receivingLine.createMany({ data: newer.map((id) => ({ id: `${id}-L`, receivingDocumentId: id, itemId: 'RN-ITEM', sku: 'RN-1', itemName: 'Bearing', acceptedQty: '1', rejectedQty: '0', unit: 'EA', warehouseId: 'RN-WH' })) })
  await prisma.salesOrder.create({ data: { id: 'RN-SO', tenantId, orderNumber: 'SO-1', customerId: 'RN-CUST', customerName: 'Bay Stores', workflowStatus: 'confirmed', fulfillmentStatus: 'fully_fulfilled', currency: 'USD', lines: { create: { id: 'RN-SO-L', itemId: 'RN-ITEM', sku: 'RN-1', itemName: 'Bearing', orderedQuantity: '8', fulfilledQuantity: '8', unit: 'EA' } } } })
  await prisma.inventoryReservation.create({ data: { id: 'RN-RES', tenantId, salesOrderId: 'RN-SO', salesOrderLineId: 'RN-SO-L', itemId: 'RN-ITEM', sku: 'RN-1', warehouseId: 'RN-WH', location: 'A-01', locationKey: 'a-01', reservedQuantity: '8', allocatedQuantity: '0', consumedQuantity: '8', releasedQuantity: '0', status: 'consumed', reservedById: admin.id } })
  await prisma.shipmentDocument.create({ data: {
    id: 'RN-SHIP', tenantId, shipmentNumber: 'SHP-1', salesOrderId: 'RN-SO', workflowStatus: 'ready', postingStatus: 'posted', postedAt: new Date('2026-01-06T15:00:00Z'), postedById: admin.id,
    lines: { create: { id: 'RN-SHIP-L', salesOrderLineId: 'RN-SO-L', itemId: 'RN-ITEM', sku: 'RN-1', requestedQuantity: '8', postedQuantity: '8', unit: 'EA', allocations: { create: { id: 'RN-ALLOC', tenantId, reservationId: 'RN-RES', warehouseId: 'RN-WH', location: 'A-01', locationKey: 'a-01', quantity: '8', status: 'consumed' } } } },
  } })
}

const requestOf = (type, source, line, quantity) => ({
  returnType: type,
  contextDocumentType: type === 'supplier_return' ? 'ReceivingDocument' : 'ShipmentDocument',
  contextDocumentId: source,
  reasonCode: 'damaged',
  lines: [{ sourceDocumentLineId: line, requestedQuantity: quantity }],
})

// Create, get ready and post, reading the versions in between as the page does.
async function carryOut(prisma, authorizationId, line) {
  const authorization = (await get(prisma, `/api/returns/authorizations/${authorizationId}/workbench`)).body.authorization
  const preview = await command(prisma, `/api/returns/authorizations/${authorizationId}/postings/preview`, { lines: [{ ...line, returnAuthorizationLineId: authorization.lines[0].id }] }, 200)
  assert.deepEqual(preview.preview.blockingIssues, [])
  const created = await command(prisma, `/api/returns/authorizations/${authorizationId}/postings`, { expectedAuthorizationVersion: authorization.version, lines: [{ ...line, returnAuthorizationLineId: authorization.lines[0].id }] }, 201)
  for (const step of ['ready', 'post']) {
    const now = (await get(prisma, `/api/returns/postings/${created.entityId}/workbench`)).body
    assert.equal(now.availableActions[step], true, step)
    await command(prisma, `/api/returns/postings/${created.entityId}/${step}`, { expectedPostingVersion: now.posting.version, expectedAuthorizationVersion: now.returnAuthorization.version, expectedRequestVersion: now.returnRequest.version }, 200)
  }
  return (await get(prisma, `/api/returns/postings/${created.entityId}/workbench`)).body
}

test('the workspace numbers returns, and the page reads what can still go back', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  const prisma = await createPrismaClient(env)
  try {
    await seed(prisma)

    // An old receipt is past the first 200, but its own link finds it.
    const latest = (await get(prisma, '/api/returns/entry-data')).body.sources
    assert.equal(latest.supplier_return.length, 200)
    assert.ok(!latest.supplier_return.some((row) => row.id === 'RN-GRN'))
    // Searching finds it too, by its own number, its order, its supplier with
    // a newer one's, or its item; the list is short and says there is more.
    const search = async (type, q) => (await get(prisma, `/api/returns/entry-data?${new URLSearchParams({ type, q })}`)).body
    const newest = await search('supplier_return', '')
    assert.deepEqual([newest.sources.length, newest.more, newest.sources[0].documentNumber, newest.sources[0].lines], [20, true, 'RN-NEW-000', undefined])
    assert.equal(newest.availableActions.createSupplierReturn, true)
    assert.deepEqual((await search('supplier_return', 'grn-1')).sources, [{ id: 'RN-GRN', documentNumber: 'GRN-1', orderNumber: 'RN-PO', partnerName: 'Harbor Supply', postedAt: '2026-01-05T15:00:00.000Z' }])
    assert.equal((await search('supplier_return', 'grn-1')).more, false)
    assert.equal((await search('supplier_return', 'bearing')).sources.length, 20)
    assert.deepEqual((await search('supplier_return', 'no such receipt')).sources, [])
    assert.deepEqual((await search('supplier_return', 'harbor GRN-2')).sources.map((row) => row.id), ['RN-GRN2'])
    for (const q of ['shp-1', 'SO-1', 'bay stores', 'RN-1', 'bearing']) assert.deepEqual((await search('customer_return', q)).sources.map((row) => row.id), ['RN-SHIP'], q)
    const fromReceipt = (await get(prisma, '/api/returns/entry-data?receipt=RN-GRN')).body.sources
    assert.deepEqual([fromReceipt.supplier_return.map((row) => row.id), fromReceipt.customer_return], [['RN-GRN'], []])
    assert.equal(fromReceipt.supplier_return[0].lines[0].returnableQuantity, '10.0000')
    const fromShipment = (await get(prisma, '/api/returns/entry-data?shipment=RN-SHIP')).body.sources
    assert.deepEqual([fromShipment.supplier_return, fromShipment.customer_return.map((row) => row.lines[0].returnableQuantity)], [[], ['8.0000']])

    // A supplier return with no number typed anywhere.
    const input = requestOf('supplier_return', 'RN-GRN', 'RN-GRN-L', '3')
    assert.equal((await command(prisma, '/api/returns/requests/preview', input, 200)).allowed, true)
    const { entityId: requestId } = await command(prisma, '/api/returns/requests', input, 201)
    let page = (await get(prisma, `/api/returns/requests/${requestId}/workbench`)).body
    assert.match(page.request.requestNumber, /^RR-\d{6}-0001$/)
    // Its own 3 stay available to it while it is a draft; others see 7.
    assert.equal(page.lines[0].returnableQuantity, '10.0000')
    assert.equal((await get(prisma, '/api/returns/entry-data?receipt=RN-GRN')).body.sources.supplier_return[0].lines[0].returnableQuantity, '7.0000')

    // Changing a draft keeps its number.
    const number = page.request.requestNumber
    const revised = await call(prisma, 'PATCH', `/api/returns/requests/${requestId}`, { ...requestOf('supplier_return', 'RN-GRN', 'RN-GRN-L', '4'), expectedVersion: page.request.version, idempotencyKey: 'return-numbers-revise' })
    assert.equal(revised.status, 200, JSON.stringify(revised.body))
    page = (await get(prisma, `/api/returns/requests/${requestId}/workbench`)).body
    assert.deepEqual([page.request.requestNumber, page.lines[0].requestedQuantity], [number, '4.0000'])

    await command(prisma, `/api/returns/requests/${requestId}/submit`, { expectedVersion: page.request.version }, 200)
    page = (await get(prisma, `/api/returns/requests/${requestId}/workbench`)).body
    assert.equal(page.lines[0].authorizableQuantity, '4.0000')
    const approve = { lines: [{ returnRequestLineId: page.lines[0].id, authorizedQuantity: '4', dispositionRoute: 'return_from_available' }] }
    assert.equal((await command(prisma, `/api/returns/requests/${requestId}/authorization-preview`, approve, 200)).allowed, true)
    const { entityId: authorizationId } = await command(prisma, `/api/returns/requests/${requestId}/authorize`, { ...approve, expectedRequestVersion: page.request.version }, 201)
    const sent = await carryOut(prisma, authorizationId, { quantity: '4', inventoryBalanceId: 'RN-BAL' })
    assert.match(sent.returnAuthorization.authorizationNumber, /^RA-\d{6}-0001$/)
    assert.match(sent.posting.postingNumber, /^RP-\d{6}-0001$/)
    assert.deepEqual([sent.posting.postingStatus, sent.returnRequest.workflowStatus, sent.reconciliation.status], ['posted', 'executed', 'matched'])
    assert.equal(String((await prisma.inventoryBalance.findUnique({ where: { id: 'RN-BAL' } })).onHandQuantity), '16')
    assert.equal((await get(prisma, '/api/returns/entry-data?receipt=RN-GRN')).body.sources.supplier_return[0].lines[0].returnableQuantity, '6.0000')

    // A number the caller brings is kept, and the next one skips it if taken.
    const month = number.slice(3, 9)
    const named = await command(prisma, '/api/returns/requests', { ...requestOf('supplier_return', 'RN-GRN', 'RN-GRN-L', '1'), requestNumber: `RR-${month}-0002` }, 201)
    assert.equal((await get(prisma, `/api/returns/requests/${named.entityId}/workbench`)).body.request.requestNumber, `RR-${month}-0002`)

    // A rejection is numbered too, and needs only its reason.
    const refused = await command(prisma, '/api/returns/requests', requestOf('supplier_return', 'RN-GRN', 'RN-GRN-L', '1'), 201)
    let refusedPage = (await get(prisma, `/api/returns/requests/${refused.entityId}/workbench`)).body
    assert.equal(refusedPage.request.requestNumber, `RR-${month}-0003`)
    await command(prisma, `/api/returns/requests/${refused.entityId}/submit`, { expectedVersion: refusedPage.request.version }, 200)
    refusedPage = (await get(prisma, `/api/returns/requests/${refused.entityId}/workbench`)).body
    assert.equal((await command(prisma, `/api/returns/requests/${refused.entityId}/reject-preview`, { reason: 'Used goods' }, 200)).allowed, true)
    await command(prisma, `/api/returns/requests/${refused.entityId}/reject`, { reason: 'Used goods', expectedRequestVersion: refusedPage.request.version }, 201)
    refusedPage = (await get(prisma, `/api/returns/requests/${refused.entityId}/workbench`)).body
    assert.deepEqual([refusedPage.request.workflowStatus, refusedPage.authorizations[0].authorizationNumber], ['rejected', `RA-${month}-0002`])

    // A customer return: received into quarantine, then part of it released.
    // The page is told what is still in quarantine each time.
    const customer = await command(prisma, '/api/returns/requests', requestOf('customer_return', 'RN-SHIP', 'RN-SHIP-L', '5'), 201)
    const customerPage = async () => (await get(prisma, `/api/returns/requests/${customer.entityId}/workbench`)).body
    await command(prisma, `/api/returns/requests/${customer.entityId}/submit`, { expectedVersion: (await customerPage()).request.version }, 200)
    const authorize = async (route, quantity) => {
      const current = await customerPage()
      const { entityId } = await command(prisma, `/api/returns/requests/${customer.entityId}/authorize`, { expectedRequestVersion: current.request.version, lines: [{ returnRequestLineId: current.lines[0].id, authorizedQuantity: quantity, dispositionRoute: route }] }, 201)
      return entityId
    }
    // Goods not received yet cannot be released from quarantine.
    const early = await customerPage()
    const tooEarly = await command(prisma, `/api/returns/requests/${customer.entityId}/authorization-preview`, { lines: [{ returnRequestLineId: early.lines[0].id, authorizedQuantity: '1', dispositionRoute: 'release_quarantine_to_available' }] }, 200)
    assert.ok(tooEarly.blockingIssues.some((issue) => issue.code === 'RETURN_RELEASE_EXCEEDS_RECEIVED_QUARANTINE'))
    await carryOut(prisma, await authorize('receive_to_quarantine', '5'), { quantity: '5', warehouseId: 'RN-WH', location: 'Q-01' })
    assert.equal((await customerPage()).lines[0].authorizableQuantity, '5.0000')
    const quarantine = await prisma.quarantineInventoryBalance.findFirst({ where: { tenantId } })
    await carryOut(prisma, await authorize('release_quarantine_to_available', '2'), { quantity: '2', quarantineBalanceId: quarantine.id, destinationInventoryBalanceId: 'RN-BAL' })
    assert.equal((await customerPage()).lines[0].authorizableQuantity, '3.0000')
    assert.equal(String((await prisma.inventoryBalance.findUnique({ where: { id: 'RN-BAL' } })).onHandQuantity), '18')

    // Two lines approved, one of them sent back in full: the return is partly
    // done, which is what its stock check expects, before and after the rest
    // is closed.
    const both = { ...requestOf('supplier_return', 'RN-GRN2', 'RN-GRN2-L1', '2') }
    both.lines.push({ sourceDocumentLineId: 'RN-GRN2-L2', requestedQuantity: '3' })
    const two = await command(prisma, '/api/returns/requests', both, 201)
    const twoPage = async () => (await get(prisma, `/api/returns/requests/${two.entityId}/workbench`)).body
    await command(prisma, `/api/returns/requests/${two.entityId}/submit`, { expectedVersion: (await twoPage()).request.version }, 200)
    const asked = await twoPage()
    const part = await command(prisma, `/api/returns/requests/${two.entityId}/authorize`, { expectedRequestVersion: asked.request.version, lines: asked.lines.map((row) => ({ returnRequestLineId: row.id, authorizedQuantity: row.requestedQuantity, dispositionRoute: 'return_from_available' })) }, 201)
    const approved = async () => (await get(prisma, `/api/returns/authorizations/${part.entityId}/workbench`)).body
    const first = await carryOut(prisma, part.entityId, { quantity: (await approved()).authorization.lines[0].remainingQuantity, inventoryBalanceId: 'RN-BAL' })
    const failed = (posting) => posting.reconciliation.lines.flatMap((row) => row.checks.filter((check) => check.status !== 'matched').map((check) => check.rule))
    assert.deepEqual([first.returnAuthorization.workflowStatus, first.returnRequest.workflowStatus, first.reconciliation.status, failed(first)], ['partially_executed', 'partially_executed', 'matched', []])
    const open = await approved()
    assert.deepEqual(open.authorization.lines.map((row) => Number(row.remainingQuantity) > 0), [false, true])
    assert.equal((await twoPage()).executableAuthorizationId, part.entityId)
    await command(prisma, `/api/returns/authorizations/${part.entityId}/close-remainder`, { reason: 'Kept the rest', expectedAuthorizationVersion: open.authorization.version, expectedRequestVersion: open.request.version }, 200)
    const closed = (await get(prisma, `/api/returns/postings/${first.posting.id}/workbench`)).body
    assert.deepEqual([closed.reconciliation.status, failed(closed)], ['matched', []])
    assert.equal((await twoPage()).executableAuthorizationId, null)
  } finally {
    await prisma.$disconnect()
  }
})
