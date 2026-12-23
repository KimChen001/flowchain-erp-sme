import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillTenantAuthorization } from '../../server/auth/authorization-backfill.mjs'
import { createScmServer, startScmServer } from '../../server/bootstrap/scm-server.mjs'
import { automationFingerprint, parseAutomationSpec } from '../../server/domain/automation-rules.mjs'
import { saveItemSupplier } from '../../server/domain/master-data-commands.mjs'
import { createPrismaClient, disconnectPrismaClient } from '../../server/persistence/prisma-client.mjs'
import { createDatabaseRepositoryRegistry } from '../../server/repositories/adapter-registry.mjs'
import { createAutomationService } from '../../server/services/automation-service.mjs'
import { createAutomationTimer } from '../../server/services/automation-timer.mjs'

// Standing instructions over a real database
// (docs/ai-onboarding-and-automation-design.md §4): a run drafts one purchase
// request per supplier for what the reorder list says to order now, says what
// it left out and why, never drafts the same thing twice, keeps to its limits
// and its owner's permissions, and pauses itself after three runs nobody
// wanted.
// Run with: node scripts/run-postgres-test-files.mjs tests/postgres/automation-rules.test.mjs

const NOW = new Date('2026-12-23T15:00:00Z')
const WEEKLY = { template: 'reorder_drafts', trigger: { frequency: 'weekly', weekday: 1, time: '08:00' } }
const env = { ...process.env, FLOWCHAIN_PERSISTENCE_MODE: 'database', NODE_ENV: 'test' }

let prisma
let repositories
test.before(async () => {
  assert.ok(process.env.DATABASE_URL_TEST, 'An isolated test database is required')
  prisma = await createPrismaClient(env)
  repositories = createDatabaseRepositoryRegistry({ env, prisma })
})
test.after(async () => {
  await prisma?.$disconnect()
  await disconnectPrismaClient()
})

// A workspace with two suppliers and items below their reorder points. Every
// orderable item is stocked at 5 with a reorder point of 20 and orders up to
// 50, so the reorder list asks for 45.
async function workspace(tag, { items } = {}) {
  const tenantId = `automation-${tag}`
  const id = (name) => `${tag}-${name}`
  const people = { owner: { id: id('owner'), role: 'manager' }, admin: { id: id('admin'), role: 'admin' }, colleague: { id: id('colleague'), role: 'manager' } }
  await prisma.tenant.create({ data: { id: tenantId, name: tenantId, currency: 'USD', timezone: 'America/New_York' } })
  await prisma.warehouse.create({ data: { id: id('wh'), tenantId, code: id('WH'), name: 'Main', status: 'active' } })
  for (const person of Object.values(people)) await prisma.user.create({ data: { ...person, tenantId, email: `${person.id}@automation.invalid`, name: person.id } })
  await backfillTenantAuthorization(prisma, tenantId, { actorId: people.admin.id })
  for (const person of Object.values(people)) {
    if (!await prisma.userWarehouseScope.findFirst({ where: { userId: person.id } })) await prisma.userWarehouseScope.create({ data: { id: `${person.id}-scope`, tenantId, userId: person.id, warehouseId: id('wh'), accessLevel: 'operate' } })
  }
  for (const supplier of ['acme', 'bolt']) await prisma.supplier.create({ data: { id: id(supplier), tenantId, code: id(supplier).toUpperCase(), name: supplier === 'acme' ? 'Acme Supply' : 'Bolt Parts', status: 'active' } })
  const add = async (sku, { supplier = 'acme', price = 10, currency = 'USD', leadTimeDays = 7, ...item } = {}) => {
    const itemId = id(sku)
    await prisma.item.create({ data: { id: itemId, tenantId, sku: id(sku).toUpperCase(), name: sku, unit: 'EA', reorderPoint: 20, orderUpToLevel: 50, metadata: { defaultWarehouseId: id('wh') }, ...item } })
    await prisma.inventoryBalance.create({ data: { id: `${itemId}-bal`, tenantId, itemId, sku: id(sku).toUpperCase(), itemName: sku, warehouseId: id('wh'), warehouseKey: id('wh'), location: 'A-01', locationKey: 'a-01', onHandQuantity: '5', reservedQuantity: '0', availableQuantity: '5', unit: 'EA' } })
    if (supplier) await saveItemSupplier(prisma, itemId, null, { supplierId: id(supplier), preferred: true, leadTimeDays, minimumOrderQuantity: 1, referencePrice: price, currency }, people.admin.id, { tenantId })
    return itemId
  }
  for (const [sku, options] of Object.entries(items || { valve: {}, seal: { price: 2 }, bolt: { supplier: 'bolt', price: 4 } })) await add(sku, options)
  const identity = (person) => ({ identity: { authenticated: true, source: 'local', tenantId, userId: person.id, role: person.role } })
  const service = createAutomationService({ prisma, repositories, now: () => NOW })
  const setUp = async (spec = WEEKLY, sourceText = 'Every Monday, draft what needs reordering') => {
    const preview = await service.preview({ spec }, identity(people.owner))
    return { preview, rule: await service.create({ spec, fingerprint: preview.fingerprint, sourceText }, identity(people.owner)) }
  }
  const requests = () => prisma.purchaseRequest.findMany({ where: { tenantId }, include: { lines: { orderBy: { sku: 'asc' } } }, orderBy: [{ number: 'asc' }] })
  return { tenantId, id, people, as: identity, service, add, setUp, requests }
}
const refused = (code) => (error) => { assert.equal(error.code, code, `${error.code}: ${error.message}`); return true }
let clicks = 0
const click = () => ({ requestKey: `click-${String(clicks += 1).padStart(6, '0')}` })

