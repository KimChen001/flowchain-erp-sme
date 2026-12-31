import assert from 'node:assert/strict'
import test from 'node:test'
import { OrderChangePreviewError, previewOrderChange } from './order-change-preview.mjs'

// What the assistant offers to change on an order is worked out by the rules
// the save uses (purchase-order-revision.mjs, sales-order-revision.mjs, each
// with tests of its own); here: finding the order and its lines from words.
const TENANT = 'T-1'
const BATCH = '11111111-2222-4333-8444-555555555555'
const poLine = (id, sku, extra = {}) => ({ id, itemId: `I-${sku}`, sku, itemName: `Item ${sku}`, unit: 'pcs', orderedQuantity: '40.0000', receivedQuantity: '0.0000', unitPrice: '5.0000', amount: '200.0000', metadata: {}, ...extra })
const purchase = (extra = {}) => ({ id: 'PO-ID-1', number: 'PO-202612-0003', tenantId: TENANT, status: 'issued', amount: '400.0000', currency: 'USD', supplierName: 'Acme', metadata: {}, lines: [poLine('L-1', 'LDM-001'), poLine('L-2', 'LDM-002')], ...extra })
const soLine = (id, sku, extra = {}) => ({ id: `${BATCH}-${id}`, itemId: `I-${sku}`, sku, itemName: `Item ${sku}`, unit: 'pcs', orderedQuantity: '6', reservedQuantity: '0', fulfilledQuantity: '0', unitPrice: '10', amount: '60', metadata: null, ...extra })
const sales = (extra = {}) => ({ id: 'SO-ID-1', orderNumber: 'SO-202612-0007', tenantId: TENANT, workflowStatus: 'confirmed', customerId: 'C-1', customerName: 'Globex', currency: 'USD', promisedDate: new Date('2027-01-10T12:00:00Z'), metadata: null, lines: [soLine('0001', 'LDM-001'), soLine('0002', 'LDM-002')], reservations: [], shipments: [], ...extra })
const ITEMS = [{ id: 'I-NEW', sku: 'NEW-1', name: 'New item', unit: 'box', tenantId: TENANT, status: 'active' }, { id: 'I-OLD', sku: 'OLD-1', name: 'Old item', unit: 'box', tenantId: TENANT, status: 'inactive' }]

function client({ purchases = [purchase()], orders = [sales()], customers = [], receipts = [], invoiced = [], billed = [] } = {}) {
  const named = (rows, where, field) => rows.find((row) => row.tenantId === where.tenantId && where.OR.some((either) => (either[field] ? String(row[field] ?? '').toLowerCase() === either[field].equals.toLowerCase() : row.id === either.id))) || null
  return {
    purchaseOrder: { findFirst: async ({ where }) => named(purchases, where, 'number') },
    salesOrder: { findFirst: async ({ where }) => named(orders, where, 'orderNumber') },
    supplierInvoiceLine: { findMany: async () => invoiced },
    receivingLine: { findMany: async () => receipts },
    customerInvoiceLine: { findMany: async () => billed },
    warehouse: { findMany: async () => [] },
    item: { findMany: async ({ where }) => ITEMS.filter((row) => row.tenantId === where.tenantId && row.status === where.status && (where.id ? where.id.in.includes(row.id) : where.sku.in.some((sku) => sku.toLowerCase() === row.sku.toLowerCase()))) },
    runtimeRecord: { findFirst: async () => customers[0] || null },
  }
}
const preview = (input, stored) => previewOrderChange(client(stored), { tenantId: TENANT, order: 'PO-202612-0003', today: '2026-12-23', ...input })
const refused = (code, input, stored) => assert.rejects(preview(input, stored), (error) => { assert.ok(error instanceof OrderChangePreviewError, error.stack); assert.equal(error.code, code, error.message); return true })

test('a purchase order is found by its number in any case, and its lines by SKU', async () => {
  const change = await preview({ order: ' po-202612-0003 ', lines: [{ sku: 'ldm-001', quantity: 50 }, { sku: 'LDM-002', quantity: 0 }] })
  assert.deepEqual([change.type, change.number, change.order.id, change.approval, change.promisedDate], ['purchase_order', 'PO-202612-0003', 'PO-ID-1', true, null])
  assert.deepEqual(change.lines, [
    { lineId: 'L-1', itemId: null, sku: 'LDM-001', name: 'Item LDM-001', unit: 'pcs', quantity: { from: '40.0000', to: '50.0000' }, unitPrice: null },
    { lineId: 'L-2', itemId: null, sku: 'LDM-002', name: 'Item LDM-002', unit: 'pcs', quantity: { from: '40.0000', to: null }, unitPrice: null },
  ])
  // Lower, or cheaper, needs no approval.
  assert.equal((await preview({ lines: [{ sku: 'LDM-001', quantity: 30, unitPrice: 4.5 }] })).approval, false)
  assert.deepEqual((await preview({ lines: [{ sku: 'LDM-001', unitPrice: 4.5 }] })).lines[0].unitPrice, { from: '5.0000', to: '4.5000' })
})

