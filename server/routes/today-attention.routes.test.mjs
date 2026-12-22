import test from 'node:test'
import assert from 'node:assert/strict'
import { handleBusinessReadContextRoute } from './business-read-context.routes.mjs'
import { defaultRoleTemplates, permissionCodes } from '../auth/permission-catalog.mjs'
import { reportReadAccessFor } from '../domain/report-read-access.mjs'

// What the assistant opens with, through GET /api/home/overview, with the
// reader's own permissions, against repositories and a database stand-in.
const NOW = new Date('2026-12-23T02:00:00Z') // 21:00 on 22 December in New York

const accessOf = (codes) => reportReadAccessFor({ authenticated: true, complete: true, tenantId: 'tenant-t', permissionCodes: new Set(codes) })
const orderOf = (id, promisedDate) => ({
  id, orderNumber: id, status: 'issued', supplierId: 'SUP-1', supplierSnapshot: { id: 'SUP-1', supplierName: 'Valve Supply Co' }, currency: 'USD', totalAmount: '100', createdAt: '2026-12-05T15:00:00.000Z', updatedAt: '2026-12-05T15:00:00.000Z',
  lines: [{ id: `${id}-1`, sku: 'VALVE-150', itemId: 'ITEM-V', itemName: 'Ball valve', orderedQuantity: '10', receivedQuantity: '0', unitPrice: '10', unit: 'EA', promisedDate }],
})
// Due yesterday and due today: only the first is overdue on the workspace day.
const purchaseOrders = [orderOf('PO-LATE', '2026-12-21T00:00:00.000Z'), orderOf('PO-TODAY', '2026-12-22T00:00:00.000Z')]
const none = async () => []

async function attention({ access = accessOf(permissionCodes), errors = [], database = {} } = {}) {
  let response = null
  await handleBusinessReadContextRoute({
    req: { method: 'GET' }, res: {}, url: new URL('http://local/api/home/overview'), dataMode: 'user', env: {},
    identity: { authenticated: true, tenantId: 'tenant-t' }, reportReadAccess: access, tenantTimezone: 'America/New_York', homeOverviewNow: NOW,
    homeOverviewPrisma: {
      warehouse: { findMany: none }, item: { findMany: none, count: async () => 0 }, shipmentLine: { findMany: none }, runtimeRecord: { findMany: none, count: async () => 0 }, supplier: { findMany: none, count: async () => 0 },
      customerInvoice: { findMany: none }, receivableObligation: { findMany: none }, payableObligation: { findMany: none }, inventoryBalance: { count: async () => 0 }, user: { count: async () => 1 }, workspaceInvitation: { count: async () => 0 },
      ...database,
    },
    repositories: {
      masterData: { listItems: none, listSuppliers: none, listCustomers: none, listAllItemSupplierRelationships: none },
      inventoryRuntime: { listItems: none }, salesOrders: { listOrders: none },
      procurementRuntime: { snapshot: async () => ({ purchaseRequests: [], rfqs: [], purchaseOrders, receipts: [], supplierInvoices: [] }), listForReport: async () => purchaseOrders },
    },
    reportError: (error) => errors.push(error),
    send: (_res, status, payload) => { response = { status, payload: JSON.parse(JSON.stringify(payload)) } },
  })
  assert.equal(response.status, 200)
  return response.payload.attention
}

test('an order due yesterday needs attention, one due today does not', async () => {
  assert.deepEqual(await attention(), [{ code: 'orders_overdue', count: 1 }])
})

test('a reader who may not open purchase orders is told nothing of them, and every role gets an answer', async () => {
  assert.deepEqual(await attention({ access: accessOf([...permissionCodes].filter((code) => code !== 'procurement.purchase_order.read')) }), [])
  for (const { permissions } of defaultRoleTemplates) assert.ok(Array.isArray(await attention({ access: accessOf(permissions) })))
})

test('past the hundred rows Today reads, what is overdue is counted and added up by the database', async () => {
  const receivable = (_, n) => ({ id: `AR-${n}`, obligationNumber: `AR-${n}`, customerInvoiceId: `CI-${n}`, customerInvoice: { id: `CI-${n}`, invoiceNumber: `CI-${n}`, customerNameSnapshot: 'Redwood Retail' }, status: 'open', dueDate: new Date('2026-11-01T00:00:00Z'), outstandingAmount: '10', currency: 'USD' })
  const asked = []
  const receivableObligation = {
    findMany: async ({ take }) => Array.from({ length: Math.min(take, 340) }, receivable),
    groupBy: async ({ where }) => { asked.push(where); return [{ currency: 'USD', _sum: { outstandingAmount: '3400' }, _count: { _all: 340 } }] },
  }
  const overdue = { code: 'receivables_overdue', count: 340 }
  assert.deepEqual((await attention({ database: { receivableObligation } }))[1], { ...overdue, amounts: [{ currency: 'USD', amount: 3400 }] })
  // The finance page's own rule, in this workspace.
  assert.deepEqual([asked[0].tenantId, asked[0].outstandingAmount, asked[0].dueDate.lt.toISOString()], ['tenant-t', { gt: 0 }, '2026-12-22T00:00:00.000Z'])

  // Without the amount permission the count stays and the money does not.
  const hidden = await attention({ access: accessOf([...permissionCodes].filter((code) => code !== 'finance.amounts.read')), database: { receivableObligation } })
  assert.deepEqual(hidden[1], { ...overdue, amounts: null })

  // Not added up is left out, never shown as one hundred.
  const errors = []
  const broken = await attention({ database: { receivableObligation: { ...receivableObligation, groupBy: async () => { throw new Error('db down') } } }, errors })
  assert.deepEqual([broken, errors.length], [[{ code: 'orders_overdue', count: 1 }], 1])
})
