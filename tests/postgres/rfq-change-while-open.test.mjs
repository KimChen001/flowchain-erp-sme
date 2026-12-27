import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDbMasterDataRepository } from '../../server/repositories/db-master-data-repository.mjs'
import { createDbProcurementReadRepository } from '../../server/repositories/db-procurement-read-repository.mjs'
import { createProcurementRequestCommandService } from '../../server/services/procurement-request-command-service.mjs'

// Changing an RFQ that still takes quotes: a new due date, one more supplier,
// and a supplier that will not quote. Each is one version of the RFQ, with a
// history entry and an audit row; a finished or awarded RFQ refuses all three.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/rfq-change-while-open.test.mjs

const tenantId = 'tenant-rfq-change'
const as = (tenant, userId, role = 'admin') => ({ identity: { authenticated: true, tenantId: tenant, userId, role, source: 'signed-session' } })
const admin = as(tenantId, 'rc-admin')
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database' }
// 03:00 UTC on December 10 is still December 9 in New York, the workspace's day.
const at = new Date('2026-12-10T03:00:00Z')

let prisma
let commands
let reads
test.before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'Run through scripts/run-postgres-test-files.mjs against its disposable server.')
  prisma = await createPrismaClient(process.env)
  for (const [tenant, user] of [[tenantId, 'rc-admin'], ['tenant-rfq-change-other', 'rc-other']]) {
    await prisma.tenant.create({ data: { id: tenant, name: tenant, countryCode: 'US', locale: 'en-US', currency: 'USD', timezone: 'America/New_York' } })
    await prisma.user.create({ data: { id: user, tenantId: tenant, email: `${user}@rfq-change.invalid`, name: user, role: 'admin' } })
    await backfillTenantAuthorization(prisma, tenant, { actorId: user })
  }
  for (const [id, status] of [['RC-HARBOR', 'active'], ['RC-NORTH', 'active'], ['RC-EAST', 'active'], ['RC-OLD', 'inactive']]) {
    await prisma.supplier.create({ data: { id, tenantId, code: id, name: `${id} Supply`, status } })
  }
  commands = createProcurementRequestCommandService({ prisma, masterData: createDbMasterDataRepository({ env, prisma }), env, now: () => at })
  reads = createDbProcurementReadRepository({ env, prisma })
})
test.after(async () => { await prisma?.$disconnect() })

const seedRfq = (id, status = 'open') => prisma.rfq.create({ data: {
  id, tenantId, number: id, title: id, status, supplierCount: 2, currency: 'USD', dueDate: new Date('2026-12-08T00:00:00Z'), metadata: { version: 1, timeline: [] },
  lines: { create: [{ id: `${id}-L1`, sku: 'RC-SKU', itemName: 'Valve', quantity: '10', unit: 'EA', tenant: { connect: { id: tenantId } } }] },
  supplierParticipations: { create: ['RC-HARBOR', 'RC-NORTH'].map((supplierId) => ({ id: `${id}-${supplierId}`, status: status === 'draft' ? 'planned' : 'invited_internal', tenant: { connect: { id: tenantId } }, supplier: { connect: { tenantId_id: { tenantId, id: supplierId } } } })) },
} })
const stored = (id) => prisma.rfq.findUnique({ where: { id }, include: { supplierParticipations: { orderBy: { supplierId: 'asc' } } } })
const audits = (id) => prisma.auditLog.findMany({ where: { tenantId, entityId: id }, orderBy: { createdAt: 'asc' } })
const refused = (code) => (error) => { assert.equal(error.code, code, error.message); return true }

test('a new due date and one more supplier are one change, with history and audit', async () => {
  await seedRfq('RC-1')
  const input = { expectedVersion: 1, dueDate: '2026-12-18', addSupplierIds: ['RC-EAST'], idempotencyKey: 'rc-1' }
  await commands.changeRfq('RC-1', input, admin)
  const row = await stored('RC-1')
  assert.equal(row.dueDate.toISOString().slice(0, 10), '2026-12-18')
  assert.equal(row.metadata.version, 2)
  assert.equal(row.status, 'open')
  assert.equal(row.supplierCount, 3)
  const east = row.supplierParticipations.find((entry) => entry.supplierId === 'RC-EAST')
  assert.equal(east.status, 'invited_internal')
  assert.equal(east.invitedAt.toISOString(), at.toISOString())
  assert.deepEqual(row.metadata.timeline.map((entry) => [entry.action, entry.dueDate ?? entry.supplierIds]), [['change_due_date', { from: '2026-12-08', to: '2026-12-18' }], ['invite_supplier', ['RC-EAST']]])
  const [audit] = await audits('RC-1')
  assert.equal(audit.action, 'rfq_changed')
  assert.match(audit.summary, /due date 2026-12-08 to 2026-12-18; invited RC-EAST Supply/)
  // The same command again changes nothing.
  assert.equal((await commands.changeRfq('RC-1', input, admin)).idempotentReplay, true)
  assert.equal((await stored('RC-1')).metadata.version, 2)
  await assert.rejects(commands.changeRfq('RC-1', { ...input, idempotencyKey: 'rc-1-stale' }, admin), refused('VERSION_CONFLICT'))
})