test('a run drafts one request per supplier, and running it again drafts nothing more', async () => {
  const { id, people, as, service, setUp, requests } = await workspace('drafts')
  await assert.rejects(service.create({ spec: WEEKLY }, as(people.owner)), refused('AUTOMATION_PREVIEW_REQUIRED'))
  const { preview, rule } = await setUp()
  // The dry run says what it would do and saves nothing.
  assert.deepEqual(preview.plan.requests.map((request) => [request.supplierName, request.amount, request.lines.length]).sort(), [['Acme Supply', 540, 2], ['Bolt Parts', 180, 1]])
  assert.equal((await requests()).length, 0)
  assert.equal(rule.state, 'on')
  assert.equal(rule.sourceText, 'Every Monday, draft what needs reordering')

  const first = click()
  const run = await service.runNow(rule.id, first, as(people.owner))
  assert.equal(run.state, 'done')
  assert.deepEqual(run.counts, { due: 3, notChecked: 0, leftOut: 0, requests: 2, drafted: 3 })
  const made = await requests()
  assert.deepEqual(made.map((row) => row.id).sort(), run.documents.map((entry) => entry.id).sort())
  for (const row of made) {
    assert.equal(row.status, 'draft', 'a run never submits')
    assert.equal(row.source, 'automation')
    assert.equal(row.requester, people.owner.id)
    assert.equal(row.reason, 'Every Monday, draft what needs reordering')
    assert.deepEqual(row.metadata.automation, { ruleId: rule.id, ruleVersion: 1, runId: run.id })
    assert.match(row.number, /^PR-\d{6}-\d{4}$/)
  }
  const acme = made.find((row) => row.supplierId === id('acme'))
  assert.deepEqual(acme.lines.map((line) => [line.itemName, Number(line.quantity), Number(line.unitPrice)]), [['seal', 45, 2], ['valve', 45, 10]])
  assert.equal(acme.lines[0].metadata.needByDate, '2026-12-30')
  assert.equal(acme.lines[0].metadata.targetWarehouseId, id('wh'))
  const [created] = await prisma.auditLog.findMany({ where: { entityId: acme.id, action: 'purchase_request_created' } })
  assert.equal(created.metadata.automation.runId, run.id)

  // The same click again is the same run; a new click finds the drafts there.
  const again = await service.runNow(rule.id, first, as(people.owner))
  assert.equal(again.id, run.id)
  assert.equal(again.alreadyRun, true)
  const later = await service.runNow(rule.id, click(), as(people.owner))
  assert.notEqual(later.id, run.id)
  assert.deepEqual(later.counts, { due: 0, notChecked: 0, leftOut: 0, requests: 0, drafted: 0 })
  assert.equal((await requests()).length, 2)
  assert.equal((await service.runs(rule.id, as(people.owner))).runs.length, 2)
  assert.equal(await prisma.auditLog.count({ where: { entityType: 'AutomationRun', action: 'automation_run_done', entityId: { in: [run.id, later.id] } } }), 2)
})

