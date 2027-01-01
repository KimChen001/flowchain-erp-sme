import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { handleOperationalFinanceRoute } from '../../server/routes/operational-finance.routes.mjs'
import { approveBill, approvedBill, call, codeOf, done, entry, env, issuedSale, memos, notes, postedReturn, prisma, receipt, sales, submittedBill, submittedSale, tenantId } from './credit-fixture.mjs'

// Credit notes started from a posted return (order changes and reverse flows
// design 4.3), through the finance routes against PostgreSQL:
// - a posted return offers the invoice its goods are on, with what is left to
//   credit at the invoiced price and its share of the invoiced tax;
// - a supplier credit note keeps the supplier's number, a customer credit note
//   is numbered by FlowChain;
// - approving takes it off what is owed, cancelling a draft frees the goods;
// - goods an invoice already leaves out are not offered for a credit as well;
// - a return that cannot be credited says why, and a role without amounts or
//   without credit notes sees neither.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/credit-from-return.test.mjs

// What the page sends: quantities only, prices and tax from the invoice.
const fromEntry = (data, quantity, extra = {}) => {
  const invoice = data.invoices[0]
  const side = data.kind === 'supplier' ? 'supplierInvoice' : 'customerInvoice'
  return { returnPostingId: data.posting.id, currency: invoice.currency, [`${side}Id`]: invoice.id, lines: [{ [`${side}LineId`]: invoice.lines[0].invoiceLineId, returnPostingLineId: invoice.lines[0].returnPostingLineId, quantity, pricingSource: 'original_invoice', taxSource: 'original_invoice' }], ...extra }
}

test('a supplier return is credited at the invoiced price and its share of the tax, and comes off what is owed', async () => {
  await receipt('A')
  const id = await approvedBill('A')
  await postedReturn('A')
  const start = (await entry('CR-RP-A')).body
  assert.deepEqual([start.kind, start.issue, start.canCreate, start.partnerName, start.credits.length], ['supplier', null, true, 'Harbor Supply', 0])
  assert.deepEqual([start.invoices[0].id, start.invoices[0].number, Number(start.invoices[0].owed.outstandingAmount)], [id, 'CR-BILL-A', 105])
  const line = start.invoices[0].lines[0]
  assert.deepEqual([line.returnedQuantity, line.creditableQuantity, line.unitPrice, line.enteredTaxAmount].map(Number), [2, 2, 10, 1])

  const plan = await done('admin', `${memos}/preview`, fromEntry(start, '1', { creditMemoNumber: 'HS-CN-7' }))
  assert.equal(plan.allowed, true, JSON.stringify(plan.blockingIssues))
  assert.deepEqual([plan.creditMemo.subtotalAmount, plan.creditMemo.enteredTaxAmount, plan.creditMemo.totalAmount].map(Number), [10, 0.5, 10.5])
  const over = await done('admin', `${memos}/preview`, fromEntry(start, '3', { creditMemoNumber: 'HS-CN-7' }))
  assert.equal(over.allowed, false)

  // Finance may not open returns: the invoice offers them.
  const fromInvoice = async () => (await call('finance', 'GET', `/api/finance/credit-entry?supplierInvoice=${id}`)).body.returns.map((row) => [row.returnPostingId, row.returnNumber, row.lines.map((entry) => Number(entry.creditableQuantity))])
  assert.deepEqual(await fromInvoice(), [['CR-RP-A', 'CR-RR-A', [2]]])
  const { entityId } = await done('admin', memos, fromEntry(start, '1', { creditMemoNumber: 'HS-CN-7', idempotencyKey: 'cr-a-memo' }))
  const draft = (await call('finance', 'GET', `${memos}/${entityId}`)).body
  assert.deepEqual([draft.number, draft.status, Number(draft.totalAmount), draft.invoice.number, draft.returnRequest.number], ['HS-CN-7', 'draft', 10.5, 'CR-BILL-A', 'CR-RR-A'])
  assert.deepEqual([draft.lines[0].sku, ...[draft.lines[0].quantity, draft.lines[0].unitPrice, draft.lines[0].enteredTaxAmount, draft.lines[0].totalAmount].map(Number)], ['CR-SKU', 1, 10, 0.5, 10.5])
  assert.ok(draft.availableActions.includes('approve'))
  // The draft holds one of the two units, and the return page lists it.
  const after = (await entry('CR-RP-A')).body
  assert.equal(Number(after.invoices[0].lines[0].creditableQuantity), 1)
  assert.deepEqual(after.credits.map((row) => [row.id, row.number, row.status, row.invoiceNumber]), [[entityId, 'HS-CN-7', 'draft', 'CR-BILL-A']])

  await done('finance', `${memos}/${entityId}/approve`, { expectedVersion: draft.version, idempotencyKey: 'cr-a-approve' })
  const approved = (await call('finance', 'GET', `${memos}/${entityId}`)).body
  assert.deepEqual([approved.status, Number(approved.invoice.owed.outstandingAmount), approved.availableActions], ['approved', 94.5, []])
  assert.ok(approved.approvedAt)

  // The last unit, at the rest of the tax; then nothing is left.
  await done('admin', memos, fromEntry(after, '1', { creditMemoNumber: 'HS-CN-8', idempotencyKey: 'cr-a-rest' }))
  const full = (await entry('CR-RP-A')).body
  assert.deepEqual([full.issue, full.invoices, full.credits.length], ['fully_credited', [], 2])
  assert.deepEqual(await fromInvoice(), [])
})