test('a SKU the order does not have is a new line, its price possibly still missing', async () => {
  const added = await preview({ lines: [{ sku: 'new-1', quantity: 5 }] })
  assert.deepEqual(added.lines, [{ lineId: null, itemId: 'I-NEW', sku: 'NEW-1', name: 'New item', unit: 'box', quantity: { from: null, to: '5.0000' }, unitPrice: null }])
  assert.equal(added.approval, true)
  assert.deepEqual((await preview({ order: 'SO-202612-0007', lines: [{ sku: 'NEW-1', quantity: 5, unitPrice: 12 }] })).lines[0].unitPrice, { from: null, to: '12.0000' })
  // An inactive or unknown item, or one with no quantity, names what the order has.
  for (const line of [{ sku: 'OLD-1', quantity: 5 }, { sku: 'NOPE', quantity: 5 }, { sku: 'NEW-1', unitPrice: 5 }]) await refused('SKU_NOT_ON_ORDER', { lines: [line] })
  await assert.rejects(preview({ lines: [{ sku: 'NOPE', quantity: 5 }] }), /NOPE is not on PO-202612-0003\. Its lines: LDM-001, LDM-002\./)
})

test('an order\'s promised date moves: a sales order\'s with its lines, a purchase order\'s on its own', async () => {
  const change = await preview({ order: 'SO-202612-0007', lines: [{ sku: 'LDM-001', quantity: 8 }], promisedDate: '2027-01-20' })
  assert.deepEqual([change.type, change.approval, change.promisedDate, change.lines[0].quantity], ['sales_order', false, { from: '2027-01-10', to: '2027-01-20' }, { from: '6.0000', to: '8.0000' }])
  assert.deepEqual((await preview({ order: 'SO-202612-0007', promisedDate: '2027-01-20' })).lines, [])
  // Only the lines still to come take a purchase order's new date (2026-12-31).
  const lines = [poLine('L-1', 'LDM-001', { metadata: { promisedDate: '2026-12-26' } }), poLine('L-2', 'LDM-002', { receivedQuantity: '40.0000' })]
  const moved = await preview({ promisedDate: '2027-01-08' }, { purchases: [purchase({ status: 'partially_received', lines })] })
  assert.deepEqual([moved.type, moved.approval, moved.lines, moved.promisedDate], ['purchase_order', false, [], { from: '2026-12-26', to: '2027-01-08', version: 0, lines: [{ lineId: 'L-1', sku: 'LDM-001', name: 'Item LDM-001', from: '2026-12-26', moves: true }] }])
  await refused('DATE_ALONE', { lines: [{ sku: 'LDM-001', quantity: 8 }], promisedDate: '2027-01-08' })
  await refused('DATE_UNCHANGED', { promisedDate: '2026-12-26' }, { purchases: [purchase({ lines })] })
  await refused('NOTHING_TO_COME', { promisedDate: '2027-01-08' }, { purchases: [purchase({ status: 'partially_received', lines: [lines[1]] })] })
})