test('what a run cannot draft is listed with its reason and never guessed', async () => {
  const { tenantId, id, people, as, service, setUp, requests } = await workspace('reasons', { items: {
    fine: {}, loose: { supplier: null }, unpriced: { price: '' }, euro: { currency: 'EUR' }, undated: { leadTimeDays: '' },
    cased: { metadata: { purchaseUnit: 'CASE' } }, dropped: {}, waited: {},
  } })
  const aside = (sku, data) => prisma.decisionItem.create({ data: { id: `${id(sku)}-aside`, tenantId, activeKey: `reorder_now:${id(sku)}`, kind: 'reorder_now', entityType: 'item', recordId: id(sku), state: 'decided', ...data } })
  await aside('dropped', { decision: 'not_needed', reasonCode: 'discontinued', snapshot: { decidedOn: '2026-12-20', shortfall: 15 } })
  // "Not now" until yesterday: it counts again though nobody opened Today.
  await aside('waited', { decision: 'not_now', returnOn: '2026-12-22', snapshot: { decidedOn: '2026-12-15', shortfall: 15 } })
  const { preview, rule } = await setUp()
  const run = await service.runNow(rule.id, click(), as(people.owner))
  const reasons = (list) => Object.fromEntries(list.map((entry) => [entry.itemName, entry.reason]))
  assert.deepEqual(reasons(run.leftOut), { loose: 'no_supplier', unpriced: 'no_price', euro: 'other_currency', undated: 'no_lead_time', cased: 'purchase_unit', dropped: 'set_aside' })
  assert.deepEqual(reasons(preview.plan.leftOut), reasons(run.leftOut), 'the dry run and the run say the same')
  const [made, ...others] = await requests()
  assert.equal(others.length, 0)
  assert.deepEqual(made.lines.map((line) => line.itemName).sort(), ['fine', 'waited'])
})

test('a request that would pass a limit is left out whole and the smaller ones still go', async () => {
  const { people, as, service, setUp, requests } = await workspace('limits', { items: { dear: { price: 200 }, cheap: { supplier: 'bolt', price: 1 } } })
  assert.throws(() => parseAutomationSpec({ ...WEEKLY, limits: { drafts: 11 } }), refused('AUTOMATION_RULE_INVALID'))
  assert.throws(() => parseAutomationSpec({ ...WEEKLY, limits: { amount: 5000.01 } }), refused('AUTOMATION_RULE_INVALID'))
  const { rule } = await setUp()
  // 45 x 200 = 9,000 is over 5,000; 45 x 1 is not.
  const run = await service.runNow(rule.id, click(), as(people.owner))
  assert.deepEqual(run.limitsHit, ['limit_amount'])
  assert.deepEqual(run.leftOut.map((entry) => [entry.itemName, entry.reason]), [['dear', 'limit_amount']])
  assert.deepEqual((await requests()).map((row) => Number(row.amount)), [45])
})

