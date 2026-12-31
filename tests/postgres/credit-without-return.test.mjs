import assert from 'node:assert/strict'
import test from 'node:test'
import { approveBill, approvedBill, bills, call, codeOf, done, entry, issuedSale, memos, notes, postedReturn, prisma, receipt, sales, submittedBill, tenantId, users } from './credit-fixture.mjs'

// Credit notes without a return (order changes and reverse flows design 4.4,
// decision RV2), through the finance routes against PostgreSQL:
// - given for a reason, from an approved supplier invoice or an issued
//   customer invoice, and at most what each line has left;
// - a price error, a discount or a goodwill credit takes an amount off, and
//   goods returned later are credited at what they still cost;
// - a cancelled invoice, a duplicate and goods never received give the goods
//   back, so they can be invoiced again;
// - what the invoice was never to be paid for is not credited as well.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/credit-without-return.test.mjs

const start = async (kind, id, key = 'admin') => (await call(key, 'GET', `/api/finance/credit-entry?${kind}Invoice=${id}`)).body
// What the page sends: the reason, then amounts or quantities per line, or
// nothing for a credit of the whole invoice.
let count = 0
const reasoned = (data, reasonCode, lines = [], extra = {}) => {
  count += 1
  return {
    [`${data.kind}InvoiceId`]: data.invoice.id, currency: data.invoice.currency, reasonCode,
    ...(data.kind === 'supplier' ? { creditMemoNumber: `HS-CN-${count}` } : {}),
    lines: lines.map((line, index) => ({ [`${data.kind}InvoiceLineId`]: data.lines[index].invoiceLineId, taxSource: 'original_invoice', ...line })),
    idempotencyKey: `cwr-${count}`, ...extra,
  }
}
const base = (data) => (data.kind === 'supplier' ? memos : notes)
const check = (data, ...rest) => done('admin', `${base(data)}/preview`, reasoned(data, ...rest))
const codes = (plan) => plan.blockingIssues.map((row) => row.code)
const credit = async (data, ...rest) => (await done('admin', base(data), reasoned(data, ...rest))).entityId
async function approve(data, id) {
  await done('finance', `${base(data)}/${id}/approve`, { expectedVersion: 0, idempotencyKey: `cwr-approve-${id}` })
  return (await call('finance', 'GET', `${base(data)}/${id}`)).body
}
const left = (data) => data.lines.map((line) => [line.creditableQuantity, line.creditableAmount, line.creditableTax].map(Number))

test('a price error takes an amount and its share of the tax off a supplier invoice', async () => {
  await receipt('A')
  const id = await approvedBill('A')
  const data = await start('supplier', id)
  assert.deepEqual([data.issue, data.canCreate, data.partnerName, data.invoice.number, Number(data.invoice.owed.outstandingAmount)], [null, true, 'Harbor Supply', 'CR-BILL-A', 105])
  assert.deepEqual(left(data), [[10, 100, 5]])

  // Checked before it is saved: a reason, a note for "other", a line of this
  // invoice, and no more than the line has left.
  assert.deepEqual(codes(await check(data, 'because')), ['CREDIT_REASON_INVALID'])
  assert.deepEqual(codes(await check(data, 'cancel_invoice')), ['CREDIT_REASON_INVALID'])
  assert.deepEqual(codes(await check(data, 'other', [{ amount: '5' }])), ['CREDIT_REASON_NOTE_REQUIRED'])
  assert.deepEqual(codes(await check(data, 'price_error', [{ amount: '100.01' }])), ['CREDIT_AMOUNT_EXCEEDED'])
  assert.deepEqual(codes(await check(data, 'price_error', [{ amount: '20', taxSource: '', enteredTaxAmount: '5.01' }])), ['CREDIT_TAX_EXCEEDED'])
  assert.deepEqual(codes(await check(data, 'price_error', [])), ['CREDIT_LINES_REQUIRED'])
  assert.deepEqual(codes(await check(data, 'price_error', [{ amount: '20', supplierInvoiceLineId: 'elsewhere' }])), ['CREDIT_LINE_INVALID'])
  assert.deepEqual(codes(await check(data, 'price_error', [{ amount: '20' }], { returnPostingId: 'CR-RP-A' })), ['CREDIT_REASON_WITH_RETURN'])
  assert.deepEqual(codes(await check(data, 'price_error', [{ amount: '20' }], { currency: 'EUR' })), ['FINANCE_CURRENCY_MISMATCH'])

  const memo = await credit(data, 'price_error', [{ amount: '20' }], { reasonNote: 'Agreed 8, invoiced 10' })
  const draft = (await call('finance', 'GET', `${memos}/${memo}`)).body
  assert.deepEqual([draft.status, draft.reasonCode, draft.reasonNote, draft.returnRequest, Number(draft.subtotalAmount), Number(draft.enteredTaxAmount), Number(draft.totalAmount)], ['draft', 'price_error', 'Agreed 8, invoiced 10', null, 20, 1, 21])
  assert.deepEqual([draft.lines[0].sku, Number(draft.lines[0].quantity), Number(draft.lines[0].totalAmount)], ['CR-SKU', 0, 21])
  assert.deepEqual(left(await start('supplier', id)), [[10, 80, 4]], 'a draft holds its amount')
  assert.equal(Number((await approve(data, memo)).invoice.owed.outstandingAmount), 84)
  // The number is the supplier's own, once per workspace.
  assert.deepEqual(codes(await check(data, 'discount', [{ amount: '1' }], { creditMemoNumber: draft.number })), ['SUPPLIER_CREDIT_MEMO_NUMBER_DUPLICATE'])
  // The list names the reason where the others name a return.
  const listed = (await call('finance', 'GET', memos)).body.items.find((row) => row.id === memo)
  assert.deepEqual([listed.reasonCode, listed.returnPostingNumber ?? null], ['price_error', null])
})

