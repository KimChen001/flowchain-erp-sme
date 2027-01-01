import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createScmServer } from '../../server/bootstrap/scm-server.mjs'
import { readOutbox } from '../../server/mail/outbox-mailer.mjs'
import { createPrismaClient, disconnectPrismaClient } from '../../server/persistence/prisma-client.mjs'

// A purchase order emailed to its supplier (docs/drafted-decisions-design.md
// §4.12), through the real server, database and local outbox: off until the
// workspace turns it on; the order issued by the same click; one email per
// version, also when two clicks race; nothing sent that the order would then
// refuse.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/purchase-order-email.test.mjs
const tenantId = 'order-email-a'

async function request(port, method, path, { headers = {}, body } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: response.status, payload: await response.json() }
}

test('an order is emailed once, as recorded, and issued by the same click', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run with scripts/run-postgres-test-files.mjs')
  const keys = ['FLOWCHAIN_DEFAULT_TENANT_ID', 'FLOWCHAIN_MAIL_PROVIDER', 'FLOWCHAIN_MAIL_OUTBOX_PATH']
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const folder = await mkdtemp(join(tmpdir(), 'flowchain-order-email-'))
  const outboxPath = join(folder, 'outbox.json')
  const prisma = await createPrismaClient(process.env)
  let server
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: 'Workspace O', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    for (const [name, role] of [['manager', 'manager'], ['viewer', 'viewer']]) await prisma.user.create({ data: { id: `${tenantId}-${name}`, tenantId, email: `${name}-o@example.com`, name, role } })
    await prisma.supplier.create({ data: { id: 'SUP-O', tenantId, code: 'SUP-O', name: 'Supplier O', status: 'active', metadata: { email: 'orders-o@example.com', contactName: 'Pat O' } } })
    await prisma.supplier.create({ data: { id: 'SUP-STOPPED', tenantId, code: 'SUP-STOPPED', name: 'Supplier Stopped', status: 'inactive', metadata: { email: 'stopped@example.com' } } })
    const order = (id, extra = {}) => prisma.purchaseOrder.create({ data: {
      id, tenantId, supplierId: 'SUP-O', supplierName: 'Supplier O', status: 'approved', receivingBaseStatus: 'approved', currency: 'USD', amount: '125.0000', expectedDate: new Date('2027-01-20T12:00:00Z'),
      lines: { create: [{ id: `${id}-L1`, sku: 'SKU-O', itemName: 'Item O', orderedQuantity: '10.0000', receivedQuantity: '0.0000', unit: 'EA', unitPrice: '12.5000', amount: '125.0000' }] }, ...extra,
    } })
    for (const id of ['PO-O', 'PO-RACE', 'PO-OTHER', 'PO-HALF']) await order(id)
    await order('PO-STOPPED', { supplierId: 'SUP-STOPPED', supplierName: 'Supplier Stopped' })
    await order('PO-DRAFT', { status: 'draft', receivingBaseStatus: null })
    process.env.FLOWCHAIN_DEFAULT_TENANT_ID = tenantId
    process.env.FLOWCHAIN_MAIL_PROVIDER = 'outbox'
    process.env.FLOWCHAIN_MAIL_OUTBOX_PATH = outboxPath
    server = createScmServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const signIn = async (email) => {
      const login = await request(port, 'POST', '/api/auth/login', { body: { email } })
      assert.equal(login.status, 200, JSON.stringify(login.payload))
      return { Authorization: `Bearer ${login.payload.token}` }
    }
    const headers = await signIn('manager-o@example.com')
    const viewer = await signIn('viewer-o@example.com')
    const ask = async (id, who = headers) => request(port, 'GET', `/api/procurement/orders/${id}/email`, { headers: who })
    const send = (id, extra = {}, who = headers) => request(port, 'POST', `/api/procurement/orders/${id}/email`, { headers: who, body: { expectedVersion: 0, to: 'orders-o@example.com', confirmedTo: 'orders-o@example.com', subject: `Purchase order ${id}`, message: 'Dear Pat O,\n\nPlease confirm.', language: 'en-US', ...extra } })
    const row = (id) => prisma.purchaseOrder.findUnique({ where: { id } })
    const sentRows = (id) => prisma.auditLog.findMany({ where: { tenantId, entityType: 'PurchaseOrder', entityId: id, action: 'purchase_order_emailed' } })
    const refused = async (answer, status, code) => { const { status: got, payload } = await answer; assert.deepEqual([got, payload.code], [status, code], JSON.stringify(payload)) }
    const mails = async () => (await readOutbox(outboxPath)).length

    // 1. Off by default: the page offers nothing and the route refuses.
    assert.deepEqual((await ask('PO-O')).payload, { canSend: false, reason: 'off' })
    await refused(send('PO-O'), 409, 'SUPPLIER_EMAIL_OFF')
    await prisma.tenant.update({ where: { id: tenantId }, data: { operationalSettings: { review: { supplierFollowUpEmail: true } } } })

    // 2. What the dialog starts with.
    const offer = (await ask('PO-O')).payload
    assert.deepEqual([offer.canSend, offer.outbox, offer.version, offer.to, offer.lineCount, offer.revisionNumber], [true, true, 0, 'orders-o@example.com', 1, null])
    assert.match(offer.drafts['en-US'].message, /^Dear Pat O,/)

    // 3. Refused before anything is sent.
    assert.equal((await ask('PO-O', viewer)).payload.canSend, false)
    assert.equal((await send('PO-O', {}, viewer)).status, 403)
    assert.equal((await send('PO-O', {}, {})).status, 401)
    await refused(send('PO-O', { expectedVersion: 7 }), 409, 'SYNC_VERSION_CONFLICT')
    await refused(send('PO-O', { confirmedTo: 'someone@else.example' }), 422, 'SUPPLIER_EMAIL_NOT_CONFIRMED')
    await refused(send('PO-O', { to: 'someone@else.example', confirmedTo: 'someone@else.example' }), 422, 'SUPPLIER_EMAIL_RECIPIENT_NOT_ON_RECORD')
    await refused(send('PO-STOPPED', { to: 'stopped@example.com', confirmedTo: 'stopped@example.com' }), 409, 'SUPPLIER_NOT_ACTIVE')
    await refused(send('PO-DRAFT'), 409, 'PURCHASE_ORDER_ALREADY_SENT')
    assert.equal(await mails(), 0)
    assert.equal((await row('PO-O')).status, 'approved')

    // 4. Sent: the message, then the order as recorded; the order is issued.
    const sent = await send('PO-O')
    assert.equal(sent.status, 200, JSON.stringify(sent.payload))
    assert.deepEqual(sent.payload, { repeated: false, marked: true, to: 'orders-o@example.com', outbox: true, revisionNumber: null })
    const [mail] = await readOutbox(outboxPath)
    assert.deepEqual([mail.to, mail.replyTo, mail.subject], ['orders-o@example.com', 'manager-o@example.com', 'Purchase order PO-O'])
    assert.ok(mail.text.startsWith('Dear Pat O,\n\nPlease confirm.\n'))
    for (const fact of ['PO-O', 'SKU-O', 'Item O', '10 EA', 'USD', '12.50', '125.00', 'Jan 20, 2027']) assert.ok(mail.text.includes(fact), fact)
    const issued = await row('PO-O')
    assert.deepEqual([issued.status, Boolean(issued.issuedAt), issued.metadata.transmissionStatus], ['issued', true, 'issued_outside_flowchain'])
    const [record] = await sentRows('PO-O')
    assert.deepEqual([record.metadata.to, record.metadata.recipientOnRecord, record.metadata.version, record.metadata.provider, record.metadata.body], ['orders-o@example.com', true, 0, 'outbox', mail.text])

    // 5. The same click again sends nothing; the page offers nothing more.
    assert.deepEqual([(await send('PO-O')).payload.repeated, await mails()], [true, 1])
    assert.deepEqual((await ask('PO-O')).payload, { canSend: false, reason: 'nothing_to_send' })
    await refused(send('PO-O', { expectedVersion: issued.version }), 409, 'PURCHASE_ORDER_ALREADY_SENT')

    // 6. Two clicks at once: one email.
    const race = await Promise.all([send('PO-RACE'), send('PO-RACE')])
    assert.ok(race.some((answer) => answer.status === 200))
    for (const answer of race) assert.ok(answer.status === 200 || answer.payload.code === 'SUPPLIER_EMAIL_IN_PROGRESS', JSON.stringify(answer))
    assert.deepEqual([await mails(), (await sentRows('PO-RACE')).length, (await row('PO-RACE')).status], [2, 1, 'issued'])

    // 7. Another address, once the person says so, for this email only.
    assert.equal((await send('PO-OTHER', { to: 'someone@else.example', confirmedTo: 'someone@else.example', recipientNotOnRecord: true })).status, 200)
    assert.equal((await sentRows('PO-OTHER'))[0].metadata.recipientOnRecord, false)
    assert.equal((await prisma.supplier.findUnique({ where: { id: 'SUP-O' } })).metadata.email, 'orders-o@example.com')

    // 8. The email went out but the order was not marked: the next click only marks it.
    await prisma.auditLog.create({ data: { id: 'half-sent', tenantId, source: 'purchase_order', module: 'procurement', action: 'purchase_order_emailed', entityType: 'PurchaseOrder', entityId: 'PO-HALF', actorId: `${tenantId}-manager`, summary: 'send_email purchase order PO-HALF.', metadata: { version: 0, to: 'orders-o@example.com', provider: 'postmark' } } })
    const before = await mails()
    assert.deepEqual((await send('PO-HALF')).payload, { repeated: true, marked: true, to: 'orders-o@example.com', outbox: false, revisionNumber: null })
    const half = await row('PO-HALF')
    assert.deepEqual([await mails() - before, half.status, half.metadata.transmissionStatus], [0, 'issued', 'sent'])

    // 9. A change the supplier does not have yet is sent as Rev 1.
    const revised = await request(port, 'POST', '/api/procurement/orders/PO-O/revisions', { headers, body: { expectedVersion: issued.version, idempotencyKey: 'less', reason: 'We need fewer', lines: [{ purchaseOrderLineId: 'PO-O-L1', quantity: '8' }] } })
    assert.equal(revised.status, 200, JSON.stringify(revised.payload))
    const next = (await ask('PO-O')).payload
    assert.deepEqual([next.canSend, next.revisionNumber], [true, 1])
    const again = await send('PO-O', { expectedVersion: next.version, subject: next.drafts['en-US'].subject, message: next.drafts['en-US'].message })
    assert.deepEqual([again.status, again.payload.marked, again.payload.revisionNumber], [200, true, 1])
    const last = (await readOutbox(outboxPath)).find((entry) => /Rev 1/.test(entry.subject))
    assert.match(last.text, /SKU-O: quantity 10 → 8/)
    assert.equal((await row('PO-O')).metadata.revisionSent, true)
    assert.deepEqual((await ask('PO-O')).payload, { canSend: false, reason: 'nothing_to_send' })
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await disconnectPrismaClient()
    await prisma.$disconnect()
    await rm(folder, { recursive: true, force: true })
  }
})