test('three runs whose drafts were all cancelled pause the rule until its owner looks again', async () => {
  const { tenantId, people, as, service, setUp, requests } = await workspace('cancelled')
  const { preview, rule } = await setUp()
  const cancelAll = async () => {
    for (const row of (await requests()).filter((entry) => entry.status === 'draft')) await repositories.procurementRequests.transitionPurchaseRequest(row.id, 'cancel', { expectedVersion: row.metadata.version }, as(people.owner))
  }
  for (let round = 1; round <= 3; round += 1) {
    const run = await service.runNow(rule.id, click(), as(people.owner))
    assert.equal(run.counts.requests, 2, `run ${round}`)
    await cancelAll()
  }
  const fourth = click()
  const paused = await service.runNow(rule.id, fourth, as(people.owner))
  assert.equal(paused.state, 'skipped')
  assert.equal(paused.errorCode, 'drafts_cancelled')
  assert.equal(paused.counts.requests, 0)
  assert.equal((await requests()).length, 6)
  const [seen] = (await service.list(as(people.owner))).rules
  assert.deepEqual([seen.state, seen.pauseReason, seen.lastRun.id], ['paused', 'drafts_cancelled', paused.id])
  await assert.rejects(service.runNow(rule.id, click(), as(people.owner)), refused('AUTOMATION_RULE_NOT_ON'))
  // On again only after a dry run; the old cancellations then no longer count.
  await assert.rejects(service.switch(rule.id, { on: true }, as(people.owner)), refused('AUTOMATION_PREVIEW_REQUIRED'))
  await prisma.automationRun.updateMany({ where: { tenantId }, data: { startedAt: new Date(NOW.getTime() - 60_000) } })
  assert.equal((await service.switch(rule.id, { on: true, fingerprint: preview.fingerprint }, as(people.owner))).state, 'on')
  assert.equal((await service.runNow(rule.id, click(), as(people.owner))).counts.requests, 2)
})

test('a rule runs with the permissions its owner has now, and pauses when one is gone', async () => {
  const { tenantId, people, as, service, setUp, requests } = await workspace('permissions')
  const { preview, rule } = await setUp()
  const run = (periodKey) => service.runForPeriod({ tenantId, ruleId: rule.id, periodKey })
  const grants = { where: { permissionCode: 'procurement.prices.read', role: { tenantId, assignments: { some: { userId: people.owner.id } } } } }
  const lost = await prisma.tenantRolePermission.findMany(grants)
  assert.ok(lost.length, 'the owner reads prices to begin with')
  await prisma.tenantRolePermission.deleteMany(grants)
  const first = await run('2026-12-21')
  assert.deepEqual([first.state, first.errorCode], ['skipped', 'permission_lost'])
  await assert.rejects(service.switch(rule.id, { on: true, fingerprint: preview.fingerprint }, as(people.owner)), refused('AUTOMATION_NOT_ALLOWED'))
  await prisma.tenantRolePermission.createMany({ data: lost })
  await service.switch(rule.id, { on: true, fingerprint: preview.fingerprint }, as(people.owner))

  // A warehouse the owner does not see: a reorder point covers all of them.
  await prisma.warehouse.create({ data: { id: `${tenantId}-second`, tenantId, code: 'SECOND', name: 'Second', status: 'active' } })
  const second = await run('2026-12-22')
  assert.deepEqual([second.state, second.errorCode], ['skipped', 'warehouse_scope'])
  await prisma.userWarehouseScope.create({ data: { id: `${tenantId}-second-scope`, tenantId, userId: people.owner.id, warehouseId: `${tenantId}-second`, accessLevel: 'read' } })
  await service.switch(rule.id, { on: true, fingerprint: preview.fingerprint }, as(people.owner))

  await prisma.user.update({ where: { id: people.owner.id }, data: { status: 'inactive' } })
  const third = await run('2026-12-23')
  assert.deepEqual([third.state, third.errorCode], ['skipped', 'owner_inactive'])
  assert.equal((await requests()).length, 0, 'none of the three drafted anything')
})