test('goods returned after a price correction are credited at the corrected price', async () => {
  await receipt('B')
  const id = await approvedBill('B')
  const data = await start('supplier', id)
  // 10 x 10 corrected to 10 x 8; the tax follows, from 5 to 4.
  await approve(data, await credit(data, 'price_error', [{ amount: '20' }]))
  await postedReturn('B', { quantity: '10' })
  const back = (await entry('CR-RP-B')).body.invoices[0]
  assert.deepEqual([back.lines[0].creditableQuantity, back.lines[0].unitPrice, back.lines[0].enteredTaxAmount].map(Number), [10, 8, 4])
  const all = { returnPostingId: 'CR-RP-B', supplierInvoiceId: id, currency: 'USD', creditMemoNumber: 'HS-B', lines: [{ supplierInvoiceLineId: back.lines[0].invoiceLineId, returnPostingLineId: back.lines[0].returnPostingLineId, quantity: '10', taxSource: 'original_invoice' }], idempotencyKey: 'cwr-b-return' }
  assert.deepEqual(codes(await done('admin', `${memos}/preview`, { ...all, lines: [{ ...all.lines[0], pricingSource: 'manual_reviewed', unitPrice: '10' }] })), ['SUPPLIER_CREDIT_PRICE_EXCEEDS_INVOICE'])
  const memo = (await done('admin', memos, all)).entityId
  await done('finance', `${memos}/${memo}/approve`, { expectedVersion: 0, idempotencyKey: 'cwr-b-approve' })
  const payable = await prisma.payableObligation.findUnique({ where: { supplierInvoiceId: id } })
  assert.deepEqual([Number(payable.approvedCreditAmount), Number(payable.outstandingAmount)], [105, 0])
  assert.equal((await start('supplier', id)).issue, 'fully_credited')
})