test('a supplier added to a draft is invited when the RFQ opens', async () => {
  await seedRfq('RC-2', 'draft')
  await commands.changeRfq('RC-2', { expectedVersion: 1, addSupplierIds: ['RC-EAST'] }, admin)
  const planned = (await stored('RC-2')).supplierParticipations.find((entry) => entry.supplierId === 'RC-EAST')
  assert.deepEqual([planned.status, planned.invitedAt], ['planned', null])
  await commands.transitionRfq('RC-2', 'open', { expectedVersion: 2 }, admin)
  assert.deepEqual([...new Set((await stored('RC-2')).supplierParticipations.map((entry) => entry.status))], ['invited_internal'])
})

test('what a change refuses', async () => {
  await seedRfq('RC-3')
  const change = (input, context = admin) => commands.changeRfq('RC-3', { expectedVersion: 1, ...input }, context)
  await assert.rejects(change({}), refused('NOTHING_TO_CHANGE'))
  await assert.rejects(change({ dueDate: '2026-12-08' }), refused('NOTHING_TO_CHANGE'))
  await assert.rejects(change({ dueDate: '2026-12-07' }), refused('DUE_DATE_PAST'))
  await assert.rejects(change({ dueDate: 'soon' }), refused('DATE_INVALID'))
  await assert.rejects(change({ addSupplierIds: ['RC-NORTH'] }), refused('SUPPLIER_ALREADY_INVITED'))
  await assert.rejects(change({ addSupplierIds: ['RC-OLD'] }), refused('SUPPLIER_NOT_FOUND'))
  await assert.rejects(change({ dueDate: '2026-12-18' }, as('tenant-rfq-change-other', 'rc-other')), refused('ENTITY_NOT_FOUND'))
  // Today in the workspace is still allowed.
  await change({ dueDate: '2026-12-09' })
  for (const status of ['cancelled', 'closed']) {
    await prisma.rfq.update({ where: { id: 'RC-3' }, data: { status } })
    await assert.rejects(commands.changeRfq('RC-3', { expectedVersion: 2, dueDate: '2026-12-20' }, admin), refused('INVALID_STATE_TRANSITION'))
  }
})

test('a supplier that will not quote is no longer waited for, and can be asked again', async () => {
  await seedRfq('RC-4')
  const listed = async () => { const row = (await reads.snapshot({ tenantId })).rfqs.find((entry) => entry.id === 'RC-4'); return [row.suppliers, row.quoted] }
  assert.deepEqual(await listed(), [2, 0])
  await commands.recordRfqSupplierAnswer('RC-4', 'RC-NORTH', 'decline', { expectedVersion: 1, reason: 'No capacity until February' }, admin)
  assert.deepEqual(await listed(), [1, 0])
  const north = async () => (await stored('RC-4')).supplierParticipations.find((entry) => entry.supplierId === 'RC-NORTH')
  assert.deepEqual([(await north()).status, (await north()).metadata.declineReason], ['declined', 'No capacity until February'])
  await assert.rejects(commands.recordRfqSupplierAnswer('RC-4', 'RC-NORTH', 'decline', { expectedVersion: 2 }, admin), refused('RFQ_SUPPLIER_ANSWER_CONFLICT'))
  await assert.rejects(commands.recordRfqSupplierAnswer('RC-4', 'RC-EAST', 'decline', { expectedVersion: 2 }, admin), refused('SUPPLIER_NOT_INVITED'))
  await commands.recordRfqSupplierAnswer('RC-4', 'RC-NORTH', 'reopen', { expectedVersion: 2 }, admin)
  assert.deepEqual([(await north()).status, (await north()).metadata.declineReason], ['invited_internal', undefined])
  assert.deepEqual(await listed(), [2, 0])
  assert.deepEqual((await audits('RC-4')).map((entry) => entry.action), ['rfq_supplier_decline', 'rfq_supplier_reopen'])
})

test('a quote on record, or an award, refuses the answer and the change', async () => {
  await seedRfq('RC-5', 'collecting_quotes')
  await prisma.supplierQuotation.create({ data: { id: 'RC-5-Q', tenantId, rfqId: 'RC-5', supplierId: 'RC-NORTH', status: 'draft', currency: 'USD' } })
  await assert.rejects(commands.recordRfqSupplierAnswer('RC-5', 'RC-NORTH', 'decline', { expectedVersion: 1 }, admin), refused('RFQ_SUPPLIER_HAS_QUOTE'))
  await prisma.supplierQuotationRevision.create({ data: { id: 'RC-5-R', tenantId, quotationId: 'RC-5-Q', revisionNumber: 1, status: 'submitted', currency: 'USD', quotedAmount: '100', source: 'internal_recording' } })
  await prisma.rfqAwardDecision.create({ data: { id: 'RC-5-A', tenantId, rfqId: 'RC-5', supplierId: 'RC-NORTH', quotationId: 'RC-5-Q', quotationRevisionId: 'RC-5-R', quotationRevisionNumber: 1, currency: 'USD', quotedAmount: '100', decisionReason: 'Only quote', decidedByActorId: 'rc-admin', decidedAt: at } })
  await assert.rejects(commands.changeRfq('RC-5', { expectedVersion: 1, dueDate: '2026-12-20' }, admin), refused('RFQ_ALREADY_AWARDED'))
  await assert.rejects(commands.recordRfqSupplierAnswer('RC-5', 'RC-HARBOR', 'decline', { expectedVersion: 1 }, admin), refused('RFQ_ALREADY_AWARDED'))
})