test('a run that stopped halfway is finished later without a second draft', async () => {
  const { tenantId, people, as, setUp, requests } = await workspace('halfway')
  const { rule } = await setUp()
  let calls = 0
  const breaking = { ...repositories, procurementRequests: { ...repositories.procurementRequests, createPurchaseRequest: (...args) => { calls += 1; if (calls === 2) throw new Error('connection lost'); return repositories.procurementRequests.createPurchaseRequest(...args) } } }
  const period = { tenantId, ruleId: rule.id, periodKey: '2026-12-21' }
  const failed = await createAutomationService({ prisma, repositories: breaking, now: () => NOW }).runForPeriod(period)
  assert.deepEqual([failed.state, failed.errorCode, failed.documents.length], ['failed', 'AUTOMATION_RUN_FAILED', 1])
  assert.equal(failed.cause.message, 'connection lost')
  // As if the process died before it could write that down.
  await prisma.automationRun.update({ where: { id: failed.id }, data: { state: 'running', documents: [], finishedAt: null } })
  const service = createAutomationService({ prisma, repositories, now: () => NOW })
  const finished = await service.runForPeriod(period)
  assert.equal(finished.id, failed.id)
  assert.deepEqual([finished.state, finished.errorCode, finished.documents.length], ['done', null, 2])
  assert.equal((await requests()).length, 2)
  assert.equal((await service.runs(rule.id, as(people.owner))).runs.length, 1)
})

test('runs of one workspace go one at a time, so two rules never draft the same item twice', async () => {
  const { tenantId, people, as, service, setUp, requests } = await workspace('together')
  const { rule } = await setUp()
  const { rule: other } = await setUp({ ...WEEKLY, trigger: { frequency: 'daily', time: '09:00' } })
  const results = await Promise.allSettled([rule, other, rule].map((entry) => service.runForPeriod({ tenantId, ruleId: entry.id, periodKey: '2026-12-21' })))
  assert.ok(results.some((entry) => entry.status === 'fulfilled' && entry.value.state === 'done'))
  for (const entry of results.filter((result) => result.status === 'rejected')) assert.equal(entry.reason.code, 'AUTOMATION_RUN_IN_PROGRESS')
  // Whoever was turned away goes next, and finds everything drafted.
  await service.runNow(other.id, click(), as(people.owner))
  assert.equal((await requests()).length, 2)
})

test('a rule belongs to its owner, an administrator may switch it off, and a workspace keeps twenty', async () => {
  const { tenantId, people, as, service, setUp } = await workspace('owners')
  const { preview, rule } = await setUp()
  assert.deepEqual((await service.list(as(people.colleague))).rules, [])
  await assert.rejects(service.runNow(rule.id, click(), as(people.colleague)), refused('AUTOMATION_RULE_NOT_FOUND'))
  assert.equal((await service.list(as(people.admin))).rules[0].owner.name, people.owner.id)
  await assert.rejects(service.runNow(rule.id, click(), as(people.admin)), refused('AUTOMATION_OWNER_ONLY'))
  // A dry run is of one instruction by one person.
  await assert.rejects(service.create({ spec: WEEKLY, fingerprint: preview.fingerprint }, as(people.colleague)), refused('AUTOMATION_PREVIEW_REQUIRED'))
  const daily = parseAutomationSpec({ ...WEEKLY, trigger: { frequency: 'daily', time: '07:30' } })
  const fingerprint = automationFingerprint(daily, { tenantId, ownerId: people.owner.id })
  await assert.rejects(service.update(rule.id, { spec: daily, fingerprint: preview.fingerprint, expectedVersion: 1 }, as(people.owner)), refused('AUTOMATION_PREVIEW_REQUIRED'))
  const changed = await service.update(rule.id, { spec: daily, fingerprint, expectedVersion: 1 }, as(people.owner))
  assert.deepEqual([changed.version, changed.trigger.frequency, changed.sourceText], [2, 'daily', 'Every Monday, draft what needs reordering'])
  await assert.rejects(service.update(rule.id, { spec: daily, fingerprint, expectedVersion: 1 }, as(people.owner)), refused('AUTOMATION_RULE_CHANGED'))
  assert.equal((await service.switch(rule.id, { on: false }, as(people.admin))).state, 'off')
  await assert.rejects(service.switch(rule.id, { on: true, fingerprint }, as(people.admin)), refused('AUTOMATION_OWNER_ONLY'))

  for (let index = 0; index < 20; index += 1) await service.create({ spec: daily, fingerprint }, as(people.owner))
  await assert.rejects(service.create({ spec: daily, fingerprint }, as(people.owner)), refused('AUTOMATION_RULE_LIMIT'))
  await assert.rejects(service.switch(rule.id, { on: true, fingerprint }, as(people.owner)), refused('AUTOMATION_RULE_LIMIT'))
})