test('a customer return is credited under a number FlowChain gives, and a cancelled draft frees the goods', async () => {
  const id = await issuedSale('B')
  await postedReturn('B', { customer: true })
  const start = (await entry('CR-RP-B')).body
  assert.deepEqual([start.kind, start.issue, start.partnerName, start.invoices[0].id, Number(start.invoices[0].owed.outstandingAmount)], ['customer', null, 'Bay Retail', id, 52])
  assert.deepEqual([start.invoices[0].lines[0].creditableQuantity, start.invoices[0].lines[0].enteredTaxAmount].map(Number), [2, 1])

  const first = await done('admin', notes, fromEntry(start, '2', { idempotencyKey: 'cr-b-note' }))
  assert.match(first.creditNote.creditNoteNumber, /^CM-\d{6}-\d{4}$/)
  // The same request sent again is the same credit note, not a second number.
  assert.equal((await done('admin', notes, fromEntry(start, '2', { idempotencyKey: 'cr-b-note' }))).entityId, first.entityId)
  assert.equal((await entry('CR-RP-B')).body.issue, 'fully_credited')

  const draft = (await call('admin', 'GET', `${notes}/${first.entityId}`)).body
  assert.deepEqual([draft.number, Number(draft.totalAmount), draft.availableActions.includes('cancel')], [first.creditNote.creditNoteNumber, 26, true])
  await done('admin', `${notes}/${first.entityId}/cancel`, { expectedVersion: draft.version, reason: 'Wrong quantity', idempotencyKey: 'cr-b-cancel' })
  const cancelled = (await call('admin', 'GET', `${notes}/${first.entityId}`)).body
  assert.deepEqual([cancelled.status, cancelled.cancellationReason, cancelled.availableActions], ['cancelled', 'Wrong quantity', []])
  const again = (await entry('CR-RP-B')).body
  assert.deepEqual([again.issue, Number(again.invoices[0].lines[0].creditableQuantity), again.credits.length], [null, 2, 1])

  const second = await done('admin', notes, fromEntry(again, '1', { idempotencyKey: 'cr-b-second' }))
  assert.notEqual(second.creditNote.creditNoteNumber, first.creditNote.creditNoteNumber)
  await done('finance', `${notes}/${second.entityId}/approve`, { expectedVersion: 0, idempotencyKey: 'cr-b-approve' })
  assert.equal(Number((await call('admin', 'GET', `${notes}/${second.entityId}`)).body.invoice.owed.outstandingAmount), 39)
})

test('a return that cannot be credited says why', async () => {
  // Goods that went back before the supplier invoiced them.
  await receipt('N')
  await postedReturn('N')
  assert.deepEqual([(await entry('CR-RP-N')).body.issue, (await entry('CR-RP-N')).body.invoices], ['not_invoiced', []])
  assert.deepEqual((await entry('CR-RP-N')).body.waitingInvoices, [])
  // Goods on a customer invoice that only waits for its approval: it is named,
  // and once approved the return can be credited.
  const waiting = await submittedSale('W')
  await postedReturn('W', { customer: true })
  const held = (await entry('CR-RP-W')).body
  assert.deepEqual([held.issue, held.waitingInvoices.map((row) => row.id)], ['not_invoiced', [waiting]])
  assert.match(held.waitingInvoices[0].number, /^CI-/)
  await done('finance', `${sales}/${waiting}/approve`, { expectedVersion: 1, idempotencyKey: 'cr-sale-approve-W' })
  const open = (await entry('CR-RP-W')).body
  assert.deepEqual([open.issue, open.waitingInvoices, open.invoices.map((row) => row.id)], [null, [], [waiting]])
  await receipt('C')
  await approvedBill('C')
  await postedReturn('C', { resolution: 'replacement' })
  assert.deepEqual([(await entry('CR-RP-C')).body.issue, (await entry('CR-RP-C')).body.invoices.length], ['replacement', 0])
  await prisma.returnRequest.update({ where: { id: 'CR-RR-C' }, data: { resolution: 'credit' } })
  assert.equal((await entry('CR-RP-C')).body.issue, null)
  await prisma.returnPostingDocument.update({ where: { id: 'CR-RP-C' }, data: { postingStatus: 'reversed', reversedAt: new Date() } })
  assert.equal((await entry('CR-RP-C')).body.issue, 'return_reversed')
  const missing = await entry('CR-RP-NONE')
  assert.deepEqual([missing.status, codeOf(missing)], [404, 'RETURN_POSTING_NOT_FOUND'])
  assert.equal((await call('admin', 'GET', `${memos}/none`)).status, 404)
})

