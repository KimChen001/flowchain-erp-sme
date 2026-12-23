import test from 'node:test'
import assert from 'node:assert/strict'
import { aiSkillActor } from '../domain/test-fixtures/ai-skill-scenario.mjs'
import { handleAuditLogRoute } from './audit-log.routes.mjs'

// GET /api/audit-log is read by the history panel of every request and order
// page, also for people whose role may not see the audit log.

async function read(identity, listAuditEntries = async () => []) {
  let response = null
  const handled = await handleAuditLogRoute({
    req: { method: 'GET', headers: {} }, res: {}, url: new URL('/api/audit-log?entityType=purchaseOrder&entityId=PO-1&limit=20', 'http://local'),
    env: {}, identity, repositories: { auditLog: { listAuditEntries } },
    send: (_res, status, payload) => { response = { status, payload } },
  })
  return { handled, ...response }
}

test('a role without audit.read is refused before anything is read', async () => {
  const { handled, status, payload } = await read(aiSkillActor('procurement-specialist', 'tenant-audit'), () => { throw new Error('read') })
  assert.deepEqual([handled, status, payload.code], [true, 403, 'AUTHORIZATION_PERMISSION_DENIED'])
})

test('a role with audit.read gets the entries, without the metadata it may not see', async () => {
  const entries = async (query) => [{ id: 'A1', action: 'purchase_order_issue', tenantId: query.tenantId, metadata: { reason: 'x' } }]
  const manager = await read(aiSkillActor('operations-manager', 'tenant-audit'), entries)
  assert.deepEqual([manager.status, manager.payload[0].tenantId, manager.payload[0].metadata, manager.payload[0].redacted], [200, 'tenant-audit', null, true])
  const administrator = await read(aiSkillActor('workspace-administrator', 'tenant-audit'), entries)
  assert.deepEqual(administrator.payload[0].metadata, { reason: 'x' })
})

test('any other error still reaches the error boundary', async () => {
  await assert.rejects(read(aiSkillActor('workspace-administrator', 'tenant-audit'), async () => { throw new Error('database down') }), /database down/)
})
