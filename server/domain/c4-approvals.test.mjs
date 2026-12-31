import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { refusalText } from '../../src/lib/refusalText.ts'
import { SELF_APPROVAL_BLOCKED, lastActorOf, otherApproverCount, selfApprovalCheck, selfApprovalRefusal } from './self-approval.mjs'
import { APPROVAL_ROW_PERMISSIONS, buildTodayWork, rowForApprover } from './today-work.mjs'
import { DECISION_PERMISSION, DECISION_PERMISSIONS, DRAFTED_DECISION_KINDS, decisionPermissionOf } from './decision-items.mjs'
import { createAuthorizationAdminService } from '../auth/authorization-admin-service.mjs'

// Design audit batch C4 (2026-11-17), approvals and role governance:
// L1-08 = L4-10 = L11-14 and L8-25 (no self-approval, except a sole approver,
// audited), L11-12 (approval rows on Today), L11-09 (a decision permission per
// kind), L4-30 (role managers grant only what they hold).
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

// A client whose user.count answers `others` and records the query.
const counting = (others) => {
  const calls = []
  return { calls, user: { count: async (query) => { calls.push(query); return others } } }
}

test('who raised or submitted a document does not approve it while someone else may', async () => {
  const client = counting(2)
  const blocked = await selfApprovalCheck(client, { tenantId: 'T', actorId: 'U1', authorIds: ['U1', null, 'U9'], permissionCode: 'procurement.purchase_order.approve' })
  assert.deepEqual(blocked, { self: true, blocked: true, auditFlag: null })
  // Only active users of the workspace other than the approver, with the
  // permission through an active role, or a legacy role holding it.
  const where = client.calls[0].where
  assert.equal(where.tenantId, 'T')
  assert.equal(where.status, 'active')
  assert.deepEqual(where.id, { not: 'U1' })
  assert.deepEqual(where.OR[0], { roleAssignments: { some: { status: 'active', role: { status: 'active', permissions: { some: { permissionCode: 'procurement.purchase_order.approve' } } } } } })
  assert.deepEqual(where.OR[1].role.in.sort(), ['admin', 'manager'])
  assert.equal(where.OR[1].rolesAssignedAt, null)
  // The approval emails and addresses findApprovalRecipients needs play no part.
  assert.equal(JSON.stringify(where).includes('approvalEmailsEnabled'), false)
  assert.equal(where.AND, undefined)
  // A return's authorization reads its warehouses: only someone who reads them counts.
  const scoped = counting(0)
  await otherApproverCount(scoped, { tenantId: 'T', actorId: 'U1', permissionCode: 'returns.authorization.approve', warehouseIds: ['WH-1', 'WH-2', 'WH-1'] })
  assert.deepEqual(scoped.calls[0].where.AND, [
    { warehouseScopes: { some: { warehouseId: 'WH-1', accessLevel: { in: ['read', 'operate'] } } } },
    { warehouseScopes: { some: { warehouseId: 'WH-2', accessLevel: { in: ['read', 'operate'] } } } },
  ])
})

test('a sole approver may approve their own document, and the approval says so', async () => {
  assert.deepEqual(await selfApprovalCheck(counting(0), { tenantId: 'T', actorId: 'U1', authorIds: ['U1'], permissionCode: 'finance.supplier_invoice.approve' }), { self: true, blocked: false, auditFlag: 'only_approver' })
  // Someone else's document is never asked about.
  const client = counting(5)
  assert.deepEqual(await selfApprovalCheck(client, { tenantId: 'T', actorId: 'U2', authorIds: ['U1'], permissionCode: 'finance.supplier_invoice.approve' }), { self: false, blocked: false, auditFlag: null })
  assert.equal(client.calls.length, 0)
  assert.equal(await otherApproverCount(counting(3), { tenantId: 'T', actorId: 'U1', permissionCode: 'finance.customer_invoice.approve' }), 3)
  const refusal = selfApprovalRefusal('purchase request')
  assert.equal(refusal.code, SELF_APPROVAL_BLOCKED)
  assert.equal(refusal.status, 409)
  assert.match(refusal.message, /^You raised, edited or submitted this purchase request\. Someone else who may approve it has to approve it\.$/)
  assert.equal(lastActorOf([{ action: 'submit', actorId: 'A' }, { action: 'return_for_revision', actorId: 'B' }, { action: 'submit', actorId: 'C' }], 'submit'), 'C')
  assert.equal(lastActorOf(undefined, 'submit'), null)
})

