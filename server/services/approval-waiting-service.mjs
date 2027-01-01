import { can } from '../auth/authorization-service.mjs'
import { APPROVAL_KINDS, approvalAuthorIds, approversOf } from '../domain/self-approval.mjs'

// Who can approve a document that waits, for the line its page shows when the
// reader is offered no Approve (2026-12-31): twenty everyday jobs done by
// people new to the app stopped five times at "Awaiting approval" with no
// button, and no page said that whoever entered a document does not approve
// it, or who may. The rule is self-approval.mjs's; this only says it.
//
//   { own, approvers: [name], total }
//
// `own`: the reader raised, edited or submitted the document. `approvers`:
// the first of `total` active people who may approve it, its authors left out.

const fail = (status, code, message) => Object.assign(new Error(message), { status, code })
const text = (value) => String(value ?? '').trim()
const byId = (tenantId, id) => ({ where: { tenantId, id } })

const DOCUMENTS = Object.freeze({
  purchase_request: { read: 'procurement.purchase_request.read', find: (db, tenantId, id) => db.purchaseRequest.findFirst({ ...byId(tenantId, id), select: { requester: true, metadata: true } }) },
  purchase_order: { read: 'procurement.purchase_order.read', find: (db, tenantId, id) => db.purchaseOrder.findFirst({ ...byId(tenantId, id), select: { metadata: true } }) },
  // A change to an issued order: whoever asked for it is its author.
  purchase_order_change: {
    kind: 'purchase_order', read: 'procurement.purchase_order.read',
    find: (db, tenantId, id) => db.purchaseOrderRevision.findFirst({ where: { tenantId, purchaseOrderId: id, status: 'pending' }, select: { requestedById: true } }),
    authors: (row) => [text(row.requestedById)].filter(Boolean),
  },
  supplier_invoice: { read: 'finance.supplier_invoice.read', find: (db, tenantId, id) => db.supplierInvoice.findFirst({ ...byId(tenantId, id), select: { submittedById: true } }) },
  customer_invoice: { read: 'finance.customer_invoice.read', find: (db, tenantId, id) => db.customerInvoice.findFirst({ ...byId(tenantId, id), select: { submittedById: true } }) },
  // A return's approver must read each warehouse its goods are in.
  return_authorization: {
    read: 'returns.request.read',
    find: (db, tenantId, id) => db.returnRequest.findFirst({ ...byId(tenantId, id), select: { requestedById: true, submittedById: true, lines: { select: { sourceWarehouseIds: true } } } }),
    warehouses: (row) => row.lines.flatMap((line) => (Array.isArray(line.sourceWarehouseIds) ? line.sourceWarehouseIds : [])),
  },
})

export async function readWaitingApproval(prisma, actor, { type, id }) {
  const document = Object.hasOwn(DOCUMENTS, text(type)) ? DOCUMENTS[text(type)] : null
  if (!document || !text(id)) throw fail(400, 'APPROVAL_DOCUMENT_INVALID', 'Name the kind of document and its id.')
  const kind = document.kind || text(type)
  if (!can({ actor, permission: document.read, tenantId: actor.tenantId })) throw fail(403, 'FORBIDDEN', 'You may not read this document.')
  const row = await document.find(prisma, actor.tenantId, text(id))
  if (!row) throw fail(404, 'APPROVAL_DOCUMENT_NOT_FOUND', 'The document was not found.')
  const authorIds = document.authors ? document.authors(row) : approvalAuthorIds(kind, row)
  const { names, total } = await approversOf(prisma, { tenantId: actor.tenantId, permissionCode: APPROVAL_KINDS[kind].permission, authorIds, warehouseIds: document.warehouses?.(row) || [] })
  return { own: authorIds.includes(text(actor.user?.id)), approvers: names, total }
}