test('a duplicate supplier invoice is credited in full and frees the goods for the right one', async () => {
  await receipt('C')
  const wrong = await approvedBill('C')
  const id = (await done('admin', bills, { invoiceNumber: 'CR-BILL-C2', supplierId: 'CR-SUP', currency: 'USD', invoiceDate: '2026-11-01', dueDate: '2026-12-01', totalAmount: '100', lines: [{ purchaseOrderLineId: 'CR-POL-C', receivingLineId: 'CR-GRNL-C', quantity: '10', unitPrice: '10', lineAmount: '100', enteredTaxAmount: '0' }], idempotencyKey: 'cwr-c-right' })).entityId
  const refused = async () => codes(await done('admin', `${bills}/${id}/submit-preview`, { expectedVersion: 0 }))
  assert.deepEqual(await refused(), ['SUPPLIER_INVOICE_QUANTITY_EXCEEDS_RECEIVED'], 'the goods are on the first invoice')
  const data = await start('supplier', wrong)
  // An open draft keeps a part of the invoice, so the rest cannot be all of it.
  const small = await credit(data, 'discount', [{ amount: '10' }])
  assert.deepEqual(codes(await check(data, 'duplicate')), ['CREDIT_DRAFT_OPEN'])
  await approve(data, small)
  const memo = await credit(data, 'duplicate')
  const draft = (await call('admin', 'GET', `${memos}/${memo}`)).body
  assert.deepEqual([Number(draft.lines[0].quantity), Number(draft.subtotalAmount), Number(draft.totalAmount)], [10, 90, 94.5])
  assert.equal((await refused()).length, 1, 'a draft frees nothing yet')
  const approved = await approve(data, memo)
  assert.equal(Number(approved.invoice.owed.outstandingAmount), 0)
  assert.deepEqual(await refused(), [])
  // And the right invoice passes the match.
  await done('admin', `${bills}/${id}/submit`, { expectedVersion: 0, idempotencyKey: 'cwr-c-submit' })
  await done('admin', `${bills}/${id}/match`, { expectedVersion: 1, idempotencyKey: 'cwr-c-match' })
  assert.equal(await prisma.financeMatchException.count({ where: { tenantId, supplierInvoiceId: id } }), 0)
  await approveBill(id, 'C2')
  // Two of the ten go back: they come off the invoice that stands, once.
  await postedReturn('C')
  const back = (await entry('CR-RP-C')).body.invoices
  assert.deepEqual(back.map((row) => [row.id, Number(row.lines[0].creditableQuantity)]), [[id, 2]])
})

test('goods the bill to pay left out are not credited as well', async () => {
  // Ten billed, eight kept: the invoice is accepted at the eight.
  await receipt('D')
  await postedReturn('D')
  const id = await submittedBill('D')
  // Not approved yet: the invoice itself is still corrected.
  const early = await start('supplier', id)
  assert.equal(early.issue, 'not_open')
  assert.deepEqual(codes(await check(early, 'not_received', [{ quantity: '2' }])), ['CREDIT_INVOICE_NOT_OPEN'])
  const exception = await prisma.financeMatchException.findFirst({ where: { tenantId, supplierInvoiceId: id, exceptionType: 'quantity' } })
  await done('finance', `/api/finance/match-exceptions/${exception.id}/review`, { expectedVersion: exception.version, decision: 'accept_received', resolution: 'Eight kept', idempotencyKey: 'cwr-d-review' })
  await approveBill(id, 'D')
  const data = await start('supplier', id)
  assert.deepEqual([Number(data.invoice.owed.outstandingAmount), left(data), Number(data.lines[0].leftOutQuantity)], [84, [[8, 80, 4]], 2])
  assert.deepEqual(codes(await check(data, 'not_received', [{ quantity: '9' }])), ['CREDIT_QUANTITY_EXCEEDED'])
  const memo = await credit(data, 'not_received', [{ quantity: '1' }])
  assert.equal(Number((await approve(data, memo)).totalAmount), 10.5)
  // All of the rest is what was still owed, not the invoice's ten.
  assert.equal(Number((await check(data, 'duplicate')).creditMemo.totalAmount), 73.5)
})