test('goods the invoice already leaves out are not credited as well', async () => {
  // Ten received, two sent back, and the supplier bills the eight that stay.
  await receipt('E')
  await postedReturn('E')
  const id = await approvedBill('E', 8)
  const data = (await entry('CR-RP-E')).body
  assert.deepEqual([data.issue, data.invoices], ['left_out', []])
  assert.deepEqual((await call('finance', 'GET', `/api/finance/credit-entry?supplierInvoice=${id}`)).body.returns, [])

  // Billed for ten: the two are held at the match and left out of the bill to
  // pay, which settles them the same way.
  await receipt('F')
  await postedReturn('F')
  const held = await submittedBill('F')
  assert.equal(Number((await entry('CR-RP-F')).body.invoices[0].lines[0].creditableQuantity), 2)
  const exception = await prisma.financeMatchException.findFirst({ where: { tenantId, supplierInvoiceId: held, exceptionType: 'quantity' } })
  await done('finance', `/api/finance/match-exceptions/${exception.id}/review`, { expectedVersion: exception.version, decision: 'accept_received', resolution: 'Two went back', idempotencyKey: 'cr-f-review' })
  await approveBill(held, 'F')
  assert.equal(Number((await prisma.payableObligation.findUnique({ where: { supplierInvoiceId: held } })).outstandingAmount), 84)
  assert.equal((await entry('CR-RP-F')).body.issue, 'left_out')

  // A second return after the invoice is billed beyond what was kept.
  await postedReturn('G', { source: 'E', quantity: '1' })
  assert.equal(Number((await entry('CR-RP-G')).body.invoices[0].lines[0].creditableQuantity), 1)
})

test('a role that handles returns can credit one without seeing amounts, and a role without credit notes sees none', async () => {
  await receipt('D')
  await approvedBill('D')
  await postedReturn('D')
  const data = (await entry('CR-RP-D', 'operations')).body
  assert.deepEqual([data.canCreate, data.amountsVisible, data.invoices[0].owed.outstandingAmount, data.invoices[0].lines[0].unitPrice, data.invoices[0].lines[0].enteredTaxAmount], [true, false, null, null, null])
  assert.equal(Number(data.invoices[0].lines[0].creditableQuantity), 2)
  const { entityId } = await done('operations', memos, fromEntry(data, '2', { creditMemoNumber: 'HS-CN-9', idempotencyKey: 'cr-d-memo' }))
  const draft = (await call('operations', 'GET', `${memos}/${entityId}`)).body
  assert.deepEqual([draft.totalAmount, draft.lines[0].unitPrice, draft.availableActions], [null, null, ['cancel']])
  assert.equal(Number((await call('finance', 'GET', `${memos}/${entityId}`)).body.totalAmount), 21)

  assert.equal((await entry('CR-RP-D', 'buyer')).status, 403)
  assert.equal((await call('buyer', 'GET', `/api/finance/credit-entry?supplierInvoice=${data.invoices[0].id}`)).status, 403)
  assert.equal((await call('buyer', 'GET', `${memos}/${entityId}`)).status, 403)
})

test("another workspace's return and credit note are not found", async () => {
  const other = 'tenant-credit-other'
  await prisma.tenant.create({ data: { id: other, name: other, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
  await prisma.user.create({ data: { id: 'cr-other', tenantId: other, role: 'admin', email: 'cr-other@credit-return.invalid', name: 'cr-other' } })
  await backfillTenantAuthorization(prisma, other, { actorId: 'cr-other' })
  const read = async (path) => {
    let sent
    await handleOperationalFinanceRoute({
      url: new URL(`http://local${path}`), req: { method: 'GET', headers: {} }, res: {}, env, operationalFinancePrisma: prisma,
      identity: { authenticated: true, tenantId: other, userId: 'cr-other', role: 'admin' },
      readBody: async () => ({}), send: (_res, status) => { sent = status },
    })
    return sent
  }
  const memo = await prisma.supplierCreditMemo.findFirst({ where: { tenantId } })
  assert.deepEqual([await read('/api/finance/credit-entry?return=CR-RP-D'), await read(`${memos}/${memo.id}`)], [404, 404])
})
