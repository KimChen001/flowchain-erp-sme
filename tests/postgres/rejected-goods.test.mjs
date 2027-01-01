import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createScmServer } from '../../server/bootstrap/scm-server.mjs'
import { readOutbox } from '../../server/mail/outbox-mailer.mjs'
import { createPrismaClient, disconnectPrismaClient } from '../../server/persistence/prisma-client.mjs'

// What happens with goods a receipt rejected, through the real server, database
// and local outbox: the supplier is asked once a day to replace them and the
// order goes on waiting; or they are taken off the order, by exactly what was
// rejected, as a change the supplier can be sent.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/rejected-goods.test.mjs
const tenantId = 'rejected-a'

async function request(port, method, path, { headers = {}, body } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: response.status, payload: await response.json() }
}

test('rejected goods are replaced by the supplier or taken off the order', async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run with scripts/run-postgres-test-files.mjs')
  const settings = { FLOWCHAIN_DEFAULT_TENANT_ID: tenantId, FLOWCHAIN_MAIL_PROVIDER: 'outbox', FLOWCHAIN_ENABLE_DB_RECEIVING_POSTING: 'true', FLOWCHAIN_PERSISTENCE_MODE: 'database' }
  const previous = Object.fromEntries([...Object.keys(settings), 'FLOWCHAIN_MAIL_OUTBOX_PATH'].map((key) => [key, process.env[key]]))
  const folder = await mkdtemp(join(tmpdir(), 'flowchain-rejected-'))
  const outboxPath = join(folder, 'outbox.json')
  const prisma = await createPrismaClient(process.env)
  let server
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: 'Workspace R', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    for (const [name, role] of [['manager', 'manager'], ['clerk', 'business-specialist'], ['viewer', 'viewer']]) await prisma.user.create({ data: { id: `${tenantId}-${name}`, tenantId, email: `${name}-r@example.com`, name, role } })
    await prisma.warehouse.create({ data: { id: 'WH-R', tenantId, code: 'WH-R', name: 'Main R', status: 'active' } })
    for (const [name, accessLevel] of [['manager', 'operate'], ['clerk', 'operate'], ['viewer', 'read']]) await prisma.userWarehouseScope.create({ data: { id: `scope-${name}`, tenantId, userId: `${tenantId}-${name}`, warehouseId: 'WH-R', accessLevel } })
    await prisma.supplier.create({ data: { id: 'SUP-R', tenantId, code: 'SUP-R', name: 'Supplier R', status: 'active', metadata: { email: 'orders-r@example.com', contactName: 'Pat R' } } })
    for (const sku of ['A', 'B']) await prisma.item.create({ data: { id: `ITEM-R-${sku}`, tenantId, sku: `SKU-${sku}`, name: `Item ${sku}`, unit: 'EA', status: 'active' } })

    // An issued order, and a posted receipt of it that turned some goods away.
    const receive = async (id, lines, { orderLines = lines } = {}) => {
      if (!(await prisma.purchaseOrder.findUnique({ where: { id } }))) {
        const amount = orderLines.reduce((sum, line) => sum + line.ordered * 2, 0)
        await prisma.purchaseOrder.create({ data: {
          id, tenantId, supplierId: 'SUP-R', supplierName: 'Supplier R', status: 'issued', receivingBaseStatus: 'issued', issuedAt: new Date('2026-12-20T12:00:00Z'), currency: 'USD', amount: String(amount), expectedDate: new Date('2027-01-20T12:00:00Z'),
          lines: { create: orderLines.map((line) => ({ id: `${id}-${line.sku}`, itemId: `ITEM-R-${line.sku}`, sku: `SKU-${line.sku}`, itemName: `Item ${line.sku}`, orderedQuantity: String(line.ordered), receivedQuantity: '0', unit: 'EA', unitPrice: '2', amount: String(line.ordered * 2) })) },
        } })
      }
      const call = (path, body) => request(port, 'POST', path, { headers: manager, body: { idempotencyKey: `${id}-${path}-${Math.random()}`, ...body } })
      const created = await call('/api/procurement/receiving', { poId: id, warehouseId: 'WH-R', arrivedAt: '2027-01-01T15:00:00.000Z', lines: lines.map((line) => ({ purchaseOrderLineId: `${id}-${line.sku}`, acceptedQuantity: String(line.accepted), rejectedQuantity: String(line.rejected), rejectionReason: line.rejected ? line.reason || 'Crushed carton' : '', location: 'D-01' })) })
      assert.equal(created.status, 201, JSON.stringify(created.payload))
      const receipt = created.payload.entityId
      const submitted = await call(`/api/procurement/receiving/${receipt}/submit`, { expectedVersion: 0 })
      assert.equal(submitted.status, 200, JSON.stringify(submitted.payload))
      const posted = await call(`/api/procurement/receiving/${receipt}/post`, { expectedVersion: 1 })
      assert.equal(posted.status, 200, JSON.stringify(posted.payload))
      return receipt
    }

    Object.assign(process.env, settings, { FLOWCHAIN_MAIL_OUTBOX_PATH: outboxPath })
    server = createScmServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    const signIn = async (name) => {
      const login = await request(port, 'POST', '/api/auth/login', { body: { email: `${name}-r@example.com` } })
      assert.equal(login.status, 200, JSON.stringify(login.payload))
      return { Authorization: `Bearer ${login.payload.token}` }
    }
    const [manager, clerk, viewer] = [await signIn('manager'), await signIn('clerk'), await signIn('viewer')]
    const path = (receipt) => `/api/procurement/receiving/${receipt}/rejected-goods`
    const read = async (receipt, headers = manager) => (await request(port, 'GET', path(receipt), { headers })).payload
    const ask = (receipt, extra = {}, headers = manager) => request(port, 'POST', `${path(receipt)}/ask`, { headers, body: { to: 'orders-r@example.com', confirmedTo: 'orders-r@example.com', subject: 'Please replace', message: 'Dear Pat R,\n\nPlease replace these.', language: 'en-US', ...extra } })
    const takeOff = (receipt, body, headers = manager) => request(port, 'POST', `${path(receipt)}/take-off`, { headers, body: { reason: 'Not wanted', ...body } })
    const refused = async (answer, status, code) => { const { status: got, payload } = await answer; assert.deepEqual([got, payload.code], [status, code], JSON.stringify(payload)) }
    const order = (id) => prisma.purchaseOrder.findUnique({ where: { id }, include: { lines: { orderBy: { id: 'asc' } } } })
    const quantities = async (id) => (await order(id)).lines.map((line) => [String(line.orderedQuantity), String(line.receivedQuantity)])
    const rows = (receipt, action) => prisma.auditLog.findMany({ where: { tenantId, entityType: 'ReceivingDocument', entityId: receipt, action } })
    const mails = async () => (await readOutbox(outboxPath).catch(() => [])).length

    // 1. Ten came, two were crushed. Supplier email is off: the letter can be
    //    copied, and nothing can be sent.
    const receipt = await receive('PO-ASK', [{ sku: 'A', ordered: 10, accepted: 8, rejected: 2 }])
    let goods = await read(receipt)
    assert.deepEqual(goods.lines.map((line) => [line.sku, line.rejectedQuantity, line.waitingQuantity, line.takenOffQuantity, line.orderedQuantity, line.reason]), [['SKU-A', '2.0000', '2.0000', '0.0000', '10.0000', 'Crushed carton']])
    assert.deepEqual([goods.asked, goods.canTakeOff, goods.letter.sends, goods.letter.to], [null, true, false, 'orders-r@example.com'])
    await refused(ask(receipt), 409, 'SUPPLIER_EMAIL_OFF')
    await prisma.tenant.update({ where: { id: tenantId }, data: { operationalSettings: { review: { supplierFollowUpEmail: true } } } })

    // 2. The letter names the order, the quantity and the reason, and no price.
    goods = await read(receipt)
    assert.deepEqual([goods.letter.sends, goods.letter.outbox], [true, true])
    assert.match(goods.letter.drafts['en-US'].subject, /PO-ASK: please replace 2 EA Item A$/)
    assert.match(goods.letter.drafts['en-US'].message, /^Dear Pat R,\n\nYour delivery for our purchase order PO-ASK arrived on Jan 1, 2027\./)
    assert.match(goods.letter.drafts['zh-CN'].message, /请安排补发/)
    assert.match(goods.letter.listed['en-US'], /SKU-A[\s\S]*Rejected: 2 EA[\s\S]*Reason: Crushed carton/)
    for (const draft of [...Object.values(goods.letter.listed), ...Object.values(goods.letter.drafts).map((entry) => entry.message)]) assert.doesNotMatch(draft, /USD|\$|2\.00/)

    // 3. Who may not.
    const seen = await read(receipt, viewer)
    assert.deepEqual([seen.letter, seen.canTakeOff], [null, false], JSON.stringify(seen))
    assert.equal((await ask(receipt, {}, viewer)).status, 403)
    assert.equal((await takeOff(receipt, { idempotencyKey: 'v', expectedOrderVersion: goods.orderVersion, receivingLineIds: [goods.lines[0].receivingLineId] }, viewer)).status, 403)
    await refused(ask(receipt, { to: 'someone@else.example', confirmedTo: 'someone@else.example' }), 422, 'SUPPLIER_EMAIL_RECIPIENT_NOT_ON_RECORD')
    await refused(ask(receipt, { confirmedTo: 'someone@else.example' }), 422, 'SUPPLIER_EMAIL_NOT_CONFIRMED')
    assert.equal(await mails(), 0)
    // Someone who receives goods and may not open orders is told, and no more.
    const told = await read(receipt, clerk)
    assert.deepEqual([told.lines[0].waitingQuantity, told.orderNumber, told.canTakeOff, told.letter], ['2.0000', 'PO-ASK', false, null], JSON.stringify(told))
    assert.equal((await ask(receipt, {}, clerk)).status, 403)

    // 4. Asked: one email, also when two clicks race or the click is repeated;
    //    the order is as it was.
    const before = await order('PO-ASK')
    const race = await Promise.all([ask(receipt), ask(receipt)])
    for (const answer of race) assert.ok(answer.status === 200 || answer.payload.code === 'SUPPLIER_EMAIL_IN_PROGRESS', JSON.stringify(answer))
    assert.equal((await ask(receipt)).payload.repeated, true)
    assert.deepEqual([await mails(), (await rows(receipt, 'rejected_goods_replacement_asked')).length], [1, 1])
    const [mail] = await readOutbox(outboxPath)
    assert.deepEqual([mail.to, mail.replyTo, mail.subject], ['orders-r@example.com', 'manager-r@example.com', 'Please replace'])
    assert.ok(mail.text.startsWith('Dear Pat R,\n\nPlease replace these.\n'))
    for (const fact of ['PO-ASK', 'SKU-A', 'Item A', '2 EA', 'Crushed carton', 'Jan 1, 2027']) assert.ok(mail.text.includes(fact) && mail.html.includes(fact), fact)
    const after = await order('PO-ASK')
    assert.deepEqual([after.status, after.version, await quantities('PO-ASK')], ['partially_received', before.version, [['10', '8']]])
    goods = await read(receipt)
    assert.deepEqual([goods.asked.to, goods.asked.by, goods.asked.outbox, goods.letter, goods.canTakeOff], ['orders-r@example.com', 'manager', true, null, true])

    // 5. One replacement arrives: the order waits for one. It arrives too:
    //    nothing is asked any more.
    await receive('PO-ASK', [{ sku: 'A', accepted: 1, rejected: 0 }])
    assert.equal((await read(receipt)).lines[0].waitingQuantity, '1.0000')
    await receive('PO-ASK', [{ sku: 'A', accepted: 1, rejected: 0 }])
    goods = await read(receipt)
    assert.deepEqual([goods.lines[0].waitingQuantity, goods.canTakeOff, goods.letter], ['0.0000', false, null])
    assert.equal((await order('PO-ASK')).status, 'fully_received')

    // 6. Not wanted: exactly what was rejected leaves the order, which still
    //    waits for what has not come yet; recorded on the receipt and sent to
    //    the supplier as the order's next version.
    const partial = await receive('PO-OFF', [{ sku: 'A', ordered: 10, accepted: 4, rejected: 2 }])
    goods = await read(partial)
    assert.equal(goods.orderHasMore, true)
    const off = { idempotencyKey: 'off-1', expectedOrderVersion: goods.orderVersion, receivingLineIds: [goods.lines[0].receivingLineId] }
    await refused(takeOff(partial, { ...off, expectedOrderVersion: goods.orderVersion + 1 }), 409, 'SYNC_VERSION_CONFLICT')
    await refused(takeOff(partial, { ...off, receivingLineIds: ['not-a-line'] }), 409, 'REJECTED_GOODS_NOT_WAITED_FOR')
    await refused(takeOff(partial, { ...off, reason: '' }), 422, 'PO_ACTION_REASON_REQUIRED')
    assert.equal((await rows(partial, 'rejected_goods_taken_off_order')).length, 0)
    const done = await takeOff(partial, off)
    assert.deepEqual([done.status, done.payload], [200, { repeated: false, revisionNumber: 1, orderStatus: 'partially_received' }], JSON.stringify(done.payload))
    assert.equal((await takeOff(partial, off)).payload.repeated, true)
    await refused(takeOff(partial, { ...off, idempotencyKey: 'off-2', expectedOrderVersion: goods.orderVersion + 1 }), 409, 'REJECTED_GOODS_NOT_WAITED_FOR')
    assert.deepEqual(await quantities('PO-OFF'), [['8', '4']])
    assert.deepEqual((await rows(partial, 'rejected_goods_taken_off_order')).map((row) => [row.metadata.revisionNumber, row.metadata.lines[0].quantity]), [[1, '2.0000']])
    goods = await read(partial)
    assert.deepEqual([goods.lines[0].waitingQuantity, goods.lines[0].takenOffQuantity, goods.canTakeOff], ['0.0000', '2.0000', false])
    const timeline = (await request(port, 'GET', `/api/procurement/receiving/${partial}/evidence`, { headers: manager })).payload.events
    assert.ok(timeline.some((event) => event.event === 'rejected_goods_taken_off_order'))

    // 7. The last goods the order waited for: it is fully received, and the
    //    supplier can still be sent the version without them. Of two items,
    //    only the chosen one leaves.
    const last = await receive('PO-LAST', [{ sku: 'A', ordered: 5, accepted: 3, rejected: 2 }, { sku: 'B', ordered: 6, accepted: 5, rejected: 1 }])
    goods = await read(last)
    const [a, b] = ['SKU-A', 'SKU-B'].map((sku) => goods.lines.find((line) => line.sku === sku).receivingLineId)
    assert.equal((await takeOff(last, { idempotencyKey: 'last-a', expectedOrderVersion: goods.orderVersion, receivingLineIds: [a] })).payload.orderStatus, 'partially_received')
    assert.deepEqual(await quantities('PO-LAST'), [['3', '3'], ['6', '5']])
    goods = await read(last)
    assert.deepEqual(goods.lines.filter((line) => line.waitingQuantity !== '0.0000').map((line) => line.receivingLineId), [b])
    assert.equal((await takeOff(last, { idempotencyKey: 'last-b', expectedOrderVersion: goods.orderVersion, receivingLineIds: [b] })).payload.orderStatus, 'fully_received')
    assert.deepEqual(await quantities('PO-LAST'), [['3', '3'], ['5', '5']])
    assert.equal(String((await order('PO-LAST')).amount), '16')
    const version = (await request(port, 'GET', '/api/procurement/orders/PO-LAST/email', { headers: manager })).payload
    assert.deepEqual([version.canSend, version.revisionNumber], [true, 2])
    const rev = await request(port, 'POST', '/api/procurement/orders/PO-LAST/email', { headers: manager, body: { expectedVersion: version.version, to: 'orders-r@example.com', confirmedTo: 'orders-r@example.com', ...version.drafts['en-US'], language: 'en-US' } })
    assert.deepEqual([rev.status, rev.payload.marked], [200, true], JSON.stringify(rev.payload))

    // 8. All of an order's only line was rejected: the order is closed instead,
    //    and nothing is half done.
    const whole = await receive('PO-WHOLE', [{ sku: 'A', ordered: 4, accepted: 0, rejected: 4 }])
    goods = await read(whole)
    assert.equal(goods.orderHasMore, false)
    await refused(takeOff(whole, { idempotencyKey: 'whole', expectedOrderVersion: goods.orderVersion, receivingLineIds: [goods.lines[0].receivingLineId] }), 409, 'PURCHASE_ORDER_LINE_REQUIRED')
    assert.deepEqual([await quantities('PO-WHOLE'), (await rows(whole, 'rejected_goods_taken_off_order')).length], [[['4', '0']], 0])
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