test('a cancelled customer invoice frees its shipment for a correct one', async () => {
  const id = await issuedSale('E')
  const shipped = async () => (await call('admin', 'GET', '/api/finance/entry-data?shipment=CR-SHIP-E')).body.postedShipments[0].lines[0]
  const data = await start('customer', id)
  assert.deepEqual([data.issue, left(data)], [null, [[4, 50, 2]]])
  // One went back and was credited before: that unit is not invoiced again.
  await postedReturn('E', { customer: true, quantity: '1' })
  const back = (await entry('CR-RP-E')).body.invoices[0].lines[0]
  const first = (await done('admin', notes, { returnPostingId: 'CR-RP-E', customerInvoiceId: id, currency: 'USD', lines: [{ customerInvoiceLineId: back.invoiceLineId, returnPostingLineId: back.returnPostingLineId, quantity: '1', taxSource: 'original_invoice' }], idempotencyKey: 'cwr-e-return' })).entityId
  await approve(data, first)
  assert.equal(Number((await shipped()).remainingQuantity), 0)

  const note = await credit(data, 'cancel_invoice', [], { reasonNote: 'Sent to the wrong address' })
  const approved = await approve(data, note)
  assert.match(approved.number, /^CM-\d{6}-\d{4}$/)
  assert.deepEqual([Number(approved.lines[0].quantity), Number(approved.totalAmount), Number(approved.invoice.owed.outstandingAmount)], [3, 39, 0])
  assert.equal(Number((await shipped()).remainingQuantity), 3)
  assert.equal((await start('customer', id)).issue, 'fully_credited')

  const again = { shipmentId: 'CR-SHIP-E', currency: 'USD', invoiceDate: '2026-09-02T00:00:00.000Z', dueDate: '2026-10-02T00:00:00.000Z' }
  const lines = (quantity) => [{ shipmentLineId: 'CR-SHIPL-E', quantity, enteredTaxAmount: '0' }]
  const second = (await done('admin', sales, { ...again, lines: lines('3'), totalAmount: '37.5', idempotencyKey: 'cwr-e-again' })).invoice.id
  await done('admin', `${sales}/${second}/submit`, { expectedVersion: 0, idempotencyKey: 'cwr-e-submit' })
  assert.equal(Number((await shipped()).remainingQuantity), 0)
})

test('a goodwill credit and a wrong quantity leave the shipment invoiced', async () => {
  const id = await issuedSale('F')
  const data = await start('customer', id)
  await approve(data, await credit(data, 'goodwill', [{ amount: '5', taxSource: '', enteredTaxAmount: '0' }]))
  assert.deepEqual(left(await start('customer', id)), [[4, 45, 2]])
  // One of the four at what it still costs: 45 / 4.
  const note = await credit(data, 'wrong_quantity', [{ quantity: '1' }])
  const approved = await approve(data, note)
  assert.deepEqual([Number(approved.lines[0].unitPrice), Number(approved.subtotalAmount), Number(approved.enteredTaxAmount)], [11.25, 11.25, 0.45])
  assert.equal(Number((await call('admin', 'GET', '/api/finance/entry-data?shipment=CR-SHIP-F')).body.postedShipments[0].lines[0].remainingQuantity), 0)
})

test('a credit larger than what is owed is refused, and a draft goes no further once the approval is reversed', async () => {
  await receipt('G')
  const id = await approvedBill('G')
  const data = await start('supplier', id)
  await prisma.payableObligation.update({ where: { supplierInvoiceId: id }, data: { outstandingAmount: '30', status: 'partially_settled' } })
  const memo = await credit(data, 'duplicate')
  const refused = await call('finance', 'POST', `${memos}/${memo}/approve`, { expectedVersion: 0, idempotencyKey: 'cwr-g-approve' })
  assert.deepEqual([refused.status, codeOf(refused)], [409, 'SUPPLIER_CREDIT_AMOUNT_EXCEEDED'])
  assert.match(JSON.stringify(refused.body), /Record the refund in your accounting system/)
  await prisma.payableObligation.update({ where: { supplierInvoiceId: id }, data: { outstandingAmount: '0', status: 'settled' } })
  await done('admin', `${memos}/${memo}/cancel`, { expectedVersion: 0, reason: 'Paid already', idempotencyKey: 'cwr-g-cancel' })
  assert.equal((await start('supplier', id)).issue, 'nothing_owed')

  await receipt('H')
  const other = await approvedBill('H')
  const draft = await credit(await start('supplier', other), 'discount', [{ amount: '5' }])
  await prisma.payableObligation.update({ where: { supplierInvoiceId: other }, data: { status: 'cancelled' } })
  const preview = await done('finance', `${memos}/${draft}/approve-preview`, { expectedVersion: 0 })
  assert.deepEqual([preview.allowed, codes(preview)], [false, ['CREDIT_INVOICE_NOT_OPEN']])
})