test('the list says when a rule runs next and which of its drafts still wait for a person', async () => {
  const { id, people, as, service, setUp, requests } = await workspace('list')
  const { rule } = await setUp()
  // NOW is Wednesday 23 December 2026 in New York.
  assert.deepEqual([rule.nextRunOn, rule.waitingDrafts, rule.lastRun], ['2026-12-28', { count: 0, documents: [] }, null])
  const read = async (person = people.owner) => (await service.list(as(person))).rules[0]
  const run = await service.runNow(rule.id, click(), as(people.owner))
  const after = await read()
  assert.equal(after.lastRun.id, run.id)
  assert.equal(after.waitingDrafts.count, 2)
  assert.deepEqual(after.waitingDrafts.documents.map((entry) => entry.supplierName).sort(), ['Acme Supply', 'Bolt Parts'])
  assert.match(after.waitingDrafts.documents[0].number, /^PR-\d{6}-\d{4}$/)
  // A later run with nothing to add does not hide the drafts that wait.
  await service.runNow(rule.id, click(), as(people.owner))
  assert.equal((await read()).waitingDrafts.count, 2)

  // Submitted or cancelled, a draft no longer waits; a colleague's own draft never counted.
  const [first] = await requests()
  await prisma.purchaseRequest.update({ where: { id: first.id }, data: { status: 'submitted' } })
  await prisma.purchaseRequest.create({ data: { id: id('by-hand'), tenantId: first.tenantId, status: 'draft', requester: people.owner.id, source: 'manual' } })
  assert.equal((await read()).waitingDrafts.count, 1)
  const off = await service.switch(rule.id, { on: false }, as(people.owner))
  assert.deepEqual([off.state, off.nextRunOn, off.waitingDrafts.count], ['off', null, 1])
  assert.equal((await read(people.admin)).mine, false)
})

