import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readWaitingApproval } from '../services/approval-waiting-service.mjs'

// Twenty everyday jobs done by people new to the app (2026-12-31) stopped
// five times at a document waiting for approval: no Approve, and nothing
// that said whoever entered it does not approve it, or who does.

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const PERMISSIONS = ['finance.supplier_invoice.read', 'procurement.purchase_order.read', 'returns.request.read']
const actor = { tenantId: 'T1', user: { id: 'U1' }, authenticated: true, complete: true, permissionCodes: new Set(PERMISSIONS) }

function database({ people = [], ...tables } = {}) {
  const asked = []
  const find = (rows = {}) => ({ findFirst: async ({ where }) => { asked.push(where); return where.tenantId === 'T1' ? rows[where.purchaseOrderId || where.id] || null : null } })
  const allowed = (where) => people.filter((person) => !where.id.notIn.includes(person.id) && (where.AND || []).every((entry) => person.warehouses?.includes(entry.warehouseScopes.some.warehouseId)))
  return {
    asked,
    user: { findMany: async ({ where, take }) => { asked.push(where); return allowed(where).slice(0, take).map(({ name }) => ({ name })) }, count: async ({ where }) => allowed(where).length },
    supplierInvoice: find(tables.invoices), purchaseOrderRevision: find(tables.changes), returnRequest: find(tables.returns),
  }
}
const PEOPLE = [{ id: 'U1', name: 'Ann' }, { id: 'U2', name: 'Ben', warehouses: ['W1'] }, { id: 'U3', name: 'Cat' }, { id: 'U4', name: 'Dan' }, { id: 'U5', name: 'Eve' }]

test('it names who may approve a document and says when the reader entered it', async () => {
  const prisma = database({ people: PEOPLE, invoices: { I1: { submittedById: 'U1' }, I2: { submittedById: 'U3' } } })
  assert.deepEqual(await readWaitingApproval(prisma, actor, { type: 'supplier_invoice', id: 'I1' }), { own: true, approvers: ['Ben', 'Cat', 'Dan'], total: 4 })
  // Its author is never named, whoever reads it.
  assert.deepEqual(await readWaitingApproval(prisma, actor, { type: 'supplier_invoice', id: 'I2' }), { own: false, approvers: ['Ann', 'Ben', 'Dan'], total: 4 })
  const approver = prisma.asked.find((where) => where.OR)
  assert.equal(approver.tenantId, 'T1')
  assert.equal(approver.status, 'active')
  assert.equal(approver.OR[0].roleAssignments.some.role.permissions.some.permissionCode, 'finance.supplier_invoice.approve')
})

test('a change to an order is waited on by who asked for it, and a return needs an approver who reads its warehouses', async () => {
  const prisma = database({ people: PEOPLE, changes: { P1: { requestedById: 'U1' } }, returns: { R1: { requestedById: 'U1', submittedById: 'U1', lines: [{ sourceWarehouseIds: ['W1'] }] } } })
  assert.equal((await readWaitingApproval(prisma, actor, { type: 'purchase_order_change', id: 'P1' })).own, true)
  assert.deepEqual(prisma.asked[0], { tenantId: 'T1', purchaseOrderId: 'P1', status: 'pending' })
  assert.deepEqual(await readWaitingApproval(prisma, actor, { type: 'return_authorization', id: 'R1' }), { own: true, approvers: ['Ben'], total: 1 })
})

test('it answers only for a document the reader may read, in their workspace', async () => {
  const prisma = database({ people: PEOPLE, invoices: { I1: { submittedById: 'U2' } } })
  const refused = (who, query, status) => assert.rejects(readWaitingApproval(prisma, who, query), (error) => error.status === status)
  await refused({ ...actor, permissionCodes: new Set() }, { type: 'supplier_invoice', id: 'I1' }, 403)
  await refused({ ...actor, tenantId: 'T2' }, { type: 'supplier_invoice', id: 'I1' }, 404)
  await refused(actor, { type: 'supplier_invoice', id: 'I9' }, 404)
  await refused(actor, { type: 'constructor', id: 'I1' }, 400)
  await refused(actor, { type: 'supplier_invoice', id: '' }, 400)
})

test('every document that waits for approval says so on its own page', () => {
  const pages = {
    'src/modules/purchase-requests/CanonicalProcurementPanel.tsx': 'purchase_request',
    'src/modules/purchasing/Page.tsx': 'purchase_order',
    'src/modules/purchasing/components/PurchaseOrderRevisions.tsx': 'purchase_order_change',
    'src/modules/finance/SupplierInvoiceScreens.tsx': 'supplier_invoice',
    'src/modules/finance/OperationalFinanceO2cWorkbench.tsx': 'customer_invoice',
    'src/modules/inventory/returns/ReturnRequestDetail.tsx': 'return_authorization',
  }
  for (const [page, type] of Object.entries(pages)) assert.match(read(page), new RegExp(`<WaitingForApproval type="${type}"`), page)
  // Only where the reader is offered no Approve, so it never stands beside one.
  assert.match(read('src/modules/finance/SupplierInvoiceScreens.tsx'), /!actions\.includes\("approve"\) && <WaitingForApproval/)
  assert.match(read('src/modules/inventory/returns/ReturnRequestDetail.tsx'), /!actions\.authorize && <WaitingForApproval/)
})
