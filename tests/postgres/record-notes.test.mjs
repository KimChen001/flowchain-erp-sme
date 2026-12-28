import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createScmServer } from '../../server/bootstrap/scm-server.mjs'
import { createPrismaClient, disconnectPrismaClient } from '../../server/persistence/prisma-client.mjs'

// Notes on a record over a real database and the real routes: who may read,
// write and remove one, and that a note never crosses workspaces.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/record-notes.test.mjs

let prisma, server, base
test.before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  prisma = await createPrismaClient({ ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', NODE_ENV: 'test' })
  server = createScmServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
test.after(async () => {
  await new Promise((resolve) => server.close(resolve))
  await prisma?.$disconnect()
  await disconnectPrismaClient()
})

async function workspace(tag) {
  const tenantId = `notes-${tag}`, id = (name) => `${tag}-${name}`
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, currency: 'USD', timezone: 'America/New_York' } })
  await prisma.warehouse.create({ data: { id: id('wh'), tenantId, code: id('WH'), name: 'Main', status: 'active' } })
  for (const [name, role] of [['ann', 'manager'], ['bo', 'admin'], ['vi', 'viewer']]) await prisma.user.create({ data: { id: id(name), tenantId, role, email: `${id(name)}@notes.invalid`, name } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: id('bo') })
  await prisma.purchaseRequest.create({ data: { id: id('pr'), tenantId, number: id('PR'), status: 'draft' } })
  await prisma.rfq.create({ data: { id: id('rfq'), tenantId, number: id('RFQ'), title: 'Quotes', status: 'draft' } })
  await prisma.purchaseOrder.create({ data: { id: id('po'), tenantId, number: id('PO'), status: 'draft' } })
  await prisma.salesOrder.create({ data: { id: id('so'), tenantId, orderNumber: id('SO'), customerName: 'Shop', currency: 'USD' } })
  await prisma.supplier.create({ data: { id: id('sup'), tenantId, code: id('SUP'), name: 'Acme', status: 'active' } })
  await prisma.runtimeRecord.create({ data: { id: id('row'), tenantId, namespace: 'master-data.customers', recordKey: id('SHOP'), payload: { id: id('cust'), code: id('SHOP'), name: 'Shop', status: 'active' } } })
  const as = async (name) => {
    const call = async (method, path, body, token) => {
      const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
      return { status: response.status, body: await response.json() }
    }
    // The sign-in page knows one workspace: the one this server is set to.
    process.env.FLOWCHAIN_DEFAULT_TENANT_ID = tenantId
    const { token } = (await call('POST', '/api/auth/login', { email: `${id(name)}@notes.invalid` })).body
    assert.ok(token)
    return (method, path, body) => call(method, path, body, token)
  }
  return { tenantId, id, as }
}
const listOf = (type, id) => `/api/record-notes?${new URLSearchParams({ type, id })}`

test('a note is written once, read by colleagues, and removed by its author only', async () => {
  const w = await workspace('a')
  const ann = await w.as('ann'), bo = await w.as('bo'), vi = await w.as('vi')
  for (const [type, key] of [['purchase_request', 'pr'], ['rfq', 'rfq'], ['purchase_order', 'po'], ['sales_order', 'so'], ['supplier', 'sup'], ['customer', 'cust']]) {
    assert.deepEqual((await ann('GET', listOf(type, w.id(key)))).body, { notes: [], canWrite: true }, type)
    const id = randomUUID(), note = { type, recordId: w.id(key), id, body: '  Supplier promised Friday by phone.\nAsk again Monday.  ' }
    const added = await ann('POST', '/api/record-notes', note)
    assert.equal(added.status, 201, JSON.stringify(added.body))
    assert.deepEqual([added.body.body, added.body.author, added.body.mine], ['Supplier promised Friday by phone.\nAsk again Monday.', 'ann', true])
    // Sent twice, written once.
    assert.equal((await ann('POST', '/api/record-notes', note)).body.id, id)
    assert.deepEqual((await bo('GET', listOf(type, w.id(key)))).body.notes.map((row) => [row.id, row.mine]), [[id, false]])
    // A role that only reads sees it and cannot write one.
    const read = (await vi('GET', listOf(type, w.id(key)))).body
    assert.deepEqual([read.notes.length, read.canWrite], [1, false], type)
    assert.deepEqual((await vi('POST', '/api/record-notes', { ...note, id: randomUUID() })).body.code, 'PERMISSION_DENIED')
    assert.equal((await bo('DELETE', `/api/record-notes/${id}`)).body.code, 'RECORD_NOTE_NOT_YOURS')
    assert.deepEqual((await ann('DELETE', `/api/record-notes/${id}`)).body, { id, removed: true })
    assert.deepEqual((await bo('GET', listOf(type, w.id(key)))).body.notes, [])
    assert.equal((await ann('DELETE', `/api/record-notes/${id}`)).body.code, 'RECORD_NOTE_NOT_FOUND')
    // The row and both audit entries stay.
    assert.ok((await prisma.recordNote.findUnique({ where: { id } })).removedAt)
    assert.deepEqual((await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entityId: id }, orderBy: { action: 'asc' } })).map((row) => row.action), ['record_note_added', 'record_note_removed'])
  }
})

test('a note needs words, a record of this workspace, and a signed-in reader', async () => {
  const one = await workspace('b'), two = await workspace('c')
  const ann = await one.as('ann'), stranger = await two.as('ann')
  const note = { type: 'purchase_order', recordId: one.id('po'), id: randomUUID(), body: 'Ours' }
  assert.equal((await ann('POST', '/api/record-notes', note)).status, 201)
  const refused = async (call, ...args) => { const { status, body } = await call(...args); return [status, body.code] }
  assert.deepEqual(await refused(stranger, 'GET', listOf('purchase_order', one.id('po'))), [404, 'RECORD_NOTE_RECORD_NOT_FOUND'])
  for (const [type, key] of [['supplier', 'sup'], ['customer', 'cust']]) assert.deepEqual(await refused(stranger, 'GET', listOf(type, one.id(key))), [404, 'RECORD_NOTE_RECORD_NOT_FOUND'])
  assert.deepEqual(await refused(stranger, 'POST', '/api/record-notes', { ...note, id: randomUUID() }), [404, 'RECORD_NOTE_RECORD_NOT_FOUND'])
  assert.deepEqual(await refused(stranger, 'DELETE', `/api/record-notes/${note.id}`), [404, 'RECORD_NOTE_NOT_FOUND'])
  // An id already used elsewhere is refused, and says nothing of whose it is.
  assert.deepEqual(await refused(stranger, 'POST', '/api/record-notes', { ...note, recordId: two.id('po') }), [409, 'RECORD_NOTE_ID_INVALID'])
  assert.deepEqual(await refused(ann, 'GET', listOf('user', one.id('ann'))), [404, 'RECORD_NOTE_RECORD_NOT_FOUND'])
  assert.deepEqual(await refused(ann, 'POST', '/api/record-notes', { ...note, id: randomUUID(), body: ' \n ' }), [422, 'RECORD_NOTE_EMPTY'])
  assert.deepEqual(await refused(ann, 'POST', '/api/record-notes', { ...note, id: randomUUID(), body: 'x'.repeat(2001) }), [422, 'RECORD_NOTE_TOO_LONG'])
  assert.deepEqual(await refused(ann, 'POST', '/api/record-notes', { ...note, id: '1' }), [422, 'RECORD_NOTE_ID_INVALID'])
  assert.equal((await fetch(`${base}${listOf('purchase_order', one.id('po'))}`)).status, 401)
})