test('the routes answer only where standing instructions are switched on, and nobody can claim to be one', async () => {
  const { tenantId, id, people, as, requests } = await workspace('routes')
  const keep = { FLOWCHAIN_DEFAULT_TENANT_ID: process.env.FLOWCHAIN_DEFAULT_TENANT_ID, FLOWCHAIN_STANDING_INSTRUCTIONS: process.env.FLOWCHAIN_STANDING_INSTRUCTIONS }
  process.env.FLOWCHAIN_DEFAULT_TENANT_ID = tenantId
  delete process.env.FLOWCHAIN_STANDING_INSTRUCTIONS
  const server = createScmServer()
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${server.address().port}`
    let token = ''
    const call = async (method, path, body) => {
      const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
      return { status: response.status, body: await response.json() }
    }
    token = (await call('POST', '/api/auth/login', { email: `${people.owner.id}@automation.invalid` })).body.token
    assert.equal((await call('GET', '/api/automation-rules')).body.code, 'STANDING_INSTRUCTIONS_OFF')
    process.env.FLOWCHAIN_STANDING_INSTRUCTIONS = 'true'
    const preview = await call('POST', '/api/automation-rules/preview', { spec: WEEKLY })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    const created = await call('POST', '/api/automation-rules', { spec: WEEKLY, fingerprint: preview.body.fingerprint })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const run = await call('POST', `/api/automation-rules/${created.body.id}/run`, click())
    assert.deepEqual([run.status, run.body.state, run.body.counts.requests], [200, 'done', 2], JSON.stringify(run.body))
    assert.equal((await call('GET', `/api/automation-rules/${created.body.id}/runs`)).body.runs.length, 1)
    assert.equal((await call('POST', `/api/automation-rules/${created.body.id}/switch`, { on: false })).body.state, 'off')
    assert.equal((await call('GET', '/api/automation-rules')).body.rules[0].state, 'off')
    assert.equal((await call('POST', '/api/automation-rules/preview', { spec: { template: 'send_everything' } })).status, 400)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    for (const [key, value] of Object.entries(keep)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  }
  const claimed = await repositories.procurementRequests.createPurchaseRequest({
    source: 'automation', automation: { ruleId: 'x', runId: 'y' }, defaultNeedByDate: '2027-01-10',
    lines: [{ lineType: 'catalog_item', itemId: id('valve'), quantity: 1, estimatedUnitPrice: 10, supplierId: id('acme'), needByDate: '2027-01-10' }],
  }, as(people.owner))
  const saved = (await requests()).find((row) => row.id === claimed.id)
  assert.deepEqual([saved.source, saved.metadata.automation], ['manual', undefined])
})

// A timer whose clock the test moves, on a connection of its own as another
// server's would be.
function timerAt(clock, { client = prisma, using = repositories, errors = [] } = {}) {
  return createAutomationTimer({ connect: async () => client, createRepositories: () => using, now: () => new Date(clock.now), logger: {}, reportError: (error) => errors.push(error) })
}
// Rules of earlier tests are left out of the way, so a tick is about one.
const only = (tenantId) => prisma.automationRule.updateMany({ where: { tenantId: { not: tenantId } }, data: { state: 'off' } })
const runsOf = (ruleId) => prisma.automationRun.findMany({ where: { ruleId }, orderBy: { startedAt: 'asc' } })

test('the timer runs a rule once per period, makes up the last one missed, and two servers share it', async () => {
  const { tenantId, setUp, requests } = await workspace('timer')
  const { rule } = await setUp()
  await only(tenantId)
  // Switched on Wednesday 23 December; the next Monday, 08:00 in New York.
  const clock = { now: '2026-12-28T12:59:00Z' }
  const second = await createPrismaClient(env)
  try {
    const mine = timerAt(clock)
    const theirs = timerAt(clock, { client: second, using: createDatabaseRepositoryRegistry({ env, prisma: second }) })
    await mine.tick()
    assert.equal((await runsOf(rule.id)).length, 0)
    clock.now = '2026-12-28T13:00:00Z'
    await Promise.all([mine.tick(), theirs.tick()])
    await Promise.all([mine.tick(), theirs.tick()])
    let runs = await runsOf(rule.id)
    assert.deepEqual(runs.map((run) => [run.periodKey, run.state, run.attempts, run.documents.length]), [['2026-12-28', 'done', 1, 2]])
    assert.equal((await requests()).length, 2)
    // Down for two Mondays: the last one is made up, once.
    clock.now = '2027-01-13T17:00:00Z'
    await timerAt(clock).tick()
    await timerAt(clock).tick()
    runs = await runsOf(rule.id)
    assert.deepEqual(runs.map((run) => [run.periodKey, run.state]), [['2026-12-28', 'done'], ['2027-01-11', 'done']])
  } finally {
    await second.$disconnect()
  }
})

test('the timer tries a failed run three times, ten minutes apart, and one bad rule does not stop the next', async () => {
  const { tenantId, setUp, requests } = await workspace('retries')
  const { rule } = await setUp()
  const { rule: next } = await setUp({ ...WEEKLY, trigger: { ...WEEKLY.trigger, time: '08:01' } })
  await only(tenantId)
  let broken = true
  const flaky = { ...repositories, procurementRequests: { ...repositories.procurementRequests, createPurchaseRequest: (...args) => { if (broken) throw new Error('database away'); return repositories.procurementRequests.createPurchaseRequest(...args) } } }
  const clock = { now: '2026-12-28T13:00:00Z' }
  const errors = []
  const timer = timerAt(clock, { using: flaky, errors })
  const state = async (id) => { const [run] = await runsOf(id); return run && [run.state, run.attempts] }
  await timer.tick()
  assert.deepEqual(await state(rule.id), ['failed', 1])
  clock.now = '2026-12-28T13:09:00Z'
  await timer.tick()
  assert.deepEqual([await state(rule.id), await state(next.id)], [['failed', 1], ['failed', 1]], 'the second rule had its turn')
  clock.now = '2026-12-28T13:10:00Z'
  await timer.tick()
  clock.now = '2026-12-28T13:20:00Z'
  await timer.tick()
  assert.deepEqual(await state(rule.id), ['failed', 3])
  assert.ok(errors.length && errors.every((error) => error.message === 'database away'))
  broken = false
  clock.now = '2026-12-28T18:00:00Z'
  await timer.tick()
  assert.deepEqual([await state(rule.id), await state(next.id)], [['failed', 3], ['done', 3]], 'given up; the other had a try left')
  assert.equal((await requests()).length, 2)
  // A run whose server died at every try is written down as failed.
  await prisma.automationRun.updateMany({ where: { ruleId: rule.id }, data: { state: 'running', finishedAt: null } })
  await timer.tick()
  const [given] = await runsOf(rule.id)
  assert.deepEqual([given.state, given.errorCode], ['failed', 'AUTOMATION_RUN_INTERRUPTED'])
})

test('a rule counts from its last change, so the timer makes up nothing it was not asked for', async () => {
  const { tenantId, people, as, service, setUp } = await workspace('changed')
  const { rule } = await setUp({ ...WEEKLY, trigger: { frequency: 'weekly', weekday: 5, time: '08:00' } })
  await only(tenantId)
  await prisma.automationRule.update({ where: { id: rule.id }, data: { switchedOnAt: new Date('2026-12-01T00:00:00Z') } })
  const preview = await service.preview({ spec: WEEKLY }, as(people.owner))
  // Moved to Mondays on Wednesday 23 December: not the Monday before.
  await service.update(rule.id, { spec: WEEKLY, fingerprint: preview.fingerprint, expectedVersion: 1 }, as(people.owner))
  await timerAt({ now: NOW.toISOString() }).tick()
  assert.equal((await runsOf(rule.id)).length, 0)
  await timerAt({ now: '2026-12-28T13:00:00Z' }).tick()
  assert.deepEqual((await runsOf(rule.id)).map((run) => [run.periodKey, run.ruleVersion]), [['2026-12-28', 2]])
})

test('the server runs what is due when it starts, only where standing instructions are switched on', async () => {
  const { tenantId, setUp, requests } = await workspace('server')
  const { rule } = await setUp({ ...WEEKLY, trigger: { frequency: 'daily', time: '00:00' } })
  await only(tenantId)
  await prisma.automationRule.update({ where: { id: rule.id }, data: { switchedOnAt: new Date(Date.now() - 3 * 86_400_000) } })
  const before = process.env.FLOWCHAIN_STANDING_INSTRUCTIONS
  const lines = []
  const logger = { info: (line) => lines.push(line), warn() {}, error: (line) => lines.push(line) }
  // Waits for the log line a run leaves, or for as long as given.
  const ran = async (ms) => { for (const end = Date.now() + ms; Date.now() < end && !lines.some((line) => String(line).startsWith('[automation]'));) await new Promise((resolve) => setTimeout(resolve, 50)) }
  const start = () => startScmServer(0, { logger })
  try {
    delete process.env.FLOWCHAIN_STANDING_INSTRUCTIONS
    const off = start()
    await ran(1500)
    await off.shutdown('test')
    assert.equal((await runsOf(rule.id)).length, 0, lines.join('\n'))
    process.env.FLOWCHAIN_STANDING_INSTRUCTIONS = 'true'
    const on = start()
    await ran(20_000)
    await on.shutdown('test')
    const runs = await runsOf(rule.id)
    assert.deepEqual(runs.map((run) => [run.state, run.documents.length]), [['done', 2]], lines.join('\n'))
    assert.equal((await requests()).length, 2)
    assert.ok(lines.includes(`[automation] done: rule ${rule.id}, period ${runs[0].periodKey}, 2 drafts`), lines.join('\n'))
  } finally {
    if (before === undefined) delete process.env.FLOWCHAIN_STANDING_INSTRUCTIONS
    else process.env.FLOWCHAIN_STANDING_INSTRUCTIONS = before
  }
})
