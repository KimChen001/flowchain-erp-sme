import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { auditChanges } from '../../src/i18n/auditChanges.ts'
import { createDbAuditLogRepository } from '../repositories/db-audit-log-repository.mjs'
import { handleAuditLogRoute } from '../routes/audit-log.routes.mjs'

const words = (language) => (language === 'en-US'
  ? { count: (n) => `${n} entries`, changed: (value) => `${value} (changed)`, yes: 'Yes', no: 'No', dateTime: (iso) => `at ${iso}`, number: String }
  : { count: (n) => `${n} 项`, changed: (value) => `${value}（已更改）`, yes: '是', no: '否', dateTime: (iso) => iso, number: String })
const changes = (before, after, language = 'en-US') => auditChanges(before, after, language, words(language)).map((row) => [row.label, row.before, row.after])

const user = { id: 'USR-1985af89-caf0-4ac8-aeb9-46793f578cef', name: 'Initial Admin', status: 'active', version: 1, jobTitle: null, languagePreference: 'zh-CN', warehouseScopes: [{ accessLevel: 'operate', warehouseId: 'WH-1' }], approvalEmailsEnabled: true }

test('only the fields that differ are listed, without ids and versions', () => {
  assert.deepEqual(changes(user, { ...user, version: 2, languagePreference: 'en-US' }), [['Language', 'zh-CN', 'en-US']])
  assert.deepEqual(changes(user, { ...user, version: 2, jobTitle: 'Buyer', approvalEmailsEnabled: false }, 'zh-CN'), [['职位', '—', 'Buyer'], ['审批邮件', '是', '否']])
  assert.deepEqual(changes(user, { ...user, version: 2 }), [])
  assert.deepEqual(changes(null, null), [])
})

test('status codes, nested records, lists and hidden ids read as words', () => {
  assert.deepEqual(changes({ status: 'draft' }, { status: 'approved' }), [['Status', 'Draft', 'Approved']])
  assert.deepEqual(changes({ status: 'draft' }, { status: 'approved' }, 'zh-CN'), [['状态', '草稿', '已批准']])
  assert.deepEqual(changes({ review: { amount: 5, version: 1 } }, { review: { amount: 9, version: 2 } }), [['Review · Amount', '5', '9']])
  // The same number of rows with other contents still says it changed.
  assert.deepEqual(changes(user, { ...user, warehouseScopes: [{ accessLevel: 'read', warehouseId: 'WH-1' }] }), [['Warehouse access', '1 entries', '1 entries (changed)']])
  assert.deepEqual(changes({ batchId: '71242ab9-d1e5-43a3-a73e-6e0aebccd03b', name: 'A' }, { batchId: 'e53c2890-2525-436c-9994-b41339e35ace', name: 'A' }), [])
  assert.deepEqual(changes({}, { name: 'Buyer', someNewField: 'x' }), [['Name', '—', 'Buyer'], ['Some new field', '—', 'x']])
})

test('the page lists the changed fields and keeps the stored record one click further', async () => {
  const [page, list, view] = await Promise.all(['Page.tsx', 'AuditEntryList.tsx', 'AuditChanges.tsx'].map((file) => readFile(new URL(`../../src/modules/settings/${file}`, import.meta.url), 'utf8')))
  assert.doesNotMatch(page + list, /JSON\.stringify\(entry\.(before|after)/)
  assert.match(list, /<AuditChanges entry=\{entry\}>/)
  assert.match(view, /<details[^>]*><summary[^>]*>\{t\('settings\.auditFullRecord'\)\}<\/summary>/)
  // A role that may not see the recorded values is told so, not that nothing changed.
  assert.match(view, /entry\.redacted \? 'settings\.auditRestricted' : 'settings\.auditNoFields'/)
})

test('older entries start after the last one shown, also when several share a time', async () => {
  const at = (minute) => new Date(Date.UTC(2026, 11, 24, 7, minute))
  const rows = [['e', 3], ['d', 2], ['c', 2], ['b', 2], ['a', 1]].map(([id, minute]) => ({ id, tenantId: 't', createdAt: at(minute), action: 'create', source: 's', entityType: 'Item', entityId: id, summary: id, metadata: {} }))
  const prisma = { auditLog: { findMany: async ({ where, orderBy, take }) => {
    assert.equal(where.tenantId, 't')
    assert.deepEqual(orderBy, [{ createdAt: 'desc' }, { id: 'desc' }])
    const older = ([first, second]) => (row) => row.createdAt < first.createdAt.lt || (+row.createdAt === +second.createdAt && row.id < second.id.lt)
    return rows.filter(where.OR ? older(where.OR) : () => true).slice(0, take)
  } } }
  const repository = createDbAuditLogRepository({ env: { DATABASE_URL: 'postgresql://x' }, prisma })
  const first = await repository.listAuditEntries({ tenantId: 't', limit: 2 })
  const second = await repository.listAuditEntries({ tenantId: 't', limit: 2, before: first[1].timestamp, beforeId: first[1].id })
  const third = await repository.listAuditEntries({ tenantId: 't', limit: 2, before: second[1].timestamp, beforeId: second[1].id })
  assert.deepEqual([first, second, third].map((page) => page.map((row) => row.id)), [['e', 'd'], ['c', 'b'], ['a']])
})

test('a position that is not a date is refused', async () => {
  const sent = []
  const identity = { authenticated: true, complete: true, tenantId: 't', status: 'active', user: { id: 'u', status: 'active' }, role: 'admin', permissions: ['audit.read'], permissionCodes: new Set(['audit.read']) }
  await handleAuditLogRoute({ req: { method: 'GET', headers: {} }, res: {}, url: new URL('http://x/api/audit-log?before=yesterday'), identity, send: (_res, status, body) => sent.push([status, body.code]), repositories: { auditLog: { listAuditEntries: async () => assert.fail('not read') } } })
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0], [400, 'AUDIT_CURSOR_INVALID'])
})