test('a new promised date moves the lines the user named, or those promised before it', async () => {
  const day = (value) => ({ metadata: { promisedDate: value } })
  const purchases = [purchase({ version: 4, lines: [poLine('L-1', 'LDM-001', day('2026-12-26')), poLine('L-2', 'LDM-0012', day('2027-03-15')), poLine('L-3', 'LDM-003', day('2026-12-28'))] })]
  const moves = async (input) => Object.fromEntries((await preview(input, { purchases })).promisedDate.lines.map((line) => [line.lineId, line.moves]))
  // A delay leaves the line promised for later where it is.
  const late = (await preview({ promisedDate: '2027-01-08' }, { purchases })).promisedDate
  assert.deepEqual([late.version, late.from, late.lines.map((line) => [line.lineId, line.from, line.moves])], [4, '2026-12-26', [['L-1', '2026-12-26', true], ['L-2', '2027-03-15', false], ['L-3', '2026-12-28', true]]])
  // Named in the question, or passed as a line without a quantity.
  assert.deepEqual(await moves({ promisedDate: '2027-01-08', words: 'ldm-001 on this PO now comes January 8' }), { 'L-1': true, 'L-2': false, 'L-3': false })
  assert.deepEqual(await moves({ promisedDate: '2027-01-08', lines: [{ sku: 'LDM-0012' }] }), { 'L-1': false, 'L-2': true, 'L-3': false })
  // By the words of its name (2026-12-31: "the charlotte bag comes January 8"
  // moved all three lines); the whole order is the whole order.
  const named = [purchase({ lines: [{ ...poLine('L-1', '20724', day('2027-01-04')), itemName: 'Red Retrospot Charlotte Bag' }, { ...poLine('L-2', '20727', day('2027-01-04')), itemName: 'Lunch Bag Black Skull' }] })]
  const named2 = async (words) => (await preview({ promisedDate: '2027-01-08', words }, { purchases: named })).promisedDate.lines.map((line) => line.moves)
  assert.deepEqual(await named2('The charlotte bag on this order will only arrive on 8 January'), [true, false])
  assert.deepEqual(await named2('This order will arrive on 8 January, please record it'), [true, true])
  assert.deepEqual(await named2('The whole order, charlotte bag included, comes 8 January'), [true, true])
  // Earlier than all of them: the whole order comes sooner.
  assert.deepEqual(await moves({ promisedDate: '2026-12-24' }), { 'L-1': true, 'L-2': true, 'L-3': true })
  await refused('DATE_UNCHANGED', { promisedDate: '2026-12-26', words: 'LDM-001 comes on December 26' }, { purchases })
  await refused('SKU_NOT_TO_COME', { promisedDate: '2027-01-08', lines: [{ sku: 'NOPE' }] }, { purchases })
})

test('an order that cannot be changed is explained by its state', async () => {
  await refused('ORDER_NOT_FOUND', { order: 'PO-404', lines: [{ sku: 'LDM-001', quantity: 5 }] })
  await refused('ORDER_NOT_FOUND', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { purchases: [purchase({ tenantId: 'T-2' })] })
  await refused('NOT_ALLOWED', { lines: [{ sku: 'LDM-001', quantity: 5 }], mayChange: (type) => type === 'sales_order' })
  for (const status of ['draft', 'pending_approval']) await refused('ORDER_IS_DRAFT', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { purchases: [purchase({ status })] })
  for (const status of ['fully_received', 'closed', 'cancelled']) await refused('ORDER_CLOSED', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { purchases: [purchase({ status })] })
  await refused('CHANGE_WAITING', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { purchases: [purchase({ metadata: { pendingRevision: { id: 'R-1' } } })] })
  await refused('SKU_ON_TWO_LINES', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { purchases: [purchase({ lines: [poLine('L-1', 'LDM-001'), poLine('L-2', 'LDM-001')] })] })
  await refused('SALES_ORDER_ALREADY_CLOSED', { order: 'SO-202612-0007', lines: [{ sku: 'LDM-001', quantity: 5 }] }, { orders: [sales({ workflowStatus: 'closed' })] })
})

test('the rules of the save refuse the same change here', async () => {
  await refused('PURCHASE_ORDER_REVISION_UNCHANGED', { lines: [{ sku: 'LDM-001', quantity: 40 }] })
  await refused('PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { purchases: [purchase({ status: 'partially_received', lines: [poLine('L-1', 'LDM-001', { receivedQuantity: '10' }), poLine('L-2', 'LDM-002')] })] })
  await refused('PURCHASE_ORDER_HAS_OPEN_RECEIPTS', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { receipts: [{ purchaseOrderLineId: 'L-1', receivingDocument: { id: 'G-1', documentNumber: 'GRN-1' } }] })
  await refused('PURCHASE_ORDER_QUANTITY_BELOW_INVOICED', { lines: [{ sku: 'LDM-001', quantity: 5 }] }, { invoiced: [{ purchaseOrderLineId: 'L-1', quantity: '20' }] })
  await refused('SALES_ORDER_PRICE_INVOICED', { order: 'SO-202612-0007', lines: [{ sku: 'LDM-001', unitPrice: 9 }] }, { billed: [{ salesOrderLineId: `${BATCH}-0001`, customerInvoice: { invoiceNumber: 'INV-1' } }] })
  const restricted = { customers: [{ payload: { id: 'C-1', creditStatus: 'restricted' } }] }
  await refused('SALES_ORDER_CUSTOMER_RESTRICTED', { order: 'SO-202612-0007', lines: [{ sku: 'LDM-001', quantity: 9 }] }, restricted)
  assert.equal((await preview({ order: 'SO-202612-0007', lines: [{ sku: 'LDM-001', quantity: 5 }] }, restricted)).lines.length, 1)
})