test('an invoice settled by credits alone reads credited, not paid, in every list and count', async () => {
  const get = async (path, key = 'finance') => (await call(key, 'GET', path)).body
  const states = async (path, column) => {
    const read = async (status) => (await get(`${path}?pageSize=100&status=${status}`)).items.map((row) => row[column]).sort()
    const listed = await get(`${path}?pageSize=100`)
    return { credited: await read('credited'), settled: await read('settled'), counted: listed.counts.settled, rows: listed.items }
  }
  // One supplier invoice credited in full, one paid; the same for customers.
  await receipt('K')
  const credited = await approvedBill('K')
  const bill = await start('supplier', credited)
  await approve(bill, await credit(bill, 'duplicate'))
  await receipt('L')
  const paid = await approvedBill('L')
  await prisma.payableObligation.update({ where: { supplierInvoiceId: paid }, data: { outstandingAmount: '0', status: 'settled' } })
  const cancelled = await issuedSale('M')
  const sale = await start('customer', cancelled)
  await approve(sale, await credit(sale, 'cancel_invoice'))
  const received = await issuedSale('N')
  await prisma.receivableObligation.update({ where: { customerInvoiceId: received }, data: { outstandingAmount: '0', status: 'settled' } })

  for (const [path, column, one, other] of [
    [bills, 'id', credited, paid], ['/api/finance/payables', 'supplierInvoiceId', credited, paid],
    [sales, 'id', cancelled, received], ['/api/finance/receivables', 'customerInvoiceId', cancelled, received],
  ]) {
    const found = await states(path, column)
    assert.ok(found.credited.includes(one) && !found.credited.includes(other), `${path} credited`)
    assert.ok(found.settled.includes(other) && !found.settled.includes(one), `${path} settled`)
    assert.equal(found.counted, found.settled.length, `${path} counts what the filter lists`)
    assert.deepEqual([one, other].map((id) => found.rows.find((row) => row[column] === id).paymentStatus), ['credited', 'settled'], path)
  }
  // A role that sees no amounts is told the same.
  const hidden = await get(`${bills}/${credited}`, 'operations')
  assert.deepEqual([hidden.paymentStatus, hidden.payable?.paymentStatus, hidden.payable?.originalAmount], ['credited', 'credited', null])
})

test('the reason is on record, and a role without credit notes cannot give one', async () => {
  await receipt('J')
  const id = await approvedBill('J')
  const data = await start('supplier', id)
  const body = reasoned(data, 'other', [{ amount: '3' }], { reasonNote: 'Damaged pallet' })
  const memo = (await done('admin', memos, body)).entityId
  assert.equal((await done('admin', memos, body)).entityId, memo, 'the same request is the same credit note')
  const log = await prisma.auditLog.findFirst({ where: { tenantId, action: 'supplier_credit_memo_created', entityId: memo } })
  assert.match(JSON.stringify(log), /"reasonCode":"other"/)
  assert.match(JSON.stringify(log), /Damaged pallet/)
  const row = await prisma.supplierCreditMemo.findUnique({ where: { id: memo }, include: { lines: true } })
  assert.deepEqual([row.returnPostingId, row.lines[0].returnPostingLineId, row.lines[0].pricingSource], [null, null, 'amount'])
  // The database keeps to it: a credit names a return or a reason.
  await assert.rejects(prisma.supplierCreditMemo.update({ where: { id: memo }, data: { reasonCode: null } }))
  assert.equal((await call('buyer', 'POST', memos, { ...body, creditMemoNumber: 'HS-NO', idempotencyKey: 'cwr-j-buyer' })).status, 403)
  // Amounts stay hidden from a role that may not see them.
  const hidden = await start('supplier', id, 'operations')
  assert.deepEqual([hidden.lines[0].creditableAmount, hidden.lines[0].unitPrice, hidden.invoice.owed.outstandingAmount, Number(hidden.lines[0].creditableQuantity)], [null, null, null, 10])
  // Nor does the check before saving give them away.
  const { creditMemo, lines } = await done('operations', `${memos}/preview`, reasoned(data, 'price_error', [{ amount: '4' }]))
  assert.deepEqual([creditMemo.totalAmount, creditMemo.enteredTaxAmount, lines[0].enteredTaxAmount], [null, null, null])
})