test('each first approval checks its own authors and permission, and audits a sole approver', () => {
  const cases = [
    ['server/services/procurement-request-command-service.mjs', /authorIds: approvalAuthorIds\("purchase_request", row\), permissionCode: PURCHASE_REQUEST_PERMISSIONS\.approve/, /\.\.\.\(selfApproval \? \{ selfApproval \} : \{\}\)/],
    ['server/domain/procurement-db-command-service.mjs', /authorIds: approvalAuthorIds\("purchase_order", row\), permissionCode: permission/, /\.\.\.\(selfApproval \? \{ selfApproval \} : \{\}\)/],
    ['server/domain/operational-finance-command-service.mjs', /authorIds: approvalAuthorIds\("supplier_invoice", current\),\s+permissionCode: "finance\.supplier_invoice\.approve"/, /\.\.\.\(selfApproval\.auditFlag \? \{ selfApproval: selfApproval\.auditFlag \} : \{\}\)/],
    ['server/domain/operational-finance-o2c-command-service.mjs', /authorIds: approvalAuthorIds\("customer_invoice", current\),\s+permissionCode: "finance\.customer_invoice\.approve"/, /\.\.\.\(selfApproval\?\.auditFlag \? \{ selfApproval: selfApproval\.auditFlag \} : \{\}\)/],
    ['server/domain/return-governance-command-service.mjs', /authorIds: approvalAuthorIds\("return_authorization", current\),\s+permissionCode: "returns\.authorization\.approve",\s+warehouseIds,/, /\.\.\.\(selfApproval\.auditFlag \? \{ selfApproval: selfApproval\.auditFlag \} : \{\}\)/],
  ]
  for (const [file, check, flag] of cases) {
    const source = read(file)
    assert.match(source, check, file)
    assert.match(source, flag, file)
    assert.match(source, /selfApprovalRefusal\("[a-z ]+"\)/, file)
  }
  // The PO's check runs on approve only, inside the command, before the update.
  const po = read('server/domain/procurement-db-command-service.mjs')
  assert.ok(po.indexOf('if (action === "approve") {') < po.indexOf('await tx.purchaseOrder.update({ where: { id: row.id }, data: { status: nextStatus'))
  // The two invoice previews say so before the click.
  assert.match(read('server/domain/operational-finance-command-service.mjs'), /if \(selfApproval\.blocked\) blockingIssues\.push\(selfApprovalRefusal\("supplier invoice"\)\);/)
  assert.match(read('server/domain/operational-finance-o2c-command-service.mjs'), /if \(check\.blocked\) blockingIssues\.push\(selfApprovalRefusal\("customer invoice"\)\);/)
  // The page says it in the reader's language; the phone does not call it a conflict.
  assert.match(read('src/lib/apiErrorText.ts'), /SELF_APPROVAL_BLOCKED: \["You raised, edited or submitted this, so someone else who may approve it has to approve it\.", "这张单据由你创建、修改或提交，需要由其他有审批权限的人来审批。"\]/)
  assert.match(read('src/modules/finance/FinanceControls.tsx'), /const describe = \(issue: Issue\) => issueText\?\.\(issue\.code\) \|\| refusalText\(issue, language\)/)
  assert.match(refusalText({ code: SELF_APPROVAL_BLOCKED, message: 'x' }, 'zh-CN'), /由其他有审批权限的人来审批/)
  assert.match(read('src/modules/mobile/MobileOperationsPage.tsx'), /caught\?\.code !== "SELF_APPROVAL_BLOCKED" && \(caught\?\.status === 409/)
  // The public-data seed approves bills as a second person (seed-history.mjs).
  assert.match(read('scripts/public-data/seed.mjs'), /approver: await scenarioApprover\(prisma, tenantId, financeActor, 'finance\.supplier_invoice\.approve'\)/)
  assert.match(read('scripts/public-data/seed-payables.mjs'), /context: approverContext/)
})

test('Today shows an approval row only to someone who may give it (L11-12)', () => {
  const approver = (codes, sole = []) => ({ userId: 'U1', permissionCodes: new Set(codes), soleApprover: new Set(sole) })
  const request = { kind: 'purchase_request_to_approve', recordId: 'PR-1' }
  const requesterOf = (id) => (id === 'PR-1' ? 'U1' : 'U2')
  // Without a reader (no database) every row stays, as before.
  assert.equal(rowForApprover(request, null, requesterOf), true)
  // A reader without the permission does not get it.
  assert.equal(rowForApprover(request, approver([]), requesterOf), false)
  assert.equal(rowForApprover({ kind: 'bill_to_approve', recordId: 'B-1' }, approver(['procurement.purchase_request.approve']), requesterOf), false)
  // Nor its own requester, unless no one else may approve it.
  assert.equal(rowForApprover(request, approver(['procurement.purchase_request.approve']), requesterOf), false)
  assert.equal(rowForApprover(request, approver(['procurement.purchase_request.approve'], ['procurement.purchase_request.approve']), requesterOf), true)
  assert.equal(rowForApprover({ ...request, recordId: 'PR-2' }, approver(['procurement.purchase_request.approve']), requesterOf), true)
  // Other rows are not approvals.
  assert.equal(rowForApprover({ kind: 'purchase_request_to_convert', recordId: 'PR-1' }, approver([]), requesterOf), true)
  assert.deepEqual(Object.keys(APPROVAL_ROW_PERMISSIONS).sort(), ['bill_to_approve', 'customer_invoice_to_approve', 'purchase_order_change_to_approve', 'purchase_order_to_approve', 'purchase_request_to_approve', 'return_to_approve'])

  const sources = { purchaseRequests: [
    { id: 'PR-1', number: 'PR-1', status: 'submitted', requesterId: 'U1', lines: [] },
    { id: 'PR-2', number: 'PR-2', status: 'submitted', requesterId: 'U2', lines: [] },
  ] }
  const now = new Date('2026-11-17T15:00:00Z')
  const kinds = (work) => work.all.filter((row) => row.kind === 'purchase_request_to_approve').map((row) => row.recordId).sort()
  assert.deepEqual(kinds(buildTodayWork(sources, { now })), ['PR-1', 'PR-2'])
  assert.deepEqual(kinds(buildTodayWork(sources, { now, approver: approver(['procurement.purchase_request.approve']) })), ['PR-2'])
  assert.deepEqual(kinds(buildTodayWork(sources, { now, approver: approver([]) })), [])
  // A submitted customer invoice and a submitted return follow the same rule;
  // an approved invoice waits to be issued, for anyone who reads it.
  const others = {
    customerInvoices: [
      { id: 'CI-1', invoiceNumber: 'CI-1', status: 'submitted', approvalAuthorIds: ['U1'], invoiceDate: '2026-11-10' },
      { id: 'CI-2', invoiceNumber: 'CI-2', status: 'submitted', approvalAuthorIds: ['U2'], invoiceDate: '2026-11-11', customerName: 'Bay Stores', totalAmount: '40', currency: 'USD' },
      { id: 'CI-3', invoiceNumber: 'CI-3', status: 'approved', approvalAuthorIds: ['U1'], invoiceDate: '2026-11-12' },
      { id: 'CI-4', invoiceNumber: 'CI-4', status: 'issued', approvalAuthorIds: ['U2'], invoiceDate: '2026-11-12' },
    ],
    returns: [
      { id: 'RET-1', requestNumber: 'RR-1', status: 'submitted', returnType: 'customer_return', approvalAuthorIds: ['U1'], submittedAt: '2026-11-12T15:00:00Z' },
      // 22:00 on Nov 12 in New York.
      { id: 'RET-2', requestNumber: 'RR-2', status: 'submitted', returnType: 'supplier_return', partnerName: 'Harbor Supply', approvalAuthorIds: ['U2'], submittedAt: '2026-11-13T03:00:00Z' },
      { id: 'RET-3', requestNumber: 'RR-3', status: 'authorized', returnType: 'supplier_return', approvalAuthorIds: ['U2'], submittedAt: '2026-11-13T03:00:00Z' },
    ],
  }
  const listed = (codes, sole) => buildTodayWork(others, { now, timeZone: 'America/New_York', approver: approver(codes, sole) }).all
  const both = ['finance.customer_invoice.approve', 'returns.authorization.approve']
  assert.deepEqual(listed([]).map((row) => row.id), ['customer_invoice_to_issue:CI-3'])
  assert.deepEqual(listed(both).map((row) => row.id), ['customer_invoice_to_approve:CI-2', 'customer_invoice_to_issue:CI-3', 'return_to_approve:RET-2'])
  assert.deepEqual(listed(both, both).map((row) => row.recordId), ['CI-1', 'CI-2', 'CI-3', 'RET-1', 'RET-2'])
  const [invoice, , goods] = listed(both)
  assert.deepEqual([invoice.href, invoice.name, invoice.detail], ['/app/sales/invoices/CI-2', 'Bay Stores', { amount: 40, currency: 'USD' }])
  assert.deepEqual([goods.entityType, goods.label, goods.name, goods.href, goods.date, goods.dateKind, goods.overdueDays], ['return_request', 'RR-2', 'Harbor Supply', '/app/inventory/returns/requests/RET-2', '2026-11-12', 'submitted', 0])

  // The read service resolves the reader's approvals with the same count.
  const service = read('server/services/today-read-service.mjs')
  assert.match(service, /todayWorkOf\(context, read\.sources, \{ now, timeZone, approver: await todayApprover\(ctx\) \}\)/)
  assert.match(service, /await otherApproverCount\(prisma, \{ tenantId: actor\.tenantId, actorId: actor\.user\.id, permissionCode: permission \}\) === 0/)
})

test('each kind of Today decision needs its own permission (L11-09)', () => {
  assert.deepEqual(Object.keys(DECISION_PERMISSIONS).sort(), [...DRAFTED_DECISION_KINDS].sort())
  assert.equal(decisionPermissionOf('bill_exception'), 'finance.match_exception.review')
  // A reorder card raises a purchase request (C4 part 2 codes).
  assert.equal(decisionPermissionOf('reorder_now'), 'procurement.purchase_request.create')
  for (const kind of ['purchase_order_overdue', 'purchase_request_to_convert']) assert.equal(decisionPermissionOf(kind), DECISION_PERMISSION)
  const route = read('server/routes/decision-items.routes.mjs')
  assert.match(route, /if \(!can\(\{ actor, permission: decisionPermissionOf\(row\.kind\), tenantId: actor\.tenantId \}\)\) throw fail\(403, 'DECISION_NOT_ALLOWED'/)
  assert.match(read('server/services/today-read-service.mjs'), /decideKinds = DRAFTED_DECISION_KINDS\.filter\(\(kind\) => can\(\{ actor, permission: decisionPermissionOf\(kind\), tenantId: actor\.tenantId \}\)\)/)
  assert.match(read('src/modules/overview/DecisionCards.tsx'), /const canDecide = canDecideSome && \(!decideKinds \|\| decideKinds\.includes\(row\.kind\)\);/)
})

// The role service's database as in-memory rows, in one transaction.
function rolesDatabase({ roles, assignments }) {
  const tx = {
    user: { findFirst: async ({ where }) => ({ id: where.id, email: `${where.id}@example.com`, rolesAssignedAt: new Date() }), update: async () => ({}), count: async () => 1 },
    tenantRole: {
      findMany: async ({ where }) => roles.filter((role) => where.id.in.includes(role.id)),
      findFirst: async ({ where }) => roles.find((role) => role.id === where.id) || null,
      update: async ({ where }) => ({ ...roles.find((role) => role.id === where.id), assignments: [], updatedBy: null }),
    },
    tenantRolePermission: { deleteMany: async () => ({}), upsert: async () => ({}) },
    userRoleAssignment: {
      findMany: async ({ where }) => assignments.filter((row) => row.userId === where.userId).map(({ roleId }) => ({ roleId })),
      deleteMany: async () => ({}), upsert: async () => ({}),
    },
    auditLog: { create: async () => ({}) },
    workspaceSession: { updateMany: async () => ({ count: 0 }) },
    workspaceSignInLink: { updateMany: async () => ({ count: 0 }) },
  }
  return { $transaction: async (work) => work(tx) }
}
const role = (id, codes, version = 1) => ({ id, name: id, status: 'active', version, permissions: codes.map((permissionCode) => ({ permissionCode })), assignments: [] })
const manager = (codes) => ({ complete: true, authenticated: true, tenantId: 'T', userId: 'U1', permissionCodes: new Set(['settings.roles.assign', 'settings.roles.manage', ...codes]) })

test('a role manager gives no one a role beyond their own permissions, and never themselves (L4-30)', async () => {
  const roles = [role('buyer', ['procurement.purchase_order.revise']), role('admin', ['settings.roles.manage', 'finance.payable.record_payment'])]
  const service = createAuthorizationAdminService({ prisma: rolesDatabase({ roles, assignments: [{ userId: 'U1', roleId: 'buyer' }] }) })
  const actor = manager(['procurement.purchase_order.revise'])
  await assert.rejects(service.assignUserRoles(actor, 'U1', ['buyer', 'admin']), { code: 'AUTHORIZATION_SELF_ASSIGNMENT', status: 403 })
  await assert.rejects(service.assignUserRoles(actor, 'U2', ['admin']), { code: 'AUTHORIZATION_GRANT_EXCEEDS_OWN', status: 403 })
  // A role whose permissions they hold, and taking one away, are fine.
  assert.deepEqual(await service.assignUserRoles(actor, 'U2', ['buyer']), { userId: 'U2', roleIds: ['buyer'] })
  assert.deepEqual(await service.assignUserRoles(actor, 'U1', []), { userId: 'U1', roleIds: [] })
})

test('editing a role adds only permissions the editor holds, and a stale edit is refused (L4-30)', async () => {
  const roles = [role('custom', ['procurement.purchase_order.read'], 4)]
  const service = createAuthorizationAdminService({ prisma: rolesDatabase({ roles, assignments: [] }) })
  const actor = manager(['procurement.purchase_order.read'])
  await assert.rejects(service.updateRole(actor, 'custom', { permissionCodes: ['procurement.purchase_order.read', 'finance.payable.record_payment'], expectedVersion: 4 }), { code: 'AUTHORIZATION_GRANT_EXCEEDS_OWN' })
  await assert.rejects(service.updateRole(actor, 'custom', { name: 'Renamed', expectedVersion: 3 }), { code: 'AUTHORIZATION_ROLE_VERSION_CONFLICT', status: 409 })
  // Creating a role: the same rule (assertGrantsHeld).
  assert.match(read('server/auth/authorization-admin-service.mjs'), /const codes = permissions\.length \? permissions : source\?\.permissions\.map\(\(grant\) => grant\.permissionCode\) \|\| \[\]\n\s+assertGrantsHeld\(actor, codes\)/)
  assert.match(read('src/modules/settings/AuthorizationWorkbench.tsx'), /permissionCodes: draft\.permissionCodes, expectedVersion: draft\.version \}/)
})