test('an invoice names the returns of its goods that are still on their way, until the goods have moved', async () => {
  const waiting = async (kind, id, key) => (await start(kind, id, key)).openReturns.map((row) => [row.returnNumber, row.lines.map((line) => [line.sku, Number(line.quantity)])])
  const ask = (suffix, { source, line, type = 'ShipmentDocument', status = 'submitted', quantity = '2', resolution = 'credit' }) => prisma.returnRequest.create({ data: {
    id: `CR-RR-${suffix}`, tenantId, requestNumber: `CR-RR-${suffix}`, returnType: type === 'ShipmentDocument' ? 'customer_return' : 'supplier_return', resolution, partnerId: 'CR-CUS', partnerNameSnapshot: 'Bay Retail',
    sourceDocumentType: type, sourceDocumentId: source, reasonCode: 'not_needed', workflowStatus: status, requestedById: users.admin.id,
    lines: { create: { id: `CR-RRL-${suffix}`, sourceDocumentType: type, sourceDocumentId: source, sourceDocumentLineId: line, sourceQuantity: '4', itemId: 'CR-ITEM', sku: 'CR-SKU', itemName: 'Valve', unit: 'EA', requestedQuantity: quantity, reasonCode: 'not_needed' } },
  } })
  const sale = await issuedSale('P')
  assert.deepEqual(await waiting('customer', sale), [])
  await ask('P1', { source: 'CR-SHIP-P', line: 'CR-SHIPL-P' })
  // Not asked for yet, refused, taken back.
  for (const [suffix, status] of [['P2', 'draft'], ['P3', 'rejected'], ['P4', 'cancelled']]) await ask(suffix, { source: 'CR-SHIP-P', line: 'CR-SHIPL-P', status })
  assert.deepEqual(await waiting('customer', sale), [['CR-RR-P1', [['CR-SKU', 2]]]])
  assert.equal((await call('buyer', 'GET', `/api/finance/credit-entry?customerInvoice=${sale}`)).status, 403)

  // One of the two is received: that one can be credited, the other is still on its way.
  await prisma.returnRequest.update({ where: { id: 'CR-RR-P1' }, data: { workflowStatus: 'partially_executed' } })
  await prisma.returnAuthorization.create({ data: { id: 'CR-RA-P1', tenantId, authorizationNumber: 'CR-RA-P1', returnRequestId: 'CR-RR-P1', workflowStatus: 'partially_executed', lines: { create: { id: 'CR-RAL-P1', returnRequestLineId: 'CR-RRL-P1', authorizedQuantity: '2', dispositionRoute: 'receive_to_quarantine' } } } })
  await prisma.returnPostingDocument.create({ data: { id: 'CR-RP-P1', tenantId, postingNumber: 'CR-RP-P1', returnAuthorizationId: 'CR-RA-P1', postingType: 'customer_return_receipt', workflowStatus: 'ready', postingStatus: 'posted', warehouseId: 'CR-WH', readyAt: new Date(), readyById: users.admin.id, postedAt: new Date(), postedById: users.admin.id, lines: { create: { id: 'CR-RPL-P1', returnAuthorizationLineId: 'CR-RAL-P1', itemId: 'CR-ITEM', sku: 'CR-SKU', itemName: 'Valve', unit: 'EA', quantity: '1', warehouseId: 'CR-WH', location: 'A-01', locationKey: 'a-01', inventoryBalanceId: 'CR-BAL' } } } })
  assert.deepEqual(await waiting('customer', sale), [['CR-RR-P1', [['CR-SKU', 1]]]])
  assert.deepEqual((await start('customer', sale)).returns.map((row) => [row.returnNumber, Number(row.lines[0].creditableQuantity)]), [['CR-RR-P1', 1]])
  // The rest will not come: nothing is on its way any more.
  await prisma.returnAuthorizationLine.update({ where: { id: 'CR-RAL-P1' }, data: { closedQuantity: '1' } })
  assert.deepEqual(await waiting('customer', sale), [])

  // Goods the supplier replaces are not credited, so they are not named.
  await receipt('Q')
  const bill = await approvedBill('Q')
  await ask('Q1', { source: 'CR-GRN-Q', line: 'CR-GRNL-Q', type: 'ReceivingDocument', resolution: 'replacement' })
  await ask('Q2', { source: 'CR-GRN-Q', line: 'CR-GRNL-Q', type: 'ReceivingDocument', status: 'authorized', quantity: '3' })
  assert.deepEqual(await waiting('supplier', bill), [['CR-RR-Q2', [['CR-SKU', 3]]]])
})
